import type { Page } from 'playwright-core';
import { expect, test } from 'vitest';
import { browserTests, failure, type Home } from './browser.js';

const open = browserTests();
const sending = test.skipIf(process.env['BROWSER'] === 'webkit');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mOoBwAAgQCAfhwpxwAAAABJRU5ErkJggg==', 'base64');
const photo = (name: string) => ({ name, mimeType: 'image/png', buffer: png });
const manual = { name: 'brio-2-manual.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') };

test.each(['Scan', 'Upload'])('Keep takes the place of the primary action when closing %s', async mode => {
  const home = await open();
  const { page, button } = home;
  if (mode === 'Scan') {
    await scan(home);
    await shoot(home);
  } else {
    await button('Add').click();
    await page.locator('dialog input[multiple]').setInputFiles(photo('one.png'));
  }
  const primary = page.locator('.scan .done, .upload .main');
  const box = (await primary.boundingBox())!;
  await button('Close').click();
  await button('Keep').waitFor();
  const at = await page.evaluate(({ x, y, width, height }) =>
    document.elementFromPoint(x + width / 2, y + height / 2)?.closest('button')?.textContent, box);
  expect(at).toBe('Keep');
  await button('Keep').click();
  await primary.waitFor();
});

/** Every photo has another width, so that they can be told apart. */
async function camera(page: Page, works = true) {
  await page.evaluate(works => {
    const canvas = document.createElement('canvas');
    canvas.width = 300;
    canvas.height = 400;
    Object.assign(window, { streams: [], shots: 0, works });
    const state = window as unknown as { streams: MediaStream[]; shots: number; works: boolean };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      enumerateDevices: async () => [{ kind: 'videoinput' }],
      async getUserMedia() {
        if (!state.works) throw new DOMException('', 'NotAllowedError');
        const stream = canvas.captureStream();
        state.streams.push(stream);
        const timer = setInterval(() => {
          canvas.getContext('2d')!.fillRect(0, 0, 300, 400);
          if (!stream.active) clearInterval(timer);
        }, 30);
        return stream;
      },
    } });
    Object.assign(window, { ImageCapture: class {
      async takePhoto() {
        const still = document.createElement('canvas');
        still.width = 100 + ++state.shots;
        still.height = 200;
        return new Promise(resolve => still.toBlob(resolve, 'image/jpeg'));
      }
    } });
  }, works);
}
async function scan(home: Home, works = true) {
  await camera(home.page, works);
  await home.button('Add').click();
  await home.button('Scan').click();
}
async function shoot({ page, button }: Home, times = 1) {
  for (let i = 0; i < times; i++) {
    const count = await page.locator('.taken img').count();
    await button('Take photo').click();
    await page.locator('.taken img').nth(count).waitFor();
  }
}
/** The width of each photo in an upload, by reading its header. */
async function widths(body: FormData) {
  return Promise.all((body.getAll('file') as File[]).map(async file => {
    const bytes = Buffer.from(await file.arrayBuffer());
    const at = bytes.indexOf(Buffer.from([0xff, 0xc0]));
    return bytes.readUInt16BE(at + 7) - 100;
  }));
}
const proof = (page: Page) => page.locator('.proof img').evaluate(async (img: HTMLImageElement) => {
  await img.decode();
  return img.naturalWidth - 100;
});
const uploads = (home: Home, answer?: () => 'lost' | Response | undefined) => {
  const sent: FormData[] = [];
  home.between = (_, path, _next, body) => {
    if (path !== '/uploads' || !(body instanceof FormData)) return;
    sent.push(body);
    return answer?.();
  };
  return sent;
};
/** A drop, or files that are pasted. */
const give = (page: Page, type: 'drop' | 'paste', files: { name: string; mimeType: string; buffer: Buffer }[]) =>
  page.evaluate(({ type, files }) => {
    const data = new DataTransfer();
    for (const { name, mimeType, text } of files) {
      data.items.add(new File([Uint8Array.from(atob(text), c => c.charCodeAt(0))], name, { type: mimeType }));
    }
    document.body.dispatchEvent(type === 'drop' ? new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }) :
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, { type, files: files.map(({ buffer, ...file }) => ({ ...file, text: buffer.toString('base64') })) });
const names = (page: Page) => page.locator('.upload .row-title').allInnerTexts();

test('on a computer Add opens the picker at once, and a dialog comes only with files', async () => {
  const { page, button } = await open({ width: 1280, height: 800 });
  const chooser = page.waitForEvent('filechooser');
  await button('Add').click();
  const picker = await chooser;
  expect(picker.isMultiple()).toBe(true);
  expect(await page.locator('dialog').count()).toBe(0);
  await picker.setFiles([manual, photo('letter.png')]);
  await page.locator('.upload li').nth(1).waitFor();
  expect(await names(page)).toEqual([manual.name, 'letter.png']);
  expect(await page.locator('.upload li small').allInnerTexts()).toEqual(['1 KB', '1 KB']);
});

test('a phone gets the choice, and a wide touch screen only with a camera', async () => {
  const phone = await open();
  await phone.button('Add').click();
  expect(await phone.page.locator('.ways > button').allInnerTexts()).toEqual(['Scan', 'Upload']);
  const chooser = phone.page.waitForEvent('filechooser');
  await phone.button('Upload').click();
  await (await chooser).setFiles(manual);
  await phone.page.locator('.upload').waitFor();
  expect(await phone.page.locator('.ways').count()).toBe(0);

  const tablet = await open();
  await camera(tablet.page);
  await tablet.page.setViewportSize({ width: 1194, height: 834 });
  await tablet.page.waitForTimeout(100);
  await tablet.button('Add').click();
  await tablet.button('Scan').click();
  await expect.poll(() => tablet.button('Take photo').isEnabled()).toBe(true);
  expect(await tablet.page.locator('.scan input[multiple]').count()).toBe(0);
});

test('files can be dropped anywhere or pasted, also onto what is there already', async () => {
  const { page, button } = await open({ width: 1280, height: 800 });
  await give(page, 'drop', [photo('one.png')]);
  await page.locator('.upload').waitFor();
  await give(page, 'paste', [photo('two.png')]);
  await expect.poll(() => names(page)).toEqual(['one.png', 'two.png']);
  await button('Remove one.png').click();
  await button('Remove two.png').click();
  await page.locator('dialog').waitFor({ state: 'detached' });
});

sending('files that come during an upload wait for it, and a lost one joins them', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page } = home;
  let cut!: () => void;
  const lost = new Promise<'lost'>(resolve => { cut = () => resolve('lost'); });
  const sent: FormData[] = [];
  home.between = (_, path, _next, body) => {
    if (path !== '/uploads') return;
    sent.push(body as FormData);
    if (sent.length === 1) return lost;
  };
  await give(page, 'drop', [photo('first.png')]);
  await page.locator('.upload .main').click();
  await expect.poll(() => sent.length).toBe(1);
  expect(await home.button('Sign out').isDisabled()).toBe(true);
  await give(page, 'drop', [photo('second.png')]);
  await page.locator('.upload .main').getByText('Uploading…').waitFor();
  expect(await page.locator('.upload .main').isDisabled()).toBe(true);
  cut();
  await page.locator('.upload [role=alert]').getByText('No connection').waitFor();
  expect(await names(page)).toEqual(['first.png', 'second.png']);
  await home.button('Try again').click();
  await page.locator('.paper h1').waitFor();
  expect(sent[1]!.get('starts')).toBe('[2]');
});

test('what the server cannot read is named at once, and the rest stays', async () => {
  const { page, button } = await open({ width: 1280, height: 800 });
  const word = { name: 'notes.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('PK\x03\x04') };
  await give(page, 'drop', [word]);
  await page.locator('.corner [role=alert]').getByText('notes.docx: not a PDF or photo').waitFor();
  expect(await page.locator('dialog').count()).toBe(0);
  const heic = { name: 'IMG_1.HEIC', mimeType: 'image/heic', buffer: Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'latin1') };
  await give(page, 'drop', [word, { ...word, name: 'page.html', mimeType: 'text/html' }, heic, { ...photo('fine.png'), mimeType: '' }]);
  await page.locator('.upload [role=alert]').getByText('2 files: not a PDF or photo. IMG_1.HEIC: HEIC doesn’t work here').waitFor();
  expect(await names(page)).toEqual(['fine.png']);
  await button('Remove fine.png').click();
  await page.locator('dialog').waitFor({ state: 'detached' });
});

test('where the browser can open HEIC, it becomes a JPEG', async () => {
  const { page } = await open({ width: 1280, height: 800 });
  await page.evaluate(uri => {
    const make = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (file: Blob) => file.type === 'image/heic' ? uri : make(file);
  }, `data:image/png;base64,${png.toString('base64')}`);
  await give(page, 'drop', [{ name: 'IMG_1.HEIC', mimeType: 'image/heic', buffer: Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'latin1') }]);
  await page.locator('.upload li img').waitFor();
  expect(await names(page)).toEqual(['IMG_1.jpg']);
});

sending('scanning goes from the camera through several letters to the papers, in the order of the strip', async () => {
  const home = await open();
  const { page, button } = home;
  const sent = uploads(home);
  await scan(home);
  expect(await button('Done').isDisabled()).toBe(true);
  await shoot(home, 3);
  await button('New letter').click();
  await shoot(home, 2);
  expect(await page.locator('.done b').innerText()).toBe('5');
  await button('Page 2').click();
  await expect.poll(() => proof(page)).toBe(2);
  await button('Move later').click();
  await page.getByRole('heading', { name: 'Page 3' }).waitFor();
  await button('Page 1').click();
  await button('Remove').click();
  await page.getByRole('heading', { name: 'Page 1' }).waitFor();
  await expect.poll(() => proof(page)).toBe(3);
  await button('Retake').click();
  await button('Take photo').click();
  await page.getByRole('heading', { name: 'Page 1' }).waitFor();
  await expect.poll(() => proof(page)).toBe(6);
  await button('Next page').click();
  await shoot(home);
  await page.locator('.done').click();
  await page.locator('.paper .parts').waitFor();
  expect(sent).toHaveLength(1);
  expect(await widths(sent[0]!)).toEqual([6, 2, 4, 5, 7]);
  expect(sent[0]!.get('starts')).toBe('[3]');
  expect((await home.catalog()).papers.filter(p => p.title.startsWith('Photo-')).map(p => p.pages).sort()).toEqual([2, 3]);
});

sending('a letter and a long page go from one stack, each in its own upload', async () => {
  const home = await open();
  const { page, button } = home;
  const sent = uploads(home);
  await scan(home);
  await shoot(home);
  await button('New letter').click();
  await button('Long page').click();
  await shoot(home, 2);
  await page.locator('.overlap img').waitFor();
  await page.locator('.done').click();
  await page.locator('.paper h1').waitFor();
  expect(await Promise.all(sent.map(async body => [body.get('long_page'), await widths(body)]))).toEqual([[null, [1]], ['true', [2, 3]]]);
});

test('a page that is removed does not take back that the next one begins a letter', async () => {
  const home = await open();
  const { page, button } = home;
  await scan(home);
  await shoot(home, 2);
  await button('New letter').click();
  await button('Page 2').click();
  await button('Remove').click();
  await button('Next page').click();
  await shoot(home);
  expect(await page.locator('.taken .first').count()).toBe(1);
});

sending('when the camera is refused, the shutter opens the one of the phone', async () => {
  const home = await open();
  const { page, button } = home;
  const sent = uploads(home);
  await scan(home, false);
  await page.getByText('Camera blocked').waitFor();
  for (const name of ['one.png', 'two.png']) {
    const chooser = page.waitForEvent('filechooser');
    await button('Take photo').click();
    const picker = await chooser;
    expect(await picker.element().getAttribute('capture')).toBe('environment');
    await picker.setFiles(photo(name));
    await expect.poll(() => page.locator('.taken img').count()).toBe(name === 'one.png' ? 1 : 2);
    await page.getByText('Camera blocked').waitFor();
  }
  await page.locator('.done').click();
  await page.locator('.paper h1').waitFor();
  expect((sent[0]!.getAll('file') as File[]).map(file => file.name)).toEqual(['one.png', 'two.png']);
});

test('the camera comes back after the app was in the background, and leaves when Scan closes', async () => {
  const home = await open();
  const { page, button } = home;
  await scan(home);
  await shoot(home);
  const streams = () => page.evaluate(() => (window as unknown as { streams: MediaStream[] }).streams.map(stream => stream.active));
  const turn = (state: string) => page.evaluate(state => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  await turn('hidden');
  expect(await streams()).toEqual([false]);
  await turn('visible');
  await expect.poll(streams).toEqual([false, true]);
  await shoot(home);
  await button('Close').click();
  await button('Keep').click();
  await expect.poll(async () => (await streams()).at(-1)).toBe(true);
  await button('Close').click();
  await button('Discard 2 pages').click();
  await page.locator('dialog').waitFor({ state: 'detached' });
  expect((await streams()).some(Boolean)).toBe(false);
});

/** What is on the device, once everything before it is written. */
const kept = (page: Page) => page.evaluate(() => new Promise<number[]>((resolve, reject) => {
  const request = indexedDB.open('papers-unsent');
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const transaction = request.result.transaction(['drafts', 'files']);
    const counts = ['drafts', 'files'].map(name => transaction.objectStore(name).count());
    transaction.oncomplete = () => {
      request.result.close();
      resolve(counts.map(count => count.result));
    };
  };
}));

sending('an app that was ended brings back what was not sent, with its letters, and nothing after that', async () => {
  const home = await open();
  const { page, button } = home;
  await scan(home);
  await shoot(home, 2);
  await button('New letter').click();
  await shoot(home);
  await expect.poll(() => kept(page)).toEqual([1, 3]);
  await page.reload();
  await page.getByRole('heading', { name: 'Page 3' }).waitFor();
  await expect.poll(() => proof(page)).toBe(3);
  await button('Page 2').click();
  await button('Remove').click();
  await expect.poll(() => kept(page)).toEqual([1, 2]);
  const sent = uploads(home);
  await page.locator('.done').click();
  await page.locator('.paper .parts').waitFor();
  expect(await widths(sent[0]!)).toEqual([1, 3]);
  expect(sent[0]!.get('starts')).toBe('[2]');
  await expect.poll(() => kept(page)).toEqual([0, 0]);
  await page.reload();
  await page.locator('.paper h1').waitFor();
  await page.waitForTimeout(300);
  expect(await page.locator('dialog').count()).toBe(0);
});

sending('of an upload that ends with the app only the rest comes back, not in a second tab and not for somebody else', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page } = home;
  const sent = uploads(home, () => sent.length === 2 ? new Response(null, { status: 599 }) : undefined);
  const large = { ...manual, name: 'large.pdf', buffer: Buffer.concat([manual.buffer, Buffer.alloc(30_500_000)]) };
  await page.locator('input[multiple]').setInputFiles([large, photo('left.png')], { timeout: 30_000 });
  await page.locator('.upload .main').click({ timeout: 30_000 });
  await page.locator('.upload [role=alert]').waitFor({ timeout: 30_000 });
  await expect.poll(() => kept(page)).toEqual([1, 1]);

  const profile = (name: string) => async (_: string, path: string, next: () => Promise<Response>) =>
    path === '/catalog' ? Response.json({ ...await (await next()).json(), profile: name }) : undefined;
  home.between = profile('somebody');
  await page.reload();
  await page.locator('.today').waitFor();
  await page.waitForTimeout(300);
  expect(await page.locator('dialog').count()).toBe(0);
  home.between = undefined;
  await page.reload();
  await expect.poll(() => names(page)).toEqual(['left.png']);
  await page.locator('.upload').getByRole('button', { name: 'Close' }).click();
  await home.button('Discard 1 file').click();
  await expect.poll(() => kept(page)).toEqual([0, 0]);
}, 60_000);

sending('an ended session keeps unsent files for the same person, and Sign out deletes them', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page } = home;
  await page.context().route('**/auth/signed-out**', route => route.fulfill({ contentType: 'text/html', body: 'Signed out' }));
  await page.context().route('**/auth/sign-out', route => route.fulfill({ status: 204 }));
  const start = page.url();
  await give(page, 'drop', [photo('kept.png')]);
  await page.locator('.upload').waitFor();
  await expect.poll(() => kept(page)).toEqual([1, 1]);
  home.between = (method, path) => method === 'POST' && path === '/uploads' ? failure(401) : undefined;
  await page.locator('.upload .main').click();
  await page.waitForURL('**/auth/signed-out**');
  home.between = undefined;
  await page.goto(start);
  await expect.poll(() => names(page)).toEqual(['kept.png']);
  await home.button('Sign out').evaluate((node: HTMLElement) => node.click());
  await page.waitForURL('**/auth/signed-out**');
  await page.goto(start);
  await page.locator('.today').waitFor();
  await expect.poll(() => kept(page)).toEqual([0, 0]);
  expect(await page.locator('dialog').count()).toBe(0);
});

/** Each photo waits for `develop()`. */
const slowCamera = (page: Page) => page.evaluate(() => {
  const { ImageCapture } = window as unknown as { ImageCapture: { prototype: { takePhoto: () => Promise<Blob> } } };
  const take = ImageCapture.prototype.takePhoto;
  ImageCapture.prototype.takePhoto = async function () {
    await new Promise(resolve => Object.assign(window, { develop: resolve }));
    return take.call(this);
  };
});

test('Done waits for the photo that is being taken, and looking at a page meanwhile does not lose it', async () => {
  const home = await open();
  const { page, button } = home;
  await scan(home);
  await shoot(home);
  await slowCamera(page);
  await button('Take photo').click();
  expect(await page.locator('.done').isDisabled()).toBe(true);
  await button('Page 1').click();
  await page.evaluate('develop()');
  await expect.poll(() => page.locator('.taken img').count()).toBe(2);
  expect(await page.locator('.done').isEnabled()).toBe(true);
});

test('a photo of the phone is known by its content, and a wrong one is named only as far as redaction allows', async () => {
  const rules = [{ kind: 'name', text: 'Morgan Example', label: '', enabled: true }];
  const home = await open({ between: (_, path) => path === '/redaction' ? Response.json({ profile: 'local', revision: 1, rules }) : undefined });
  const { page, button } = home;
  await home.redact();
  await scan(home, false);
  const native = page.locator('input[capture]');
  await button('Long page').click();
  await native.setInputFiles({ ...photo('one.png'), mimeType: 'application/octet-stream' });
  await page.locator('.taken img').waitFor();
  await native.setInputFiles({ ...photo('two.png'), mimeType: '' });
  await expect.poll(() => page.locator('.done').isEnabled()).toBe(true);
  await native.setInputFiles({ name: 'Morgan Example.doc', mimeType: 'image/jpeg', buffer: Buffer.from('no photo') });
  const alert = page.locator('.scan [role=alert]');
  await alert.waitFor();
  expect(await alert.innerText()).toContain('not a PDF or photo');
  expect(await alert.innerText()).not.toContain('Morgan');
});

/** Holds back the first bytes of a file until `read(name)`. */
const slowly = (page: Page) => page.evaluate(() => {
  const slice = File.prototype.slice;
  const waiting = new Map<string, () => void>();
  Object.assign(window, { read: (name: string) => waiting.get(name)?.() });
  File.prototype.slice = function (this: File, ...range) {
    const part = slice.apply(this, range);
    if (!this.name.startsWith('slow')) return part;
    const bytes = part.arrayBuffer.bind(part);
    part.arrayBuffer = async () => {
      await new Promise<void>(resolve => waiting.set(this.name, resolve));
      return bytes();
    };
    return part;
  };
});

test('files keep the order in which they came, and the first is safe while the next is still read', async () => {
  const { page } = await open({ width: 1280, height: 800 });
  await slowly(page);
  await give(page, 'drop', [photo('first.png'), photo('slow-1.png')]);
  await give(page, 'drop', [photo('last.png')]);
  await expect.poll(() => names(page)).toEqual(['first.png']);
  await expect.poll(() => kept(page)).toEqual([1, 1]);
  await page.waitForTimeout(200);
  expect(await names(page)).toEqual(['first.png']);
  await page.evaluate('read("slow-1.png")');
  await expect.poll(() => names(page)).toEqual(['first.png', 'slow-1.png', 'last.png']);
  expect(await page.locator('.letter-break[aria-pressed=true]').count()).toBe(0);
});

sending('a file that is read while an upload fails does not get into its letter', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page } = home;
  let cut!: () => void;
  const lost = new Promise<'lost'>(resolve => { cut = () => resolve('lost'); });
  await slowly(page);
  await give(page, 'drop', [photo('a.png'), photo('b.png')]);
  await page.locator('.upload li').nth(1).waitFor();
  home.between = (_, path) => path === '/uploads' ? lost : undefined;
  await page.locator('.upload .main').click();
  await page.locator('.uploading').waitFor();
  await give(page, 'drop', [photo('slow-c.png')]);
  cut();
  await page.locator('.upload').waitFor();
  await page.evaluate('read("slow-c.png")');
  await expect.poll(() => names(page)).toEqual(['a.png', 'b.png', 'slow-c.png']);
  expect(await page.locator('.upload .letter-break').allInnerTexts()).toEqual(['Split here', 'New letter']);
});

sending('when another person signs in, an upload stops, and only its owner gets the rest back', async () => {
  let profile = 'one';
  const sent: string[] = [];
  let release!: () => void;
  const first = new Promise<void>(resolve => { release = resolve; });
  const home = await open({ width: 1280, height: 800, between: async (_, path, next, body) => {
    if (path === '/catalog') return Response.json({ ...await (await next()).json(), profile });
    if (path !== '/uploads') return;
    sent.push(...((body as FormData).getAll('file') as File[]).map(file => file.name));
    if (sent.length === 1) await first;
  } });
  const { page } = home;
  await page.locator('input[multiple]').setInputFiles([{ ...manual, name: 'large.pdf', buffer: Buffer.concat([manual.buffer, Buffer.alloc(30_500_000)]) }, photo('rest.png')]);
  await page.locator('.upload li').nth(1).waitFor();
  await page.locator('.upload .main').click();
  await expect.poll(() => sent.length, { timeout: 20_000 }).toBe(1);
  profile = 'two';
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  await page.waitForTimeout(500);
  release();
  await expect.poll(() => kept(page)).toEqual([1, 1]);
  await page.waitForTimeout(300);
  expect(sent).toEqual(['large.pdf']);
  expect(await page.locator('dialog').count()).toBe(0);

  await page.context().route('**/auth/sign-out', route => route.fulfill({ status: 204 }));
  await page.context().route('**/auth/signed-out**', route => route.fulfill({ contentType: 'text/html', body: 'Signed out' }));
  const start = page.url();
  await home.button('Sign out').click();
  await page.waitForURL('**/auth/signed-out**');
  profile = 'one';
  await page.goto(start);
  await expect.poll(() => names(page)).toEqual(['rest.png']);
}, 60_000);

sending('what was sent as one person is not followed for the next', async () => {
  let profile = 'one';
  let release!: () => void;
  const answered = new Promise<void>(resolve => { release = resolve; });
  const { page, log } = await open({ width: 1280, height: 800, between: async (_, path, next) => {
    if (path === '/catalog') return Response.json({ ...await (await next()).json(), profile });
    if (path !== '/uploads') return;
    const response = await next();
    await answered;
    return response;
  } });
  await page.locator('input[multiple]').setInputFiles([manual]);
  await page.locator('.upload .main').click();
  await expect.poll(() => log.includes('POST /uploads')).toBe(true);
  profile = 'two';
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  await page.locator('.uploading').waitFor({ state: 'detached' });
  release();
  await page.waitForTimeout(1500);
  expect(log.filter(line => line.startsWith('GET /uploads/'))).toEqual([]);
});

test('without room on the device the dialog says so', async () => {
  const { page } = await open({ width: 1280, height: 800 });
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => { throw new DOMException('', 'QuotaExceededError'); };
  });
  await give(page, 'drop', [photo('one.png')]);
  await page.locator('.upload').getByText('Not saved on this device').waitFor();
});

test('closing during the first photo asks, and a discarded photo gets into nothing else', async () => {
  const home = await open();
  const { page, button } = home;
  await scan(home);
  await slowCamera(page);
  await button('Take photo').click();
  await button('Close').click();
  await button('Keep').click();
  await button('Close').click();
  await button('Discard 1 page').click();
  await give(page, 'drop', [photo('other.png')]);
  await page.locator('.upload').waitFor();
  await page.evaluate('develop()');
  await page.waitForTimeout(300);
  expect(await names(page)).toEqual(['other.png']);
});

sending('a retake meets its page also when files of a failed upload come in front', async () => {
  const home = await open();
  const { page, button } = home;
  let cut!: () => void;
  const lost = new Promise<'lost'>(resolve => { cut = () => resolve('lost'); });
  await scan(home);
  await shoot(home, 2);
  home.between = (_, path) => path === '/uploads' ? lost : undefined;
  await page.locator('.done').click();
  await page.locator('.uploading').waitFor();
  await button('Add').click();
  await button('Scan').click();
  await shoot(home);
  await button('Page 1').click();
  await button('Retake').click();
  await expect.poll(() => button('Take photo').isEnabled()).toBe(true);
  cut();
  await page.getByRole('heading', { name: 'Retake 3' }).waitFor();
  await button('Take photo').click();
  await page.getByRole('heading', { name: 'Page 3' }).waitFor();
  await expect.poll(() => proof(page)).toBe(4);
  expect(await page.locator('.taken img').count()).toBe(3);
  expect(await page.locator('.taken .first').count()).toBe(1);
  await expect.poll(() => kept(page)).toEqual([1, 3]);
});

sending('a PDF that failed to upload comes back into an open scan, without its photo being lost', async () => {
  const home = await open();
  const { page, button } = home;
  let cut!: () => void;
  const lost = new Promise<'lost'>(resolve => { cut = () => resolve('lost'); });
  await button('Add').click();
  await page.locator('dialog input[multiple]').setInputFiles(manual);
  home.between = (_, path) => path === '/uploads' ? lost : undefined;
  await page.locator('.upload .main').click();
  await page.locator('.uploading').waitFor();
  await scan(home);
  await slowCamera(page);
  await button('Take photo').click();
  cut();
  await button('Page 1').waitFor();
  expect(await page.locator('.done').isDisabled()).toBe(true);
  await page.evaluate('develop()');
  await button('Page 2').waitFor();
  await button('Page 1').click();
  await page.locator('.proof').getByText(manual.name).waitFor();
  expect(await button('Retake').isDisabled()).toBe(true);
  const sent = uploads(home);
  await page.locator('.done').click();
  await page.locator('.paper h1').waitFor();
  expect((sent[0]!.getAll('file') as File[]).map(file => file.type)).toEqual(['application/pdf', 'image/jpeg']);
  await expect.poll(() => kept(page)).toEqual([0, 0]);
});

test('what is still on its way to the device does not arrive after signing out in another tab', async () => {
  const { page } = await open({ width: 1280, height: 800 });
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  await page.exposeFunction('draftSettled', finish);
  await page.context().route('**/auth/signed-out**', async route => {
    await pending;
    await route.fulfill({ contentType: 'text/html', body: 'Signed out' });
  });
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      const bytes = await read.call(this);
      const tab = new BroadcastChannel('papers signed out');
      Object.assign(window, { reading: true });
      await new Promise<void>(resolve => { tab.onmessage = () => resolve(); });
      tab.close();
      const request = indexedDB.open('papers-unsent');
      request.onsuccess = () => {
        const tx = request.result.transaction(['drafts', 'files']);
        tx.oncomplete = () => {
          request.result.close();
          (window as unknown as { draftSettled: () => void }).draftSettled();
        };
      };
      return bytes;
    };
  });
  await give(page, 'drop', [photo('private.png')]);
  await page.waitForFunction('window.reading');
  await page.evaluate(() => new BroadcastChannel('papers signed out').postMessage(true));
  await page.waitForURL('**/auth/signed-out**');
  expect(await kept(page)).toEqual([0, 0]);
});

test('a write that breaks off leaves no bytes without a draft', async () => {
  const { page } = await open({ width: 1280, height: 800 });
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'drafts') throw new DOMException('', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await give(page, 'drop', [photo('one.png')]);
  await page.getByText('Not saved on this device').waitFor();
  expect(await kept(page)).toEqual([0, 0]);
});

sending('two drafts become one on the device at once, or stay two', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page } = home;
  let cut!: () => void;
  const lost = new Promise<'lost'>(resolve => { cut = () => resolve('lost'); });
  await give(page, 'drop', [photo('a.png'), photo('b.png')]);
  await page.locator('.upload li').nth(1).waitFor();
  home.between = (_, path) => path === '/uploads' ? lost : undefined;
  await page.locator('.upload .main').click();
  await page.locator('.uploading').waitFor();
  await give(page, 'drop', [photo('c.png')]);
  await expect.poll(() => kept(page)).toEqual([2, 3]);
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    let left = 1;
    File.prototype.arrayBuffer = async function () {
      if (!left--) await new Promise(() => {});
      return read.call(this);
    };
  });
  cut();
  await page.locator('.upload [role=alert]').waitFor();
  await page.waitForTimeout(300);
  expect(await kept(page)).toEqual([2, 3]);
  home.between = undefined;
  await page.reload();
  await expect.poll(() => names(page)).toEqual(['a.png', 'b.png', 'c.png']);
  await expect.poll(() => kept(page)).toEqual([1, 3]);
  const sent = uploads(home);
  await page.locator('.upload .main').click();
  await page.locator('.paper h1').waitFor();
  expect(sent.map(body => [(body.getAll('file') as File[]).map(file => file.name), body.get('starts')])).toEqual([[['a.png', 'b.png', 'c.png'], '[3]']]);
  await expect.poll(() => kept(page)).toEqual([0, 0]);
});
