import { expect, test } from 'vitest';
import { browserTests, failure, question, type Home } from './browser.js';

const open = browserTests();
/** Playwright does not hand over the files that WebKit sends. */
const sending = test.skipIf(process.env['BROWSER'] === 'webkit');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mOoBwAAgQCAfhwpxwAAAABJRU5ErkJggg==', 'base64');
const photos = [1, 2, 3].map(n => ({ name: `page-${n}.png`, mimeType: 'image/png', buffer: png }));
const manual = { name: 'brio-2-manual.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') };

async function choose({ page, button }: Home, files: typeof photos) {
  await button('Scan').click();
  await page.locator('input[multiple]').setInputFiles(files);
}
const add = ({ page }: Home) => page.locator('.scan .main').click();

async function fileSizes({ page }: Home, sizes: Record<string, number>) {
  await page.evaluate(sizes => {
    const size = Object.getOwnPropertyDescriptor(Blob.prototype, 'size')!.get!;
    Object.defineProperty(File.prototype, 'size', {
      configurable: true,
      get(this: File) { return sizes[this.name] ?? size.call(this) as number; },
    });
  }, sizes);
}

sending('a cut between requests keeps only unconfirmed papers, in order, with their own letter breaks', async () => {
  const home = await open();
  const { page, button } = home;
  const pages = Array.from({ length: 5 }, (_, i) => ({ ...photos[0]!, name: `letter-${i}.png` }));
  await fileSizes(home, { 'letter-0.png': 19_000_000, 'letter-1.png': 6_000_000,
    'letter-2.png': 6_000_000, 'letter-3.png': 6_000_000, 'letter-4.png': 6_000_000, [manual.name]: 65_000_000 });
  await choose(home, pages.slice(0, 1));
  await button('Next letter').click();
  await page.locator('input[multiple]').setInputFiles([...pages.slice(1), manual]);
  await page.locator('.scan li .letter-break').nth(2).click();
  const requests: File[][] = [];
  let release: () => void;
  const cut = new Promise<'lost'>(resolve => { release = () => resolve('lost'); });
  home.between = (_, path, _next, body) => {
    if (path !== '/uploads' || !(body instanceof FormData)) return;
    requests.push(body.getAll('file') as File[]);
    if (requests.length === 2) return cut;
  };
  await add(home);
  await page.locator('.corner').getByText('2 of 3').waitFor();
  await expect.poll(() => requests.length).toBe(2);
  const names = () => requests.map(request => request.map(file => file.name));
  expect(names()).toEqual([['letter-0.png'], ['letter-1.png', 'letter-2.png', 'letter-3.png', 'letter-4.png']]);
  release!();
  await page.locator('.scan [role=alert]').getByText('No connection').waitFor();
  expect(await page.locator('.scan .row-main').allInnerTexts()).toEqual([...pages.slice(1), manual].map(file => file.name));
  expect(await page.locator('.scan li .letter-break').allInnerTexts()).toEqual(['Start a letter here', 'New letter', 'Start a letter here']);
  await add(home);
  await button('Paper 4').waitFor();
  expect(names().slice(2)).toEqual([names()[1], [manual.name]]);
  expect(Buffer.from(await requests[3]![0]!.arrayBuffer())).toEqual(manual.buffer);
  for (const file of requests[2]!) expect(Buffer.from(await file.arrayBuffer())).toEqual(png);
  expect((await home.catalog()).papers.filter(p => p.title.startsWith('letter-')).map(p => [p.title, p.pages]))
    .toEqual([['letter-0', 1], ['letter-1', 2], ['letter-3', 2]]);
  await button('Paper 3').click();
  await page.locator('.paper h1').filter({ hasText: 'letter-3' }).waitFor();
});

sending('an oversized photo letter stays together, shrinks only as needed and retries the same bytes', async () => {
  const home = await open();
  const { page } = home;
  await fileSizes(home, { 'front.png': 16_000_000, 'back.png': 15_000_000 });
  await choose(home, []);
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 2400;
    canvas.height = 4000;
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!)));
    const transfer = new DataTransfer();
    for (const name of ['front.png', 'back.png']) transfer.items.add(new File([blob], name, { type: 'image/png' }));
    const picker = document.querySelector<HTMLInputElement>('input[multiple]')!;
    picker.files = transfer.files;
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const bodies: File[][] = [];
  home.between = (_, path, _next, body) => {
    if (path !== '/uploads' || !(body instanceof FormData)) return;
    bodies.push(body.getAll('file') as File[]);
    if (bodies.length === 1) return 'lost';
  };
  await add(home);
  await page.locator('.scan [role=alert]').waitFor();
  expect(bodies[0]!.map(file => file.name)).toEqual(['front.jpg', 'back.png']);
  const front = bodies[0]![0]!;
  expect(front.type).toBe('image/jpeg');
  const { loadImage } = await import('@napi-rs/canvas');
  const image = await loadImage(Buffer.from(await front.arrayBuffer()));
  expect(image.height).toBeGreaterThanOrEqual(3000);
  expect(image.height).toBeLessThanOrEqual(4000);
  expect(image.width / image.height).toBeCloseTo(.6);
  await add(home);
  await page.locator('.paper h1').filter({ hasText: 'front' }).waitFor();
  expect(bodies).toHaveLength(2);
  expect(await bodies[1]![0]!.arrayBuffer()).toEqual(await front.arrayBuffer());
  expect((await home.catalog()).papers.filter(p => p.title === 'front')).toMatchObject([{ pages: 2 }]);
});

test.each([6, 3])('resizing a JPEG with EXIF orientation %i keeps the page upright', async orientation => {
  const home = await open();
  const { createCanvas } = await import('@napi-rs/canvas');
  const source = createCanvas(4000, 2400);
  const context = source.getContext('2d');
  context.fillStyle = 'white';
  context.fillRect(0, 0, 4000, 2400);
  context.fillStyle = 'black';
  context.fillRect(orientation === 6 ? 0 : 3600, 2000, 400, 400);
  const jpeg = source.toBuffer('image/jpeg');
  const exif = Buffer.from(`ffe1002245786966000049492a0008000000010012010300010000000${orientation}00000000000000`, 'hex');
  const buffer = Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
  await fileSizes(home, { 'letter.jpeg': 60_000_000 });
  await choose(home, [{ name: 'letter.jpeg', mimeType: 'image/jpeg', buffer }]);
  const result = await home.page.evaluate(async () => {
    const file = await new Promise<File>(resolve => {
      const send = window.fetch;
      window.fetch = (url, init) => {
        if (!(init?.body instanceof FormData)) return send(url, init);
        resolve(init.body.get('file') as File);
        return Promise.reject(new Error('Intercepted upload'));
      };
      document.querySelector<HTMLButtonElement>('.scan .main')!.click();
    });
    const image = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const topLeft = context.getImageData(50, 50, 1, 1).data[0];
    return { width: image.width, height: image.height, topLeft };
  });
  expect([result.width, result.height]).toEqual(orientation === 6 ? [1800, 3000] : [3000, 1800]);
  expect(result.topLeft).toBeLessThan(10);
});

test('an unreadable original in the library offers download and delete but no page or editing', async () => {
  const card = { id: 'broken', title: 'broken.pdf', pages: 0, ready: 0, kind: 'Unreadable', date: null, unsure: [] };
  const home = await open({ between: async (_, path, next) => {
    if (path === '/papers/broken') return Response.json({ ...card, revision: '1', fields: {} });
    if (path !== '/catalog') return;
    const catalog = await (await next()).json();
    return Response.json({ ...catalog, papers: [card, ...catalog.papers] });
  } });
  await home.visit('Library');
  await home.open('broken');
  const { page, button } = home;
  expect(await page.getByRole('link', { name: 'Download original' }).getAttribute('href')).toBe('/api/v1/papers/broken/original');
  expect(await page.locator('.paper h1 button, .paper .dating').count()).toBe(0);
  expect(home.log.some(line => line.includes('/broken/pages/'))).toBe(false);
  await button('Paper actions').click();
  expect(await page.locator('.arrange .row').allInnerTexts()).toEqual(['Delete']);
});

sending('a 95 MB batch warns before sending and keeps photos for correction', async () => {
  const home = await open();
  const { page, button } = home;
  await page.evaluate(() => {
    const size = Object.getOwnPropertyDescriptor(Blob.prototype, 'size')!.get!;
    Object.defineProperty(File.prototype, 'size', {
      configurable: true,
      get(this: File) { return this.name === 'oversize.pdf' ? 95_000_000 : size.call(this) as number; },
    });
  });
  await choose(home, [photos[0]!, { ...manual, name: 'oversize.pdf' }]);
  await page.locator('.scan').getByRole('alert').getByText('95 MB').waitFor();
  expect(await page.locator('.scan .main').isDisabled()).toBe(true);
  expect(await page.locator('.scan li').count()).toBe(2);
  await button('Remove oversize.pdf').click();
  expect(await page.locator('.scan .main').isEnabled()).toBe(true);
  expect(await page.locator('.scan li').count()).toBe(1);
});

sending('removing a refused file clears its warning before taking another photo', async () => {
  const home = await open();
  const { page, button } = home;
  await choose(home, [manual]);
  home.between = method => method === 'POST' ? failure(415, 'Expected a PDF, PNG or JPEG') : undefined;
  await add(home);
  await page.locator('.scan [role=alert]').waitFor();
  expect(await page.locator('.corner [role=alert]').count()).toBe(0);
  await button('Remove brio-2-manual.pdf').click();
  await page.locator('input[capture]').setInputFiles(photos[0]!);
  expect(await page.locator('.scan [role=alert]').count()).toBe(0);
});

sending('photos stay when the upload breaks off, and go through the second time', async () => {
  const home = await open();
  const { page } = home;
  await choose(home, photos);
  home.between = method => method === 'POST' ? 'lost' : undefined;
  await add(home);
  await page.locator('.scan').getByRole('alert').getByText('No connection').waitFor();
  expect(await page.locator('.scan li').count()).toBe(3);
  home.between = undefined;
  await add(home);
  await page.locator('.paper h1').filter({ hasText: 'page-1' }).waitFor();
  expect((await home.catalog()).papers.filter(p => p.title === 'page-1')).toMatchObject([{ pages: 3 }]);
});

test('cancelling the camera or a slip beside the dialog does not throw photos away', async () => {
  const home = await open();
  const { page, button } = home;
  await choose(home, photos);
  await page.locator('input[capture]').evaluate(node => node.dispatchEvent(new Event('cancel', { bubbles: true })));
  await page.waitForTimeout(400);
  expect(await page.locator('.scan li').count()).toBe(3);
  await page.mouse.click(190, 4);
  await button('Discard 3 files').waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await button('Keep').click();
  expect(await page.locator('.scan li').count()).toBe(3);
  await page.keyboard.press('Escape');
  await button('Discard 3 files').click();
  await page.locator('dialog').waitFor({ state: 'detached' });
});

test('removing a page does not take back that the next one starts a letter', async () => {
  const home = await open();
  const { page, button } = home;
  await choose(home, photos);
  await button('Next letter').click();
  await button('Remove page-2.png').click();
  await page.locator('input[multiple]').setInputFiles([{ ...photos[0]!, name: 'second-letter.png' }]);
  expect(await page.locator('.scan .rows .letter-break').allInnerTexts()).toEqual(['Start a letter here', 'New letter']);
});

test('a tap beside an empty dialog closes it', async () => {
  const { page, button } = await open();
  await button('Scan').click();
  await page.waitForTimeout(400);
  await page.mouse.click(190, 4);
  await page.locator('dialog').waitFor({ state: 'detached' });
});

sending('an upload is followed through lost answers', async () => {
  const home = await open();
  let asked = 0;
  home.between = (_, path) => !path.startsWith('/uploads/') ? undefined : [undefined, 'lost' as const, failure(502)][asked++];
  await choose(home, [manual]);
  await add(home);
  await home.page.locator('.paper h1').filter({ hasText: 'Espresso machine' }).waitFor({ timeout: 20_000 });
  expect(await home.page.getByRole('alert').count()).toBe(0);
});

sending('an upload that gets ready does not interrupt a correction, and more can be scanned meanwhile', async () => {
  const home = await open();
  const { page, button } = home;
  await choose(home, [manual]);
  await add(home);
  await page.locator('.corner progress').first().waitFor();
  await home.visit('Unsure');
  await question(page).waitFor();
  expect(await button('Scan').isEnabled()).toBe(true);
  await button('Other').click();
  await page.locator('.writing input').last().fill('Typed by a person');
  await page.locator('.corner').getByText('Espresso machine').locator('..').getByRole('button', { name: 'Open' }).waitFor({ timeout: 15_000 });
  expect(await page.locator('.writing input').last().inputValue()).toBe('Typed by a person');
  await button('Open').click();
  await page.locator('.paper h1').filter({ hasText: 'Espresso machine' }).waitFor();
  expect(await question(page).count()).toBe(0);
});

sending('a failed upload keeps the letter break as well as the photos', async () => {
  const home = await open();
  const { page } = home;
  await choose(home, photos);
  await page.locator('.scan li .letter-break').last().click();
  home.between = method => method === 'POST' ? 'lost' : undefined;
  await add(home);
  await page.locator('.scan').getByRole('alert').waitFor();
  expect(await page.locator('.scan li .letter-break').last().getAttribute('aria-pressed')).toBe('true');
  home.between = undefined;
  await add(home);
  await page.locator('.paper .parts').waitFor();
  expect((await home.catalog()).papers.filter(p => p.title.startsWith('page-')).map(p => p.pages)).toEqual([2, 1]);
});
