import { encode } from 'uqr';
import { ID_CHARACTERS, parseScan, readId } from './codes.js';
import { encodeLabel, labelAddress, QUIET_MODULES } from './label.js';
import { BIG_LENGTH, SMALL_LENGTH } from './printers.js';
import { canPart, isEastern, joined, lettersOf, wordsOf } from './letters.js';
import { DOTS_PER_MM, PICTURE_WIDTH, type CustomLabel, type ItemLabel, type LabelLength, type LabelPair } from './printing.js';
import { slotsOf, type Split } from './slots.js';
import { CASE } from './cases.js';
import { drawerPlaces, isTower, type DrawerRow } from './drawers.js';
import { isPart, isPlaceType, type Door, type Look, type Reference, type Thing } from './types.js';
import { zebraWidth } from './zpl.js';

const MARGIN = 12;
/** Kept white at both edges of the tape, because the tape may run a little to one side. */
const EDGE = 24;
const GAP = 8;
/**
 * A label from the top: the black bar with the code, the bars that hang from it, and the QR code with its border in the
 * corner. The border may lie under the bars or past the edge, where it is white too. All in dots, `names` being those of
 * one dot of the names.
 */
const SMALL = { bar: 46, code: 37, bars: 12, barDots: 2, qr: 165, qrLeft: 234, qrTop: 75, square: 5, names: 1 };
const ZEBRA = {
  203: { bar: 34, code: 27, bars: 12, barDots: 2, qr: 165, qrLeft: 223, qrTop: 42, square: 5, names: 1 },
  300: { bar: 50, code: 40, bars: 17, barDots: 3, qr: 231, qrLeft: 368, qrTop: 68, square: 7, names: 1.5 },
};
/** A Big label: a column on the left with the black bar, the QR code with its border and the bars, and the names beside it. */
const BIG = { column: 350, bar: 48, code: 39, qr: 297, bars: 48, names: 371, room: 408, edge: 15 };
/** Between two names. */
const RULE = 3;
const PAIR_EDGE = 5 * DOTS_PER_MM;
const PAIR_HEADING = 38;
const PAIR_NAME = 60;
/** Only the server has the label letters, which are Japanese and Chinese. */
export const FONT = '"Barlow Semi Condensed", "Label letters", "More label letters", "Arial Narrow", system-ui, sans-serif';
/** Height of a capital letter in the label font. */
const CAPITAL = 0.7;

interface PictureCanvas {
  width: number;
  height: number;
  getContext(type: '2d', options?: { willReadFrequently: boolean }): Pen | null;
}

interface Pixels {
  data: { length: number; [at: number]: number };
}

interface Pen {
  canvas: PictureCanvas;
  fillStyle: unknown;
  font: string;
  textAlign: string;
  fillRect(x: number, y: number, width: number, height: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number; actualBoundingBoxAscent: number; actualBoundingBoxDescent: number };
  getImageData(x: number, y: number, width: number, height: number): Pixels;
  putImageData(image: Pixels, x: number, y: number): void;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
}

interface SlotMap {
  split: Split;
  position: string;
  name: string;
  bin: string;
}

interface ShelfMap {
  levels: number;
  level: number;
  look: Look;
  doors: Door[];
}

interface DrawerMap {
  rows: DrawerRow[];
  position: string;
}

/** What the printer page and the form know about a label, also before the thing exists. */
export type LabelContent = Pick<Thing, 'code' | 'name' | 'assetTag'> & {
  labelSerial?: string | undefined;
  consumable?: Reference;
  slotMap?: SlotMap;
  shelfMap?: ShelfMap;
  drawerMap?: DrawerMap;
  printerCode?: string;
};
export type LabelDesign = LabelPair | 'pole' | undefined;

export type LabelSource = Pick<Thing, 'type' | 'tier' | 'slot' | 'path' | 'name' | 'assetTag' | 'code' | 'drawer' | 'drawerSize' | 'levelCount' | 'doors'>
  & Partial<Pick<Thing, 'serialNumber' | 'look'>> & Pick<LabelContent, 'shelfMap'>;

export function labelOf(thing: LabelSource, design?: LabelDesign, itemLabel: ItemLabel = 'serial'): LabelContent {
  const serial = thing.serialNumber?.trim();
  if (!design && !isPlaceType(thing.type) && itemLabel === 'serial' && serial) return { ...thing, labelSerial: serial };
  const pair = design && design !== 'pole' ? design : undefined;
  if (!pair && thing.drawer && thing.path.length > 0) {
    const owner = thing.path.at(-1)!;
    const label = thing.name === CASE ? { ...thing, name: `${owner.name.replace(/\s+/g, ' ')}\n${CASE}` } : thing;
    if (!design && owner.organizer) return { ...label, drawerMap: { rows: owner.organizer, position: thing.drawer } };
    return label;
  }
  if (!pair && !isPart(thing) && thing.tier !== 0) return thing;
  const fromItem = pair && thing.type === 'consumable';
  const part = fromItem ? thing.path.at(-1) : thing;
  const parent = thing.path.at(fromItem ? -2 : -1);
  const label = pair
    ? { ...pair.bin, assetTag: '', consumable: pair.consumable }
    : thing.tier === 0 ? thing : { ...thing, name: `${parent!.name.replace(/\s+/g, ' ')}\n${thing.name.replace(/\s+/g, ' ')}` };
  if (!design && thing.tier !== null) {
    const shelf = thing.tier === 0 ? thing : parent;
    if (shelf?.tier === 0 && shelf.levelCount && thing.tier <= shelf.levelCount) {
      return { ...label, shelfMap: { levels: shelf.levelCount, level: thing.tier, look: shelf.look ?? 'steel', doors: shelf.doors ?? [] } };
    }
  }
  if (!part?.slot || !parent?.split || label.code !== part.code) return label;
  return { ...label, slotMap: { split: parent.split, position: part.slot, name: part.name, bin: parent.name } };
}

export const textOf = ({ name, assetTag, consumable, slotMap, labelSerial }: LabelContent) =>
  [name, assetTag, consumable?.name, slotMap?.bin, slotMap?.name, labelSerial].join('\n');

const useFont = (pen: Pen, weight: number, size: number) => (pen.font = `${weight} ${size}px "Label code", ${FONT}`);

function cut(pen: Pen, text: string, width: number, suffix = '…'): string {
  if (pen.measureText(text).width <= width) return text;
  const letters = lettersOf(text);
  let kept = 0;
  let end = letters.length;
  while (kept + 1 < end) {
    const middle = Math.floor((kept + end) / 2);
    if (pen.measureText(letters.slice(0, middle).join('') + suffix).width <= width) kept = middle;
    else end = middle;
  }
  return letters.slice(0, kept).join('').trimEnd() + suffix;
}

/** The part of a word that fits in a line, and the rest. A hyphen goes only between two Latin letters. */
function split(pen: Pen, word: string, width: number): [part: string, rest: string] {
  const part = cut(pen, word, width, '-');
  if (part === word) return [word, ''];
  if (isEastern(word)) {
    const letters = lettersOf(word);
    let end = 1;
    while (end < letters.length - 2 && pen.measureText(letters.slice(0, end + 1).join('')).width <= width) end++;
    for (; end > 0; end--) {
      const [before, after] = [letters.slice(0, end).join(''), letters.slice(end).join('')];
      if (canPart(before, after)) return [before, after];
    }
  }
  return [part, word.slice(part.length - 1)];
}

/** A word that is wider than a line goes on in the next one. */
function wrap(pen: Pen, text: string, width: number, most: number, keepAll = false): string[] {
  const words = wordsOf(text);
  const lines: string[] = [];
  while (words.length > 0 && lines.length < most) {
    let line = words.shift()!.text;
    while (words.length > 0 && pen.measureText(line + joined(words.slice(0, 1))).width <= width) line += joined(words.splice(0, 1));
    if (lines.length === most - 1) {
      lines.push(keepAll ? line + joined(words) : cut(pen, line + joined(words), width));
      break;
    }
    const [part, rest] = split(pen, line, width);
    if (rest) words.unshift({ text: rest, gap: '' });
    lines.push(part);
  }
  return lines;
}

/** Whether the lines have all of the text, with no word that goes on in the next one. */
const isWhole = (pen: Pen, lines: string[], text: string, width: number) => isEastern(text)
  ? lines.join('').replaceAll(' ', '') === text.replaceAll(' ', '') && wordsOf(text).every((word) => pen.measureText(word.text).width <= width)
  : lines.join(' ') === text;

/** Each line of the text gets one at least, and the first one can go on over those that are left. */
function wrapLines(pen: Pen, text: string, width: number, most: number): string[] {
  const parts = text.split('\n');
  if (most < parts.length) return wrap(pen, text, width, most);
  return parts.flatMap((part, index) => wrap(pen, part, width, index === 0 ? most - parts.length + 1 : 1));
}

function drawSquares(pen: Pen, data: boolean[][], left: number, top: number, square: number) {
  data.forEach((row, y) =>
    row.forEach((dark, x) => dark && pen.fillRect(left + x * square, top + y * square, square, square)),
  );
}

/** How high a code can get with any characters, so that all codes are as large and stand on one line. */
function heightOf(pen: Pen) {
  const { actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent } = pen.measureText(`bin-loc-itm-${ID_CHARACTERS}`);
  return { ascent, total: ascent + descent };
}

const codeWidth = (pen: Pen, code: string) => pen.measureText(code).width;

function fitName(pen: Pen, text: string, width: number, largest: number, most: number) {
  const whole = text.trim().replace(/\s+/g, ' ');
  const minimum = Math.ceil(largest * 0.65);
  for (let size = largest; ; size = Math.max(minimum, size - 2)) {
    useFont(pen, 600, size);
    const lines = wrapLines(pen, text, width, most);
    if (size === minimum || isWhole(pen, lines, whole, width)) return { size, lines };
  }
}

function pairedLines(pen: Pen, name: string, width: number, shared: boolean) {
  const text = name.trim().replace(/\s+/g, ' ');
  const sizes = [57, 50, 44, 39, 34, 30];
  if (shared) sizes.unshift(66);
  for (const size of sizes) {
    useFont(pen, 700, size);
    if (pen.measureText(text).width <= width) return [text];
  }
  if (isEastern(text)) {
    useFont(pen, 700, 26);
    return wrap(pen, text, width, 2);
  }
  const letters = [...text];
  let end = 1;
  while (end < letters.length && pen.measureText(letters.slice(0, end + 1).join('')).width <= width) end++;
  const fit = letters.slice(0, end).join('');
  const space = fit.lastIndexOf(' ');
  if (letters[end] !== ' ' && space < 0) {
    const first = cut(pen, text, width, '-');
    return [first, cut(pen, text.slice(first.length - 1), width)];
  }
  const first = letters[end] === ' ' ? fit : fit.slice(0, space);
  return [first, cut(pen, text.slice(first.length).trimStart(), width)];
}

function drawSlotMap(pen: Pen, { split, position }: SlotMap, x: number, y: number, side: number) {
  const parts = slotsOf(split);
  const deep = split.axis === 'deep';
  if (deep) parts.reverse();
  const gap = Math.max(2, Math.round(side / 30));
  pen.fillRect(x, y, side, side);
  pen.fillStyle = '#ffffff';
  let steps = 0;
  let start = gap;
  for (const part of parts) {
    steps += part.span;
    const end = Math.round((side - gap) * steps / (split.steps ?? 6));
    if (part.position !== position) {
      if (deep) pen.fillRect(x + gap, y + start, side - 2 * gap, end - start);
      else pen.fillRect(x + start, y + gap, end - start, side - 2 * gap);
    }
    start = end + gap;
  }
  pen.fillStyle = '#000000';
}

function drawSlot(pen: Pen, slot: SlotMap, x: number, y: number, width: number, side: number, centred = false) {
  const room = width - (centred ? 2 : 1) * (side + 2 * GAP);
  const size = Math.round(side * 0.48);
  useFont(pen, 700, size);
  const widest = Math.max(pen.measureText(slot.bin).width, pen.measureText(slot.name).width, 1);
  useFont(pen, 700, Math.max(22, Math.floor(size * Math.min(1, room / widest))));
  const names = [slot.bin, slot.name].map((name) => cut(pen, name, room));
  const used = Math.max(...names.map((name) => pen.measureText(name).width));
  const start = x + Math.round((room - used) / 2);
  drawSlotMap(pen, slot, start, y, side);
  const anchor = centred ? x + width / 2 : start + side + 2 * GAP;
  if (centred) pen.textAlign = 'center';
  names.forEach((name, i) => {
    const { actualBoundingBoxAscent: top, actualBoundingBoxDescent: bottom } = pen.measureText(name);
    pen.fillText(name, anchor, y + side * (0.25 + i / 2) + (top - bottom) / 2);
  });
  pen.textAlign = 'start';
}

function drawPairCode(pen: Pen, centre: number, width: number, role: 'BIN' | 'SLOT' | 'ITEM', code: string, publicUrl: string) {
  const badge = 72;
  useFont(pen, 700, 30);
  const badgeFont = Math.floor(30 * Math.min(1, (badge - 12) / pen.measureText(role).width));
  const codeRoom = width - badge - 2 * GAP;
  useFont(pen, 700, 42);
  const font = Math.floor(42 * Math.min(1, codeRoom / codeWidth(pen, code), PAIR_HEADING / heightOf(pen).total));
  useFont(pen, 700, font);
  const left = Math.round(centre - (badge + 2 * GAP + codeWidth(pen, code)) / 2);
  const { ascent, total } = heightOf(pen);
  pen.fillText(code, left + badge + 2 * GAP, PAIR_EDGE + (PAIR_HEADING - total) / 2 + ascent);
  pen.fillRect(left, PAIR_EDGE, badge, PAIR_HEADING);
  pen.fillStyle = '#ffffff';
  if (role === 'ITEM') {
    pen.fillRect(left + 3, PAIR_EDGE + 3, badge - 6, PAIR_HEADING - 6);
    pen.fillStyle = '#000000';
  }
  useFont(pen, 700, badgeFont);
  pen.textAlign = 'center';
  pen.fillText(role, left + badge / 2, PAIR_EDGE + (PAIR_HEADING + badgeFont * CAPITAL) / 2);
  pen.textAlign = 'start';
  pen.fillStyle = '#000000';

  const { data, size } = encodeLabel(labelAddress(publicUrl, code));
  const space = PICTURE_WIDTH - 2 * PAIR_EDGE - PAIR_HEADING - PAIR_NAME;
  const square = Math.floor(space / size);
  drawSquares(pen, data, Math.floor(centre - size * square / 2), PAIR_EDGE + PAIR_HEADING + Math.floor((space - size * square) / 2), square);
}

function drawPairName(pen: Pen, centre: number, width: number, name: string, slot?: SlotMap, shared = false) {
  const top = PICTURE_WIDTH - PAIR_EDGE - PAIR_NAME;
  if (slot) return drawSlot(pen, slot, centre - width / 2, top, width, PAIR_NAME, shared);
  const lines = pairedLines(pen, name, width, shared);
  const metrics = pen.measureText(lines.join(''));
  const above = metrics.actualBoundingBoxAscent;
  const lineHeight = PAIR_NAME / lines.length;
  pen.save();
  pen.textAlign = 'center';
  pen.translate(centre, top);
  const height = above + metrics.actualBoundingBoxDescent;
  const scale = Math.min(1, lineHeight / (height || 1));
  pen.scale(scale, scale);
  const y = (lineHeight / scale - height) / 2 + above;
  lines.forEach((line, at) => pen.fillText(line, 0, y + at * lineHeight / scale));
  pen.restore();
}

const nameKey = (name: string) => name.replace(/\s/g, '').toLowerCase();

function drawPair(pen: Pen, bin: LabelContent, item: Reference, publicUrl: string) {
  const { width, height } = pen.canvas;
  const half = 40 * DOTS_PER_MM;
  const name = bin.slotMap?.name ?? bin.name;
  const shared = nameKey(name) === nameKey(item.name);
  pen.fillRect(width / 2 - 1, PAIR_EDGE, 2, height - 2 * PAIR_EDGE - (shared ? PAIR_NAME + GAP : 0));
  drawPairCode(pen, width / 4, half, bin.slotMap ? 'SLOT' : 'BIN', bin.code, publicUrl);
  drawPairCode(pen, 3 * width / 4, half, 'ITEM', item.code, publicUrl);
  if (shared) {
    drawPairName(pen, width / 2, width - 2 * PAIR_EDGE, name, bin.slotMap, true);
  } else {
    drawPairName(pen, width / 4, half, name, bin.slotMap);
    drawPairName(pen, 3 * width / 4, half, item.name);
  }
}

function drawPole(pen: Pen, { code, name }: LabelContent, publicUrl: string, bars: Uint8ClampedArray) {
  const { width, height } = pen.canvas;
  const qr = encode(labelAddress(publicUrl, code), { ecc: 'M', border: QUIET_MODULES });
  const inner = qr.size - 2 * QUIET_MODULES;
  const dot = Math.min(4, Math.floor((height - 2 * EDGE) / (inner * 3 + 2 * QUIET_MODULES)));
  if (dot < 1) throw new Error('The address is too long for a pole label.');
  const step = (inner + QUIET_MODULES) * dot;
  const top = Math.floor((height - qr.size * dot) / 2);
  for (const offset of [-step, 0, step]) drawSquares(pen, qr.data, MARGIN, top + offset, dot);

  const qrEnd = MARGIN + (qr.size - QUIET_MODULES) * dot;
  const module = Math.floor((width - qrEnd - MARGIN) / (bars.length + 20));
  const left = Math.floor((width - MARGIN + qrEnd - bars.length * module) / 2);
  const band = 92;
  const barHeight = (height - band) / 2 - EDGE;
  for (const [index, pixel] of bars.entries()) {
    if (pixel !== 0) continue;
    const x = left + index * module;
    pen.fillRect(x, EDGE, module, barHeight);
    pen.fillRect(x, height - EDGE - barHeight, module, barHeight);
  }
  const x = qrEnd + QUIET_MODULES * dot + GAP;
  const room = width - MARGIN - x;
  const codeRoom = room * 0.45;
  useFont(pen, 700, 60);
  useFont(pen, 700, Math.floor(60 * Math.min(1, codeRoom / codeWidth(pen, code))));
  const { ascent, total } = heightOf(pen);
  pen.fillText(code, x, (height - total) / 2 + ascent);
  const start = x + codeRoom + 2 * GAP;
  const nameRoom = width - MARGIN - start;
  const { size, lines } = fitName(pen, name, nameRoom, 38, 2);
  lines.forEach((line, i) => pen.fillText(line, start, height / 2 + size * 0.32 + (i - (lines.length - 1) / 2) * (size + 1)));
}

interface Fit {
  largest?: number;
  smallest?: number;
  /** The largest letters at which a word may go on in the next line. */
  splitAt?: number;
  /** The most for a name alone. */
  lines?: number;
}

/**
 * All names at one size, as large as they fit, with even lines. The map stands beside the slot's name, or above it where
 * there is no room beside it. A line goes between two names.
 */
function fitNames(
  pen: Pen, text: string | SlotMap, width: number, height: number,
  { largest = Math.ceil(height / CAPITAL), smallest = 22, splitAt = 32, lines: most = 6 }: Fit = {},
) {
  const slot = typeof text === 'string' ? undefined : text;
  const names = (typeof text === 'string' ? text.split(/\n(?=[^\n]*$)/) : [text.bin, text.name]).map((part) => part.trim().replace(/\s+/g, ' '));
  useFont(pen, 700, smallest);
  const beside = slot && pen.measureText(slot.name).width + 1.8 * smallest + GAP <= width;
  const words = names.flatMap(wordsOf).map(({ text }) => text);
  const long = new Set(words.filter((word) => !isEastern(word) && pen.measureText(word).width > width));
  // Those can go on anywhere, so one of them does not make all letters small.
  useFont(pen, 700, splitAt * 0.75);
  for (const word of words) if (isEastern(word) && pen.measureText(word).width > width) long.add(word);
  const fit = (size: number, limit = most) => {
    useFont(pen, 700, size);
    const side = Math.max(36, Math.round(size * 0.9));
    const space = Math.max(GAP, Math.round(size * 0.14));
    let complete = true;
    const rows = names.flatMap((part, index) => {
      const map = !!slot && index === 1;
      const others = names.length === 1 ? 0 : !slot ? 1 : beside ? 2 : 4;
      const room = map && beside ? width - side - space : width;
      const allowed = (map && beside) || /^Level \d+$/i.test(part) ? 1 : index === 0 ? most - others : slot ? most - 4 : 3;
      const lines = wrap(pen, part, room, Math.min(limit, allowed));
      const words = wordsOf(part).map(({ text }) => text);
      const isSplit = size <= splitAt && words.some((word) => long.has(word)) &&
        words.every((word) => long.has(word) || pen.measureText(word).width <= room);
      if (isSplit ? !part.endsWith(lines.at(-1)!) : !isWhole(pen, lines, part, room)) complete = false;
      if (map && !beside) lines.unshift('');
      return lines.map((text, i) => {
        const metrics = pen.measureText(text);
        const icon = map && i === 0 ? side : 0;
        const iconTop = icon ? Math.round((icon + size * CAPITAL) / 2) : 0;
        const above = Math.max(metrics.actualBoundingBoxAscent, iconTop);
        const below = Math.max(metrics.actualBoundingBoxDescent, icon - iconTop);
        return { text, above, below, icon, iconTop, width: metrics.width, isSecond: index === 1 };
      });
    });
    const second = rows.findIndex(({ isSecond }) => isSecond);
    // As far from the letters above as from those below, and clear of what hangs down.
    const gap = Math.ceil(pen.measureText('gjpqy').actualBoundingBoxDescent) + 3;
    const across = second > 0 ? 2 * gap + RULE + Math.ceil(rows[second]!.above) : 0;
    const steps = rows.length - (second > 0 ? 2 : 1);
    const above = rows[0]?.above ?? 0;
    const ends = above + across + (rows.at(-1)?.below ?? 0);
    const clearance = Math.max(0, ...rows.slice(1).map((row, i) => i + 1 === second ? 0 : rows[i]!.below + row.above));
    const minimumStep = Math.ceil(clearance + size * 0.14);
    const availableStep = Math.floor((height - ends) / Math.max(1, steps));
    const step = Math.min(availableStep, Math.max(minimumStep, Math.round(size * 1.2)));
    const baselines = rows.map((_, i) => second > 0 && i >= second ? (i - 1) * step + across : i * step);
    const rule = second > 0 ? baselines[second - 1]! + gap : undefined;
    const hasRoom = ends + minimumStep * steps <= height;
    return { slot, size, space, rows, baselines, rule, above, used: ends + step * steps, hasRoom, fits: complete && hasRoom };
  };
  let best = fit(smallest);
  while (best.size < largest) {
    const trial = fit(Math.ceil((best.size + largest) / 2));
    if (trial.fits) best = trial;
    else largest = trial.size - 1;
  }
  for (let limit = most - 1; !best.hasRoom && limit > 0; limit--) best = fit(smallest, limit);
  return best;
}

function drawNames(
  pen: Pen, { slot, size, space, rows, baselines, rule, above }: ReturnType<typeof fitNames>, x: number, y: number, width: number, isCentred = false,
) {
  useFont(pen, 700, size);
  const top = Math.round(y + above);
  if (rule !== undefined) pen.fillRect(isCentred ? x + GAP - 2 : x, top + rule, isCentred ? width - 2 * GAP + 4 : width, RULE);
  for (const [i, row] of rows.entries()) {
    const gap = row.icon && row.text ? space : 0;
    const left = isCentred ? Math.round(x + (width - row.width - row.icon - gap) / 2) : x;
    const line = top + baselines[i]!;
    if (row.icon && slot) drawSlotMap(pen, slot, left, line - row.iconTop, row.icon);
    if (row.text) pen.fillText(row.text, left + row.icon + gap, line);
  }
}

export function labelHeading({ code, labelSerial }: LabelContent, length: LabelLength) {
  if (!labelSerial) return code.toUpperCase();
  const letters = lettersOf(labelSerial);
  const limit = length === SMALL_LENGTH ? 17 : 15;
  return letters.length <= limit ? labelSerial : `${letters.slice(0, 4).join('')}…${letters.slice(-4).join('')}`;
}

function drawShelfMap(pen: Pen, { levels, level, look, doors }: ShelfMap, room: number, height: number) {
  const width = Math.min(40, room - 2 * GAP);
  if (width < 26) return;
  const x = Math.floor((room - width) / 2);
  const y = (height - 32) / 2;
  if (levels > 5) {
    const number = (n: number, middle: number) => {
      const text = String(n);
      const m = pen.measureText(text);
      pen.fillText(text, Math.round((room - m.width) / 2), Math.round(middle + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2));
    };
    useFont(pen, 700, level ? 16 : 21);
    if (level) {
      number(level, y + 7);
      pen.fillRect(x, y + 15, width, 2);
    }
    number(levels, y + (level ? 25 : 16));
    return;
  }
  pen.fillRect(x, y, width, 32);
  pen.fillStyle = '#000000';
  const cupboard = look === 'built-in';
  const door = cupboard && doors.length ? 8 : 0;
  const left = x + 2 + door;
  const span = width - 4 - door;
  const rail = look === 'steel' ? 3 : 2;
  const lip = look === 'wire' ? 2 : 0;
  const row = (n: number) => y + 2 + Math.round((levels - n) * (cupboard ? 26 : 24) / levels);
  pen.fillRect(left + lip, y + 2, rail, 28);
  pen.fillRect(left + span - lip - rail, y + 2, rail, 28);
  for (let n = 0; n <= levels; n++) {
    pen.fillRect(left, row(n), span, n && n === level ? row(n - 1) - row(n) : 2);
  }
  if (door) for (const { from, to } of doors) {
    const top = row(to) + (to === levels ? 0 : 2);
    const h = row(from - 1) + (from === 1 ? 2 : 0) - top;
    pen.fillRect(x + 2, top, 6, h);
    if (h >= 9) {
      pen.fillStyle = '#ffffff';
      pen.fillRect(x + 4, top + Math.floor(h / 2) - 2, 2, 4);
      pen.fillStyle = '#000000';
    }
  }
}

function drawDrawerMap(pen: Pen, { rows, position }: DrawerMap, room: number, height: number, barWidth: number) {
  const places = drawerPlaces(rows);
  const at = places.findIndex(row => row.includes(position));
  if (at < 0 || room < 26 + 2 * GAP) return;
  const tower = isTower(rows);
  const width = Math.min(tower ? 24 : 40, room - 2 * GAP);
  const x = Math.floor((room - width) / 2);
  const y = (height - 32) / 2;
  const total = rows.reduce((sum, row) => sum + row.height, 0);
  const columns = rows[at]!.columns;
  useFont(pen, 700, position.length > 2 ? 19 : 24);
  const m = pen.measureText(position);
  pen.fillText(position, Math.round(barWidth - (room + m.width) / 2), Math.round((height + m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2));
  if (rows.length > 8 || columns > 8) return;
  pen.fillRect(x, y, width, 32);
  pen.fillStyle = '#000000';
  pen.fillRect(x + 2, y + 2, width - 4, 28);
  const dense = rows.some(row => row.height * 26 / total < 5 || row.columns * 5 > width - 6);
  if (dense) {
    pen.fillStyle = '#ffffff';
    pen.fillRect(x + 4, y + 4, width - 8, 24);
    pen.fillStyle = '#000000';
    const column = places[at]!.indexOf(position);
    const above = rows.slice(0, at).reduce((sum, row) => sum + row.height, 0);
    const w = Math.max(4, Math.round((width - 12) / columns));
    const h = Math.max(4, Math.round(20 * rows[at]!.height / total));
    const left = x + 6 + Math.round((width - 12 - w) * column / Math.max(1, columns - 1));
    const top = y + 6 + Math.round((20 - h) * above / Math.max(1, total - rows[at]!.height));
    pen.fillRect(left, top, w, h);
    return;
  }
  pen.fillStyle = '#ffffff';
  let units = 0;
  for (const [r, row] of rows.entries()) {
    const top = y + 4 + Math.round(26 * units / total);
    units += row.height;
    const bottom = y + 2 + Math.round(26 * units / total);
    const edge = (i: number) => x + 4 + Math.round((width - 6) * i / row.columns);
    for (const [c, place] of places[r]!.entries()) {
      if (place !== position) pen.fillRect(edge(c), top, edge(c + 1) - edge(c) - 2, bottom - top);
    }
  }
}

function drawBarCode(pen: Pen, printed: string, width: number, height: number, size: number, map?: ShelfMap | DrawerMap) {
  pen.fillRect(0, 0, width, height);
  pen.fillStyle = '#ffffff';
  useFont(pen, 700, size);
  useFont(pen, 700, Math.floor(size * Math.min(1, (width - 2 * GAP) / codeWidth(pen, printed))));
  const metrics = pen.measureText(printed);
  const baseline = Math.round((height + metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2);
  const left = Math.round((width - metrics.width) / 2);
  pen.fillText(printed, left, baseline);
  if (map && 'rows' in map) drawDrawerMap(pen, map, left, height, width);
  else if (map) drawShelfMap(pen, map, left, height);
  pen.fillStyle = '#000000';
}

/** Ten white modules stay on both sides. Without that room the bars are of no use. */
function drawBars(pen: Pen, bars: Uint8ClampedArray, middle: number, room: number, top: number, height: number, dots = 2) {
  const left = Math.max(10 * dots, Math.round(middle - bars.length * dots / 2));
  if (left + (bars.length + 10) * dots > room) return;
  bars.forEach((pixel, at) => pixel === 0 && pen.fillRect(left + dots * at, top, dots, height));
}

/** Centred in a square, with its white border. */
function drawCodeIn(pen: Pen, text: string, left: number, top: number, side: number, largest: number) {
  const { data, size } = encode(text, { ecc: 'M', border: QUIET_MODULES });
  const square = Math.min(largest, Math.floor(side / size));
  if (square < 3) throw new Error('The address is too long for this label.');
  const inset = Math.floor((side - size * square) / 2);
  drawSquares(pen, data, left + inset, top + inset, square);
}

const isUnnamed = ({ name, code, slotMap }: LabelContent) => !slotMap && (!name.trim() || (name === 'Bin' && code.startsWith('bin-')));

function drawSmall(pen: Pen, thing: LabelContent, publicUrl: string, bars: Uint8ClampedArray | undefined, size: typeof SMALL) {
  const { width } = pen.canvas;
  drawBarCode(pen, labelHeading(thing, SMALL_LENGTH), width, size.bar, size.code, size === SMALL ? thing.shelfMap ?? thing.drawerMap : undefined);
  if (bars) drawBars(pen, bars, width / 2, width, size.bar, size.bars, size.barDots);
  drawCodeIn(pen, thing.printerCode ?? labelAddress(publicUrl, thing.code), size.qrLeft, size.qrTop, size.qr, size.square);

  pen.save();
  pen.scale(size.names, size.names);
  const height = pen.canvas.height / size.names;
  const start = GAP - 1;
  const room = Math.floor(size.qrLeft / size.names) - GAP - 3;
  if (isUnnamed(thing)) {
    pen.fillRect(start + GAP, height - 46, room - 2 * GAP, RULE);
  } else {
    const top = Math.ceil((size.bar + size.bars) / size.names) + GAP;
    const space = height - MARGIN - top;
    const names = fitNames(pen, thing.slotMap ?? thing.name, room - 4, space);
    drawNames(pen, names, start + 2, top + (space - names.used) / 2, room - 4, true);
  }
  pen.restore();
}

function drawBig(pen: Pen, thing: LabelContent, publicUrl: string, bars?: Uint8ClampedArray) {
  const { height } = pen.canvas;
  const { column, bar, qr } = BIG;
  drawBarCode(pen, labelHeading(thing, BIG_LENGTH), column, bar, BIG.code, thing.shelfMap ?? thing.drawerMap);
  drawCodeIn(pen, thing.printerCode ?? labelAddress(publicUrl, thing.code), Math.round((column - qr) / 2), bar, qr, 9);
  if (bars) drawBars(pen, bars, column / 2, BIG.names, bar + qr, BIG.bars);

  const { names: left, room } = BIG;
  if (isUnnamed(thing)) pen.fillRect(left, 262, room, RULE);
  const tag = thing.assetTag ? { size: 46, step: 62 } : { size: 0, step: 0 };
  const space = height - 2 * BIG.edge - tag.step;
  const names = isUnnamed(thing) ? undefined
    : fitNames(pen, thing.slotMap ?? thing.name, room, space, { largest: 135, smallest: 34, splitAt: 64, lines: 8 });
  const top = names ? (height - names.used - tag.step) / 2 : 0;
  if (names) drawNames(pen, names, left, top, room);
  if (!tag.size) return;
  useFont(pen, 700, tag.size);
  pen.fillText(cut(pen, thing.assetTag, room), left, names ? Math.round(top + names.used + tag.step) : height - 2 * BIG.edge);
}

function startPicture(canvas: PictureCanvas, width: number, height: number) {
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext('2d', { willReadFrequently: true })!;
  pen.fillStyle = '#ffffff';
  pen.fillRect(0, 0, width, height);
  pen.fillStyle = '#000000';
  return pen;
}

function blackAndWhite(pen: Pen) {
  const image = pen.getImageData(0, 0, pen.canvas.width, pen.canvas.height);
  const { data } = image;
  for (let at = 0; at < data.length; at += 4) data[at] = data[at + 1] = data[at + 2] = data[at]! < 128 ? 0 : 255;
  pen.putImageData(image, 0, 0);
}

export const tapeSize = (length: LabelLength) => length === SMALL_LENGTH
  ? { width: PICTURE_WIDTH, height: SMALL_LENGTH * DOTS_PER_MM }
  : { width: BIG_LENGTH * DOTS_PER_MM, height: PICTURE_WIDTH };

export function customCode(qr: string, host: string) {
  if ('text' in parseScan(qr, host) && !readId(qr)) return qr;
  return /^https?:\/\//i.test(qr) ? `${qr}#custom` : `Text: ${qr}`;
}

export function drawCustom(canvas: PictureCanvas, { heading, text, qr }: CustomLabel, length: LabelLength, dpi?: 203 | 300) {
  const big = !dpi && length === BIG_LENGTH;
  const size = dpi ? ZEBRA[dpi] : SMALL;
  const { width, height } = dpi ? { width: zebraWidth(dpi), height: dpi } : tapeSize(length);
  const pen = startPicture(canvas, width, height);
  const { bar, code } = big ? BIG : size;
  const column = big && qr ? BIG.column : width;
  const scale = big ? 1.5 : size.names;
  let font = code;
  for (; ; font--) {
    if (font < 16 * size.names) throw new Error('Heading is too long for this size.');
    useFont(pen, 700, font);
    const metrics = pen.measureText(heading);
    if (metrics.width <= column - 2 * GAP && metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent <= bar - 4) break;
  }
  drawBarCode(pen, heading, column, bar, font);
  if (qr) {
    const side = big ? BIG.qr : Math.min(size.qr, height - bar, width - size.qrLeft);
    drawCodeIn(pen, qr, big ? Math.round((column - side) / 2) : size.qrLeft,
      bar + Math.floor((height - bar - side) / 2), side, big ? 9 : size.square);
  }
  const left = big && qr ? BIG.names : MARGIN;
  const top = big && qr ? MARGIN : bar + GAP;
  const room = (qr && !big ? size.qrLeft : width) - left - MARGIN;
  const space = height - top - MARGIN;
  const parts = text.split(/\r?\n/);
  const minimum = Math.ceil(22 * scale);
  useFont(pen, 700, minimum);
  const whole = parts.flatMap(wordsOf).filter(({ text }) => !isEastern(text) && pen.measureText(text).width <= room);
  const fit = (size: number) => {
    useFont(pen, 700, size);
    if (whole.some(({ text }) => pen.measureText(text).width > room)) return;
    const lines = parts.flatMap((part) => part.trim() ? wrap(pen, part, room, 12, true) : ['']);
    const metrics = lines.map((line) => pen.measureText(line));
    if (metrics.some((m) => m.width > room)) return;
    const above = Math.max(...metrics.map((m) => m.actualBoundingBoxAscent));
    const below = Math.max(...metrics.map((m) => m.actualBoundingBoxDescent));
    const step = Math.ceil(above + below + size * 0.2);
    const used = above + below + (lines.length - 1) * step;
    if (used > space) return;
    const start = Math.round(top + (space - used) / 2 + above);
    return { lines, start, step, size, metrics };
  };
  let best = fit(minimum);
  if (!best) throw new Error('Text is too long for this size.');
  let largest = big ? 135 : Math.ceil(space / CAPITAL);
  while (best.size < largest) {
    const next = Math.ceil((best.size + largest) / 2);
    const trial = fit(next);
    if (trial) best = trial;
    else largest = next - 1;
  }
  const { lines, start, step, metrics } = best;
  useFont(pen, 700, best.size);
  lines.forEach((line, i) => pen.fillText(line, left + Math.round((room - metrics[i]!.width) / 2), start + i * step));
  blackAndWhite(pen);
}

/** Draws the label as it is read. Every dot is black or white. The bars are those of its code, and only a shared label has none. */
export function drawLabel(
  canvas: PictureCanvas, thing: LabelContent, publicUrl: string, length: LabelLength, bars?: Uint8ClampedArray, pole = false,
) {
  const { width, height } = tapeSize(length);
  const pen = startPicture(canvas, width, height);
  if (length === SMALL_LENGTH) drawSmall(pen, thing, publicUrl, bars, SMALL);
  else if (pole && bars) drawPole(pen, thing, publicUrl, bars);
  else if (thing.consumable) drawPair(pen, thing, thing.consumable, publicUrl);
  else drawBig(pen, thing, publicUrl, bars);
  blackAndWhite(pen);
}

/** A 2 × 1 inch label has less height than a Small one, so it has its own measures. */
export function drawZebra(canvas: PictureCanvas, thing: LabelContent, publicUrl: string, dpi: 203 | 300, bars?: Uint8ClampedArray): void {
  const pen = startPicture(canvas, zebraWidth(dpi), dpi);
  drawSmall(pen, thing, publicUrl, bars, ZEBRA[dpi]);
  blackAndWhite(pen);
}

function pack(canvas: PictureCanvas, rotate: boolean): string {
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
  const picture = new Uint8Array((width * height) / 8);
  const rows = rotate ? width : height;
  const columns = rotate ? height : width;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const pixel = rotate ? (height - 1 - column) * width + row : row * width + column;
      if (data[pixel * 4]! >= 128) picture[(row * columns + column) >> 3]! |= 0x80 >> (column & 7);
    }
  }
  let text = '';
  for (let at = 0; at < picture.length; at += 0x3000) text += btoa(String.fromCharCode(...picture.subarray(at, at + 0x3000)));
  return text;
}

/** The Small label already reads across the tape. A Big one starts with its left side, because black can run over the first cut only. */
export const readPicture = (canvas: PictureCanvas): string => pack(canvas, canvas.width !== PICTURE_WIDTH);
export const readZebra = (canvas: PictureCanvas): string => pack(canvas, false);
