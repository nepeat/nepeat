import { expect, test } from 'vitest';
import { browserTests } from './browser.js';

const open = browserTests();
const sending = test.skipIf(process.env['BROWSER'] === 'webkit');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mOoBwAAgQCAfhwpxwAAAABJRU5ErkJggg==', 'base64');
const photos = ['bottom', 'top', 'middle'].map(name => ({ name: `${name}.png`, mimeType: 'image/png', buffer: png }));

test('the live guide uses full stills when available, falls back to video pixels and releases the camera', async () => {
  const { page, button } = await open();
  await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 640;
    const stream = canvas.captureStream();
    const getUserMedia = async () => {
      const draw = () => {
        canvas.getContext('2d')!.fillRect(0, 0, 480, 640);
        if (stream.active) requestAnimationFrame(draw);
      };
      draw();
      return stream;
    };
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia } });
    let calls = 0;
    Object.assign(window, { stream, ImageCapture: class {
      getPhotoCapabilities() { return Promise.resolve({ imageWidth: { max: 1800 } }); }
      async takePhoto({ imageWidth }: PhotoSettings) {
        if (calls++) throw new Error('No still mode');
        const photo = document.createElement('canvas');
        photo.width = imageWidth!;
        photo.height = 2400;
        return new Promise(resolve => photo.toBlob(resolve, 'image/jpeg'));
      }
    } });
  });
  await button('Scan').click();
  await button('Long page').click();
  await button('Take photo').click();
  const guide = page.getByAltText('Overlap with previous photo');
  await expect.poll(() => guide.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1800);
  await button('Move up the page').click();
  await page.locator('.overlap.reverse').waitFor();
  await button('Take photo').click();
  await expect.poll(() => guide.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(480);
  await button('Review (2)').click();
  await expect.poll(() => page.evaluate('stream.getVideoTracks()[0].readyState')).toBe('ended');
  await button('Photo 1').click();
  await button('Remove').click();
  expect(await page.locator('.scan .main').isDisabled()).toBe(true);
  await button('Back').click();
  await button('Next page').waitFor();
});

test('review respects the ten-photo limit and file picker retakes do not append', async () => {
  const { page, button } = await open({ width: 1280, height: 800 });
  await button('Add').click();
  await button('Long page').click();
  await page.locator('input[multiple]').setInputFiles(Array.from({ length: 11 }, () => photos[0]!));
  await page.getByRole('alert').getByText('10 photos').waitFor();
  expect(await button('Add 1 page').isDisabled()).toBe(true);
  await button('Remove').click();
  expect(await button('Add 1 page').isEnabled()).toBe(true);
  await button('Photo 1').click();
  await button('Retake').click();
  await page.locator('input[type=file]:not([capture])').setInputFiles(photos[1]!);
  expect(await page.locator('.thumbnails button').count()).toBe(10);
  await button('Separate pages').click();
  expect(await page.locator('.scan .row-main').first().innerText()).toBe('top.png');
  expect(await page.locator('.scan li').count()).toBe(10);
});

test('the native camera and picker remain available when the live camera is blocked', async () => {
  const { page, button } = await open();
  await page.evaluate(() => Object.defineProperty(navigator, 'mediaDevices', { value: undefined }));
  await button('Scan').click();
  await page.locator('input[capture]').setInputFiles(photos[0]!);
  await button('More of this page').click();
  await page.getByRole('alert').getByText('Camera unavailable').waitFor();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Phone camera/ }).click();
  await (await chooser).setFiles(photos[1]!);
  await button('Photo 2').waitFor();
  await page.locator('input[multiple]').setInputFiles(photos[2]!);
  await button('Separate pages').click();
  expect(await page.locator('.scan .row-main').allInnerTexts()).toEqual(photos.map(f => f.name));
});

sending('one long page survives a retry and each original remains accessible in upload order', async () => {
  const requests: FormData[] = [];
  const { page, button } = await open({ between: (_, path, _next, body) => {
    if (path !== '/uploads' || !(body instanceof FormData)) return;
    requests.push(body);
    if (requests.length === 1) return 'lost';
  } });
  await button('Scan').click();
  await page.locator('input[multiple]').setInputFiles(photos);
  await button('One long page').click();
  await button('Add 1 page').click();
  await page.locator('.long-page [role=alert]').waitFor();
  await button('Add 1 page').click();
  await button('Page 1').click();
  expect(requests).toHaveLength(2);
  for (const body of requests) {
    expect(body.get('long_page')).toBe('true');
    expect(body.has('starts')).toBe(false);
    expect(body.getAll('file').map(f => (f as File).name)).toEqual(photos.map(f => f.name));
  }
  expect(await page.locator('.viewer [aria-current=page] img').getAttribute('src')).toMatch(/\/pages\/1\?size=full$/);
  await button('Photos (3)').click();
  for (const [i, photo] of photos.entries()) {
    if (i) await button('Next').click();
    const link = page.getByRole('link', { name: 'Download original photo' });
    expect(await link.getAttribute('href')).toMatch(new RegExp(`/pages/${i + 1}/original$`));
    expect(await link.evaluate(async (a: HTMLAnchorElement) => (await fetch(a.href)).headers.get('Content-Disposition'))).toContain(photo.name);
  }
  await page.locator('.versions').getByText('Scan').click();
  expect(await page.locator('.viewer [aria-current=page] img').getAttribute('src')).toMatch(/\/pages\/1\?size=full$/);
  expect(await page.locator('.viewer .turn').count()).toBe(0);
});

sending('a long page over 30 MB is sent in parts of one upload, with its photos unchanged and in order', async () => {
  const requests: FormData[] = [];
  const { page, button } = await open({ between: (_, path, _next, body) => {
    if (path !== '/uploads' || !(body instanceof FormData)) return;
    requests.push(body);
    if (requests.length === 2) return 'lost';
  } });
  await button('Scan').click();
  const large = photos.map((photo, i) => ({ ...photo, buffer: Buffer.concat([png, Buffer.alloc(10_100_000, i)]) }));
  await page.locator('input[multiple]').setInputFiles(large, { timeout: 30_000 });
  await button('One long page').click();
  await button('Add 1 page').click();
  await page.locator('.long-page [role=alert]').waitFor();
  expect(await page.locator('.thumbnails button').count()).toBe(3);
  await button('Add 1 page').click();
  await expect.poll(() => requests.length, { timeout: 30_000 }).toBe(3);
  const parts = [requests[0]!, requests[2]!];
  expect(parts.map(body => [body.get('more'), body.has('job'), body.getAll('file').map(f => (f as File).name)])).toEqual([
    ['true', false, ['bottom.png', 'top.png']], ['false', true, ['middle.png']],
  ]);
  expect(parts.flatMap(body => body.getAll('file')).map(f => (f as File).size)).toEqual(large.map(f => f.buffer.length));
  expect(parts.some(body => body.has('original'))).toBe(false);
});

sending('a failed join identifies the fallback while keeping all pages', async () => {
  const { page, button } = await open({ between: async (_, path, next, body) => {
    if (path === '/uploads' && body instanceof FormData) body.delete('long_page');
    if (path.startsWith('/uploads/')) return Response.json({ ...await (await next()).json(), joined: false });
  } });
  await button('Scan').click();
  await page.locator('input[multiple]').setInputFiles(photos);
  await button('One long page').click();
  await button('Add 1 page').click();
  await page.getByRole('alert').getByText('saved as separate pages').waitFor();
  await button('Page 3').waitFor();
});

test('arranged pages use the photo index for viewing and downloading, not the scan number', async () => {
  const { open: paper, page, button } = await open({ between: async (_, path, next) => {
    if (path === '/papers/groceries') return Response.json({
      ...await (await next()).json(), joined: true, photos: [1, 3, 2], photoPages: [1, 1, 2],
    });
    if (path === '/papers/groceries/pages/3?size=full&original=true') return new Response(png, { headers: { 'Content-Type': 'image/png' } });
  } });
  await paper('groceries');
  await button('Page 1').click();
  await button('Photos (2)').click();
  await button('Next').click();
  const link = page.getByRole('link', { name: 'Download original photo' });
  expect(await link.getAttribute('href')).toBe('/api/v1/papers/groceries/pages/3/original');
  expect(await page.locator('.viewer [aria-current=page] img').getAttribute('src')).toBe('/api/v1/papers/groceries/pages/3?size=full&original=true');
  await page.locator('.versions').getByText('Scan').click();
  await button('Next').click();
  await button('Original').click();
  expect(await link.getAttribute('href')).toBe('/api/v1/papers/groceries/pages/2/original');
});
