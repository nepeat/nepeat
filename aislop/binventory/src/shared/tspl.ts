import { PICTURE_WIDTH, pictureBytes } from './printers.js';

/** 2 mm more than the tape on both sides, so that black can run over its edges. The printer keeps the middle in place. */
const LABEL_WIDTH_MM = 54.8;
const LABEL_WIDTH = 438;
/** Where a SignMaker has its tape, measured on printed labels: 10 dots beside the middle, and cut 5 dots late. */
const PICTURE_X = (LABEL_WIDTH - PICTURE_WIDTH) / 2 + 10;
const PICTURE_Y = 5;
/** How far black goes on past the sides of the picture, because the tape may run a little to one side. */
const SIDE = 8;

const ESCAPE = '\x1b';
export const ASK_STATUS = `${ESCAPE}!?`;
/** Makes the printer forget what it has not printed yet. */
export const CANCEL_ALL = `${ESCAPE}!.`;
/** Ends a pause, like the button on the printer. */
export const CONTINUE = `${ESCAPE}!O`;
/** Asks for four letters that say more than the byte for `ASK_STATUS`. */
export const ASK_DETAILS = `${ESCAPE}!S`;

/** What decides how the printer moves its tape. Nothing here identifies the printer or its network. */
const SETTINGS = [
  ['SYSTEM', 'INFORMATION', ['MODEL', 'VERSION', 'DPI']],
  ['SYSTEM', 'RECORD', ['MILAGE', 'CUT COUNTER']],
  ['CONFIG', 'SENSOR', ['SENSOR TYPE', 'CARRIAGE', 'GAP INTENSION', 'BLINE INTENSION', 'CONTINUOUS INTENSION']],
  [
    'CONFIG',
    'TSPL',
    ['LIMIT FEED', 'PAPER SIZE', 'PAPER WIDTH', 'GAP SIZE', 'BLINE SIZE', 'PRINT MODE', 'OFFSET', 'SHIFT Y', 'REPRINT', 'RIBBON', 'SPEED'],
  ],
] as const;
export const SETTINGS_END = 'END = OK';
const askFor = (app: string, section: string, key: string) =>
  `OUT "${key} = ";GETSETTING$("${app}","${section}","${key}")\r\n`;
const ASK_END = 'OUT "END = ";"OK"\r\n';
/** Makes a printer that is ready send its settings, a line for each. It moves no tape and changes nothing. */
export const ASK_SETTINGS =
  SETTINGS.flatMap(([app, section, keys]) => keys.map((key) => askFor(app, section, key))).join('') + ASK_END;

/** Asks how many dots the printer feeds at most to look for a gap. */
export const ASK_FEED_LIMIT = askFor('CONFIG', 'TSPL', 'LIMIT FEED') + ASK_END;
export const readFeedLimit = (answer: string) => Number(/^LIMIT FEED = (\d+)\r?$/m.exec(answer)?.[1]) || null;
export const feedLimitCommand = (dots: number) => `LIMITFEED ${dots} dot\r\n`;
/** 10 inches, what the printer has when nobody changed it. */
export const USUAL_FEED_LIMIT = 2030;
export const SHORT_FEED_LIMIT = 240;

export const PAUSED = 'The printer is paused';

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

function runsOf(length: number, isBlack: (at: number) => boolean) {
  const runs: [from: number, to: number][] = [];
  for (let at = 0, from = 0; at <= length; at++) {
    if (at < length && isBlack(at)) continue;
    if (at > from) runs.push([from, at]);
    from = at + 1;
  }
  return runs;
}

/** Black that reaches the first row or a side of the picture goes on over the edge of the tape. Nothing can after the last row. */
function barsAround(picture: Uint8Array, rowBytes: number) {
  const isBlack = (x: number, y: number) => !(picture[y * rowBytes + (x >> 3)]! & (0x80 >> (x & 7)));
  const bars = runsOf(PICTURE_WIDTH, (x) => isBlack(x, 0)).map(([from, to]) => `BAR ${PICTURE_X + from},0,${to - from},${PICTURE_Y}`);
  for (const [x, column] of [[PICTURE_X - SIDE, 0], [PICTURE_X + PICTURE_WIDTH, PICTURE_WIDTH - 1]] as const) {
    for (const [from, to] of runsOf(picture.length / rowBytes, (y) => isBlack(column, y))) {
      const top = from && PICTURE_Y + from;
      bars.push(`BAR ${x},${top},${SIDE},${PICTURE_Y + to - top}`);
    }
  }
  return bars;
}

/** One label for a TSPL2 printer with 203 dpi, printed as a picture and cut off. The last rows, always white, would be past its end. */
export function labelCommands(length: number, picture: Uint8Array): Uint8Array {
  const rowBytes = PICTURE_WIDTH / 8;
  if (picture.length !== pictureBytes(length)) throw new Error('The picture does not have the size of the label');
  const printed = picture.subarray(0, -PICTURE_Y * rowBytes);
  const bitmap = `BITMAP ${PICTURE_X},${PICTURE_Y},${rowBytes},${printed.length / rowBytes},0,`;
  return join(lines(...setUp(length), ...barsAround(printed, rowBytes)), new TextEncoder().encode(bitmap), printed, lines('', 'PRINT 1,1'));
}

/** A short label without a picture, to see whether the printer prints at all. */
export const testCommands = () =>
  lines(...setUp(30), `BOX ${PICTURE_X + 5},13,${PICTURE_X + 395},237,3`, `TEXT ${PICTURE_X + 92},109,"4",0,1,1,"PRINTER TEST"`, 'PRINT 1,1');
