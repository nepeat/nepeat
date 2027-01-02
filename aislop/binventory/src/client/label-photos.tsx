import type { ComponentChildren } from 'preact';
import { clearAsin, containsPieceLabel, pieceLabel, retailKey } from '../shared/amazon.js';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { withTrueType } from '../shared/file-types.js';
import { isProductCode, readFactoryLabel } from '../shared/label-rules.js';
import {
  isPackageField,
  MAX_PHOTOS,
  privateReading,
  type ConfirmedLabel,
  type ExtraField,
  type KnownProduct,
  type LabelReading,
} from '../shared/label-values.js';
import { FACTORY_FIELDS, isFactoryField, LABEL_FIELDS, type LabelCode, type LabelField } from '../shared/labels.js';
import { dateLabel, type DateKind } from '../shared/lots.js';
import { stickerUpc } from '../shared/package-label.js';
import { productName, productNumbers } from '../shared/products.js';
import type { FileKind, Product } from '../shared/types.js';
import { plainNumber, readUbiquiti } from '../shared/units.js';
import { api } from './api.js';
import { decodeAll } from './decoder.js';
import type { useFactoryFields } from './factory-login.js';
import { useAction } from './hooks.js';
import { useOnce } from './server.js';
import { photoLoss, useReloadLoss } from './reload.js';
import { usePortion } from './pages.js';
import { tell } from './moved.js';
import { needsReload } from './parts.js';
import { PhotoButton, photoPanel } from './photo-button.js';
import { redrawPhoto } from './photos.js';
import { Notice, Problem, Questions, ThingRow, type Decision } from './ui.js';
import { Kept, useKept } from './unfinished.js';

export type ConfirmField = LabelField | ExtraField | 'barcode' | 'product';

export const FIELD_NAMES: Record<ConfirmField, string> = {
  product: 'Same type as',
  serialNumber: 'Serial number',
  assetTag: 'Asset tag',
  factoryUsername: 'Factory user name',
  factoryPassword: 'Factory password',
  factoryHostname: 'Factory host name',
  partNumber: 'Part number',
  vendor: 'Vendor',
  name: 'Name',
  model: 'Model',
  identifier: 'Other number',
  barcode: 'Barcode',
  kind: 'Kind',
  description: 'Description',
  quantity: 'Quantity',
  lotNumber: 'Lot number',
  packageDate: 'Package date',
  seller: 'Seller',
  purchaseDate: 'Bought on',
  price: 'Price',
};
const ORDER = Object.keys(FIELD_NAMES) as ConfirmField[];
const HAS_MANY: readonly ConfirmField[] = ['partNumber', 'identifier'];
const isKind = (field: ConfirmField): field is LabelField => (LABEL_FIELDS as readonly ConfirmField[]).includes(field);
const nameOfKind = (field: LabelField) => (field === 'identifier' ? 'Another number of this unit' : FIELD_NAMES[field]);

export interface Proposal {
  /** From what was read. It stays the same when a person says that it is something else. */
  key: string;
  field: ConfirmField;
  value: string;
  origin: string;
  crop?: string;
  check: boolean;
  product?: Product;
  /** What it was taken for, when a person said that it is something else. */
  readAs?: ConfirmField;
  /** What the form had there before a person confirmed this. */
  before?: string;
  previousProduct?: Product | null;
  unknownSerial?: string;
}

export interface TakenPhoto {
  photo: Blob;
  preview: string;
  name: string;
  kind: FileKind;
  keep: boolean;
}

async function preparePhoto(file: File, packageFirst: boolean): Promise<Omit<TakenPhoto, 'preview'>> {
  const source = await withTrueType(file);
  let redrawn = await redrawPhoto(source, packageFirst ? 2500 : undefined);
  if (packageFirst && redrawn && redrawn.photo.size > 3 * 1024 * 1024) redrawn = await redrawPhoto(source);
  if (!redrawn) throw new Error(`This browser cannot open ${file.name}.`);
  const { photo } = redrawn;
  const name = `${file.name.replace(/\.\w+$/, '')}.jpg`;
  return { photo, name, kind: 'photo', keep: true };
}

export async function keepPhotos(code: string, photos: TakenPhoto[]): Promise<void> {
  let failed = 0;
  for (const { photo, name, kind, keep } of photos) {
    if (keep) await api.attach(code, kind, name, photo).catch(() => (failed += 1));
  }
  if (failed > 0) tell({ text: 'The item is saved, but not every photo was. You can add them again on its page.', tone: 'bad', stays: true });
}

const describeKnown = (product: KnownProduct) =>
  [
    productNumbers(product).join(', '),
    product.number && `${product.number} is on the label`,
    product.number === null && 'Claude takes it for the same product, but none of its numbers is on the label',
  ]
    .filter(Boolean)
    .join('. ') + '.';

function describeOrigin({ sources, codes, note, check }: LabelReading['findings'][number]): string {
  const readers = sources.filter(({ id }) => id !== 'claude');
  const scripts = readers.filter(({ id }) => id !== 'rules').map(({ name }) => name);
  const isClaude = sources.some(({ id }) => id === 'claude');
  const from =
    codes.length === 0
      ? isClaude ? 'Read by Claude' : 'From a rule'
      : isClaude && readers.length === 0 ? 'Read by Claude, matches a barcode' : 'From a barcode';
  return [from, ...scripts, note, check && 'Check every character'].filter(Boolean).join('. ') + '.';
}

function distinct(values: Proposal[], settled: Proposal[] = []) {
  const byKey = new Map<string, Proposal>();
  for (const each of values) {
    if (!byKey.get(each.key)?.crop || each.crop) byKey.set(each.key, each);
  }
  for (const each of settled) byKey.set(each.key, each);
  return [...byKey.values()];
}

const comparable = (field: ConfirmField, value: string) => isFactoryField(field) || isPackageField(field) ? value : plainNumber(value);
const proposalKey = (field: ConfirmField, value: string) => `${field} ${comparable(field, value)}`;
function display(field: ConfirmField, value: string): string {
  if (field !== 'packageDate' || !value) return value;
  const [kind, date] = value.split(':');
  if (!date || !Number.isFinite(Date.parse(date))) return value;
  return dateLabel({ kind: kind as DateKind, date, number: '', quantity: 0 });
}
const isEqual = (one: Proposal, other: Proposal) =>
  one.field === other.field && comparable(one.field, one.value) === comparable(one.field, other.value);
/** Only one of the two can be right, or both say the same. */
const isRival = (one: Proposal, other: Proposal) =>
  one.key !== other.key && one.field === other.field && (!HAS_MANY.includes(one.field) || isEqual(one, other));
const asRead = ({ readAs, ...proposal }: Proposal): Proposal => (readAs ? { ...proposal, field: readAs } : proposal);

const isRetail = ({ text, gs1 }: LabelCode) => !gs1 && isProductCode(text);

function propose(reading: LabelReading, codes: LabelCode[]): Proposal[] {
  const add = (field: ConfirmField, value: string, origin: string, more: Partial<Proposal> = {}): Proposal => ({
    key: proposalKey(field, value),
    field,
    value,
    origin,
    check: false,
    ...more,
  });
  const retail = reading.isPrivate ? [] : codes.filter(isRetail);
  const stickers = reading.isPrivate || retail.length ? [] : codes.flatMap(({ text, box }) => {
    const value = stickerUpc(text);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    return value && x > .1 && x < .9 && y > .1 && y < .9 ? [value] : [];
  });
  return [
    ...reading.products.map((product) =>
      add('product', productName(product), describeKnown(product), {
        key: `product ${product.id}`,
        check: product.number === null,
        product,
      }),
    ),
    ...reading.findings.map((finding) => {
      const origin = reading.isPrivate && finding.note ? `${finding.note}.` : describeOrigin(finding);
      return add(finding.field, finding.value, origin, { check: finding.check });
    }),
    ...retail.map(({ text }) => add('barcode', clearAsin(text) ?? text, 'From a barcode.')),
    ...stickers.map((value) => add('barcode', value, 'Worked out from a store sticker. Check the original barcode.', { check: true })),
    ...reading.extras.map(({ field, value, origin, crop }) =>
      add(field, value, origin ?? (crop || reading.usedClaude === false ? 'From the package.' : 'Suggested by Claude.'), {
        check: isPackageField(field),
        ...(field === 'packageDate' && crop?.startsWith('data:image/jpeg;base64,') && { crop }),
      })),
  ].sort((a, b) => ORDER.indexOf(a.field) - ORDER.indexOf(b.field));
}

interface LabelPhotosOptions {
  form?: string;
  lookup?: ComponentChildren;
  photoPrompt?: string;
  readOnly?: boolean;
  login?: ReturnType<typeof useFactoryFields> | undefined;
  product?: Product | null;
  unknownSerial?: string | undefined;
  /** The fields that the form has at the moment. */
  fields: readonly ConfirmField[];
  /**
   * The current field, including all lines for a list. Null if there is no place for it at the moment.
   */
  contentOf: (field: ConfirmField) => string | null;
  /** Puts a confirmed value into the form, or takes it out again and gives back what was there before. */
  onDecide: (proposal: Proposal, isWanted: boolean) => void;
  submit: string;
  /** Read the photo only when one of these is missing from the codes. */
  needs?: readonly ConfirmField[];
}

/**
 * The button for photos of a label, and the questions about what they say. Only a value that a person accepts reaches the
 * form, with a "Yes" or by saying what it really is.
 */
export function useLabelPhotos(options: LabelPhotosOptions) {
  const { submit, needs } = options;
  const login = options.login?.enabled ? options.login : undefined;
  const readingPackage = needs?.some(isPackageField);
  const fields = login ? [...options.fields, ...FACTORY_FIELDS] : options.fields;
  const retail = !readingPackage && fields.includes('barcode') && !fields.includes('serialNumber');
  const packageFirst = readingPackage || retail;
  const contentOf = (field: ConfirmField) =>
    isFactoryField(field) ? login?.contentOf(field) : options.contentOf(field);
  const onDecide = (proposal: Proposal, wanted: boolean) => {
    if (isFactoryField(proposal.field)) login?.decide(proposal.field, proposal.value, proposal.before, wanted);
    else options.onDecide(proposal, wanted);
  };
  const { data: service } = useOnce(['photo service'], api.photoService);
  const { busy, error, run } = useAction();
  const [photos, setPhotos] = useKept<TakenPhoto[]>('photos', []);
  const [codes, setCodes] = useKept<LabelCode[]>('codes', []);
  const [reading, setReading] = useKept<LabelReading | undefined>('reading', undefined);
  const existing = usePortion(reading, reading?.existing ?? []);
  const [added, setAdded] = useKept<Proposal[]>('added', []);
  /** What a person accepted or gave another kind. It stays when the photos are read again. */
  const [settled, setSettled] = useKept<Proposal[]>('settled', []);
  const [decisions, setDecisions] = useKept<Record<string, Decision>>('decisions', {});
  const [stage, setStage] = useState('');
  const [usedClaude, setUsedClaude] = useKept('usedClaude', false);
  const keptValues = useContext(Kept);
  const [isPrivate, setPrivate] = useState(false);
  const [preparing, setPreparing] = useState(0);
  useReloadLoss(photoLoss((keptValues ? 0 : photos.length) + preparing, options.form ?? 'this form'));
  const panelRef = useRef<HTMLDivElement>(null);

  const previews = useRef<string[]>([]);
  previews.current = photos.map(({ preview }) => preview);
  useEffect(() => () => {
    if (keptValues && !isPrivate) return;
    previews.current.forEach((preview) => URL.revokeObjectURL(preview));
    if (isPrivate) {
      for (const key of ['photos', 'codes', 'reading', 'added', 'settled', 'decisions', 'usedClaude']) keptValues?.delete(key);
    }
  }, [isPrivate]);

  const update = ({ preview }: TakenPhoto, change: Partial<TakenPhoto>) =>
    setPhotos((before) => before.map((each) => (each.preview === preview ? { ...each, ...change } : each)));

  const readPhotos = async (all: TakenPhoto[], found: LabelCode[], known: LabelReading, confirmed: ConfirmedLabel['values']) => {
    if (isPrivate || known.isPrivate || readFactoryLabel(found, confirmed) || found.some(({ text }) => containsPieceLabel(text))) return;
    setStage(packageFirst ? 'Reading the package…' : found.some(({ text }) => readUbiquiti(text)) || service?.host === null ? 'Reading the label…' : 'Asking Claude…');
    const answer = await api.readLabel(
      readingPackage ? 'package' : known.products.length > 0 ? 'detect' : 'ideas',
      found,
      all.slice(-MAX_PHOTOS).map(({ photo }) => photo),
      confirmed,
      ...(retail ? [true] : []),
    );
    const first = Math.max(0, all.length - MAX_PHOTOS);
    for (const position of answer.receiptPhotos) {
      const receipt = all[first + position - 1];
      if (receipt) update(receipt, { kind: 'receipt' });
    }
    setUsedClaude(usedClaude || (answer.usedClaude ?? !packageFirst));
    if (answer.isPrivate) setPrivate(true);
    else if (answer.localCodes?.length) setCodes([...found, ...answer.localCodes]);
    setReading(answer);
  };

  const read = (files: File[], localOnly = false) =>
    run(async () => {
      setPreparing(files.length);
      if (files.length > MAX_PHOTOS) throw new Error(`Choose at most ${MAX_PHOTOS} photos at a time.`);
      setStage('Reading the barcodes…');
      const found = [...codes];
      const decoded = await decodeAll(files);
      for (const code of decoded) {
        if (!found.some(({ text, format }) => text === code.text && format === code.format)) found.push(code);
      }
      setCodes(found);
      const factory = readFactoryLabel(found);
      if (factory || localOnly || isPrivate) {
        setPrivate(true);
        setReading(factory ?? privateReading([]));
        if (localOnly) panelRef.current?.scrollIntoView({ block: 'start' });
        return;
      }
      const prepared: Omit<TakenPhoto, 'preview'>[] = [];
      for (const file of files) prepared.push(await preparePhoto(file, packageFirst));
      const taken = prepared.map((each) => ({ ...each, preview: URL.createObjectURL(each.photo) }));
      const all = [...photos, ...taken];
      setPhotos(all);
      setPreparing(0);
      const detected = await api.readLabel(readingPackage ? 'package' : 'detect', found);
      const known = readingPackage || detected.products.length > 0 ? detected : await api.readLabel('ideas', found);
      setReading(known);
      if (known.isPrivate) {
        setPrivate(true);
        return;
      }
      if (packageFirst && reading) setAdded(distinct([...added, ...propose(reading, codes)]));
      if (retail) {
        if (!decoded.some(isRetail)) await readPhotos(taken, found, known, said);
        return;
      }
      const isCorrected = ({ field, value }: LabelReading['findings'][number]) =>
        settled.some((each) => each.readAs === field && each.field !== field && plainNumber(each.value) === plainNumber(value));
      const isFound = (field: ConfirmField) =>
        known.findings.some((each) => each.field === field && !isCorrected(each)) ||
        known.extras.some((each) => each.field === field && decisions[proposalKey(field, each.value)] !== 'no');
      const isIncomplete = needs ? !needs.every(isFound) : known.isIncomplete || !isFound('serialNumber');
      if (!isIncomplete) return;
      if (readingPackage) await readPhotos(taken, found, known, said);
      else if (!found.length || found.some(({ text }) => readUbiquiti(text) || isProductCode(text)) || (service ?? (await api.photoService())).host) {
        await readPhotos(all, found, known, said);
      }
    }).finally(() => setPreparing(0));

  const proposals = distinct([...(reading ? propose(reading, codes) : []), ...added.filter((each) =>
    each.field !== 'barcode' || !each.check || !codes.some(isRetail))], settled).filter(
    (each) => settled.includes(each) || !settled.some((other) => isEqual(each, other)),
  );
  const hasField = (field: ConfirmField) => fields.includes(field) && contentOf(field) !== null;
  const hasPart = (type: Product, value: string) => type.partNumbers.some((part) => plainNumber(retailKey(part)) === plainNumber(retailKey(value)));
  const shown = proposals.filter(({ field, value }) =>
    hasField(field) && !(field === 'partNumber' && options.product && hasPart(options.product, value)));
  const forgetLot = () => {
    const belongsToLot = ({ field }: Proposal) => isPackageField(field) || field === 'quantity';
    const next = { ...decisions };
    for (const each of proposals) if (belongsToLot(each)) delete next[each.key];
    setDecisions(next);
    setSettled(settled.filter((each) => !belongsToLot(each)));
  };
  /** What a "Yes" would take out of the form. */
  const inTheWayOf = ({ field, value, product }: Proposal) => {
    if (field === 'partNumber' && options.product) return productName(options.product);
    if (HAS_MANY.includes(field)) return '';
    if (field === 'product' && options.product) return options.product.id === product?.id ? '' : productName(options.product);
    const current = contentOf(field);
    if (isFactoryField(field)) return (current && current !== value) || (current === undefined && login?.hasSaved) ? 'saved' : '';
    const content = current ?? '';
    return comparable(field, content) === comparable(field, value) ? '' : content;
  };

  const decide = (chosen: Proposal[], decision: Decision | null) => {
    const next = { ...decisions };
    let kept = settled;
    for (const proposal of chosen) {
      const last = kept.find(({ key }) => key === proposal.key);
      if (last && next[last.key] === 'yes') onDecide(last, false);
      if (decision) next[proposal.key] = decision;
      else delete next[proposal.key];
      kept = kept.filter((each) => each !== last);
      if (decision !== 'yes') {
        if (proposal.readAs) kept = [...kept, proposal];
        continue;
      }
      const rival = kept.find((each) => next[each.key] === 'yes' && isRival(each, proposal));
      if (rival) delete next[rival.key];
      const content = contentOf(proposal.field);
      const replacing = rival && (proposal.field === 'product' ? rival.product?.id === options.product?.id : rival.value === content);
      const before = replacing ? rival.before : content;
      const accepted: Proposal = { ...proposal };
      if (before != null) accepted.before = before;
      else delete accepted.before;
      if (proposal.field === 'product') accepted.previousProduct = (replacing ? rival.previousProduct : options.product) ?? null;
      if (proposal.field === 'serialNumber') {
        const unknown = replacing ? rival.unknownSerial : options.unknownSerial;
        if (unknown !== undefined) accepted.unknownSerial = unknown;
        else delete accepted.unknownSerial;
      }
      kept = [...kept.filter((each) => each !== rival || each.readAs), accepted];
      onDecide(accepted, true);
    }
    setSettled(kept);
    setDecisions(next);
  };
  /** Accepts a value whose kind a person said. Something else in the form is not replaced without a "Yes". */
  const accept = (proposal: Proposal) => decide([proposal], inTheWayOf(proposal) ? null : 'yes');
  const open = shown.filter(({ key }) => !decisions[key]);
  const safe = open.filter((each) => !each.check && !inTheWayOf(each) && !shown.some((other) => isRival(each, other)));
  const choosing = safe.find((each) => each.field === 'product')?.product;
  const sure = safe.filter(({ field, value }) => field !== 'partNumber' || !choosing || hasPart(choosing, value));

  const isSaid = ({ key, readAs }: Proposal) => decisions[key] === 'yes' || readAs !== undefined;
  const valuesOf = (chosen: Proposal[]) => chosen.flatMap(({ field, value }) => (isKind(field) ? [{ field, value }] : []));
  const said = valuesOf(shown.filter(isSaid));

  const correct = (proposal: Proposal, field: LabelField) => {
    if (isFactoryField(field)) setPrivate(true);
    const corrected = { ...proposal, field, readAs: proposal.readAs ?? proposal.field };
    accept(corrected);
    // Once the serial number is missing, the page goes on as if the barcodes had none.
    const others = shown.filter(({ key }) => key !== proposal.key);
    const isMissing =
      proposal.field === 'serialNumber' &&
      field !== 'serialNumber' &&
      !inTheWayOf(proposal) &&
      !others.some((each) => each.field === 'serialNumber');
    if (isMissing && !isFactoryField(field) && !isPrivate && !usedClaude && service?.host && reading) {
      void run(() => readPhotos(photos, codes, reading, valuesOf([...others.filter(isSaid), corrected])));
    }
  };

  const toQuestion = (proposal: Proposal) => {
    const { key, field, value, origin: note, check } = proposal;
    const instead = decisions[key] ? '' : inTheWayOf(proposal);
    const piece = pieceLabel(value);
    const kinds = field === 'factoryPassword' || piece || clearAsin(value) ? [] :
      LABEL_FIELDS.filter((kind) => kind === field || hasField(kind));
    const warning = field === 'partNumber' ? `Yes adds this number to the shared type “${instead}”.`
      : isFactoryField(field) ? 'Yes replaces this part of the factory login.' : `The form has “${display(field, instead)}”. Yes replaces it.`;
    return {
      proposal,
      key,
      value: display(field, value),
      crop: proposal.crop,
      note,
      check,
      label: piece ? piece.gtin ? 'GS1 unit' : 'Amazon Transparency' : clearAsin(value) ? 'ASIN' : FIELD_NAMES[field],
      kind: field,
      ...(isKind(field) && kinds.length > 1 && { kinds: kinds.map((kind) => [kind, nameOfKind(kind)] as const) }),
      ...(instead && { warning }),
    };
  };

  const nameCode = (index: number, field: LabelField) => {
    if (isFactoryField(field)) setPrivate(true);
    const value = codes[index]!.text;
    const proposal = { key: `${field} ${plainNumber(value)}`, field, value, origin: 'You said what this barcode is.', check: false };
    setAdded((before) => [...before.filter(({ key }) => key !== proposal.key), proposal]);
    accept(proposal);
  };
  const named = new Set(added.map(({ value }) => value));
  const guesses = (isPrivate ? [] : reading?.guesses ?? []).filter(({ code }) => !named.has(codes[code]!.text));

  const confirmed: ConfirmedLabel = isPrivate || busy ? { codes: [], values: [], usedClaude: false } : {
    codes,
    values: valuesOf(shown.filter(({ key }) => decisions[key] === 'yes')),
    usedClaude,
  };

  const sticker = (
    <PhotoButton class="wide" disabled={busy} onFiles={(files) => read(files, true)}>
      {service?.host === null ? 'Read a sticker' : 'Read a sticker without Claude'}
    </PhotoButton>
  );

  const photoButton = (
    <PhotoButton multiple class={options.lookup ? 'min-w-0 flex-1 px-1' : 'w-full'} disabled={busy} onFiles={read}>
      {busy ? stage : photos.length > 0 ? 'Add another photo' : options.photoPrompt ?? 'Read label photos'}
    </PhotoButton>
  );
  const panel = (
    <div class={photoPanel} ref={panelRef}>
      {options.lookup ? <div class="flex gap-2 [&>.lookup-button]:px-2">{photoButton}{options.lookup}</div> : photoButton}
      <Problem text={error} />
      {needsReload(error) && <p>What you typed is kept. Please take the photo again after that.</p>}
      {reading?.problems.map((problem) => (
        <Notice key={problem} tone="warn">
          {problem}
        </Notice>
      ))}
      {reading && fields.includes('serialNumber') && reading.existing.length > 0 && (
        <Notice tone="warn">
          <p>One of these numbers is already in binventory.</p>
          <ul class="rows">
            {existing.rows.map((thing) => (
              <ThingRow key={thing.id} thing={thing} />
            ))}
          </ul>
          {existing.more}
          {reading.existing.length === 1 && (
            <a class="button w-full" href={`/move?from=${reading.existing[0]!.code}`}>
              Move it
            </a>
          )}
        </Notice>
      )}
      {reading && shown.length === 0 && !busy && !error && (
        <Notice tone="warn">
          {isPrivate && login ? 'Include the iLO DNS name and its barcode, or fill in the login by hand.'
            : packageFirst && !isPrivate ? `Nothing found. Try a close-up of the ${retail ? 'barcode' : 'stamp'}.`
            : 'Nothing was found in that photo.'}
        </Notice>
      )}
      {shown.length > 0 && (
        <Questions
          questions={shown.map(toQuestion)}
          decisions={decisions}
          onDecide={({ proposal }, decision) => decide([decision ? proposal : asRead(proposal)], decision)}
          onKind={({ proposal }, kind) => correct(proposal, kind as LabelField)}
        />
      )}
      {!busy && sure.length > 1 && (
        <button type="button" class="wide" onClick={() => decide(sure, 'yes')}>
          Yes to {sure.length === shown.length ? `all ${sure.length}` : `the ${sure.length} that need no check`}
        </button>
      )}
      {!isPrivate && !busy && reading && service?.host && photos.length > 0 &&
        !codes.some(({ text, format }) => containsPieceLabel(text) || (format === 'QRCode' && readUbiquiti(text))) && (
        <button type="button" class="link" onClick={() => run(() => readPhotos(photos, codes, reading, said))}>
          {packageFirst ? 'Read photos again' : usedClaude ? 'Ask Claude again' : 'Something is wrong or missing? Ask Claude'}
        </button>
      )}
      {guesses.length > 0 && (
        <details>
          <summary>
            {guesses.length} other {guesses.length === 1 ? 'barcode' : 'barcodes'}
          </summary>
          <ul>
            {guesses.map(({ code, guesses: all }) => {
              const fieldsFor = all.flatMap(({ field, text }) => (field && hasField(field) ? [{ field, text }] : []));
              return (
                <li key={code} class="grid border-t border-line py-2">
                  <b class="wrap-anywhere">{codes[code]!.text}</b>
                  <small>{all.filter(({ field }) => !field).map(({ text }) => text).join(', or ') || 'Not recognised'}</small>
                  {fieldsFor.length > 0 && (
                    <div class="buttons">
                      {fieldsFor.map(({ field, text }) => (
                        <button key={field} type="button" onClick={() => nameCode(code, field)}>
                          {text}
                        </button>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {!options.readOnly && !isPrivate && photos.length > 0 && (
        <ul class="ticks">
          {photos.map((each) => (
            <li key={each.preview}>
              <label class="items-center px-0! py-2!">
                <input type="checkbox" checked={each.keep} onChange={() => update(each, { keep: !each.keep })} />
                <img class="aspect-square w-[3.5rem] rounded-sm object-cover" src={each.preview} alt="" />
                <span>{each.kind === 'receipt' ? 'Keep as a receipt' : 'Keep this photo'}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {open.length > 0 && !busy && (
        <p>
          <small>What you do not answer is left out when you press {submit}.</small>
        </p>
      )}
    </div>
  );

  return { panel, sticker, forgetLot, isReading: busy, photos: isPrivate || busy ? [] : photos, hasPhotos: isPrivate || photos.length > 0 || busy, confirmed };
}
