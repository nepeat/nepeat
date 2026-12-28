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
const scan = z.object({
  codes: z.array(z.object({ text: z.string().max(20), format: z.string().max(12), box })).max(12),
  lines: z.array(z.object({
    text: z.string().max(400),
    score: z.number().min(0).max(100),
    pack: z.string().max(80).optional(),
    again: z.string().max(80).optional(),
    lot: z.string().max(80).optional(),
    second: z.string().max(80).optional(),
    secondScore: z.number().optional(),
    crop: z.string().max(100_000).regex(/^\/9j\/[a-zA-Z0-9+/]*={0,2}$/),
    box,
  })).max(12),
});

const caption = /^(best\s*(?:before|[b8]y|if used by)|use\s*by|exp(?:ires?|iration)?|bb)\s*[:.-]?\s*(.+)$/i;
const lot = /^(?:lot|batch)(?:\s+(?:no\.?|number))?[\s:#.-]*([a-z0-9][a-z0-9./ -]{0,99})$/i;
const named = /^([a-z]{3,9})[ ./,-]*(\d\d)[ ./,-]*(\d{4}|\d\d)$/i;
const reversed = /^(\d\d)[ ./,-]*([a-z]{3,9})[ ./,-]*(\d{4})$/i;
const monthOnly = /^([a-z]{3,9})([ ./,-]*)(20\d\d)$/i;
const clean = (text: string) => text.trim().replace(/\s+/g, ' ');
const compact = (text: string) => monthOnly.test(clean(text)) ? clean(text).replace(monthOnly, '$1 $3')
  : clean(text).replace(named, '$1 $2 $3').replace(reversed, '$1 $2 $3');
/** "JAN2027" can be the month or the 20th of January. With a space in front of the year it is the month. */
const readings = (text: string) => monthOnly.exec(clean(text))?.[2] === ''
  ? [compact(text), clean(text).replace(named, '$1 $2 $3')] : [compact(text)];

export function agreesWithStamp(date: string, pack: string | undefined) {
  if (!pack || !/^\d{5}$/.test(pack) || date.length !== 10) return true;
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + 1);
  next.setUTCFullYear(next.getUTCFullYear() - 2);
  const iso = next.toISOString();
  return pack === iso.slice(5, 7) + iso.slice(8, 10) + iso[3];
}

export function parseScan(raw: unknown): PackageScan {
  const { codes, lines } = scan.parse(raw);
  const extras: Extra[] = [];
  const stamps = lines.filter((l) => l.pack && /^\d{5}$/.test(l.pack) && l.lot && /\d/.test(l.lot) && /[a-z]/i.test(l.lot));
  const stamp = stamps.length === 1 ? stamps[0] : undefined;
  for (const line of lines) {
    const place = { photo: 1, box: line.box };
    const text = clean(line.text);
    const addLot = (value: string) => extras.push({ field: 'lotNumber', value, place, origin: 'Read here. Check every character.' });
    const number = lot.exec(text)?.[1];
    if (number && /\d/.test(number) && line.score >= 45) addLot(number);
    const match = caption.exec(text);
    const kind = /^exp/i.test(match?.[1] ?? '') ? 'expires' : /^use/i.test(match?.[1] ?? '') ? 'use_by' : 'best_by';
    const printed = compact(match?.[2] ?? text);
    const stamped = stamps.includes(line);
    const namedDate = named.test(printed) || reversed.test(printed);
    const insideStamp = lines.some((s) => {
      if (s.again === undefined || !named.test(compact(s.text))) return false;
      const x = line.box.x + line.box.width / 2 - s.box.x;
      const y = line.box.y + line.box.height / 2 - s.box.y;
      return x >= 0 && y >= 0 && x <= s.box.width && y <= s.box.height;
    });
    const choices = match || namedDate ? readings(match?.[2] ?? text).flatMap((each) => readPrintedDate(each, kind)).filter(({ value }) => {
      const date = value.split(':')[1]!;
      const year = Number(date.slice(0, 4));
      return Math.abs(year - new Date().getFullYear()) <= 10 && agreesWithStamp(date, line.pack);
    }) : [];
    const repeated = line.again && compact(line.again).toUpperCase() === printed.toUpperCase();
    if (line.score >= 40 && (line.again !== undefined ? repeated || stamped : match || !insideStamp)) {
      for (const choice of choices) {
        const question = choices.length > 1 ? 'Which date does it mean?' : 'Check the stamp.';
        const origin = `${line.score < 90 || (!match && !stamped) ? 'Uncertain' : 'Read here'}: “${printed}”. ${question}`;
        extras.push({ ...choice, place, origin, crop: `data:image/jpeg;base64,${line.crop}` });
      }
    }
    if (!line.lot || !line.second) continue;
    const candidates = [line.lot, line.second].map(clean).filter((s) => /^[A-Z0-9]{2,8} [A-Z0-9][A-Z]$/.test(s) && /\d/.test(s));
    const verified = candidates.find((value) => lines.some((l) => !l.pack && l.text === value && l.score >= 80));
    if (verified && stamped) addLot(verified);
    else if (choices.length && repeated && candidates.length && (line.secondScore ?? 0) >= 50) {
      const value = candidates.at(-1)!;
      if (value === line.second && (stamped || candidates.length === 1 || line.lot === line.second)) addLot(value);
    }
  }
  return {
    codes: codes.filter(({ text }) => isProductCode(text) || containsPieceLabel(text) || stickerUpc(text)).map((code) =>
      code.text.length === 13 && code.text.startsWith('0') ? { ...code, text: code.text.slice(1), format: 'UPCA' } : code),
    extras,
    ...(stamp && { stamp: { pack: stamp.pack!, crop: `data:image/jpeg;base64,${stamp.crop}` } }),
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
