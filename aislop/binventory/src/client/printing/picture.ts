import { ID_CHARACTERS } from '../../shared/codes.js';
import { encodeLabel, labelAddress, QUIET_MODULES } from '../../shared/label.js';
import { CODE_ONLY_LENGTH, DOTS_PER_MM, PICTURE_WIDTH } from '../../shared/printing.js';
import { isTier, type Thing } from '../../shared/types.js';
import { isPlace } from '../ui.js';

const LARGEST_SQUARE = 8;
const LARGEST_ALONE = 9;
/** Height that is always left for the code below, in dots. */
const SMALLEST_CODE = 55;
const MARGIN = 12;
/** Kept white at both edges of the tape, because the tape may run a little to one side. */
const EDGE = 24;
const GAP = 8;
/** A letter can reach this far past its measure, depending on how the browser rounds its shape to dots. */
const SPARE = 1;
const FONT = '"Barlow Semi Condensed", "Arial Narrow", system-ui, sans-serif';
/** The server may have a private font for the code on the smallest label. Without it, the next one in the list is used. */
const CODE_FONT = '"Label code"';
/** Height of a capital letter in the label font. */
const CAPITAL = 0.7;
const LINE = 1.08;

type Pen = CanvasRenderingContext2D;

/** What the printer page and the form know about a label, also before the thing exists. */
export type LabelContent = Pick<Thing, 'code' | 'type' | 'name' | 'assetTag'>;

/** A level says on its label which shelf it is in, and stands on a line of its own. */
export const labelOf = (thing: Thing): LabelContent =>
  isTier(thing) ? { ...thing, name: `${thing.path.at(-1)!.name}\n${thing.name}` } : thing;

const useFont = (pen: Pen, weight: number, size: number, font = FONT) => (pen.font = `${weight} ${size}px ${font}`);

function cut(pen: Pen, text: string, width: number): string {
  if (pen.measureText(text).width <= width) return text;
  let kept = [...text];
  while (kept.length > 0 && pen.measureText(`${kept.join('')}…`).width > width) kept = kept.slice(0, -1);
  return `${kept.join('').trimEnd()}…`;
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

/** The QR code with the code below it. */
function drawCode(pen: Pen, { width, height }: HTMLCanvasElement, code: string, publicUrl: string) {
  const { data, size } = encodeLabel(labelAddress(publicUrl, code), height / DOTS_PER_MM, true);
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
  const widest = (100 * (width - 2 * EDGE - 2 * SPARE)) / pen.measureText(code).width;
  useFont(pen, 700, Math.floor(Math.min(highest, widest)), font);
  const { ascent, total } = heightOf(pen);
  pen.fillText(code, (width - pen.measureText(code).width) / 2, top + (room - total) / 2 + ascent);
}

function drawCodeAndName(pen: Pen, { width, height }: HTMLCanvasElement, thing: LabelContent, publicUrl: string) {
  const { data, size } = encodeLabel(labelAddress(publicUrl, thing.code), height / DOTS_PER_MM, isPlace(thing));
  const square = Math.min(LARGEST_SQUARE, Math.floor(height / size));
  drawSquares(pen, data, MARGIN, Math.floor((height - size * square) / 2), square);

  const left = MARGIN + size * square + GAP;
  const room = width - left - MARGIN - GAP;
  useFont(pen, 700, 139);
  const codeSize = Math.min(139, Math.floor((139 * room) / pen.measureText(thing.code).width));
  const nameSize = Math.min(61, Math.round((width / DOTS_PER_MM) * 0.61));
  const tagSize = Math.round(nameSize * 0.75);
  const free = height - 2 * EDGE - codeSize * CAPITAL - (thing.assetTag ? tagSize * LINE : 0);
  useFont(pen, 600, nameSize);
  const lines = wrapLines(pen, thing.name, room, Math.min(4, Math.floor((free - nameSize * 0.6) / (nameSize * LINE))));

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

/** Has to finish before a label of this length is drawn. */
export async function loadFonts(length: number) {
  await Promise.all([600, 700].map((weight) => document.fonts.load(`${weight} 60px ${FONT}`)));
  if (length === CODE_ONLY_LENGTH) await document.fonts.load(`700 60px ${CODE_FONT}`).catch(() => undefined);
}

/** Draws the label as it is read, with the text along the tape. Every dot is black or white. */
export function drawLabel(canvas: HTMLCanvasElement, thing: LabelContent, publicUrl: string, length: number) {
  const width = length * DOTS_PER_MM;
  const height = PICTURE_WIDTH;
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext('2d', { willReadFrequently: true })!;
  pen.fillStyle = '#ffffff';
  pen.fillRect(0, 0, width, height);
  pen.fillStyle = '#000000';
  if (length === CODE_ONLY_LENGTH) drawCode(pen, canvas, thing.code, publicUrl);
  else drawCodeAndName(pen, canvas, thing, publicUrl);

  const image = pen.getImageData(0, 0, width, height);
  const { data } = image;
  for (let at = 0; at < data.length; at += 4) data[at] = data[at + 1] = data[at + 2] = data[at]! < 128 ? 0 : 255;
  pen.putImageData(image, 0, 0);
}

/** Turns the drawing by 90 degrees for the printer, which prints across the tape, and packs it into bits. */
export function readPicture(canvas: HTMLCanvasElement): string {
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
  const picture = new Uint8Array((width * height) / 8);
  for (let row = 0; row < width; row++) {
    const x = width - 1 - row;
    for (let column = 0; column < height; column++) {
      const isWhite = data[(column * width + x) * 4]! >= 128;
      if (isWhite) picture[(row * height + column) >> 3]! |= 0x80 >> (column & 7);
    }
  }
  let text = '';
  for (let at = 0; at < picture.length; at += 0x3000) text += btoa(String.fromCharCode(...picture.subarray(at, at + 0x3000)));
  return text;
}
