import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { guessCode, isBoardCode } from '../shared/label-rules.js';
import {
  isNumberField,
  matchToCodes,
  MAX_CODES,
  MAX_PHOTOS,
  type LabelReading,
  type PhotoService,
} from '../shared/label-values.js';
import { REQUIRED_FIELDS, type LabelCode, type LabelField, type SourcedFinding } from '../shared/labels.js';
import type { Thing } from '../shared/types.js';
import { plainNumber, readPpid } from '../shared/units.js';
import { ClaudeError, type Claude, type ClaudeFailure, type ClaudeReading } from './claude.js';
import { fail, type AppEnv } from './context.js';
import { stripJpeg } from './jpeg.js';
import { joinFindings, labelReaders, runReaders } from './label-readers.js';
import type { Metrics } from './metrics.js';
import { findByPartNumbers } from './products.js';
import type { ScriptRunner } from './script-runner.js';
import { scan } from './search.js';
import type { Database } from './storage.js';

const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const LONGEST_SIDE = 2576;
const HOUR = 60 * 60 * 1000;
export const CALLS_PER_HOUR = 60;

const ANSWERS: Record<ClaudeFailure, [ContentfulStatusCode, string]> = {
  busy: [503, 'The AI service is busy. Try again in a minute.'],
  cancelled: [408, 'The request was cancelled.'],
  refused: [422, 'The AI service would not describe this photo.'],
  rejected: [502, 'The AI service could not handle this photo.'],
  sign_in: [503, 'Filling in from a photo is not available right now. Fill in the fields by hand.'],
  timeout: [504, 'The AI service took too long. Try again.'],
  unreachable: [502, 'The AI service could not be reached.'],
  unusable: [502, 'The AI service gave an answer that makes no sense. Try again.'],
};

const share = z.number().min(-1).max(2);
const labelRequest = z.object({
  mode: z.enum(['detect', 'ideas']),
  codes: z
    .array(
      z.object({
        text: z.string().min(1).max(4000),
        format: z.string().max(40),
        box: z.object({ x: share, y: share, width: share, height: share }),
      }),
    )
    .max(MAX_CODES),
});

function readRequest(form: FormData) {
  try {
    return labelRequest.parse(JSON.parse(String(form.get('request'))));
  } catch {
    throw fail(400, 'The barcodes could not be read');
  }
}

async function readPhotos(form: FormData): Promise<Buffer[]> {
  const files = form.getAll('photo').filter((entry) => entry instanceof File);
  if (files.length > MAX_PHOTOS) throw fail(400, `Choose at most ${MAX_PHOTOS} photos`);

  const photos: Buffer[] = [];
  for (const file of files) {
    if (file.size > MAX_PHOTO_BYTES) throw fail(413, 'That photo is too large');
    const photo = stripJpeg(await file.bytes());
    if (!photo) throw fail(415, 'That photo is not a JPEG');
    if (Math.max(photo.width, photo.height) > LONGEST_SIDE) throw fail(413, 'That photo is too large');
    photos.push(photo.bytes);
  }
  return photos;
}

function limitCalls() {
  const recent = new Map<number, number[]>();
  const waiting = new Set<number>();
  return async <T>(userId: number, work: () => Promise<T>): Promise<T> => {
    const now = Date.now();
    const calls = (recent.get(userId) ?? []).filter((at) => at > now - HOUR);
    if (waiting.has(userId)) throw fail(429, 'Your last photo is still being read');
    if (calls.length >= CALLS_PER_HOUR) throw fail(429, `Photos can be read ${CALLS_PER_HOUR} times an hour. Try again later.`);
    recent.set(userId, [...calls, now]);
    waiting.add(userId);
    try {
      return await work();
    } finally {
      waiting.delete(userId);
    }
  };
}

/** Compares what Claude read with the barcodes, which are right when the two differ by a lookalike. */
function checkClaude({ findings }: ClaudeReading, codes: LabelCode[]): SourcedFinding[] {
  const sources = [{ id: 'claude', name: 'Claude' }];
  // Dell devices report the PPID as their serial number, whatever else a label calls "SN".
  const hasPpid = [...findings.map(({ value }) => value), ...codes.map(({ text }) => text)].some(readPpid);
  const fieldOf = (field: LabelField, value: string): LabelField => {
    if (readPpid(value)) return 'serialNumber';
    return field === 'serialNumber' && hasPpid ? 'identifier' : field;
  };
  const usable = findings.filter(({ value }) => !isBoardCode(value));
  return usable.map(({ field: read, value, note }) => {
    const field = fieldOf(read, value);
    if (!isNumberField(field)) return { field, value, codes: [], sources, ...(note && { note }) };
    const { misread, ...match } = matchToCodes(value, codes);
    const notes = [note, misread && `Claude read ${misread}`].filter(Boolean).join('. ');
    return { field, ...match, sources, ...(notes && { note: notes }) };
  });
}

async function findExisting(db: Database, findings: SourcedFinding[]): Promise<Thing[]> {
  const numbers = findings.filter(({ field }) => field === 'serialNumber' || field === 'identifier');
  const things = await Promise.all(numbers.map(({ value }) => scan(db, value)));
  return [...new Map(things.flat().map((thing) => [thing.code, thing])).values()];
}

interface LabelOptions {
  db: Database;
  runner: ScriptRunner;
  claude: Claude | null;
  metrics: Metrics;
}

export function labelRoutes({ db, runner, claude, metrics }: LabelOptions): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.get('/', (c) => c.json<PhotoService>({ host: claude?.host ?? null }));

  const limited = limitCalls();
  const tooLarge = () => {
    throw fail(413, 'Those photos are too large');
  };
  /** Runs the rules, and also Claude when the request has photos. */
  app.post('/', bodyLimit({ maxSize: MAX_PHOTOS * MAX_PHOTO_BYTES + 1024 * 1024, onError: tooLarge }), async (c) => {
    const form = await c.req.formData().catch(() => {
      throw fail(400, 'The photos could not be read');
    });
    const { mode, codes } = readRequest(form);
    const { findings: found, problems } = await runReaders(await labelReaders(db, runner), codes);

    const askClaude = async (claude: Claude) => {
      const photos = await readPhotos(form);
      const start = performance.now();
      const done = (result: ClaudeFailure | 'ok') => metrics.aiCalled(result, (performance.now() - start) / 1000);
      try {
        const reading = await claude.readLabel({ photos, codes, found, mode }, c.req.raw.signal);
        done('ok');
        return reading;
      } catch (error) {
        if (!(error instanceof ClaudeError)) throw error;
        done(error.reason);
        console.error(`reading a photo failed: ${error.reason}: ${error.message}`);
        throw fail(...ANSWERS[error.reason]);
      }
    };
    const answer =
      form.has('photo') && claude ? await limited(c.get('session').userId, () => askClaude(claude)) : null;

    const findings = joinFindings([...found, ...(answer ? checkClaude(answer, codes) : [])]);
    const has = (field: string) => findings.some((finding) => finding.field === field);
    const products = await findByPartNumbers(
      db,
      findings.filter(({ field }) => field === 'partNumber').map(({ value }) => value),
    );
    const isUnexplained = (index: number) =>
      !findings.some(({ codes: from, value }) => from.includes(index) || plainNumber(value) === plainNumber(codes[index]!.text));
    const missing = REQUIRED_FIELDS.filter((field) => !has(field) && !(field === 'vendor' && products[0]?.vendor));

    return c.json<LabelReading>({
      findings: findings.map((finding) => ({
        ...finding,
        check: isNumberField(finding.field) && finding.codes.length === 0 && finding.sources.every(({ id }) => id === 'claude'),
      })),
      extras: answer?.extras ?? [],
      guesses:
        mode === 'ideas'
          ? codes.flatMap((code, index) => {
              if (!isUnexplained(index)) return [];
              const said = answer?.guesses.find((guess) => guess.code === index)?.guesses ?? [];
              return [{ code: index, guesses: [...said, ...guessCode(code)] }];
            })
          : [],
      products,
      existing: await findExisting(db, findings),
      receiptPhotos: answer?.receiptPhotos ?? [],
      problems,
      isIncomplete: missing.length > 0 || (mode === 'ideas' && !has('name')),
    });
  });
  return app;
}
