import { PICTURE_WIDTH, pictureBytes } from './printing.js';

const LABEL_WIDTH_MM = 50.8;
/** Centres the picture on the tape, which is 406 dots wide. */
const PICTURE_X = 3;

const ESCAPE = '\x1b';
export const ASK_STATUS = `${ESCAPE}!?`;
/** Makes the printer forget what it has not printed yet. */
export const CANCEL_ALL = `${ESCAPE}!.`;

const PRINTING = 0x20;
const FAULTS = [
  [0x01, 'the print head is open'],
  [0x02, 'the label tape is jammed'],
  [0x04, 'there is no label tape'],
  [0x08, 'there is no ribbon'],
  [0x10, 'the printer is paused'],
  [0xc0, 'the printer reports an error, look at its screen'],
] as const;

/** Reads the one byte that answers `ASK_STATUS`. */
export function readStatus(status: number): { isPrinting: boolean; problem: string | null } {
  const faults = FAULTS.filter(([bit]) => status & bit).map(([, text]) => text);
  const text = faults.join(' and ');
  return { isPrinting: (status & PRINTING) !== 0, problem: text ? text[0]!.toUpperCase() + text.slice(1) : null };
}

const lines = (...commands: string[]) => new TextEncoder().encode(commands.map((command) => `${command}\r\n`).join(''));

/** The printer must not repeat a label by itself after a fault, because then two could come out. */
const setUp = (length: number) => [
  `SIZE ${LABEL_WIDTH_MM} mm,${length} mm`,
  'GAP 0 mm,0 mm',
  'SET RIBBON ON',
  'SET CUTTER 1',
  'SET REPRINT OFF',
  'SPEED 2',
  'DENSITY 5',
  'DIRECTION 0',
  'REFERENCE 0,0',
  'CLS',
];

const join = (...parts: Uint8Array[]) => {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
};

/** One label for a TSPL2 printer with 203 dpi, printed as a picture and cut off. */
export function labelCommands(length: number, picture: Uint8Array): Uint8Array {
  const rowBytes = PICTURE_WIDTH / 8;
  if (picture.length !== pictureBytes(length)) throw new Error('The picture does not have the size of the label');
  const bitmap = `BITMAP ${PICTURE_X},0,${rowBytes},${picture.length / rowBytes},0,`;
  return join(lines(...setUp(length)), new TextEncoder().encode(bitmap), picture, lines('', 'PRINT 1,1'));
}

/** A short label without a picture, to see whether the printer prints at all. */
export const testCommands = () =>
  lines(...setUp(30), 'BOX 8,8,398,232,3', 'TEXT 95,104,"4",0,1,1,"PRINTER TEST"', 'PRINT 1,1');
