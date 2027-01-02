import type { Page } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import type { Step } from '@aislop/frontend/shots/contact';
import type { Card, Catalog, Paper } from '../src/shared/types.js';
import { payment } from './mock/fixtures.js';
import { draw } from './mock/pages.js';
import { receiptPhotos } from './receipt.js';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const ready = (page: Page) => page.locator('.today').waitFor();

async function open(page: Page, id: string) {
  const entry = page.locator(`[data-id="${id}"]`).filter({ visible: true }).first();
  await entry.evaluate(node => node.scrollIntoView({ block: 'start' }));
  await entry.locator('.over').waitFor();
  await entry.evaluate(node => node.scrollIntoView({ block: 'start' }));
  await entry.locator('.over').click({ position: { x: 72, y: 45 } });
  await page.locator('.paper h1').waitFor();
}

/** Add is Scan before there was Upload. */
async function choose(page: Page, files: Parameters<ReturnType<Page['locator']>['setInputFiles']>[0]) {
  const add = button(page, 'Add');
  if (page.viewportSize()!.width < 1104 && !await add.count()) await button(page, 'Scan').click();
  else {
    await add.click();
    await page.locator('dialog, input[multiple]').first().waitFor({ state: 'attached' });
  }
  await page.locator('input[multiple]').setInputFiles(files);
  await page.locator('dialog .main').waitFor();
}

async function search(page: Page, text: string) {
  const field = page.getByRole('searchbox');
  await field.fill(text);
  await field.press('Enter');
}

async function postcard(page: Page) {
  const front = createCanvas(960, 600);
  const picture = await loadImage(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600">
    <rect width="960" height="600" fill="#1c2452"/><circle cx="708" cy="221" r="159" fill="#ffca87"/>
    <path d="M0 370L160 220 310 403 407 312 570 450 778 280 960 426V600H0Z" fill="#ed7359"/>
    <path d="M0 410Q390 300 960 538V600H0Z" fill="#b94766"/>
    <path d="M0 588Q580 500 960 384V600H0Z" fill="#43346d"/>
    <path d="M60 56l7 26 25 8-25 7-7 26-7-26-25-7 25-8zM460 175l6 18 18 5-18 6-6 18-5-18-18-6 18-5z" fill="white"/>
  </svg>`));
  const ctx = front.getContext('2d');
  ctx.drawImage(picture, 0, 0);
  ctx.fillStyle = '#fff6ed';
  ctx.font = 'bold 58px sans-serif';
  ctx.fillText('MOONBEAM', 114, 112);
  await choose(page, [
    { name: 'chaos-post.png', mimeType: 'image/png', buffer: readFileSync(new URL('./mock/chaos-post.png', import.meta.url)) },
    { name: 'moonbeam.png', mimeType: 'image/png', buffer: front.toBuffer('image/png') },
  ]);
  await page.locator('dialog .main').click();
  await page.locator('.paper .leaves img').nth(1).waitFor();
  await page.locator('.facts').evaluate(node => node.scrollIntoView({ block: 'center' }));
}

/** Before there was a list, the shelves. */
async function asList(page: Page, filtered: boolean) {
  await button(page, 'Library').click();
  const list = button(page, 'List');
  if (!await list.count()) return;
  await list.click();
  await page.locator('.slip').first().waitFor();
  if (!filtered) return;
  if (!await page.locator('.filter-panel').count()) await page.locator('.filters-button').click();
  for (const name of ['Bill', 'Letter', '2026']) await page.getByRole('checkbox', { name: new RegExp(`^${name}, `) }).click();
  const done = page.locator('.filter-sheet > .primary');
  if (await done.count()) await done.click();
  await button(page, 'Remove Letter').waitFor();
}

async function manual(page: Page) {
  await search(page, 'washing machine filter');
  await button(page, 'Page 118').waitFor();
}

/** Before there was one column, `at` shows nothing but the page. */
async function viewer(page: Page, at?: 'between' | 'found' | 'selected') {
  await manual(page);
  await open(page, 'w-manual');
  await page.locator('.turn b').filter({ hasText: '43 /' }).waitFor();
  await button(page, 'Page 43').click();
  await page.locator('.viewer img').first().waitFor();
  if (!await page.locator('.viewer .column').count()) return;
  const leaf = page.locator('.leaf[data-page="43"]');
  await leaf.locator('.page-text').waitFor();
  if (at === 'between') {
    await leaf.evaluate(node => { node.closest('.preview')!.scrollTop += node.clientHeight * .6; });
    await page.locator('.leaf[data-page="44"] .page-text').waitFor();
  }
  if (at === 'found') {
    await button(page, 'Find').click();
    await page.getByRole('searchbox', { name: 'Find in this paper' }).fill('E18');
    await leaf.locator('.hit.now').waitFor();
    await page.locator('.find output').filter({ hasText: '/' }).waitFor();
  }
  if (at === 'selected') await leaf.locator('.page-text').evaluate(node => {
    const lines = node.querySelectorAll(':scope > div');
    getSelection()!.setBaseAndExtent(lines[3]!, 0, lines[7]!, lines[7]!.childNodes.length);
  });
}

/** Nothing where the viewer has no text yet. */
async function text(page: Page) {
  const choice = button(page, 'Text');
  if (!await choice.count()) return;
  await choice.click();
  await page.locator('.read-line').first().waitFor();
}

async function receipt(page: Page) {
  await open(page, 'groceries');
  await button(page, '36 more').waitFor();
}

async function paymentNotice(page: Page) {
  if (await page.locator('[data-id="payment"]').count()) return open(page, payment.id);
  const picture = await loadImage(Buffer.from(draw(payment, 1).svg));
  const canvas = createCanvas(850, 1100);
  canvas.getContext('2d').drawImage(picture, 0, 0);
  await choose(page, [{ name: `${payment.title}.png`, mimeType: 'image/png', buffer: canvas.toBuffer('image/png') }]);
  await page.locator('dialog .main').click();
  await page.locator('.paper h1').waitFor();
}

async function versions(page: Page, scene: 'number' | 'match' | 'conflict' | 'digital' | 'paper') {
  await open(page, 'washer');
  if (scene === 'number') {
    await page.locator('.facts').evaluate(node => node.scrollIntoView({ block: 'center' }));
    return;
  }
  const file = page.locator('.digital-actions input');
  if (!await file.count()) return;
  const name = scene === 'conflict' ? 'revised.pdf' : 'online.pdf';
  await file.setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\n%%EOF') });
  await page.locator('.upload .main').click();
  await page.locator('.compare dl').waitFor();
  if (scene === 'conflict' || scene === 'match') return;
  await page.locator('.compare .main').click();
  await page.locator('.versions').waitFor();
  if (scene === 'paper') await button(page, 'Paper').click();
  await page.locator('.paper .leaves img').first().waitFor();
}

async function description(page: Page, save: boolean) {
  await open(page, 'warranty');
  const add = button(page, 'Add description');
  if (await add.count()) {
    await add.click();
    await page.getByRole('textbox', { name: 'Description' }).waitFor();
    await page.keyboard.insertText(
      '**Pump replaced** on May 8.\nService ticket `W7-312`.\n\n- Keep the [repair slip](https://example.invalid/slip)\n- Check the filter in November');
    if (save) {
      await button(page, 'Save').click();
      await button(page, 'Dismiss').click();
      await button(page, 'Edit description').waitFor();
    }
  }
  const anchor = page.viewportSize()!.width < 1104 && page.viewportSize()!.height > 500 ? 'h1' : '.summary';
  await page.locator(`.paper ${anchor}`).evaluate(node => {
    node.scrollIntoView({ block: 'start' });
    node.closest('.paper')!.scrollTop -= 16;
  });
}

async function unsure(page: Page) {
  await page.locator('nav button').filter({ hasText: 'Unsure' }).click();
  await page.locator('.check .spot-pick').last().waitFor();
}

/** One paper without a date that came in an email, and another whose date is still a question. */
async function emailed(page: Page) {
  await page.addInitScript(() => {
    const json = Response.json;
    Response.json = (body, init) => {
      const cards = (body as Partial<Catalog>)?.papers ?? [body as Card];
      for (const card of cards) {
        if (card?.id === 'soup') Object.assign(card, { kind: 'Receipt', title: 'Cafe receipt with tip', emailed: '2026-12-03' });
        if (card?.id === 'bread') Object.assign(card, { kind: 'Receipt', title: 'Bakery order', emailed: '2026-12-01', unsure: ['date'] });
      }
      return json(body, init);
    };
  });
  await page.reload();
  await ready(page);
}

async function missingAmount(page: Page) {
  await page.addInitScript(() => {
    const json = Response.json;
    Response.json = (body, init) => {
      if (body?.queue) {
        const catalog = body as Catalog;
        catalog.queue[0] = { id: 'vet', key: 'amount' };
        catalog.papers.find(p => p.id === 'vet')!.unsure = ['amount'];
      } else if (body?.id === 'vet' && body.fields) {
        const paper = body as Paper;
        const { value, place } = paper.fields.amount!;
        paper.fields.amount = { state: 'missing', value: null, sure: 0, corrected: false, unsure: true, place: null,
          choices: [{ value: value!, place }] };
        paper.unsure = ['amount'];
        paper.reread = { state: 'done', day: '2026-12-28', used: true, changes: ['Title', 'Sender', 'Search text'] };
        delete paper.amount;
      }
      return json(body, init);
    };
  });
}

/** Somebody paired it with an order in inventory. */
async function paired(page: Page) {
  await page.addInitScript(() => {
    const json = Response.json;
    Response.json = (body, init) => json(body?.state === 'none' ? { state: 'paired', order: 17, url: 'https://inventory.example.com/orders/17?household=1' } : body, init);
  });
}

async function dental(page: Page) {
  await page.locator('.coming').filter({ hasText: 'Dental cleaning' }).click();
  await page.locator('.paper h1').waitFor();
}

async function armReparse(page: Page) {
  const read = page.locator('span > button').filter({ hasText: 'Reparse' });
  if (!await read.count()) return;
  await read.click();
  await page.locator('button[aria-label="Reparse?"]:not([aria-disabled])').waitFor();
}

async function receiptPage(page: Page) {
  await receipt(page);
  await button(page, 'Page 1').click();
  await page.locator('.viewer img').first().waitFor();
}

let shots: ReturnType<typeof receiptPhotos>;

/** A camera that shows one of the invented photos after the other. */
async function camera(page: Page, blocked = false) {
  shots ??= receiptPhotos();
  await page.evaluate('globalThis.__name = f => f');
  await page.evaluate(async ({ urls, blocked }) => {
    const images = await Promise.all(urls.map(async url => {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    }));
    const canvas = document.createElement('canvas');
    canvas.width = images[0]!.width;
    canvas.height = images[0]!.height;
    const film = { at: 0, draw() { canvas.getContext('2d')!.drawImage(images[film.at % images.length]!, 0, 0, canvas.width, canvas.height); } };
    film.draw();
    addEventListener('click', event => {
      if (!(event.target as Element).closest('[aria-label="Take photo"]')) return;
      setTimeout(() => { film.at++; film.draw(); }, 150);
    }, true);
    Reflect.deleteProperty(window, 'ImageCapture');
    Object.defineProperty(navigator, 'mediaDevices', { value: {
      enumerateDevices: async () => [{ kind: 'videoinput' }],
      async getUserMedia() {
        if (blocked) throw new DOMException('', 'NotAllowedError');
        const stream = canvas.captureStream();
        const timer = setInterval(() => {
          film.draw();
          if (!stream.active) clearInterval(timer);
        }, 50);
        return stream;
      },
    } });
  }, { urls: shots.map(({ buffer }) => `data:image/jpeg;base64,${buffer.toString('base64')}`), blocked });
}

async function shoot(page: Page, times: number) {
  for (let i = 0; i < times; i++) {
    const count = await page.locator('.taken img').count();
    await button(page, 'Take photo').click();
    await page.locator('.taken img').nth(count).waitFor();
    await page.waitForTimeout(300);
  }
}

type Scene = 'choice' | 'blocked' | 'camera' | 'pages' | 'letters' | 'guide' | 'page' | 'retake' | 'discard' | 'lost' | 'done';

async function scan(page: Page, scene: Scene) {
  if (page.viewportSize()!.width >= 1104) return;
  await camera(page, scene === 'blocked');
  if (!await button(page, 'Add').count()) {
    await button(page, 'Scan').click();
    if (['choice', 'camera', 'blocked'].includes(scene)) return;
    await page.locator('input[multiple]').setInputFiles(shots.slice(0, scene === 'guide' ? 1 : 3));
    await page.locator('.scan .main').waitFor();
    if (scene === 'letters') await button(page, 'Next letter').click();
    if (scene === 'guide' || scene === 'retake') {
      await page.locator('.answers button').filter({ hasText: /More of this page|One long page/ }).click();
      if (scene === 'retake') await button(page, 'Retake').click();
      await page.locator('.overlap img').waitFor();
    }
    if (scene === 'discard') await button(page, 'Close').click();
    return;
  }
  await button(page, 'Add').click();
  if (scene === 'choice') return page.locator('.ways').waitFor();
  await button(page, 'Scan').click();
  if (scene === 'blocked') return page.locator('.blocked').waitFor();
  await page.waitForFunction(() => document.querySelector('video')?.videoWidth);
  if (scene === 'camera') return;
  if (scene === 'guide' || scene === 'retake') await button(page, 'Long page').click();
  await shoot(page, scene === 'guide' ? 1 : 3);
  if (scene === 'letters') {
    await button(page, 'New letter').click();
    await shoot(page, 1);
    await button(page, 'New letter').click();
  }
  if (scene === 'guide') await page.locator('.overlap img').waitFor();
  if (scene === 'page' || scene === 'retake') {
    await button(page, 'Page 2').click();
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.proof img')?.naturalWidth);
  }
  if (scene === 'retake') {
    await button(page, 'Retake').click();
    await page.locator('.overlap img').waitFor();
  }
  if (scene === 'discard') await button(page, 'Close').click();
  if (scene === 'lost') await page.evaluate(() => {
    const json = Response.json;
    Response.json = (body, init) => {
      if (body?.job) { Response.json = json; throw new Error('Cut'); }
      return json(body, init);
    };
  });
  if (scene === 'lost' || scene === 'done') await page.locator('.scan .done').click();
  if (scene === 'lost') await page.locator('dialog [role=alert]').waitFor();
  if (scene === 'done') await page.locator('.paper h1').waitFor();
}

const letter = () => {
  shots ??= receiptPhotos();
  return [
    { name: 'brio-2-manual.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\n%%EOF') },
    ...shots.map((shot, i) => ({ ...shot, name: `IMG_20${i + 1}.jpg` })),
  ];
};

async function upload(page: Page, scene: 'files' | 'long' | 'refused' | 'discard') {
  await choose(page, letter());
  const isNew = await page.locator('.upload').count();
  if (scene === 'files') await page.locator('dialog .letter-break').last().click();
  if (scene === 'long' && isNew) await button(page, 'Long page').click();
  if (scene === 'refused' && isNew) {
    await page.locator('dialog input[multiple]').setInputFiles({ name: 'notes.docx', mimeType: 'application/msword', buffer: Buffer.from('PK') });
    await page.locator('dialog [role=alert]').waitFor();
  }
  if (scene === 'discard') await button(page, 'Close').click();
}

async function original(page: Page) {
  shots ??= receiptPhotos();
  await choose(page, shots);
  const join = button(page, 'One long page');
  await (await join.count() ? join : button(page, 'Long page')).click();
  await page.locator('dialog .main').click();
  await button(page, 'Page 1').click();
  await button(page, 'Photos (3)').click();
  await page.locator('.viewer img').first().waitFor();
}

async function photoFailure(page: Page, oversized: boolean) {
  await choose(page, letter().slice(1));
  if (!oversized) await button(page, 'Long page').click();
  await page.evaluate(large => {
    const json = Response.json;
    Response.json = (body, init) => {
      if (!body?.job) return json(body, init);
      Response.json = json;
      return large ? json({ error: 'The PDF would exceed 128 MiB. Split the photos into smaller letters.' }, { status: 413 }) :
        json({ ...body, state: 'failed', error: 'Could not assemble the photos. Try again or split the letter.' }, init);
    };
  }, oversized);
  await page.locator('.upload .main').click();
  await page.getByRole('alert').filter({ hasText: /PDF would exceed|Could not assemble/ }).waitFor();
}

async function actions(page: Page) {
  await page.locator('.coming').filter({ hasText: 'Dental cleaning' }).click();
  await button(page, 'Paper actions').click();
  await button(page, 'Split').waitFor();
}

async function deleted(page: Page) {
  await actions(page);
  await button(page, 'Delete').click();
  await button(page, 'Dismiss').click();
  await open(page, 'warranty');
  await button(page, 'Paper actions').click();
  await button(page, 'Delete').click();
  await button(page, 'Dismiss').click();
  await button(page, 'Library').click();
  await button(page, 'Deleted').click();
  await button(page, 'Restore').nth(1).waitFor();
}

async function confirmRemoval(page: Page, label: string) {
  await deleted(page);
  const action = button(page, label).first();
  if (!await action.count()) return;
  await action.click();
  await page.locator('.arrange button[aria-label$="?"]:not([aria-disabled])').waitFor();
}

async function paused(page: Page) {
  await page.addInitScript(() => {
    const json = Response.json;
    Response.json = (body, init) => json(body?.queue ? { ...body, purgeEnabled: false } : body, init);
  });
}

async function split(page: Page) {
  await actions(page);
  await button(page, 'Split').click();
  await button(page, 'Start a paper at page 2').click();
  await button(page, 'Split into 2 papers').waitFor();
}

const step = (name: string, show: (page: Page) => Promise<void>): Step => ({ name, path: '/', do: show });

async function dateQuestion(page: Page) {
  await unsure(page);
  for (const title of ['Dental', 'Glasses']) {
    await page.locator('.asking h2').filter({ hasText: title }).waitFor();
    await page.waitForTimeout(400);
    await button(page, 'Skip').click();
  }
  await page.locator('.asking h2').filter({ hasText: 'Windshield' }).waitFor();
}

async function enterDate(page: Page, value: string) {
  const legacy = page.locator('input[type=date]');
  if (await legacy.count()) return legacy.fill(`${value}-01-01`.slice(0, 10));
  const [year, month, day] = value.split('-');
  await page.getByLabel('Year', { exact: true }).fill(year!);
  await page.getByRole('combobox', { name: 'Month' }).selectOption(month ?? '');
  if (month) await page.getByRole('combobox', { name: 'Day' }).selectOption(day ?? '');
}

/** Before there was More, the same stood at the end of Library. */
async function account(page: Page) {
  if (page.viewportSize()!.width >= 1104) return;
  const more = button(page, 'More');
  await (await more.count() ? more : button(page, 'Library')).click();
}

async function redaction(page: Page, show: 'settings' | 'receipt' | 'page' | 'looks' | 'rules' | 'list' | 'name') {
  const phone = page.viewportSize()!.width < 1104;
  await account(page);
  const settings = button(page, 'Settings');
  const available = await settings.count();
  if (available) {
    await settings.click();
    await page.locator('.settings').getByRole('checkbox', { name: 'Redaction' }).check();
    if (show === 'rules') return button(page, 'Add rule').waitFor();
    if (show === 'looks') {
      await page.locator('.appearance').click();
      await page.locator('.tuning canvas').last().waitFor();
      return;
    }
    if (show === 'list' || show === 'name') {
      for (const [kind, text] of [['Name', 'Morgan Example'], ['Text', '14 Example Road'],
        ['Regular expression', String.raw`\b(?:FM|INV)-\d{4}-\d{6}\b`]] as const) {
        await button(page, 'Add rule').click();
        await button(page, kind).click();
        await page.locator('.settings input[maxlength="256"]').fill(text);
        await button(page, 'Save').click();
        await button(page, 'Add rule').waitFor();
      }
      if (show === 'list') return;
      await page.locator('.settings .rows .row').nth(2).getByRole('button').click();
      await page.getByLabel('Test line').fill('For Morgan Example, 2 bags');
      return;
    }
    await button(page, 'Add rule').click();
    await button(page, 'Regular expression').click();
    await page.getByLabel(/^Regular expression/).fill('Groceries|Fennimore Market|Oat milk|Rye bread|4410');
    await page.getByLabel('Test line').fill('Groceries for 2');
    if (show === 'settings') return;
    await button(page, 'Save').click();
    await button(page, 'Add rule').waitFor();
    await button(page, 'Close').click();
  } else if (show !== 'receipt' && show !== 'page') {
    await button(page, 'Connections').scrollIntoViewIfNeeded();
    return;
  }
  if (phone) await button(page, 'Timeline').click();
  await receipt(page);
  if (available) await page.locator('.leaves .dust').first().waitFor();
  if (show === 'page') {
    await page.locator('.leaves button').first().click();
    await page.locator('.viewer img').first().waitFor();
  }
}

export const tours: Record<string, Step[]> = {
  admin: [
    step('menu', async page => {
      await account(page);
      await button(page, 'Connections').evaluate(node => node.scrollIntoView({ block: 'center' }));
    }),
    step('overview', async page => {
      await account(page);
      const link = page.getByRole('link', { name: 'Admin' });
      if (await link.count()) {
        await link.click();
        await button(page, 'Retry').waitFor();
      } else {
        await button(page, 'Connections').evaluate(node => node.scrollIntoView({ block: 'center' }));
      }
    }),
    { name: 'estimate', path: '/admin', do: async page => {
      await page.locator('.admin-grid, .today').first().waitFor();
      if (await page.locator('.admin-grid').count()) {
        await button(page, 'All papers').click();
        await button(page, 'Tag again').click();
        await page.getByRole('dialog').getByText(/Up to/).waitFor();
      }
    } },
  ],
  dates: [
    step('invoice', async page => {
      await dental(page);
      await page.locator('.facts > div').filter({ hasText: /^Kind/ }).locator('.value').click();
      await button(page, 'Other').click();
      await page.locator('input[aria-label="Kind"]').fill('Invoice');
      await button(page, 'Save').click();
      await button(page, 'Dismiss').click();
      await page.locator('.facts').evaluate(node => node.scrollIntoView({ block: 'center' }));
    }),
    step('cleared', async page => {
      await dental(page);
      await page.locator('.facts > div').filter({ hasText: /^Due/ }).locator('.value').click();
      await button(page, 'No due').click();
      await button(page, 'Dismiss').click();
      await page.locator('.facts').evaluate(node => node.scrollIntoView({ block: 'center' }));
    }),
    step('today', async page => {
      for (const [id, day] of [['vet', '2026-12-28'], ['knife', '2026-12-27']] as const) {
        await open(page, id);
        await page.locator('.facts > div').filter({ hasText: /^Due/ }).locator('.value').click();
        await button(page, 'Other').click();
        await enterDate(page, day);
        await button(page, 'Save').click();
        await button(page, 'Dismiss').click();
        await button(page, 'Back').click();
        await button(page, 'Timeline').click();
        await ready(page);
      }
      await page.locator('.today').evaluate(node => node.scrollIntoView({ block: 'center' }));
    }),
    step('question', dateQuestion),
    step('correction', async page => {
      await dateQuestion(page);
      await button(page, 'Other').click();
      await enterDate(page, '2026-07');
    }),
    step('periods', async page => {
      for (const [id, date] of [['opened', '2023-04'], ['carsale', '2023']] as const) {
        await open(page, id);
        await page.locator('.facts > div').filter({ hasText: /^Date/ }).locator('.value').click();
        await button(page, 'Other').click();
        await enterDate(page, date);
        await button(page, 'Save').click();
        await button(page, 'Dismiss').click();
        await button(page, 'Back').click();
        await button(page, 'Timeline').click();
      }
      await page.locator('[data-month="2023-04"]').evaluate(node => node.scrollIntoView({ block: 'start' }));
    }),
  ],
  redaction: [
    step('rules', page => redaction(page, 'rules')),
    step('list', page => redaction(page, 'list')),
    step('name', page => redaction(page, 'name')),
    step('looks', page => redaction(page, 'looks')),
    step('settings', page => redaction(page, 'settings')),
    step('receipt', page => redaction(page, 'receipt')),
    step('page', page => redaction(page, 'page')),
    step('original', async page => {
      await redaction(page, 'page');
      await page.evaluate(() => { Response.prototype.json = () => new Promise(() => {}); });
      await button(page, 'Original').click();
      await page.waitForTimeout(700);
    }),
    step('unavailable', async page => {
      await redaction(page, 'receipt');
      await page.evaluate(() => { Response.prototype.json = () => Promise.reject(new Error('Unavailable')); });
      await page.locator('.leaves button').first().click();
      await page.locator('.viewer').getByText('Page unavailable').first().waitFor();
    }),
  ],
  long: [
    step('original', original),
  ],
  description: [
    step('write', page => description(page, false)),
    step('escape', async page => {
      await description(page, false);
      await page.keyboard.press('Escape');
    }),
    step('read', page => description(page, true)),
    step('return', async page => {
      await description(page, false);
      await button(page, 'Back').click();
      await open(page, 'warranty');
      await page.locator('.description .cm-editor, .description [aria-label="Add description"]').first().waitFor();
      await page.locator('.description').evaluate(node => node.scrollIntoView({ block: 'center' }));
    }),
    step('conflict', async page => {
      await page.evaluate(() => {
        const json = Response.json;
        Response.json = (body, init) => {
          if (body?.id === 'warranty' && body.fields) {
            body.revision = 'earlier';
            Response.json = json;
          }
          return json(body, init);
        };
      });
      await description(page, false);
      await page.evaluate(() => {
        const json = Response.json;
        Response.json = (body, init) => {
          if (body?.id === 'warranty' && body.fields) {
            body.description = 'Filter replaced on May 9. Keep the spare in the laundry room.';
            body.title = 'Washer warranty';
            Response.json = json;
          }
          return json(body, init);
        };
        window.dispatchEvent(new Event('online'));
      });
      await page.locator('.paper h1').filter({ hasText: 'Washer warranty' }).waitFor();
      await button(page, 'Save').click();
      await page.locator('dialog[open], .paper .markdown').first().waitFor();
    }),
  ],
  timeline: [
    step('home', ready),
    step('sender', async page => {
      await page.addInitScript(() => {
        const json = Response.json;
        Response.json = (body, init) => {
          const first = (body as Partial<Catalog>)?.papers?.find(card => card.id === 'vet');
          if (first) Object.assign(first, { sender: 'Greenwood Veterinary Hospital and Animal Rehabilitation Centre', unsure: ['sender'] });
          return json(body, init);
        };
      });
      await page.reload();
      await ready(page);
      await page.locator('.entry[data-id="vet"] .guess').evaluate(node => node.scrollIntoView({ block: 'center' }));
    }),
    step('added', async page => {
      await ready(page);
      const rent = page.locator('.entry[data-id="rent"]');
      await rent.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await rent.locator('.over').waitFor();
      await rent.evaluate(node => node.scrollIntoView({ block: 'center' }));
    }),
    step('old', async page => {
      await open(page, 'opened');
      await page.locator('.facts > div').filter({ hasText: /^Date/ }).locator('.value').click();
      await button(page, 'Other').click();
      await enterDate(page, '1962-04-03');
      await button(page, 'Save').click();
      await button(page, 'Dismiss').click();
      await button(page, 'Back').click();
      await button(page, 'Timeline').click();
      await page.locator('[data-month="1962-04"]').waitFor();
    }),
  ],
  scan: (['choice', 'camera', 'pages', 'letters', 'guide', 'page', 'retake', 'discard', 'lost', 'blocked', 'done'] as const)
    .map(scene => step(scene, page => scan(page, scene))),
  upload: [
    ...(['files', 'long', 'refused', 'discard'] as const).map(scene => step(scene, page => upload(page, scene))),
    step('oversized', page => photoFailure(page, true)),
    step('failed', page => photoFailure(page, false)),
    step('repeat', async page => {
      const file = { name: 'Garden order.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\n%%EOF') };
      await choose(page, file);
      await page.locator('.upload .main').click();
      await page.locator('.paper h1').filter({ hasText: 'Garden order' }).waitFor();
      await page.goBack();
      await page.locator('.paper h1').waitFor({ state: 'detached' });
      await choose(page, file);
      await page.locator('.upload .main').click();
      await page.locator('.paper h1').filter({ hasText: 'Garden order' }).waitFor();
    }),
  ],
  unsure: [
    step('question', unsure),
    step('replacement', async page => {
      await unsure(page);
      await button(page, 'Other').click();
      await page.locator('.writing input').last().pressSequentially('Animal Clinic');
    }),
    { name: 'done', path: '/unsure', prepare: async page => {
      await page.addInitScript(() => {
        const json = Response.json;
        Response.json = (body, init) => json(body?.queue ? { ...body, queue: [] } : body, init);
      });
    }, do: page => page.locator('.check-done').waitFor() },
    step('correction', async page => {
      await unsure(page);
      await button(page, 'Other').click();
      await page.locator('.writing input').last().fill('Biscuit Animal Clinic');
    }),
    step('arrived', async page => {
      await unsure(page);
      await choose(page, { name: 'Oil change and filter service.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\n%%EOF') });
      await page.locator('.upload .main').click();
      await page.locator('.corner').getByRole('button', { name: 'Open' }).waitFor();
    }),
    step('list', async page => {
      await unsure(page);
      await page.waitForTimeout(400);
      await button(page, 'Skip').click();
      await page.locator('.asking h2').filter({ hasText: 'Glasses' }).waitFor();
      const menu = button(page, 'Unsure papers');
      if (await menu.count()) await menu.click();
    }),
  ],
  reread: [
    { name: 'missing', path: '/unsure', prepare: missingAmount, do: page => page.locator('.check .result').waitFor() },
    step('paper', dental),
    step('confirm', async page => {
      await dental(page);
      await button(page, 'Paper actions').click();
      await page.locator('.arrange button.row').filter({ hasText: 'Reparse' }).waitFor();
      await armReparse(page);
    }),
    step('unsure', async page => {
      await unsure(page);
      await armReparse(page);
    }),
    step('result', async page => {
      await dental(page);
      const read = button(page, 'Read again with Sonnet');
      if (await read.count()) await read.click();
      else {
        await button(page, 'Paper actions').click();
        await page.locator('.arrange button.row').filter({ hasText: 'Reparse' }).click();
        const confirm = button(page, 'Reparse?');
        if (await confirm.count()) await confirm.click();
      }
      await page.locator('.paper .result').waitFor();
    }),
    step('next', async page => {
      await unsure(page);
      const read = page.locator('.check-head .reread button');
      if (await read.count()) {
        await read.click();
        const confirm = button(page, 'Reparse?');
        if (await confirm.count()) await confirm.click();
        await page.locator('.reread-notice').waitFor();
      }
    }),
  ],
  search: [
    step('prefix', async page => {
      await search(page, 'washing machine fil');
      await button(page, 'Page 118').or(page.getByText('No such paper', { exact: true })).first().waitFor();
    }),
    step('letter', async page => {
      await search(page, 'the letter about the car from spring');
      await page.getByText('Almost', { exact: true }).waitFor();
    }),
    step('closest', async page => {
      await search(page, 'vet 2010');
      await page.locator('.results [data-id="vet"]').waitFor();
    }),
    step('manual', manual),
  ],
  connections: [step('list', async page => {
    await account(page);
    await button(page, 'Connections').click();
    await button(page, 'End catbot').waitFor();
  })],
  more: [
    step('menu', async page => {
      await account(page);
      await button(page, 'Sign out').scrollIntoViewIfNeeded();
      if (await page.locator('.more-pages').count()) {
        await page.mouse.move(24, 32);
        await page.mouse.wheel(0, 240);
      }
    }),
  ],
  library: [step('note', async page => {
    // A photo that was just added, and an older note of two pages.
    await page.addInitScript(() => {
      const json = Response.json;
      Response.json = (body, init) => {
        const papers = (body as Partial<Catalog>)?.papers;
        for (const card of papers ?? []) {
          if (card.id === 'soup') Object.assign(card, { kind: 'Note', title: 'Photo of a recipe card', added: '2026-12-28' });
          if (card.id === 'bread') Object.assign(card, { kind: 'Note' });
        }
        return json(body, init);
      };
    });
    await page.reload();
    await ready(page);
    await button(page, 'Library').click();
    await page.locator('.cover[data-id="soup"]').evaluate(node => node.scrollIntoView({ block: 'center' }));
  }), step('shelves', async page => {
    await button(page, 'Library').click();
    await page.locator('.drawn').first().waitFor();
  }), step('list', page => asList(page, false)), step('filters', page => asList(page, true)), step('sheet', async page => {
    await asList(page, true);
    const filters = page.locator('.filters-button');
    if (await filters.count() && !await page.locator('.filter-panel').count()) {
      await filters.click();
      await page.locator('.filter-sheet').waitFor();
    }
  }), step('amount', async page => {
    await asList(page, false);
    if (!await page.locator('.filter-panel').count()) await page.locator('.filters-button').click();
    const from = page.locator('.bounds:not(.days) input').first();
    await from.fill('12,50');
    await from.scrollIntoViewIfNeeded();
    if (!await page.locator('.filter-sheet').count()) await from.blur();
  }), step('typed', async page => {
    await asList(page, false);
    if (!await page.locator('.filter-panel').count()) await page.locator('.filters-button').click();
    const field = page.getByRole('textbox', { name: 'Find a filter' });
    if (await field.count()) {
      await field.fill('er');
      await page.getByRole('checkbox', { name: /in Sender$/ }).click();
    }
  }), step('found', async page => {
    await asList(page, false);
    await manual(page);
  }), step('added', async page => {
    await asList(page, false);
    await page.locator('.slip[data-id="rent"]').evaluate(node => node.scrollIntoView({ block: 'center' }));
  }), step('emailed', async page => {
    await emailed(page);
    await button(page, 'Library').click();
    await page.locator('.cover[data-id="soup"]').evaluate(node => node.scrollIntoView({ block: 'center' }));
  }), step('emailed-list', async page => {
    await emailed(page);
    await asList(page, false);
    await page.locator('.slip[data-id="soup"]').evaluate(node => node.scrollIntoView({ block: 'center' }));
  }), step('emailed-entry', async page => {
    await emailed(page);
    await page.locator('.entry[data-id="soup"]').evaluate(node => node.scrollIntoView({ block: 'center' }));
  }), step('emailed-paper', async page => {
    await emailed(page);
    await open(page, 'soup');
  }), step('emailed-facts', async page => {
    await emailed(page);
    await open(page, 'soup');
    await page.locator('.facts').evaluate(node => node.scrollIntoView({ block: 'center' }));
  }), step('grouped', async page => {
    await button(page, 'Library').click();
    if (!await page.locator('.filter-panel, .filters').count()) await page.locator('.filters-button').click();
    await page.getByRole('checkbox', { name: /^Certificate, / }).click();
    const done = page.locator('.filter-sheet > .primary');
    if (await done.count()) await done.click();
    await button(page, 'Remove Certificate').waitFor();
    await page.locator('.cover[data-id="birth"] small').scrollIntoViewIfNeeded();
    await page.locator('.covers').first().evaluate(node => node.scrollIntoView({ block: 'center' }));
  })],
  arrange: [
    step('menu', actions),
    step('split', split),
    step('breakdown', async page => {
      await split(page);
      await button(page, 'Split into 2 papers').click();
      await button(page, 'Dismiss').click();
      await page.locator('.bill .line').filter({ hasText: 'Pain relief' }).click();
      await page.locator('.bill .spot').waitFor();
    }),
    step('join', async page => {
      await actions(page);
      await button(page, 'Join').click();
      await page.getByRole('dialog').getByRole('searchbox').fill('Groceries');
      await page.locator('.match button').first().click();
      await button(page, 'Join 4 pages').waitFor();
    }),
    step('deleted', deleted),
    step('delete-now', page => confirmRemoval(page, 'Delete now')),
    step('delete-all', page => confirmRemoval(page, 'Delete all')),
    { name: 'paused', path: '/', prepare: paused, do: deleted },
  ],
  reader: [
    step('bill', page => open(page, 'vet')),
    step('paid', async page => {
      await open(page, 'shots');
      await page.locator('.bill').evaluate(node => node.scrollIntoView({ block: 'center' }));
    }),
    step('sender', async page => {
      await open(page, 'vet');
      await page.locator('.facts .value').first().click();
      await button(page, 'Other').waitFor();
    }),
    step('warranty', page => open(page, 'warranty')),
    step('page', async page => {
      await manual(page);
      await open(page, 'w-manual');
      await page.locator('.turn b').filter({ hasText: '43 /' }).waitFor();
      await page.locator('.paper .spot').first().waitFor();
    }),
    step('photo', async page => {
      await button(page, 'Library').click();
      const over = (title: RegExp) => page.locator('.shelves .over, .slip .over').and(page.getByRole('button', { name: title }));
      await over(/^Lentil soup/).first().waitFor();
      const cat = over(/^Calico cat/);
      await (await cat.count() ? cat : over(/^Lentil soup/)).first().click();
      await page.locator('.paper h1').waitFor();
    }),
  ],
  viewer: [
    step('page', page => viewer(page)),
    step('return', async page => {
      await viewer(page, 'found');
      await button(page, 'Next hit').click();
      await page.locator('.leaf[data-page="118"] .hit.now').first().waitFor();
      await button(page, 'Close').click();
      await page.locator('.viewer').waitFor({ state: 'detached' });
      await page.locator('.leaves img').first().waitFor();
    }),
    step('zoomed', async page => {
      await viewer(page, 'found');
      if (page.viewportSize()!.width >= 1104) return;
      const mark = page.locator('.leaf[data-page="43"] .hit.now').first();
      if (!await mark.count()) return;
      const rect = await mark.boundingBox();
      if (!rect) return;
      for (let i = 0; i < 2; i++) await page.touchscreen.tap(rect.x + rect.width / 2, rect.y + rect.height / 2);
    }),
    step('between', page => viewer(page, 'between')),
    step('found', page => viewer(page, 'found')),
    step('selected', page => viewer(page, 'selected')),
    step('text', async page => {
      await viewer(page, 'found');
      await text(page);
    }),
  ],
  postcard: [step('label', postcard)],
  payment: [
    step('filter', async page => {
      await asList(page, false);
      if (!await page.locator('.filter-panel').count()) await page.locator('.filters-button').click();
      const field = page.getByRole('textbox', { name: 'Find a filter' });
      await field.fill('pay');
      await field.blur();
      const choice = page.getByRole('checkbox', { name: /^Payment, / });
      if (await choice.count()) await choice.click();
    }),
    step('detail', paymentNotice),
    step('facts', async page => {
      await paymentNotice(page);
      await page.locator('.facts').evaluate(node => node.scrollIntoView({ block: 'center' }));
    }),
  ],
  paystub: [
    step('card', async page => {
      const card = page.locator('[data-id="pay"]');
      await card.evaluate(node => (node.previousElementSibling ?? node).scrollIntoView({ block: 'start' }));
      await card.locator('.amount').evaluate(node => {
        if (node.getBoundingClientRect().bottom > innerHeight) node.scrollIntoView({ block: 'center' });
      });
    }),
    step('detail', async page => {
      await open(page, 'pay');
      if (page.viewportSize()!.width >= 1104) await page.locator('.month:has([data-id="pay"])').evaluate(node => node.scrollIntoView());
      await page.locator('.paper .paystub, .paper .price').evaluate(node => {
        node.scrollIntoView({ block: 'start' });
        node.closest('.paper')!.scrollTop -= node.matches('.price') ? 5 : 8;
      });
    }),
  ],
  inventory: [
    { name: 'refund', path: '/', prepare: async page => {
      await page.addInitScript(() => {
        const json = Response.json;
        Response.json = (body, init) => {
          if (body?.id === 'vet' && body.fields) {
            body.title = 'Dental cleaning refund';
            body.amount = body.fields.amount.value = 'USD-25.00';
            body.lines = [];
          }
          return json(body, init);
        };
      });
    }, do: async page => {
      await dental(page);
      await page.locator('.paper .price').getByText('-$25.00').waitFor();
      await page.locator('.paper h2').filter({ hasText: /^Original/ }).evaluate(node => node.scrollIntoView({ block: 'center' }));
    } },
    step('send', dental),
    step('sent', async page => {
      await dental(page);
      await button(page, 'Send to inventory').click();
      await page.getByText('Sent to inventory').waitFor();
    }),
    { name: 'paired', path: '/', prepare: paired, do: async page => {
      await dental(page);
      await page.getByRole('link', { name: 'Order 17' }).waitFor();
    } },
  ],
  versions: (['number', 'match', 'conflict', 'digital', 'paper'] as const).map(scene => step(scene, page => versions(page, scene))),
  receipt: [
    step('groceries', receipt),
    step('scan', receiptPage),
    step('original', async page => {
      await receiptPage(page);
      const original = button(page, 'Original');
      if (await original.count()) await original.click();
    }),
    step('text', async page => {
      await receiptPage(page);
      await text(page);
    }),
    step('amount', async page => {
      await page.locator('.coming').filter({ hasText: 'Dental cleaning' }).click();
      await page.locator('.bill .line').filter({ hasText: 'Total' }).click();
      await button(page, 'Other').click();
      await page.locator('input[inputmode=decimal]').waitFor();
      const sign = button(page, 'Change sign');
      if (await sign.count()) await sign.click();
    }),
    step('line', async page => {
      await receipt(page);
      await page.locator('.bill .line').filter({ hasText: 'Lemons' }).click();
      await page.locator('.bill .spot').waitFor();
    }),
    step('hotel', async page => {
      await open(page, 'hotel');
      await page.locator('.price .about').waitFor();
    }),
  ],
};

export const areas = {
  administration: { tours: ['admin'], files: /\/admin\b/ },
  descriptions: { tours: ['description'], files: /\/description\b/ },
  privacy: { tours: ['redaction'], files: /\/(settings|cover|covered-page|matches)\b/ },
  bar: { tours: ['more'], files: /\/(more|installed)\b/ },
  browse: { tours: ['timeline', 'library', 'search'], files: /\/(timeline|search|strip|library|asking)\b/ },
  capture: { tours: ['scan', 'upload', 'long'], files: /\/(add|scan|camera|upload|sheets|intake|preview)\b/ },
  connect: { tours: ['connections'], files: /\/connections\b/ },
  organize: { tours: ['arrange'], files: /\/arrange\b/ },
  inventory: { tours: ['inventory'], files: /\/inventory\b/ },
  versions: { tours: ['versions'], files: /\/versions\b/ },
  review: { tours: ['unsure', 'receipt', 'reread', 'dates'], files: /\/(decisions|bill|amount|reread|review)\b/ },
  postal: { tours: ['postcard'], files: /chaos-post|\/(paper|decisions)\b/ },
  payroll: { tours: ['paystub'], files: /\/paystub\b/ },
  payments: { tours: ['payment'], files: /\/(rules|fixtures|search)\b/ },
  papers: { tours: ['reader', 'receipt'], files: /\/(paper|pages|artwork)\b/ },
  reading: { tours: ['viewer'], files: /\/(viewer|page-text|text-view|pages|covered-page)\b/ },
};

export const pages = /^(src\/|dev\/(mock\/|standalone\.)|vite\.config\.)/;
