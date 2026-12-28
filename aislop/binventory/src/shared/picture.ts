import { encode } from 'uqr';
import { ID_CHARACTERS } from './codes.js';
import { encodeLabel, labelAddress, QUIET_MODULES } from './label.js';
import { MINI_LENGTH } from './printers.js';
import { CODE_ONLY_LENGTH, DOTS_PER_MM, PICTURE_WIDTH, type LabelPair } from './printing.js';
import { slotsOf, type Split } from './slots.js';
import { isPart, type Reference, type Thing } from './types.js';
import { zebraWidth } from './zpl.js';

const LARGEST_SQUARE = 8;
const LARGEST_ALONE = 9;
/** Height that is always left for the code below, in dots. */
const SMALLEST_CODE = 55;
const MARGIN = 12;
/** Kept white at both edges of the tape, because the tape may run a little to one side. */
const EDGE = 24;
const GAP = 8;
const PAIR_EDGE = 5 * DOTS_PER_MM;
const PAIR_HEADING = 38;
const PAIR_NAME = 60;
/** A letter can reach this far past its measure, depending on how the browser rounds its shape to dots. */
const SPARE = 1;
export const FONT = '"Barlow Semi Condensed", "Arial Narrow", system-ui, sans-serif';
/** The first household can supply a private font for its short labels. */
export const CODE_FONT = '"Label code"';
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
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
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

const useFont = (pen: Pen, weight: number, size: number, font = FONT) => (pen.font = `${weight} ${size}px ${font}`);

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

function wrap(pen: Pen, text: string, width: number, most: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  while (words.length > 0 && lines.length < most) {
    let line = words.shift()!;
    while (words.length > 0 && pen.measureText(`${line} ${words[0]}`).width <= width) line += ` ${words.shift()}`;
    if (lines.length === most - 1 && words.length > 0) line += ` ${words.join(' ')}`;
    lines.push(cut(pen, line, width));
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

const codeWidth = (pen: Pen, code: string) => pen.measureText(code.replace(/-example$/, '-sample')).width;

function writeCode(pen: Pen, code: string, x: number, y: number) {
  if (code.endsWith('-example')) pen.fillText(code, x, y, codeWidth(pen, code));
  else pen.fillText(code, x, y);
}

const qrOf = (thing: LabelContent, publicUrl: string) => encodeLabel(thing.printerCode ?? labelAddress(publicUrl, thing.code));

/** The QR code with the code below it. */
function drawCode(pen: Pen, { width, height }: PictureCanvas, thing: LabelContent, publicUrl: string) {
  const { code } = thing;
  const { data, size } = qrOf(thing, publicUrl);
  const inner = size - 2 * QUIET_MODULES;
  const square = Math.min(
    LARGEST_ALONE,
    Math.floor(width / size),
    Math.floor((height - 2 * EDGE - SMALLEST_CODE) / (inner + QUIET_MODULES)),
  );
  const border = QUIET_MODULES * square;
  drawSquares(pen, data, Math.floor((width - size * square) / 2), EDGE - border, square);

  const top = EDGE + inner * square + border;
  const room = height - EDGE - top;
  const font = `${CODE_FONT}, ${FONT}`;
  useFont(pen, 700, 100, font);
  const highest = (100 * (room - 2 * SPARE)) / heightOf(pen).total;
  const widest = (100 * (width - 2 * EDGE - 2 * SPARE)) / codeWidth(pen, code);
  useFont(pen, 700, Math.floor(Math.min(highest, widest)), font);
  const { ascent, total } = heightOf(pen);
  writeCode(pen, code, (width - codeWidth(pen, code)) / 2, top + (room - total) / 2 + ascent);
}

function drawCodeAndName(pen: Pen, { width, height }: PictureCanvas, thing: LabelContent, publicUrl: string) {
  const { data, size } = qrOf(thing, publicUrl);
  const square = Math.min(LARGEST_SQUARE, Math.floor(height / size));
  drawSquares(pen, data, MARGIN, Math.floor((height - size * square) / 2), square);

  const left = MARGIN + size * square + GAP;
  const room = width - left - MARGIN - GAP;
  useFont(pen, 700, 139);
  const codeSize = Math.min(139, Math.floor((139 * room) / codeWidth(pen, thing.code)));
  const nameSize = Math.min(61, Math.round((width / DOTS_PER_MM) * 0.61));
  const tagSize = Math.round(nameSize * 0.75);
  const free = height - 2 * EDGE - codeSize * CAPITAL - (thing.assetTag ? tagSize * LINE : 0);
  useFont(pen, 600, nameSize);
  const lines = wrapLines(pen, thing.name, room, Math.min(4, Math.floor((free - nameSize * 0.6) / (nameSize * LINE))));

  const total = height - 2 * EDGE - free + nameSize * (0.6 + lines.length * LINE);
  let y = (height - total) / 2 + codeSize * CAPITAL;
  useFont(pen, 700, codeSize);
  writeCode(pen, thing.code, left, y);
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
  const first = letters[end] === ' ' || space < 0 ? fit : fit.slice(0, space);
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
  const size = Math.round(side * 0.66);
  useFont(pen, 700, size);
  const fitted = Math.max(30, Math.floor(size * Math.min(1, room / Math.max(1, pen.measureText(slot.name).width))));
  const small = Math.min(Math.round(side * 0.39), Math.round(fitted * 0.75));
  useFont(pen, 600, small);
  const binWidth = pen.measureText(slot.bin).width;
  const binSize = Math.max(23, Math.floor(small * Math.min(1, room / Math.max(1, binWidth))));
  useFont(pen, 700, fitted);
  const { actualBoundingBoxAscent: top, actualBoundingBoxDescent: bottom, width: slotWidth } = pen.measureText(slot.name);
  const start = x + Math.round(Math.max(0, room - Math.max(binWidth, slotWidth)) / 2);
  drawSlotMap(pen, slot, start, y, side);
  const anchor = centred ? x + width / 2 : start + side + 2 * GAP;
  if (centred) pen.textAlign = 'center';
  pen.fillText(cut(pen, slot.name, room * 1.35), anchor, y + (side * 0.6 + top - bottom) / 2, room);
  useFont(pen, 600, binSize);
  pen.fillText(cut(pen, slot.bin, room), anchor, y + side * 0.91);
  pen.textAlign = 'start';
}

function drawSlotLabel(pen: Pen, code: string, slot: SlotMap, publicUrl: string) {
  const { width, height } = pen.canvas;
  const { data, size } = encodeLabel(labelAddress(publicUrl, code));
  const square = Math.min(LARGEST_SQUARE, Math.floor((height - 2 * PAIR_EDGE) / size));
  const left = width === 100 * DOTS_PER_MM ? 32 : MARGIN;
  drawSquares(pen, data, left, Math.floor((height - size * square) / 2), square);
  const start = left + size * square + GAP;
  const room = width - start - left;
  const side = width === 100 * DOTS_PER_MM ? 132 : 94;
  useFont(pen, 700, 90);
  useFont(pen, 700, Math.floor(90 * Math.min(1, room / codeWidth(pen, code))));
  const { ascent, total } = heightOf(pen);
  const top = Math.floor((height - side - 3 * GAP - total) / 2);
  writeCode(pen, code, start, top + ascent);
  drawSlot(pen, slot, start, top + total + 3 * GAP, room, side);
}

function drawPairCode(pen: Pen, centre: number, width: number, role: 'BIN' | 'SLOT' | 'ITEM', code: string, publicUrl: string) {
  const badge = 72;
  const badgeFont = 30;
  const codeRoom = width - badge - 2 * GAP;
  useFont(pen, 700, 42);
  const font = Math.floor(42 * Math.min(1, codeRoom / codeWidth(pen, code), PAIR_HEADING / heightOf(pen).total));
  useFont(pen, 700, font);
  const left = Math.round(centre - (badge + 2 * GAP + codeWidth(pen, code)) / 2);
  const { ascent, total } = heightOf(pen);
  writeCode(pen, code, left + badge + 2 * GAP, PAIR_EDGE + (PAIR_HEADING - total) / 2 + ascent);
  pen.fillRect(left, PAIR_EDGE, badge, PAIR_HEADING);
  pen.fillStyle = '#ffffff';
  if (role === 'ITEM') {
    pen.fillRect(left + 3, PAIR_EDGE + 3, badge - 6, PAIR_HEADING - 6);
    pen.fillStyle = '#000000';
  }
  useFont(pen, 700, badgeFont);
  pen.textAlign = 'center';
  pen.fillText(role, left + badge / 2, PAIR_EDGE + (PAIR_HEADING + badgeFont * CAPITAL) / 2, badge - 12);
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
  pen.scale(1, scale);
  const y = (lineHeight / scale - height) / 2 + above;
  lines.forEach((line, at) => pen.fillText(line, 0, y + at * lineHeight / scale));
  pen.restore();
}

const nameKey = (name: string) => name.replace(/\s/g, '').toLowerCase();

function drawPair(pen: Pen, bin: LabelContent, item: Reference, publicUrl: string) {
  const { width, height } = pen.canvas;
  const half = Math.min(40 * DOTS_PER_MM, width / 2 - 2 * (MARGIN + GAP));
  const name = bin.slotMap?.name ?? bin.name;
  const shared = nameKey(name) === nameKey(item.name);
  pen.fillRect(width / 2 - 1, PAIR_EDGE, 2, height - 2 * PAIR_EDGE - (shared ? PAIR_NAME + GAP : 0));
  drawPairCode(pen, width / 4, half, bin.slotMap ? 'SLOT' : 'BIN', bin.code, publicUrl);
  drawPairCode(pen, 3 * width / 4, half, 'ITEM', item.code, publicUrl);
  if (shared) {
    const margin = width === 100 * DOTS_PER_MM ? PAIR_EDGE : MARGIN + GAP;
    drawPairName(pen, width / 2, width - 2 * margin, name, bin.slotMap, true);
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
  writeCode(pen, code, x, (height - total) / 2 + ascent);
  const start = x + codeRoom + 2 * GAP;
  const nameRoom = width - MARGIN - start;
  useFont(pen, 600, 38);
  const lines = wrapLines(pen, name, nameRoom, 2);
  lines.forEach((line, i) => pen.fillText(line, start, height / 2 + 12 + (i - (lines.length - 1) / 2) * 39));
}

function miniText(pen: Pen, text: string, x: number, y: number, width: number, height: number, lines: number) {
  const whole = text.trim().replace(/\s+/g, ' ');
  const font = `${CODE_FONT}, ${FONT}`;
  if (/^Level \d+$/i.test(whole)) lines = 1;
  let smallest = 22;
  let largest = Math.ceil(height / CAPITAL);
  useFont(pen, 700, smallest, font);
  const available = width - 4;
  const monospace = pen.measureText('i').width === pen.measureText('W').width;
  const limit = available / (monospace ? 0.62 : 0.85);
  const split = !whole.includes(' ') && pen.measureText(whole).width > available;
  if (split) largest = Math.min(largest, 36);
  let best;
  while (smallest <= largest) {
    const size = Math.ceil((smallest + largest) / 2);
    useFont(pen, 700, size, font);
    const parts = split ? [] : wrap(pen, whole, limit, lines);
    if (split) {
      let rest = whole;
      while (rest && parts.length < lines) {
        const part = cut(pen, rest, limit, parts.length === lines - 1 ? '…' : '-');
        parts.push(part);
        if (part === rest) break;
        rest = rest.slice(part.length - 1);
      }
    }
    if (!parts.length) {
      largest = size - 1;
      continue;
    }
    const metrics = parts.map((part) => pen.measureText(part));
    const step = Math.round(size * 1.025);
    const above = metrics[0]!.actualBoundingBoxAscent;
    const extent = above + (parts.length - 1) * step + metrics.at(-1)!.actualBoundingBoxDescent;
    const fitted = split ? parts.map((part, i) => i === parts.length - 1 ? part : part.slice(0, -1)).join('') : parts.join(' ');
    if (size > 22 && (extent > height - 2 || fitted !== whole)) {
      largest = size - 1;
    } else {
      best = { size, parts, metrics, step, baseline: Math.round(y + above + (height - extent) / 2) };
      smallest = size + 1;
    }
  }
  if (!best) return;
  const { size, parts, metrics, step, baseline } = best;
  useFont(pen, 700, size, font);
  const scale = Math.min(1, available / Math.max(...metrics.map((metric) => metric.width)));
  pen.save();
  pen.translate(x + width / 2, baseline);
  pen.scale(scale, 1);
  pen.textAlign = 'center';
  parts.forEach((part, i) => pen.fillText(part, 0, i * step));
  pen.restore();
}

function drawMini(pen: Pen, { name, code, slotMap }: LabelContent, publicUrl: string) {
  const { width, height } = pen.canvas;
  const start = DOTS_PER_MM + 2;
  const bar = 24;
  const top = start + bar;
  const box = height - DOTS_PER_MM - top;
  const left = width - DOTS_PER_MM - box;
  pen.fillRect(start, start, width - 2 * start, bar);
  pen.fillStyle = '#ffffff';
  miniText(pen, code, start, start + 2, width - 2 * start, bar - 4, 1);
  pen.fillStyle = '#000000';
  const qr = encode(labelAddress(publicUrl, code), { ecc: 'M', border: QUIET_MODULES });
  const square = Math.floor(box / qr.size);
  if (square < 3) throw new Error('The address is too long for a 30 mm label.');
  const inset = Math.floor((box - qr.size * square) / 2);
  drawSquares(pen, qr.data, left + inset, top + inset, square);

  const room = left + inset - start;
  const [shelf, level] = name.split('\n');
  if (slotMap) {
    drawSlotMap(pen, slotMap, start + Math.floor((room - 56) / 2), 42, 56);
    miniText(pen, slotMap.bin, start, 104, room, 58, 2);
    miniText(pen, slotMap.name, start, 170, room, 58, 2);
  } else if (!name.trim() || (name === 'Bin' && code.startsWith('bin-'))) {
    pen.fillRect(start, 182, room - GAP, 3);
  } else if (shelf && level) {
    miniText(pen, shelf, start, 42, room, 108, 3);
    miniText(pen, level, start, 160, room, 68, 3);
  } else {
    miniText(pen, name, start, 42, room, height - MARGIN - 42, 6);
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

export const tapeSize = (length: number) => length === MINI_LENGTH
  ? { width: PICTURE_WIDTH, height: length * DOTS_PER_MM }
  : { width: length * DOTS_PER_MM, height: PICTURE_WIDTH };

/** Draws the label as it is read. Every dot is black or white. */
export function drawLabel(canvas: PictureCanvas, thing: LabelContent, publicUrl: string, length: number, bars?: Uint8ClampedArray) {
  const { width, height } = tapeSize(length);
  const pen = startPicture(canvas, width, height);
  if (length === MINI_LENGTH) drawMini(pen, thing, publicUrl);
  else if (bars) drawPole(pen, thing, publicUrl, bars);
  else if (thing.consumable && length !== CODE_ONLY_LENGTH) drawPair(pen, thing, thing.consumable, publicUrl);
  else if (length === CODE_ONLY_LENGTH) drawCode(pen, canvas, thing, publicUrl);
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
  const nameSize = Math.round(dpi * 0.15);
  useFont(pen, 600, nameSize);
  const lines = wrapLines(pen, thing.name, room, 3);
  const step = Math.round(nameSize * LINE);
  const top = Math.round((dpi - total - (lines.length ? gap + lines.length * step : 0)) / 2);
  lines.forEach((line, i) => pen.fillText(line, left, top + total + gap + i * step + Math.round(nameSize * CAPITAL)));
  useFont(pen, 700, codeSize);
  writeCode(pen, thing.code, left, top + ascent);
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

/** The 30 mm label already reads across the tape. */
export const readPicture = (canvas: PictureCanvas): string => pack(canvas, canvas.width !== PICTURE_WIDTH);
export const readZebra = (canvas: PictureCanvas): string => pack(canvas, false);
