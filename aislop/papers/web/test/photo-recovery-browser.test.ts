import { expect, test } from 'vitest';
import { browserTests, failure, type Home } from './browser.js';

const open = browserTests();
const sending = test.skipIf(process.env['BROWSER'] === 'webkit');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mOoBwAAgQCAfhwpxwAAAABJRU5ErkJggg==', 'base64');
const photos = [1, 2].map(n => ({ name: `leaf-${n}.png`, mimeType: 'image/png', buffer: png }));
const names = ({ page }: Home) => page.locator('.upload .row-title').allInnerTexts();

test('Admin shows waiting photos separately and retries a failed assembly without a paper link', async () => {
  const { page, button } = await open();
  await page.goto(new URL('/admin', page.url()).href);
  await button('Retry photos').waitFor();
  const queued = page.locator('li').filter({ hasText: 'Joining photos' });
  await queued.getByText('Waiting').waitFor();
  expect(await queued.locator('a').count()).toBe(0);
  await button('Retry photos').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Retry photos' }).click();
  await page.locator('li').filter({ hasText: 'Making a PDF' }).getByText('Waiting').waitFor();
});

async function choose({ page, button }: Home, files = photos) {
  await button('Add').click();
  await page.locator('dialog input[multiple]').setInputFiles(files);
  await button('Long page').click();
  await page.locator('.upload .main').click();
}

sending('a refusal before assembly leaves both photos to split', async () => {
  const home = await open();
  const { page, button } = home;
  const message = 'The PDF would exceed 128 MiB. Split the photos into smaller letters.';
  home.between = (_, path) => path === '/uploads' ? failure(413, message) : undefined;
  await choose(home, photos.map((file, i) => ({ ...file, buffer: Buffer.concat([png, Buffer.from([i])]) })));
  await page.getByRole('alert').getByText(message).waitFor();
  expect(await names(home)).toEqual(photos.map(file => file.name));
  await button('Long page').click();
  await button('Split here').click();
  home.between = undefined;
  await page.locator('.upload .main').click();
  await button('Paper 2').waitFor();
});

sending('a failed assembly survives reload and can be retried with the same originals', async () => {
  const home = await open();
  const { page } = home;
  const message = 'Could not assemble the photos. Try again or split the letter.';
  let failed = false;
  const requests: FormData[] = [];
  home.between = (_, path, _next, body) => {
    if (path === '/uploads' && body instanceof FormData) {
      requests.push(body);
      if (requests.length === 1) return Response.json({ job: 'pending', state: 'waiting', papers: [] }, { status: 202 });
    }
    if (path === '/uploads/pending') return Response.json({ job: 'pending', state: failed ? 'failed' : 'waiting', papers: [], error: message });
  };
  await choose(home);
  await expect.poll(() => home.log.includes('GET /uploads/pending'), { timeout: 5000 }).toBe(true);
  await page.reload();
  failed = true;
  await page.locator('.upload [role=alert]').getByText(message).waitFor();
  expect(await names(home)).toEqual(photos.map(file => file.name));
  expect(await home.button('Long page').getAttribute('aria-pressed')).toBe('true');
  await home.button('Try again').click();
  await page.locator('.paper h1').filter({ hasText: 'leaf-1' }).waitFor();
  expect(requests.length).toBe(2);
  for (const file of requests[1]!.getAll('file') as File[]) expect(Buffer.from(await file.arrayBuffer())).toEqual(png);
  await page.reload();
  await page.locator('.paper h1').waitFor();
  expect(await names(home)).toEqual([]);
});

sending('a quota failure while moving pending photos leaves the entire draft recoverable', async () => {
  const home = await open();
  const { page, button } = home;
  const files = [...photos, { name: 'rest.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') }];
  await button('Add').click();
  await page.locator('dialog input[multiple]').setInputFiles(files);
  await button('Long page').click();
  home.between = (_, path) => {
    if (path === '/uploads') return Response.json({ job: 'pending', state: 'waiting', papers: [] }, { status: 202 });
    if (path === '/uploads/pending') return Response.json({ job: 'pending', state: 'failed', papers: [], error: 'Try again' });
  };
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'drafts' && args[0].assembly) throw new DOMException('', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await page.locator('.upload .main').click();
  await page.locator('.upload [role=alert]').waitFor();
  expect(home.log.filter(line => line === 'POST /uploads')).toHaveLength(1);
  await page.reload();
  await expect.poll(() => names(home)).toEqual(files.map(file => file.name));
});

sending('a missing part restarts at photo one but an outage resumes the last part', async () => {
  const home = await open();
  const { page, button } = home;
  await page.evaluate(() => Object.defineProperty(File.prototype, 'size', { get() { return 20_000_000; } }));
  const positions: string[] = [];
  home.between = (_, path, _next, body) => {
    if (path !== '/uploads' || !(body instanceof FormData)) return;
    positions.push(String(body.get('first')));
    if (positions.length === 2) return failure(503, 'Offline');
    if (positions.length === 3) return failure(429, 'Busy');
    if (positions.length === 4) return failure(422, 'Missing photo. Try again.');
    if (positions.length === 5) return failure(503, 'Restarted');
  };
  await choose(home);
  await page.getByRole('alert').getByText('Offline').waitFor();
  await page.locator('.upload .main').click();
  await page.getByRole('alert').getByText('Busy').waitFor();
  await page.locator('.upload .main').click();
  await page.getByRole('alert').getByText('Missing photo').waitFor();
  await button('Try again').click();
  await page.getByRole('alert').getByText('Restarted').waitFor();
  expect(positions).toEqual(['1', '2', '2', '2', '1']);
});
