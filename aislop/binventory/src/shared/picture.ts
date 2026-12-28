import { encode } from 'uqr';
import { ID_CHARACTERS } from './codes.js';
import { encodeLabel, labelAddress, QUIET_MODULES } from './label.js';
import { BIG_LENGTH, SMALL_LENGTH } from './printers.js';
import { DOTS_PER_MM, PICTURE_WIDTH, type LabelLength, type LabelPair } from './printing.js';
import { slotsOf, type Split } from './slots.js';
import { isPart, type Reference, type Thing } from './types.js';
import { zebraWidth } from './zpl.js';

const LARGEST_SQUARE = 8;
const MARGIN = 12;
/** Kept white at both edges of the tape, because the tape may run a little to one side. */
const EDGE = 24;
const GAP = 8;
/** White at both ends of the Big label of a slot. */
const SLOT_EDGE = 4 * DOTS_PER_MM;
/** A Small label from the top: the black bar with the code, the bars that hang from it, and the QR code with its border in the corner. */
const SMALL = { bar: 42, code: 37, bars: 12, qr: 165, qrLeft: 234 };
/** Between two names. */
const RULE = 3;
const PAIR_EDGE = 5 * DOTS_PER_MM;
const PAIR_HEADING = 38;
const PAIR_NAME = 60;
/** On a Big label, so that the code above stays the largest. */
const LARGEST_NAME = 61;
export const FONT = '"Barlow Semi Condensed", "Arial Narrow", system-ui, sans-serif';
/** Height of a capital letter in the label font. */
const CAPITAL = 0.7;
const LINE = 1.08;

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

/** What the printer page and the form know about a label, also before the thing exists. */
export type LabelContent = Pick<Thing, 'code' | 'name' | 'assetTag'> & {
  consumable?: Reference;
  slotMap?: SlotMap;
  printerCode?: string;
};
export type LabelDesign = LabelPair | 'pole' | undefined;

export type LabelSource = Pick<Thing, 'type' | 'tier' | 'slot' | 'path' | 'name' | 'assetTag' | 'code' | 'drawer' | 'drawerSize'>;

export function labelOf(thing: LabelSource, design?: LabelDesign): LabelContent {
  const pair = design && design !== 'pole' ? design : undefined;
  if (!pair && !isPart(thing)) return thing;
  const fromItem = pair && thing.type === 'consumable';
  const part = fromItem ? thing.path.at(-1) : thing;
  const parent = thing.path.at(fromItem ? -2 : -1);
  const label = pair
    ? { ...pair.bin, assetTag: '', consumable: pair.consumable }
    : { ...thing, name: `${parent!.name}\n${thing.name}` };
  if (!part?.slot || !parent?.split || label.code !== part.code) return label;
  return { ...label, slotMap: { split: parent.split, position: part.slot, name: part.name, bin: parent.name } };
}

const useFont = (pen: Pen, weight: number, size: number) => (pen.font = `${weight} ${size}px "Label code", ${FONT}`);

function cut(pen: Pen, text: string, width: number, suffix = '…'): string {
  if (pen.measureText(text).width <= width) return text;
  const letters = [...text];
  let kept = 0;
  let end = letters.length;
  while (kept + 1 < end) {
    const middle = Math.floor((kept + end) / 2);
    if (pen.measureText(letters.slice(0, middle).join('') + suffix).width <= width) kept = middle;
    else end = middle;
  }
  return letters.slice(0, kept).join('').trimEnd() + suffix;
}

/** A word that is wider than a line goes on in the next one, after a hyphen. */
function wrap(pen: Pen, text: string, width: number, most: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  while (words.length > 0 && lines.length < most) {
    let line = words.shift()!;
    while (words.length > 0 && pen.measureText(`${line} ${words[0]}`).width <= width) line += ` ${words.shift()}`;
    const isLast = lines.length === most - 1;
    if (isLast && words.length > 0) line += ` ${words.join(' ')}`;
    const part = cut(pen, line, width, isLast ? '…' : '-');
    if (part !== line && !isLast) words.unshift(line.slice(part.length - 1));
    lines.push(part);
  }
  return lines;
}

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

const qrOf = (thing: LabelContent, publicUrl: string) => encodeLabel(thing.printerCode ?? labelAddress(publicUrl, thing.code));

function fitName(pen: Pen, text: string, width: number, largest: number, most: number) {
  const whole = text.trim().replace(/\s+/g, ' ');
  const minimum = Math.ceil(largest * 0.65);
  for (let size = largest; ; size = Math.max(minimum, size - 2)) {
    useFont(pen, 600, size);
    const lines = wrapLines(pen, text, width, most);
    if (size === minimum || lines.join(' ') === whole) return { size, lines };
  }
}

function drawCodeAndName(pen: Pen, { width, height }: PictureCanvas, thing: LabelContent, publicUrl: string) {
  const { data, size } = qrOf(thing, publicUrl);
  const square = Math.min(LARGEST_SQUARE, Math.floor(height / size));
  drawSquares(pen, data, MARGIN, Math.floor((height - size * square) / 2), square);

  const left = MARGIN + size * square + GAP;
  const room = width - left - MARGIN - GAP;
  useFont(pen, 700, 139);
  const codeSize = Math.min(139, Math.floor((139 * room) / codeWidth(pen, thing.code)));
  const tagSize = Math.round(LARGEST_NAME * 0.75);
  const free = height - 2 * EDGE - codeSize * CAPITAL - (thing.assetTag ? tagSize * LINE : 0);
  const most = Math.min(4, Math.floor((free - LARGEST_NAME * 0.6) / (LARGEST_NAME * LINE)));
  const { size: nameSize, lines } = fitName(pen, thing.name, room, LARGEST_NAME, most);

  const total = height - 2 * EDGE - free + nameSize * (0.6 + lines.length * LINE);
  let y = (height - total) / 2 + codeSize * CAPITAL;
  useFont(pen, 700, codeSize);
  pen.fillText(thing.code, left, y);
  y += nameSize * 0.6;
  useFont(pen, 600, nameSize);
  for (const line of lines) {
    y += nameSize * LINE;
    pen.fillText(line, left, y - nameSize * 0.25);
  }
  if (thing.assetTag) {
    useFont(pen, 600, tagSize);
    pen.fillText(cut(pen, thing.assetTag, room), left, y + tagSize * LINE - tagSize * 0.25);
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

function drawSlotLabel(pen: Pen, code: string, slot: SlotMap, publicUrl: string) {
  const { width, height } = pen.canvas;
  const { data, size } = encodeLabel(labelAddress(publicUrl, code));
  const square = Math.min(LARGEST_SQUARE, Math.floor((height - 2 * PAIR_EDGE) / size));
  drawSquares(pen, data, SLOT_EDGE, Math.floor((height - size * square) / 2), square);
  const start = SLOT_EDGE + size * square + GAP;
  const room = width - start - SLOT_EDGE;
  useFont(pen, 700, 90);
  const codeSize = Math.floor(90 * Math.min(1, room / codeWidth(pen, code)));
  useFont(pen, 700, codeSize);
  const { ascent, total } = heightOf(pen);
  const names = fitNames(pen, slot, room, height - 2 * PAIR_EDGE - total - 3 * GAP, { largest: LARGEST_NAME, binLines: 6 });
  const top = Math.floor((height - total - 3 * GAP - names.used) / 2);
  useFont(pen, 700, codeSize);
  pen.fillText(code, start, top + ascent);
  drawNames(pen, names, start, top + total + 3 * GAP);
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
  binLines?: number;
  /** Draws a line between the two names. */
  isRuled?: boolean;
}

/** All names at one size, with even lines. The map stands beside the slot's name, or above it where there is no room beside it. */
function fitNames(
  pen: Pen, text: string | SlotMap, width: number, height: number, { largest = Math.ceil(height / CAPITAL), binLines = 2, isRuled = false }: Fit = {},
) {
  const slot = typeof text === 'string' ? undefined : text;
  const names = (typeof text === 'string' ? text.split('\n', 2) : [text.bin, text.name]).map((part) => part.trim().replace(/\s+/g, ' '));
  const limit = width - 4;
  const minimum = 22;
  useFont(pen, 700, minimum);
  const beside = slot && pen.measureText(slot.name).width + 40 + GAP <= limit;
  const long = new Set(names.flatMap((part) => part.split(' ')).filter((word) => pen.measureText(word).width > limit));
  const fit = (size: number) => {
    useFont(pen, 700, size);
    const side = Math.max(36, Math.min(56, Math.round(size * 0.9)));
    let complete = true;
    const rows = names.flatMap((part, index) => {
      const map = !!slot && index === 1;
      const most = (map && beside) || /^Level \d+$/i.test(part) ? 1
        : slot ? (map ? 2 : isRuled && beside ? 4 : binLines)
        : names.length === 1 ? 6 : isRuled && index === 0 ? 5 : 3;
      const room = map && beside ? limit - side - GAP : limit;
      const lines = wrap(pen, part, room, most);
      const words = part.split(' ');
      const isSplit = size <= 32 && words.some((word) => long.has(word)) &&
        words.every((word) => long.has(word) || pen.measureText(word).width <= room);
      if (isSplit ? !part.endsWith(lines.at(-1)!) : lines.join(' ') !== part) complete = false;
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
    const second = isRuled ? rows.findIndex(({ isSecond }) => isSecond) : -1;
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
    return { slot, size, rows, baselines, rule, above, used: ends + step * steps, fits: complete && ends + minimumStep * steps <= height };
  };
  let best = fit(minimum);
  while (best.size < largest) {
    const trial = fit(Math.ceil((best.size + largest) / 2));
    if (trial.fits) best = trial;
    else largest = trial.size - 1;
  }
  return best;
}

/** From the top left corner, or centred in a width. */
function drawNames(pen: Pen, { slot, size, rows, baselines, rule, above }: ReturnType<typeof fitNames>, x: number, y: number, width?: number) {
  useFont(pen, 700, size);
  if (rule !== undefined && width) pen.fillRect(x + GAP, Math.round(y + above) + rule, width - 2 * GAP, RULE);
  for (const [i, row] of rows.entries()) {
    const space = row.icon && row.text ? GAP : 0;
    const left = width === undefined ? x : Math.round(x + (width - row.width - row.icon - space) / 2);
    const line = Math.round(y + above) + baselines[i]!;
    if (row.icon && slot) drawSlotMap(pen, slot, left, line - row.iconTop, row.icon);
    if (row.text) pen.fillText(row.text, left + row.icon + space, line);
  }
}

function drawSmall(pen: Pen, { name, code, slotMap, printerCode }: LabelContent, publicUrl: string, bars?: Uint8ClampedArray) {
  const { width, height } = pen.canvas;
  const printed = code.toUpperCase();
  pen.fillRect(0, 0, width, SMALL.bar);
  pen.fillStyle = '#ffffff';
  useFont(pen, 700, SMALL.code);
  const metrics = pen.measureText(printed);
  const baseline = Math.round((SMALL.bar + metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2);
  pen.fillText(printed, Math.round((width - metrics.width) / 2), baseline);
  pen.fillStyle = '#000000';
  const barsLeft = width / 2 - (bars?.length ?? 0);
  // Ten white modules on both sides, or the bars are of no use.
  if (barsLeft >= 20) bars?.forEach((pixel, at) => pixel === 0 && pen.fillRect(barsLeft + 2 * at, SMALL.bar, 2, SMALL.bars));

  const qr = encode(printerCode ?? labelAddress(publicUrl, code), { ecc: 'M', border: QUIET_MODULES });
  const square = Math.min(5, Math.floor(SMALL.qr / qr.size));
  if (square < 3) throw new Error('The address is too long for a Small label.');
  const inset = Math.floor((SMALL.qr - qr.size * square) / 2);
  drawSquares(pen, qr.data, SMALL.qrLeft + inset, height - SMALL.qr + inset, square);

  const start = GAP - 1;
  const room = 223;
  if (!slotMap && (!name.trim() || (name === 'Bin' && code.startsWith('bin-')))) {
    pen.fillRect(start + GAP, 194, room - 2 * GAP, RULE);
  } else {
    const top = SMALL.bar + SMALL.bars + GAP;
    const space = height - MARGIN - top;
    const names = fitNames(pen, slotMap ?? name, room, space, { isRuled: true });
    drawNames(pen, names, start, top + (space - names.used) / 2, room);
  }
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

/** Draws the label as it is read. Every dot is black or white. The bars are for a Small label, and make a Big one a Pole label. */
export function drawLabel(canvas: PictureCanvas, thing: LabelContent, publicUrl: string, length: LabelLength, bars?: Uint8ClampedArray) {
  const { width, height } = tapeSize(length);
  const pen = startPicture(canvas, width, height);
  if (length === SMALL_LENGTH) drawSmall(pen, thing, publicUrl, bars);
  else if (bars) drawPole(pen, thing, publicUrl, bars);
  else if (thing.consumable) drawPair(pen, thing, thing.consumable, publicUrl);
  else if (thing.slotMap) drawSlotLabel(pen, thing.code, thing.slotMap, publicUrl);
  else drawCodeAndName(pen, canvas, thing, publicUrl);
  blackAndWhite(pen);
}

export function drawZebra(canvas: PictureCanvas, thing: LabelContent, publicUrl: string, dpi: 203 | 300): void {
  const width = zebraWidth(dpi);
  const pen = startPicture(canvas, width, dpi);
  const { data, size } = qrOf(thing, publicUrl);
  const square = Math.floor(dpi / size);
  const side = size * square;
  const x = Math.floor((dpi - side) / 4);
  drawSquares(pen, data, x, Math.floor((dpi - side) / 2), square);

  const left = x + side;
  const gap = Math.round(dpi / 12);
  const room = width - left - gap;
  useFont(pen, 700, dpi);
  const codeSize = Math.floor(dpi * Math.min(0.25, room / codeWidth(pen, thing.code)));
  useFont(pen, 700, codeSize);
  const { ascent, total } = heightOf(pen);
  const { size: nameSize, lines } = fitName(pen, thing.name, room, Math.round(dpi * 0.15), 3);
  const step = Math.round(nameSize * LINE);
  const top = Math.round((dpi - total - (lines.length ? gap + lines.length * step : 0)) / 2);
  lines.forEach((line, i) => pen.fillText(line, left, top + total + gap + i * step + Math.round(nameSize * CAPITAL)));
  useFont(pen, 700, codeSize);
  pen.fillText(thing.code, left, top + ascent);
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
      const pixel = rotate ? column * width + width - 1 - row : row * width + column;
      if (data[pixel * 4]! >= 128) picture[(row * columns + column) >> 3]! |= 0x80 >> (column & 7);
    }
  }
  let text = '';
  for (let at = 0; at < picture.length; at += 0x3000) text += btoa(String.fromCharCode(...picture.subarray(at, at + 0x3000)));
  return text;
}

/** The Small label already reads across the tape. */
export const readPicture = (canvas: PictureCanvas): string => pack(canvas, canvas.width !== PICTURE_WIDTH);
export const readZebra = (canvas: PictureCanvas): string => pack(canvas, false);
