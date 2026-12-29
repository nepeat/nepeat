import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { clearAsin, containsPieceLabel, isFnsku, pieceLabel } from '../shared/amazon.js';
import { WRONG_FILE_TYPE } from '../shared/file-types.js';
import { builtInRules, guessCode, isBoardCode, isCode39, isProductCode, readFactoryLabel } from '../shared/label-rules.js';
import {
  isNumberField,
  isPackageField,
  isUnitField,
  matchToCodes,
  MAX_CODES,
  MAX_PHOTOS,
  PACKAGE_FIELDS,
  privateReading,
  type Extra,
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
import { containsPairing } from '../shared/pairing.js';
import { privatePairing } from './attributes.js';
import { fail, type AppEnv } from './context.js';
import { stripJpeg } from './jpeg.js';
import { joinFindings, labelReaders, runReaders } from './label-readers.js';
import { limitCalls, limitReaderUploads } from './limit-calls.js';
import type { Metrics } from './metrics.js';
import { agreesWithStamp, scanPackage, type PackageScan } from './package-reader.js';
import { listProducts, listVendors } from './products.js';
import type { ScriptRunner } from './script-runner.js';
import { scanNumber } from './search.js';
import type { Database } from './storage.js';
import { readDevice } from './device-photos.js';
import { uniFiModel } from './unifi.js';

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
  retail: z.boolean().default(false),
  barcodesRead: z.boolean().default(false),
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

const codeKey = ({ text }: LabelCode) => text.replace(/^0(?=\d{12}$)/, '');
const missingFields = (extras: Extra[]) => PACKAGE_FIELDS.filter((field) => !extras.some((each) => each.field === field));

async function readPackages(photos: Buffer[], submitted: LabelCode[], retailOnly: boolean, signal: AbortSignal) {
  const seen = new Set(submitted.map(codeKey));
  const localCodes: LabelCode[] = [];
  const locatedCodes: NonNullable<LabelReading['locatedCodes']> = [];
  const extras: Extra[] = [];
  const stamps = new Map<number, PackageScan['stamp']>();
  const unread: number[] = [];
  const partial: number[] = [];
  const failures: { index: number; error: HTTPException }[] = [];
  for (const [index, image] of photos.entries()) {
    signal.throwIfAborted();
    let scan: PackageScan;
    try {
      scan = await scanPackage(image, retailOnly, signal);
    } catch (error) {
      if (!(error instanceof HTTPException) || signal.aborted) throw error;
      // Nobody checked it for a login, so it is not sent on either.
      failures.push({ index, error });
      continue;
    }
    if (scan.stamp) stamps.set(index, scan.stamp);
    const login = readFactoryLabel([...submitted, ...localCodes, ...scan.codes]);
    if (login) return { login };
    const photo = index + 1;
    for (const code of scan.codes) {
      locatedCodes.push({ ...code, photo });
      const key = codeKey(code);
      if (!seen.has(key) && submitted.length + localCodes.length < MAX_CODES) {
        localCodes.push(code);
        seen.add(key);
      }
      if (!retailOnly) {
        for (const extra of readGs1(code)) extras.push({ ...extra, place: { photo, box: code.box } });
      }
    }
    const fields = retailOnly ? [] : scan.extras.filter(({ field }) => isPackageField(field));
    for (const extra of fields) {
      extras.push(extra.place ? { ...extra, place: { ...extra.place, photo } } : extra);
    }
    if (scan.codes.length) continue;
    if (!fields.length) unread.push(index);
    else if (missingFields(fields).length) partial.push(index);
  }
  const hasScan = locatedCodes.length > 0 || extras.length > 0;
  if (!retailOnly) {
    for (const extra of submitted.flatMap(readGs1)) {
      if (!extras.some(({ field, value }) => field === extra.field && value === extra.value)) extras.push(extra);
    }
  }
  const missing = missingFields(extras);
  const packageFields = !retailOnly && (hasScan || missing.length > 0) ? missing : undefined;
  const pending = packageFields?.length === 0 ? [] : unread.length ? unread : partial;
  const stamp = pending.length === 1 ? stamps.get(pending[0]!) : undefined;
  if (failures.length === photos.length && failures[0]) throw failures[0].error;
  const problems = failures.map(({ index, error }) => `Photo ${index + 1}: ${error.message}`);
  return { localCodes, locatedCodes, extras, packageFields, pending, stamp, problems };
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
    if (pieceLabel(value)) return 'identifier';
    if (clearAsin(value)) return 'partNumber';
    if (readPpid(value) || isSerial(value)) return 'serialNumber';
    return field === 'serialNumber' && hasPpid ? 'identifier' : field;
  };
  const usable = findings.filter(({ value }) => !isBoardCode(value) && !isFnsku(value) && !isNothing(value));
  return usable.map(({ field: read, value, note }) => {
    const field = fieldOf(read, value);
    if (!isNumberField(field)) return { field, value, codes: [], sources, ...(note && { note }) };
    const { misread, ...match } = matchToCodes(clearAsin(value) ?? value, codes);
    const notes = [note, misread && `Claude read ${misread}`].filter(Boolean).join('. ');
    return { field, ...match, sources, ...(notes && { note: notes }) };
  });
}

const valuesOf = (findings: { field: LabelField; value: string }[], field: LabelField) =>
  findings.filter((finding) => finding.field === field).map(({ value }) => value);

const isUniFi = (vendor: string) => /^(?:Ubiquiti|UniFi)\b/i.test(vendor);

function deviceAnswer(answer: ClaudeReading, found: SourcedFinding[]): ClaudeReading {
  const findings = [...found, ...answer.findings];
  if (!valuesOf(findings, 'vendor').some(isUniFi)) return answer;
  const models = valuesOf(findings, 'model').filter(uniFiModel);
  const serials = new Set(answer.findings.flatMap(({ field, value }) => {
    const tag = (field === 'serialNumber' || field === 'identifier') && readUbiquiti(value);
    return tag ? [tag.serialNumber] : [];
  }));
  const safe: ClaudeReading['findings'] = [];
  if (!valuesOf(found, 'vendor').length) safe.push({ field: 'vendor', value: 'Ubiquiti' });
  if (!valuesOf(found, 'model').length && models.length === 1) safe.push({ field: 'model', value: models[0]! });
  if (!valuesOf(found, 'serialNumber').length && serials.size === 1) safe.push({ field: 'serialNumber', value: [...serials][0]! });
  return { findings: safe, extras: [], guesses: [], receiptPhotos: [] };
}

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
  app.post('/', limitReaderUploads, bodyLimit({ maxSize: MAX_PHOTOS * MAX_PHOTO_BYTES + 1024 * 1024, onError: tooLarge }), async (c) => {
    const form = await c.req.formData().catch(() => {
      throw fail(400, 'The photos could not be read');
    });
    const { mode, codes: input, confirmed, retail, barcodesRead } = readRequest(form);
    const tags = input.flatMap(({ text }) => readUbiquiti(text) ?? []);
    const submitted = input.map((code) => {
      const tag = readUbiquiti(code.text);
      return tag?.setupCode ? { ...code, text: tag.serialNumber } : code;
    });
    const photos = await readPhotos(form);
    const login = readFactoryLabel(submitted, confirmed);
    if (login) return c.json(login);
    const local = mode === 'package' || retail
      ? await readPackages(photos, submitted, mode !== 'package', c.req.raw.signal)
      : null;
    if (local?.login) return c.json(local.login);
    const codes = [...submitted, ...(local?.localCodes ?? [])];
    const values = [...submitted, ...(local?.locatedCodes ?? [])].map(({ text }) => text).concat(confirmed.map(({ value }) => value));
    if (values.some((value) => !pieceLabel(value) && containsPairing(value)) || await privatePairing(db, values)) {
      throw fail(400, 'This looks like a pairing code. Use Add attribute to scan it privately instead.');
    }
    const pending = local?.pending ?? photos.map((_, index) => index);
    const fields = local?.packageFields;

    const [{ findings: found, problems }, products, vendors] = await Promise.all([
      tags.some((tag) => tag.setupCode) ? runReaders([builtInRules], input) : labelReaders(db, runner).then((readers) => runReaders(readers, codes)),
      listProducts(db),
      listVendors(db),
    ]);
    problems.push(...(local?.problems ?? []));
    const stopPrint = new AbortController();
    const stopClaude = new AbortController();
    const request = c.req.raw.signal;
    const canReadDevice = !local && photos.length > 0 && (tags.length === 1 || codes.every(({ text }) => isProductCode(text)));
    const printed = canReadDevice
      ? readDevice(photos, AbortSignal.any([request, stopPrint.signal]), tags[0]?.serialNumber)
      : Promise.resolve(undefined);
    const privateQR = input.some(({ text, format }) => format === 'QRCode' && readUbiquiti(text));
    const canAsk = pending.length && claude && !privateQR && !values.some(containsPieceLabel) && !request.aborted;
    let usedClaude = false;
    const askClaude = async (claude: Claude) => {
      const [vendor] = valuesOf(found, 'vendor');
      const texts = [...valuesOf(found, 'partNumber'), ...codes.map(({ text }) => text)];
      const catalog = local ? { products: [], vendors: [] } : chooseCatalog({ ...(vendor && { vendor }), partNumbers: texts }, products, vendors);
      const isCorrected = ({ field, value }: SourcedFinding) =>
        isUnitField(field) && confirmed.some((each) => each.field !== field && plainNumber(each.value) === plainNumber(value));
      const start = performance.now();
      const done = (result: ClaudeFailure | 'ok') => metrics.aiCalled(result, (performance.now() - start) / 1000);
      try {
        const context = local || codes.some(({ format }) => isCode39(format))
          ? { codes: [], found: [], confirmed: [] }
          : { codes, found: found.filter((each) => !isCorrected(each)), confirmed };
        const question = { photos: pending.map((index) => photos[index]!), ...context, mode, catalog, ...(fields && { packageFields: fields }) };
        usedClaude = true;
        const reading = await claude.readLabel(question, AbortSignal.any([request, stopClaude.signal]));
        done('ok');
        return rename(reading, found, vendors);
      } catch (error) {
        if (stopClaude.signal.aborted) return null;
        if (error instanceof HTTPException) usedClaude = false;
        if (!(error instanceof ClaudeError)) throw error;
        done(error.reason);
        console.error(`reading a photo failed: ${error.reason}: ${error.message}`);
        throw fail(...ANSWERS[error.reason]);
      }
    };
    let answer: ClaudeReading | null = null;
    const ask = () => limited(c.get('session').userId, () => askClaude(claude!));
    const parallel = canAsk && canReadDevice && barcodesRead && !tags.length;
    const remote = parallel ? ask().then((reading) => ({ reading }), (error: unknown) => ({ error })) : null;
    const first = remote && await Promise.race([remote, printed.then(() => null)]);
    const vendor = first && 'reading' in first && first.reading && valuesOf(first.reading.findings, 'vendor')[0];
    if (vendor && !isUniFi(vendor)) stopPrint.abort();
    const print = stopPrint.signal.aborted ? undefined : await printed;
    if (print) {
      for (const field of ['serialNumber', 'vendor', 'model'] as const) {
        const value = print[field];
        if (value && !valuesOf(found, field).includes(value)) {
          found.push({ field, value, sources: [{ id: 'print', name: 'Printed label' }], codes: [] });
        }
      }
    }
    const completeDevice = !!print?.serialNumber && !!print.model;
    if (completeDevice) {
      stopClaude.abort();
    } else if (canAsk && !request.aborted) {
      try {
        const result = remote ? await remote : { reading: await ask() };
        if ('error' in result) throw result.error;
        if (result.reading) answer = deviceAnswer(result.reading, found);
      } catch (error) {
        if (!local || (!local.extras.length && !local.locatedCodes.length)) throw error;
        if (error instanceof HTTPException && error.status === 403) throw error;
        problems.push(error instanceof HTTPException ? error.message : ANSWERS.unreachable[1]);
      }
    }

    const credentials = answer?.findings.filter(({ field }) => isFactoryField(field));
    if (credentials?.length) {
      const sources = [{ id: 'claude', name: 'Claude' }];
      const reading = privateReading(credentials.map(({ field, value }) => ({ field, value, codes: [], sources, check: true })));
      return c.json({ ...reading, usedClaude });
    }
    if (fields && answer) {
      const stamp = local?.stamp;
      const extras = answer.extras.filter(({ field }) => isPackageField(field) && fields.includes(field)).flatMap((extra) => {
        if (!stamp || extra.field !== 'packageDate') return [extra];
        return agreesWithStamp(extra.value.split(':')[1]!, stamp.pack) ? [{ ...extra, crop: stamp.crop }] : [];
      });
      answer = { findings: [], guesses: [], receiptPhotos: [], extras };
    }
    const findings = joinFindings([...found, ...(answer ? checkClaude(answer, codes) : [])]);
    const has = (field: string) => findings.some((finding) => finding.field === field);
    const known = findKnown(products, codes, findings, answer?.product);
    const isUnexplained = (index: number) =>
      !findings.some(({ codes: from, value }) => from.includes(index) || plainNumber(value) === plainNumber(codes[index]!.text));
    const saysType = (field: string) => (field === 'vendor' ? known[0]?.vendor : field === 'partNumber' && known.length > 0);
    const missing = REQUIRED_FIELDS.filter((field) => !has(field) && !saysType(field));
    const needsName = mode === 'ideas' && !has('name') && !codes.some(({ text }) => readHpTag(text));
    const extras = [...(answer?.extras ?? []), ...(local?.extras ?? [])];

    return c.json<LabelReading>({
      usedClaude,
      ...(local && { localCodes: local.localCodes, locatedCodes: local.locatedCodes }),
      findings: findings.map((finding) => ({
        ...finding,
        check: isNumberField(finding.field) && finding.codes.length === 0 && finding.sources.every(({ id }) => id === 'claude' || id === 'print'),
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
      receiptPhotos: answer?.receiptPhotos.map((photo) => pending[photo - 1]! + 1) ?? [],
      problems,
      isIncomplete: mode === 'package' ? missingFields(extras).length > 0
        : retail ? !codes.some(({ gs1, text }) => !gs1 && isProductCode(text))
        : !completeDevice && (missing.length > 0 || needsName),
    });
  });
  return app;
}
