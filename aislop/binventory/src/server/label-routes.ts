import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { WRONG_FILE_TYPE } from '../shared/file-types.js';
import { guessCode, isBoardCode, isCode39, readFactoryLabel } from '../shared/label-rules.js';
import {
  isNumberField,
  isUnitField,
  matchToCodes,
  MAX_CODES,
  MAX_PHOTOS,
  PACKAGE_FIELDS,
  privateReading,
  type KnownProduct,
  type LabelReading,
  type PhotoService,
} from '../shared/label-values.js';
import { isFactoryField, LABEL_FIELDS, REQUIRED_FIELDS, type LabelCode, type LabelField, type SourcedFinding } from '../shared/labels.js';
import { readGs1 } from '../shared/package-label.js';
import { findByNumbers } from '../shared/products.js';
import type { CountedProduct, Thing } from '../shared/types.js';
import { isSameUnitNumber, plainNumber, readHpTag, readMessage, readPpid, readSerialIn, readUbiquiti, unitKey } from '../shared/units.js';
import { chooseCatalog, likeOthers } from './catalog.js';
import { ClaudeError, type Claude, type ClaudeFailure, type ClaudeReading } from './claude.js';
import { fail, type AppEnv } from './context.js';
import { stripJpeg } from './jpeg.js';
import { joinFindings, labelReaders, runReaders } from './label-readers.js';
import { limitCalls, limitReaderUploads } from './limit-calls.js';
import type { Metrics } from './metrics.js';
import { listProducts, listVendors } from './products.js';
import type { ScriptRunner } from './script-runner.js';
import { scanNumber } from './search.js';
import type { Database } from './storage.js';

const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const LONGEST_SIDE = 2576;
export const CALLS_PER_HOUR = 60;

export const ANSWERS: Record<ClaudeFailure, [ContentfulStatusCode, string]> = {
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
const codeText = z.string().min(1).max(4000);
const labelRequest = z.object({
  mode: z.enum(['detect', 'ideas', 'package']),
  codes: z
    .array(
      z.object({
        text: codeText,
        format: z.string().max(40),
        gs1: z.boolean().optional(),
        box: z.object({ x: share, y: share, width: share, height: share }),
      }),
    )
    .max(MAX_CODES),
  /** What a person already said about this label. Only Claude needs it. */
  confirmed: z.array(z.object({ field: z.enum(LABEL_FIELDS), value: codeText })).max(MAX_CODES).default([]),
});

function readRequest(form: FormData) {
  try {
    return labelRequest.parse(JSON.parse(String(form.get('request'))));
  } catch {
    throw fail(400, 'The barcodes could not be read');
  }
}

async function readPhotos(form: FormData): Promise<Buffer[]> {
  const files = form.getAll('photo');
  if (files.length > MAX_PHOTOS) throw fail(400, `Choose at most ${MAX_PHOTOS} photos`);

  const photos: Buffer[] = [];
  for (const file of files) {
    if (!(file instanceof File) || !['image/jpeg', 'application/octet-stream'].includes(file.type)) throw fail(415, WRONG_FILE_TYPE);
    if (file.size > MAX_PHOTO_BYTES) throw fail(413, 'That photo is too large');
    const photo = stripJpeg(await file.bytes());
    if (!photo) throw fail(415, WRONG_FILE_TYPE);
    if (Math.max(photo.width, photo.height) > LONGEST_SIDE) throw fail(413, 'That photo is too large');
    photos.push(photo.bytes);
  }
  return photos;
}

/** They stand for a maker and are the same on all of its devices, with or without the mark in front. */
const companyPrefixes = (text: string) => (readMessage(text) ?? []).filter((field) => field.startsWith('3V')).flatMap((field) => [field, field.slice(2)]);

/** Compares what Claude read with the barcodes, which are right when the two differ by a lookalike. */
function checkClaude({ findings }: ClaudeReading, codes: LabelCode[]): SourcedFinding[] {
  const sources = [{ id: 'claude', name: 'Claude' }];
  // Dell devices report the PPID as their serial number, whatever else a label calls "SN".
  const hasPpid = [...findings.map(({ value }) => value), ...codes.map(({ text }) => text)].some(readPpid);
  const serials = codes.map(({ text }) => readSerialIn(text)).filter((serial) => serial !== null);
  const isSerial = (value: string) => serials.some((serial) => plainNumber(serial) === unitKey(value));
  /** Setup codes, company prefixes, and a serial number in another form say nothing about the unit that is not known yet. */
  const isNothing = (value: string) =>
    codes.some(({ text }) => [readUbiquiti(text)?.setupCode, ...companyPrefixes(text)].some((each) => each && plainNumber(each) === plainNumber(value))) ||
    (!isSerial(value) && serials.some((serial) => isSameUnitNumber(value, serial)));
  const fieldOf = (field: LabelField, value: string): LabelField => {
    if (readPpid(value) || isSerial(value)) return 'serialNumber';
    return field === 'serialNumber' && hasPpid ? 'identifier' : field;
  };
  const usable = findings.filter(({ value }) => !isBoardCode(value) && !isNothing(value));
  return usable.map(({ field: read, value, note }) => {
    const field = fieldOf(read, value);
    if (!isNumberField(field)) return { field, value, codes: [], sources, ...(note && { note }) };
    const { misread, ...match } = matchToCodes(value, codes);
    const notes = [note, misread && `Claude read ${misread}`].filter(Boolean).join('. ');
    return { field, ...match, sources, ...(notes && { note: notes }) };
  });
}

const valuesOf = (findings: { field: LabelField; value: string }[], field: LabelField) =>
  findings.filter((finding) => finding.field === field).map(({ value }) => value);

/** Makes a new vendor and name look like the ones that are there. */
function rename(reading: ClaudeReading, found: SourcedFinding[], vendors: string[]): ClaudeReading {
  const [vendor = ''] = [...valuesOf(reading.findings, 'vendor'), ...valuesOf(found, 'vendor')];
  const findings = reading.findings.map((finding) => {
    if (finding.field !== 'vendor' && finding.field !== 'name') return finding;
    return { ...finding, value: likeOthers({ vendor, name: finding.field === 'name' ? finding.value : '' }, vendors)[finding.field] };
  });
  return { ...reading, findings };
}

/** A number that is on the label says more than what Claude takes the product for. */
function findKnown(products: CountedProduct[], codes: LabelCode[], findings: SourcedFinding[], guess: ClaudeReading['product']): KnownProduct[] {
  // The tag of an HP device also has its name, and "640" in that is not the model of something else.
  const texts = codes.flatMap(({ text }) => (readHpTag(text) ? [] : [text]));
  const numbers = [...valuesOf(findings, 'partNumber'), ...valuesOf(findings, 'model'), ...texts];
  const known = findByNumbers(numbers, products).map(({ product, number }) => ({ ...product, number }));
  return known.length === 0 && guess ? [{ ...guess, number: null }] : known;
}

async function findExisting(db: Database, findings: SourcedFinding[]): Promise<Thing[]> {
  const numbers = findings.filter(({ field }) => isUnitField(field));
  const things = await Promise.all(
    // It is the number of a maker, even if it looks like one of our IDs.
    numbers.map(({ value }) => scanNumber(db, value)),
  );
  return [...new Map(things.flat().map((thing) => [thing.id, thing])).values()];
}

interface LabelOptions {
  db: Database;
  runner: ScriptRunner;
  claude: Claude | null;
  metrics: Metrics;
  host: string;
}

export function labelRoutes({ db, runner, claude, metrics, host }: LabelOptions): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.get('/', (c) => c.json<PhotoService>({ host: claude?.host ?? null }));

  const limited = limitCalls({
    perHour: CALLS_PER_HOUR,
    busy: 'Your last photo is still being read',
    tooMany: `Photos can be read ${CALLS_PER_HOUR} times an hour. Try again later.`,
  });
  const tooLarge = () => {
    throw fail(413, 'Those photos are too large');
  };
  /** Runs the rules, and also Claude when the request has photos. */
  app.post('/', limitReaderUploads, bodyLimit({ maxSize: MAX_PHOTOS * MAX_PHOTO_BYTES + 1024 * 1024, onError: tooLarge }), async (c) => {
    const form = await c.req.formData().catch(() => {
      throw fail(400, 'The photos could not be read');
    });
    const { mode, codes, confirmed } = readRequest(form);
    const photos = await readPhotos(form);
    const login = readFactoryLabel(codes, confirmed);
    if (login) return c.json(login);

    const [{ findings: found, problems }, products, vendors] = await Promise.all([
      labelReaders(db, runner).then((readers) => runReaders(readers, codes)),
      listProducts(db),
      listVendors(db),
    ]);

    const askClaude = async (claude: Claude) => {
      const [vendor] = valuesOf(found, 'vendor');
      const texts = [...valuesOf(found, 'partNumber'), ...codes.map(({ text }) => text)];
      const catalog = chooseCatalog({ ...(vendor && { vendor }), partNumbers: texts }, products, vendors);
      const isCorrected = ({ field, value }: SourcedFinding) =>
        isUnitField(field) && confirmed.some((each) => each.field !== field && plainNumber(each.value) === plainNumber(value));
      const start = performance.now();
      const done = (result: ClaudeFailure | 'ok') => metrics.aiCalled(result, (performance.now() - start) / 1000);
      try {
        const context = codes.some(({ format }) => isCode39(format))
          ? { codes: [], found: [], confirmed: [] }
          : { codes, found: found.filter((each) => !isCorrected(each)), confirmed };
        const question = { photos, ...context, mode, catalog };
        const reading = await claude.readLabel(question, c.req.raw.signal);
        done('ok');
        return rename(reading, found, vendors);
      } catch (error) {
        if (!(error instanceof ClaudeError)) throw error;
        done(error.reason);
        console.error(`reading a photo failed: ${error.reason}: ${error.message}`);
        throw fail(...ANSWERS[error.reason]);
      }
    };
    const answer =
      form.has('photo') && claude ? await limited(c.get('session').userId, () => askClaude(claude)) : null;

    const credentials = answer?.findings.filter(({ field }) => isFactoryField(field));
    if (credentials?.length) {
      const sources = [{ id: 'claude', name: 'Claude' }];
      return c.json(privateReading(credentials.map(({ field, value }) => ({ field, value, codes: [], sources, check: true }))));
    }
    const findings = joinFindings([...found, ...(answer ? checkClaude(answer, codes) : [])]);
    const has = (field: string) => findings.some((finding) => finding.field === field);
    const known = findKnown(products, codes, findings, answer?.product);
    const isUnexplained = (index: number) =>
      !findings.some(({ codes: from, value }) => from.includes(index) || plainNumber(value) === plainNumber(codes[index]!.text));
    const saysType = (field: string) => (field === 'vendor' ? known[0]?.vendor : field === 'partNumber' && known.length > 0);
    const missing = REQUIRED_FIELDS.filter((field) => !has(field) && !saysType(field));
    const needsName = mode === 'ideas' && !has('name') && !codes.some(({ text }) => readHpTag(text));
    const extras = [...(answer?.extras ?? []), ...(mode === 'package' ? codes.flatMap(readGs1) : [])];

    return c.json<LabelReading>({
      findings: findings.map((finding) => ({
        ...finding,
        check: isNumberField(finding.field) && finding.codes.length === 0 && finding.sources.every(({ id }) => id === 'claude'),
      })),
      extras,
      guesses:
        mode === 'ideas'
          ? codes.flatMap((code, index) => {
              if (!isUnexplained(index)) return [];
              const said = answer?.guesses.find((guess) => guess.code === index)?.guesses ?? [];
              return [{ code: index, guesses: [...said, ...guessCode(code, host)] }];
            })
          : [],
      products: known,
      existing: await findExisting(db, findings),
      receiptPhotos: answer?.receiptPhotos ?? [],
      problems,
      isIncomplete: mode === 'package'
        ? PACKAGE_FIELDS.some((field) => !extras.some((each) => each.field === field))
        : missing.length > 0 || needsName,
    });
  });
  return app;
}
