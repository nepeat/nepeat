import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvas, loadImage, type Image } from '@napi-rs/canvas';
import type { Browser, Page } from 'playwright-core';

export const SIZES = {
  closed: [382, 580], landscape: [594, 368], open: [669, 867], side: [951, 585],
  split: [385, 571], installed: [466, 678], 'installed-landscape': [678, 466], 'installed-side': [951, 669],
  desktop: [1280, 800], wide: [1600, 900],
} as const;
export type Size = keyof typeof SIZES;
export const devices = Object.keys(SIZES) as Size[];
const installed: Partial<Record<Size, { left: number; right: number }>> = {
  installed: { left: 0, right: 84 },
  'installed-landscape': { left: 84, right: 0 },
  'installed-side': { left: 0, right: 84 },
};

export async function setInsets(page: Page, insets: { top?: number; right?: number; bottom?: number; left?: number }) {
  if (page.context().browser()?.browserType().name() !== 'chromium') return;
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets });
}

export interface Step {
  name: string;
  path: string;
  prepare?: (page: Page) => Promise<void>;
  do?: (page: Page) => Promise<unknown>;
  sizes?: Size[];
  crop?: string;
}
export interface Sheet {
  file: string;
  caption: string;
}
const themes = ['light', 'dark'] as const;
const options = { animations: 'disabled', caret: 'hide' } as const;

export async function capture(browser: Browser, url: string, steps: Step[], check: (page: Page, name: string) => Promise<void>, now: number, before = false) {
  const waiting = steps.flatMap((step) => (step.sizes ?? devices).map((size) => ({ step, size })));
  const pictures = new Map<string, Buffer>();
  const errors = new Set<string>();
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const { step, size } = next;
      const name = `${step.name} ${size}`;
      const [width, height] = SIZES[size];
      const context = await browser.newContext({
        baseURL: url, viewport: { width, height }, colorScheme: 'light', hasTouch: size !== 'desktop' && size !== 'wide',
        reducedMotion: 'reduce', serviceWorkers: 'block',
      });
      try {
        context.setDefaultTimeout(7000);
        const strip = installed[size];
        if (strip) await context.addInitScript(`Object.defineProperty(navigator, 'standalone', { value: true })`);
        const page = await context.newPage();
        if (strip) await setInsets(page, { ...strip, bottom: 34 });
        page.on('pageerror', (error) => errors.add(`${name}: ${error.message}`));
        await page.clock.setFixedTime(now);
        await step.prepare?.(page);
        if (new URL(step.path, url).origin !== url) throw new Error('Expected a local path');
        const response = await page.goto(step.path, { waitUntil: step.do ? 'domcontentloaded' : 'networkidle' });
        if (!response?.ok()) throw new Error(`${step.path}: HTTP ${response?.status()}`);
        await step.do?.(page);
        for (const theme of themes) {
          if (theme === 'dark') await page.emulateMedia({ colorScheme: theme });
          await page.evaluate('document.fonts.ready');
          if (!before) await check(page, `${name} ${theme}`);
          const picture = step.crop ? await page.locator(step.crop).screenshot(options) : await page.screenshot(options);
          pictures.set(`${name} ${theme}`, picture);
        }
      } catch (error) {
        errors.add(`${name}: ${(error as Error).message.split('\n').slice(0, 4).join(' ')}`);
      } finally {
        await context.close();
      }
    }
  }));
  if (!before && errors.size) throw new Error([...errors].join('\n'));
  return pictures;
}

function samePixels(a: Image, b: Image) {
  if (a.width !== b.width || a.height !== b.height) return false;
  const ctx = createCanvas(a.width, a.height).getContext('2d');
  const pixels = (image: Image) => {
    ctx.clearRect(0, 0, a.width, a.height);
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, a.width, a.height).data;
  };
  const left = pixels(a);
  const right = pixels(b);
  let noise = 0;
  for (let i = 0; i < left.length; i++) {
    const difference = Math.abs(left[i]! - right[i]!);
    if (difference > 20 || (noise += difference) > 4096) return false;
  }
  return true;
}

interface Tile {
  label: string;
  old?: Image;
  image: Image;
}

async function sheet(file: string, tiles: Tile[], compare: boolean, overview = false) {
  const gap = 24;
  const columns = compare ? 2 : 1;
  const boxes = tiles.map(({ label, old, image }) => {
    const width = overview ? 340 : Math.max(250, image.width, old?.width ?? 0);
    const height = overview ? 290 : Math.max(image.height, old?.height ?? 0);
    return { label, old, image, width, height, span: columns * (width + gap), x: 0, y: 0 };
  });
  const limit = overview ? 4 * (340 + gap) : Math.max(1600, ...boxes.map(({ span }) => span));
  const rows: { width: number; height: number; boxes: typeof boxes }[] = [];
  for (const box of boxes) {
    let row = rows.find((candidate) => candidate.width + box.span <= limit);
    if (!row) {
      row = { width: 0, height: 0, boxes: [] };
      rows.push(row);
    }
    box.x = row.width + gap;
    row.boxes.push(box);
    row.width += box.span;
    row.height = Math.max(row.height, box.height);
  }
  const right = Math.max(...rows.map((row) => row.width));
  let bottom = 0;
  for (const row of rows) {
    for (const box of row.boxes) box.y = bottom + gap;
    bottom += gap + row.height + 40;
  }
  const canvas = createCanvas(right + gap, bottom + gap);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#23313b';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = 'bold 18px sans-serif';
  for (const box of boxes) {
    const draw = (image: Image | undefined, left: number, title: string) => {
      ctx.fillStyle = '#eef6f8';
      ctx.fillText(title, left, box.y + 22, box.width);
      if (!image) {
        ctx.fillText('Not present before', left, box.y + 70);
        return;
      }
      const scale = Math.min(1, box.width / image.width, box.height / image.height);
      ctx.drawImage(image, left, box.y + 40, image.width * scale, image.height * scale);
    };
    if (compare) draw(box.old, box.x, `${box.label}   /   before`);
    draw(box.image, box.x + (compare ? box.width + gap : 0), box.label + (compare ? '   /   after' : ''));
  }
  await writeFile(file, await canvas.encode('webp', overview ? 76 : 85));
}

export async function compareSteps(out: string, steps: Step[], before: Map<string, Buffer> | undefined, after: Map<string, Buffer>) {
  const sheets: Sheet[] = [];
  const overview: Tile[] = [];
  const unchanged: string[] = [];
  for (const step of steps) {
    const tiles: Tile[] = [];
    const same: string[] = [];
    for (const size of step.sizes ?? devices) {
      const skipped: string[] = [];
      for (const theme of themes) {
        const key = `${step.name} ${size} ${theme}`;
        const previous = before?.get(key);
        const current = after.get(key)!;
        if (!previous?.equals(current)) {
          const image = await loadImage(current);
          const old = previous && await loadImage(previous);
          if (!old || !samePixels(old, image)) {
            tiles.push({ label: `${size} · ${theme} · ${SIZES[size].join('×')}`, image, old });
            continue;
          }
        }
        skipped.push(theme);
      }
      if (skipped.length) same.push(skipped.length === 2 ? size : `${size} (${skipped[0]})`);
    }
    if (same.length) unchanged.push(`${step.name}: ${same.join(', ')}`);
    if (!tiles.length) continue;
    const file = join(out, `${step.name.replace(/[^a-zA-Z0-9.-]/g, '-')}.webp`);
    await sheet(file, tiles, !!before);
    sheets.push({ file, caption: step.name });
    overview.push({ ...tiles[0]!, label: step.name });
  }
  if (overview.length) {
    const file = join(out, 'overview.webp');
    await sheet(file, overview, !!before, true);
    sheets.unshift({ file, caption: 'Overview' });
  }
  return { sheets, unchanged };
}
