import { createCanvas, loadImage } from '@napi-rs/canvas';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { drawPicture, labelPicture } from '../src/server/label-canvas.js';
import { lettersFor, scriptOf } from '../src/server/label-letters.js';
import { wordsOf } from '../src/shared/letters.js';
import { drawLabel, drawZebra, readPicture, readZebra, type LabelContent } from '../src/shared/picture.js';
import { startApp, type TestApp } from './helpers.js';

const site = 'https://gear.example.org';
const SIZES = [{ length: 30 }, { length: 100 }, { length: 100, pole: true }, { length: 30, dpi: 203 }, { length: 30, dpi: 300 }] as const;
const label = (name: string, more: Partial<LabelContent> = {}): LabelContent => ({ code: 'bin-k7f3qx', name, assetTag: '', ...more });
const draw = async (content: LabelContent, size: (typeof SIZES)[number]) => {
  const { canvas } = await drawPicture(null, content, site, size);
  return 'dpi' in size ? readZebra(canvas) : readPicture(canvas);
};

let app: TestApp;
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

/** What a label writes after its code, line by line. */
function linesOf(content: LabelContent, size: (typeof SIZES)[number]) {
  const canvas = createCanvas(1, 1);
  const pen = canvas.getContext('2d');
  const lines: { text: string; width: number }[] = [];
  pen.fillText = (text) => void lines.push({ text, width: pen.measureText(text).width });
  if ('dpi' in size) drawZebra(canvas, content, site, size.dpi);
  else drawLabel(canvas, content, site, size.length, new Uint8ClampedArray(100), 'pole' in size);
  return lines.slice(1);
}

it('writes different names in different letters on every label', async () => {
  for (const size of SIZES) {
    const pictures = await Promise.all(['東京', '電気', '備品', '东京', 'ねじ', 'ネジ'].map((name) => draw(label(name), size)));
    expect(new Set(pictures).size).toBe(pictures.length);
  }
  const pair = (name: string) => draw(label('Cable tote', { consumable: { id: 'x', code: 'itm-v3mh7d', name } }), { length: 100 });
  expect(await pair('東京') === await pair('電気')).toBe(false);
  const slot = (bin: string) => draw(label('', { slotMap: { split: { axis: 'across', cuts: [2] }, position: 'Left', name: 'Left', bin } }), { length: 30 });
  expect(await slot('東京') === await slot('電気')).toBe(false);
  const tag = (assetTag: string) => draw(label('Lamp', { assetTag }), { length: 100 });
  expect(await tag('東京') === await tag('電気')).toBe(false);
});

it.each([
  ['jp', ['ケーブル', '直す', '電気', '東京', '備品', '図面', '工具とネジ', 'ﾈｼﾞ']],
  ['sc', ['工具', '直角', '电气', '东京', '螺丝和垫圈', 'M4 螺丝']],
  ['tc', ['電腦', '廚房鹽罐', '台灣', '檢查']],
] as const)('takes the form of the character for %s', (script, names) => {
  expect(names.map((name) => [name, scriptOf(name)])).toEqual(names.map((name) => [name, script]));
});

it('draws the same character as it looks in the language of the name', async () => {
  const [japanese, chinese] = await Promise.all(['直角ア', '直角阿'].map(async (name) => (await lettersFor(name)).parts));
  expect(japanese!.concat(chinese!).every(({ family }) => family === 'Label letters')).toBe(true);
  const ink = async (name: string) => {
    const canvas = await labelPicture(null, label(name), site, 100);
    return canvas.getContext('2d').getImageData(371, 0, 130, 400).data.join();
  };
  expect(await ink('直角ア') === await ink('直角阿')).toBe(false);
});

it('leaves a label without such letters as it was, also after one with them', async () => {
  const names = ['Cable tote', 'Grüße aus Łódź', 'Tools 🔧', '한국 상자', 'Смена ламп', 'Bin'];
  const all = () => Promise.all(names.flatMap((name) => SIZES.map((size) => draw(label(name), size))));
  const before = await all();
  await draw(label('電源ケーブル、螺丝 → ★'), { length: 100 });
  expect(await all()).toEqual(before);
  expect(await lettersFor(names.join('\n'))).toEqual({ parts: [], isIncomplete: false });
});

it('reads only the parts of the font that have the letters', async () => {
  const { parts } = await lettersFor('電源ケーブル USB 100V');
  expect(parts.length).toBeGreaterThan(0);
  expect(parts.reduce((bytes, { data }) => bytes + data.length, 0)).toBeLessThan(400_000);
});

it('composes kana whose mark is a character of its own', async () => {
  expect('ガイド'.normalize('NFD')).toHaveLength(5);
  expect(await draw(label('ガイド'.normalize('NFD')), { length: 30 }) === await draw(label('ガイド'), { length: 30 })).toBe(true);
});

it('ends a line between two words, and never before a closing mark', () => {
  const split = (name: string) => wordsOf(name).map(({ gap, text }) => gap + text);
  expect(split('電源ケーブル USB')).toEqual([' 電源', 'ケーブル', ' USB']);
  expect(split('ねじとナット')).toEqual([' ねじと', 'ナット']);
  expect(split('工具箱（大）')).toEqual([' 工具箱', '（大）']);
  expect(split('Wi-Fiルーター')).toEqual([' Wi-Fi', 'ルーター']);
  expect(split('High-voltage plugs')).toEqual([' High-voltage', ' plugs']);
});

it.each(SIZES)('breaks and shortens names without spaces at %o', (size) => {
  const parts = 'マイクロコントローラー基板とブレッドボードの予備部品、𠮷野家のどんぶり';
  for (const name of [parts, parts.repeat(6).slice(0, 200), 'ー'.repeat(40), '备用螺丝、垫圈和各种电子元件，以及家里不再使用的所有东西的零件', 'か゚𠮷'.repeat(50)]) {
    const lines = linesOf(label(name), size).map(({ text }) => text);
    const written = lines.join('');
    expect(lines.length).toBeGreaterThan(1);
    expect(written.isWellFormed()).toBe(true);
    if (written.endsWith('…')) expect(name.startsWith(written.slice(0, -1).replaceAll('-', ''))).toBe(true);
    else expect(written.replaceAll('-', '')).toBe(name);
    if (name.startsWith('ー')) continue;
    expect(written).not.toContain('-');
    for (const line of lines) expect(line).not.toMatch(/^(?:[、，。ー]|\u309a)/);
  }
});

it('says which letter no font has, and leaves the rest of what is missing to the browser', async () => {
  const ask = (name: string, more = {}) => app.send('POST', '/api/print/fold', { code: 'bin-k7f3qx', name, ...more });
  const unknown = await ask('\u{20001}麺');
  expect([unknown.status, await unknown.json()]).toEqual([400, { error: 'No label font has \u{20001}' }]);
  const png = async (name: string, more = {}) => (await (await ask(name, more)).json() as { png: string | null }).png;
  expect(await png('工具 🔧', { length: 100 })).toBeNull();
  expect(await png('工具 🔧', { dpi: 203 })).toBeNull();
  expect(await png('工具 🔧')).toMatch(/^iVBOR/);
  for (const [more, size] of [[{ length: 100, pole: true }, [800, 400]], [{ dpi: 300 }, [600, 300]], [{}, [400, 240]]] as const) {
    const image = await loadImage(Buffer.from((await png('工具箱', more))!, 'base64'));
    expect([image.width, image.height]).toEqual(size);
  }
});
