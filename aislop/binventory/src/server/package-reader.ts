import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { containsPieceLabel } from '../shared/amazon.js';
import { isProductCode } from '../shared/label-rules.js';
import type { Extra } from '../shared/label-values.js';
import type { LabelCode } from '../shared/labels.js';
import { readPrintedDate, stickerUpc } from '../shared/package-label.js';
import { fail } from './context.js';
import { requireHousehold } from './households.js';

export interface PackageScan {
  codes: LabelCode[];
  extras: Extra[];
  stamp?: { pack: string; crop: string };
}

const executable = '/usr/local/bin/package-reader';
const installed = existsSync(executable);
const fraction = z.number().min(0).max(1);
const box = z.object({ x: fraction, y: fraction, width: fraction, height: fraction });
const crop = z.string().max(100_000).regex(/^\/9j\/[a-zA-Z0-9+/]*={0,2}$/);
const words = z.string().max(400);
/**
 * A date that the reader found, with what stands around it. The next best date is "next", and "clear" says whether it is far
 * behind. It is "captioned" if the print around it looks like a best-by caption, in whatever language.
 */
const dateLine = z.object({ date: words, next: words, clear: z.boolean(), captioned: z.boolean().optional(), before: words, after: words, below: words, box, crop });
const textLine = z.object({ text: words, box });
const scan = z.object({
  codes: z.array(z.object({ text: z.string().max(20), format: z.string().max(12), box })).max(12),
  lines: z.array(z.union([dateLine, textLine])).max(12),
});

const lot = /^(?:lot|batch)(?:\s+(?:no\.?|number))?[\s:#.-]*([a-z0-9][a-z0-9./ -]{0,99})$/i;
const clean = (text: string) => text.trim().replace(/\s+/g, ' ');

/** "JAN2027" can be the month or the 20th of January. With a space in front of the year it is the month. */
function readings(date: string): string[] {
  const text = clean(date);
  const [, name, gap, year] = /^([a-z]{3,9})([ ./,-]*)(20\d\d)$/i.exec(text) ?? [];
  const spaced = text.replace(/^([a-z]{3,9}) ?(\d\d) ?(\d{4}|\d\d)$/i, '$1 $2 $3').replace(/^(\d\d) ?([a-z]{3,9}) ?(\d{4}|\d\d)$/i, '$1 $2 $3');
  return name ? [`${name} ${year}`, ...(gap ? [] : [spaced])] : [spaced];
}

const kindOf = (before: string) => /EXP/i.test(before) ? 'expires' : /USE\s*BY/i.test(before) ? 'use_by' : 'best_by';
/** What packages print before the day they were made, packed or frozen, in about thirty languages and without accents. "MADE IN ITALY" is none. */
const OTHER_DATE = new RegExp([
  'MFG|MFD|MANUF|\\bMAN[. ]|PROD(?!UCT OF|UCED (?:BY|IN)|OTTO (?:IN|DA))|PRD|PACK(?!ED (?:BY|IN))|PKD|MADE(?! IN)|SELL|FROZEN|BAKED|BOTTLED|ROASTED|HARVEST|BORN|\\bDOM\\b',
  'EMBAL|EMBOUT|FAB[^A-Z]|FABR\\.|\\bF\\. ?F\\.|FABRI[CQK](?!\\w* (?:EN|IN|POR|PAR|DA)\\b)|CONDITIONN|BOUTEILL|CONGEL|TORREF|PONDU|ENVAS|EMPACAD|ELAB(?!ORADO (?:POR|EN))|TUESTE|CONFEZ(?!IONATO (?:DA|IN))|IMBOTTIGL|TOSTAT|DEPOSTO',
  'HERGEST(?!ELLT (?:IN|VON))|HERSTELL|HERST\\.|VERPAC?KT|VERPAKKINGS|AB(?:GE)?FULL|GEBAC?K|GELEGT|EINGEFR|INGEVR|GEROST|TILLV|PAKKE[TD]|FROSSET|VALM(?:IST|\\.)|PAKATTU|PAKKAUS|PAKEND|TOODET|TOOTM',
  'PAKOWAN|VYROB|ZABALEN|\\bBALEN|GYART|CSOMAG|AMBALA|RAZOT|RAZOSAN|IZGATAV|IEPAK|PAGAMIN|SUPAKUO|PAKAVIM|PROIZV|PAKIRA|URETIM|\\bURT\\b|\\bU\\.T|IMAL TAR|PAKETLEM',
  'DIBUAT|DIKEMAS|DIKELUAR|DIPRODUK|\\bNSX|SAN XUAT|\\b(?:NGAY )?SX\\b|AUSGABE',
].join('|'), 'gi');
/** "PACKED FRESH, BEST BY": what stands last counts. */
const isOtherDate = (before: string) => {
  const last = [...before.matchAll(OTHER_DATE)].at(-1);
  return !!last && !/BEST|EXP|BEFORE|USE BY|MHD|HALTB|HOLDBAR|DLC|DLUO|DDM|CONSOM|CONSUM|CADUC|VENC|VALID|SCAD|THT|PARASTA/i.test(before.slice(last.index + last[0].length));
};
const BEST_BY = new RegExp('\\b(?:' + [
  'BEST|BB|EXP|USE|BY|BEFORE|UNTIL|MHD|HALTB|BIS|CONS|PREF|AVANT|ANTES|DLC|DLUO|DDM|CAD|VEN|VTO|VAL|SCAD|ENTRO|TMC|THT|TGT|HOUDB|TOT|END|FIN|LOT|BATCH|DATE|JUSQU|UTIL',
  'BEDST|HOLDBAR|SIDSTE|ANVENDES|SIST[AE] FORBR|BAST FOR|PARASTA|VIIM|PARIM|KOLBLIK|IETEIC|IZLIET|DERIG|GERIAUS|TINKA|SPOZ|TERM|TRVANL|SPOTREB|MINOSEG|FOGYASZT|LEJAR|SZAVAT',
  'NAJBOL|UPOTR|ROK TRAJ|UPORAB|PORABIT|SON (?:TUK|KUL)|TUKETIM|TETT|T\\.E\\.T|STT|S\\.T\\.T|SKT|S\\.K\\.T|HSD|HAN (?:SU )?DUNG|\\bHD\\b|SEBELUM|LUPUT|KEDAL',
].join('|') + ')', 'i');
const isBestBy = (before: string) => BEST_BY.test(before);
/**
 * A caption in letters that the reader does not know comes out as nonsense, and "P:" can be anything. Either may say that
 * the package was made that day. Where the year comes first, as in Korea, China and Japan, so may a caption that was not seen.
 */
const isUnknown = (before: string, date: string) => !isBestBy(before) && (/^20\d\d[ ./-]+\d/.test(clean(date)) || (before.match(/[a-z]/gi)?.length ?? 0) > 5 || /(?:(?:^|[^a-z])(?:P|PR|PD|DP|PT|FE|F|MD|M)|P\. ?D)\.? ?[:/)]\s*$/i.test(before));
const hasOtherDate = (text: string) => text.search(OTHER_DATE) >= 0 && /\d{2}[\s./-]+(?:[a-z]{3}[\s./-]+)?\d{2}/i.test(text);

/** Some cans carry the day after packing as MMDDY, two years before the date. It can speak for or against a date, never give one. */
const packedOn = (text: string) => /(?:^|\D)((?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d)(?!\d)/.exec(text)?.[1];

const canCompare = (date: string, pack: string | undefined): pack is string => date.length === 10 && /^\d{5}$/.test(pack ?? '');

export function agreesWithStamp(date: string, pack: string | undefined) {
  if (!canCompare(date, pack)) return true;
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + 1);
  next.setUTCFullYear(next.getUTCFullYear() - 2);
  const iso = next.toISOString();
  return pack === iso.slice(5, 7) + iso.slice(8, 10) + iso[3];
}

/** What follows a date is the lot, without the time of day and the number of the line that goes with it. */
function lotIn(text: string): string | null {
  if (hasOtherDate(text)) return null;
  const value = clean(text).replace(/^[^A-Z0-9]+/i, '').replace(/ ?\b\d\d:\d\d(?::\d\d)?(?: \d\d?)?(?= |$)/, '').trim();
  return value.length >= 2 && value.length <= 40 && !/^\d{1,2}$/.test(value) ? value : null;
}

const isNear = (date: string) => Math.abs(Number(date.slice(0, 4)) - new Date().getFullYear()) <= 10;

export function parseScan(raw: unknown): PackageScan {
  const { codes, lines } = scan.parse(raw);
  const extras: Extra[] = [];
  const addLot = (value: string, at: LabelCode['box']) =>
    extras.push({ field: 'lotNumber', value, place: { photo: 1, box: at }, origin: 'Read here. Check every character.' });
  const dates = lines.filter((line) => 'date' in line);
  for (const line of lines) {
    if ('date' in line) continue;
    const number = lot.exec(clean(line.text))?.[1];
    if (number && /\d/.test(number)) addLot(number, line.box);
  }
  const hasLot = extras.length > 0;
  const offered = new Map<string, { printed: string; extra: Extra }>();
  let isSure = false;
  let stampLot: string | null = null;
  let stamp: PackageScan['stamp'];
  for (const [index, { date, next, clear, captioned, before, after, below, box: at, crop: picture }] of dates.entries()) {
    if (isOtherDate(before) || (/\d$/.test(before) && /^\d/.test(date))) continue;
    const otherDate = hasOtherDate(after);
    const pack = otherDate ? undefined : packedOn(after);
    if (pack && dates.length === 1) stamp = { pack, crop: `data:image/jpeg;base64,${picture}` };
    const read = (text: string) => readings(text).flatMap((printed) => readPrintedDate(printed, kindOf(before)).map((choice) => ({ printed, choice })))
      .filter(({ choice }) => isNear(choice.value.split(':')[1]!));
    const found = read(date);
    if (!found.length) continue;
    // A date that was misread does not agree with the number by chance, so then a close second does not matter.
    isSure = dates.length === 1 && (captioned || !isUnknown(before, date)) && found.every(({ choice }) => {
      const day = choice.value.split(':')[1]!;
      return agreesWithStamp(day, pack) && (clear || canCompare(day, pack));
    });
    const skipNext = isSure || (clear && dates.length > 1) || (otherDate && clean(after).includes(clean(next)));
    for (const { printed, choice } of skipNext ? found : [...found, ...read(next)]) {
      if (offered.has(choice.value)) continue;
      offered.set(choice.value, { printed, extra: { ...choice, place: { photo: 1, box: at }, crop: `data:image/jpeg;base64,${picture}` } });
    }
    // A second date can be on another package. The round mark that many cans have behind the lot looks like a letter.
    if (!hasLot && !index) stampLot = lotIn(below.replace(/ [0OQG689.*:-]\s*$/, '') || after);
  }
  const question = offered.size > 1 ? 'Which date does it mean?' : 'Check the stamp.';
  for (const { printed, extra } of offered.values()) {
    extras.push({ ...extra, origin: `${isSure && offered.size === 1 ? 'Read here' : 'Uncertain'}: “${printed}”. ${question}` });
  }
  if (stampLot) addLot(stampLot, dates[0]!.box);
  return {
    codes: codes.filter(({ text }) => isProductCode(text) || containsPieceLabel(text) || stickerUpc(text)).map((code) =>
      code.text.length === 13 && code.text.startsWith('0') ? { ...code, text: code.text.slice(1), format: 'UPCA' } : code),
    extras,
    ...(stamp && { stamp }),
  };
}

/** The reader writes the barcodes first and then a line for each text, so a reading that is cut short keeps what it had. */
export function parseOutput(stdout: string): PackageScan | null {
  const parts = stdout.slice(0, stdout.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map((part) => JSON.parse(part) as unknown);
  return parts.length ? parseScan({ codes: parts[0], lines: parts.slice(1) }) : null;
}

function run(photo: Buffer, retailOnly: boolean, signal: AbortSignal): Promise<PackageScan> {
  if (!installed && process.env.NODE_ENV !== 'production') return Promise.resolve({ codes: [], extras: [] });
  return new Promise((resolve, reject) => {
    const child = execFile(executable, retailOnly ? ['retail'] : [], {
      timeout: 8000,
      maxBuffer: 512 * 1024,
      killSignal: 'SIGKILL',
      env: { OMP_THREAD_LIMIT: '1' },
    }, (error, stdout) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) return reject(fail(408, 'The photo reading was cancelled.'));
      let result: PackageScan | null = null;
      try {
        result = parseOutput(stdout);
      } catch {
        // It is as good as no answer.
      }
      if (error) console.error(`the package reader stopped early: ${error.signal ?? error.code}, ${result ? 'its barcodes are kept' : 'nothing was read'}`);
      if (result) resolve(result);
      else reject(fail(503, 'Could not read the photo here. Try a closer photo or fill in the fields by hand.'));
    });
    const stop = () => child.kill('SIGKILL');
    signal.addEventListener('abort', stop, { once: true });
    child.stdin!.on('error', stop).end(photo);
  });
}

export function photoQueue(read: typeof run) {
  const waiting = new Map<number, () => void>();
  let active = false;
  return async (photo: Buffer, retailOnly: boolean, signal: AbortSignal) => {
    const home = requireHousehold();
    if (signal.aborted) throw fail(408, 'The photo reading was cancelled.');
    if (active) {
      if (waiting.has(home) || waiting.size >= 4) throw fail(429, 'Other packages are being read. Try again in a moment.');
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          waiting.delete(home);
          reject(fail(408, 'The photo reading was cancelled.'));
        };
        signal.addEventListener('abort', cancel, { once: true });
        waiting.set(home, () => {
          signal.removeEventListener('abort', cancel);
          waiting.delete(home);
          resolve();
        });
      });
    }
    active = true;
    try {
      if (signal.aborted) throw fail(408, 'The photo reading was cancelled.');
      return await read(photo, retailOnly, signal);
    } finally {
      const next = waiting.values().next().value;
      if (next) next();
      else active = false;
    }
  };
}

export const scanPackage = photoQueue(run);
