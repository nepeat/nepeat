import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { isProductCode } from '../shared/label-rules.js';
import {
  MAX_PHOTOS,
  type ConfirmedLabel,
  type Extra,
  type ExtraField,
  type KnownProduct,
  type LabelReading,
} from '../shared/label-values.js';
import type { LabelCode, LabelField } from '../shared/labels.js';
import { productName, productNumbers } from '../shared/products.js';
import type { FileKind, Product } from '../shared/types.js';
import { plainNumber } from '../shared/units.js';
import { api } from './api.js';
import { decodeAll } from './decoder.js';
import { useAction, useLoad } from './hooks.js';
import { tell } from './moved.js';
import { needsReload } from './parts.js';
import { redrawPhoto } from './photos.js';
import { Notice, Problem, Questions, ThingRow, type Decision } from './ui.js';
import { Kept, useKept } from './unfinished.js';

export type ConfirmField = LabelField | ExtraField | 'barcode' | 'product';

export const FIELD_NAMES: Record<ConfirmField, string> = {
  product: 'Same type as',
  serialNumber: 'Serial number',
  partNumber: 'Part number',
  vendor: 'Vendor',
  name: 'Name',
  model: 'Model',
  identifier: 'Other number',
  barcode: 'Barcode',
  kind: 'Kind',
  description: 'Description',
  quantity: 'Quantity',
  seller: 'Seller',
  purchaseDate: 'Bought on',
  price: 'Price',
};
const ORDER = Object.keys(FIELD_NAMES) as ConfirmField[];
const HAS_MANY: readonly ConfirmField[] = ['partNumber', 'identifier'];

export interface Proposal {
  key: string;
  field: ConfirmField;
  value: string;
  origin: string;
  check: boolean;
  product?: Product;
}

export interface TakenPhoto {
  photo: Blob;
  preview: string;
  name: string;
  kind: FileKind;
  keep: boolean;
}

async function preparePhoto(file: File): Promise<Omit<TakenPhoto, 'preview'>> {
  const redrawn = await redrawPhoto(file);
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

const distinct = (values: Proposal[]) => [...new Map(values.map((each) => [each.key, each])).values()];

function propose(reading: LabelReading, codes: LabelCode[]): Proposal[] {
  const add = (field: ConfirmField, value: string, origin: string, more: Partial<Proposal> = {}): Proposal => ({
    key: `${field} ${plainNumber(value)}`,
    field,
    value,
    origin,
    check: false,
    ...more,
  });
  const retail = codes.find(({ text }) => isProductCode(text));
  return [
    ...reading.products.map((product) =>
      add('product', productName(product), describeKnown(product), {
        key: `product ${product.id}`,
        check: product.number === null,
        product,
      }),
    ),
    ...reading.findings.map((finding) =>
      add(finding.field, finding.value, describeOrigin(finding), { check: finding.check }),
    ),
    ...(retail ? [add('barcode', retail.text, 'From a barcode.')] : []),
    ...reading.extras.map(({ field, value }: Extra) => add(field, value, 'Suggested by Claude.')),
  ].sort((a, b) => ORDER.indexOf(a.field) - ORDER.indexOf(b.field));
}

interface LabelPhotosOptions {
  /** The fields that the form has at the moment. */
  fields: readonly ConfirmField[];
  /** Puts a confirmed value into the form, or takes it out again. */
  onDecide: (proposal: Proposal, isWanted: boolean) => void;
  submit: string;
  /** Claude is asked only when one of these is missing. Without them, when anything important is. */
  needs?: readonly LabelField[];
}

/** The button for photos of a label, and the questions about what they say. Only a "Yes" reaches the form. */
export function useLabelPhotos({ fields, onDecide, submit, needs }: LabelPhotosOptions) {
  const { data: service } = useLoad(api.photoService, []);
  const { busy, error, run } = useAction();
  const [photos, setPhotos] = useKept<TakenPhoto[]>('photos', []);
  const [codes, setCodes] = useKept<LabelCode[]>('codes', []);
  const [reading, setReading] = useKept<LabelReading | undefined>('reading', undefined);
  const [added, setAdded] = useKept<Proposal[]>('added', []);
  const [accepted, setAccepted] = useKept<Proposal[]>('accepted', []);
  const [decisions, setDecisions] = useKept<Record<string, Decision>>('decisions', {});
  const [stage, setStage] = useState('');
  const [usedClaude, setUsedClaude] = useKept('usedClaude', false);
  const isKept = useContext(Kept) !== null;

  const previews = useRef<string[]>([]);
  previews.current = photos.map(({ preview }) => preview);
  useEffect(() => () => {
    if (!isKept) previews.current.forEach((preview) => URL.revokeObjectURL(preview));
  }, []);

  const update = ({ preview }: TakenPhoto, change: Partial<TakenPhoto>) =>
    setPhotos((before) => before.map((each) => (each.preview === preview ? { ...each, ...change } : each)));

  const askClaude = async (all: TakenPhoto[], found: LabelCode[], known: LabelReading) => {
    setStage('Asking Claude…');
    const answer = await api.readLabel(
      known.products.length > 0 ? 'detect' : 'ideas',
      found,
      all.slice(-MAX_PHOTOS).map(({ photo }) => photo),
    );
    const first = Math.max(0, all.length - MAX_PHOTOS);
    for (const position of answer.receiptPhotos) {
      const receipt = all[first + position - 1];
      if (receipt) update(receipt, { kind: 'receipt' });
    }
    setUsedClaude(true);
    setReading(answer);
  };

  const read = (files: File[]) =>
    run(async () => {
      if (files.length > MAX_PHOTOS) throw new Error(`Choose at most ${MAX_PHOTOS} photos at a time.`);
      setStage('Reading the barcodes…');
      const prepared: Omit<TakenPhoto, 'preview'>[] = [];
      for (const file of files) prepared.push(await preparePhoto(file));
      const taken = prepared.map((each) => ({ ...each, preview: URL.createObjectURL(each.photo) }));
      const all = [...photos, ...taken];
      setPhotos(all);

      const found = [...codes];
      for (const code of await decodeAll(files)) {
        if (!found.some(({ text, format }) => text === code.text && format === code.format)) found.push(code);
      }
      setCodes(found);
      const detected = await api.readLabel('detect', found);
      const known = detected.products.length > 0 ? detected : await api.readLabel('ideas', found);
      setReading(known);
      const isIncomplete = needs
        ? !needs.every((field) => known.findings.some((finding) => finding.field === field))
        : known.isIncomplete;
      if (isIncomplete && (service ?? (await api.photoService())).host) await askClaude(all, found, known);
    });

  const proposals = distinct([...(reading ? propose(reading, codes) : []), ...added, ...accepted]);
  const type = proposals.find(({ key, field }) => field === 'product' && decisions[key] === 'yes')?.product;
  const isAnswered = ({ field, value }: Proposal) =>
    type !== undefined &&
    (field === 'vendor' ||
      field === 'model' ||
      (field === 'name' && fields.includes('product')) ||
      (field === 'partNumber' && type.partNumbers.some((each) => plainNumber(each) === plainNumber(value))));
  const shown = proposals.filter((each) => fields.includes(each.field) && !isAnswered(each));
  const rivalsOf = ({ field, key }: Proposal) =>
    HAS_MANY.includes(field) ? [] : shown.filter((each) => each.field === field && each.key !== key);

  const decide = (chosen: Proposal[], decision: Decision | null) => {
    const next = { ...decisions };
    for (const proposal of chosen) {
      if (decision === 'yes') {
        for (const rival of rivalsOf(proposal)) if (next[rival.key] === 'yes') delete next[rival.key];
      }
      if (decision !== 'yes' && next[proposal.key] === 'yes') onDecide(proposal, false);
      if (decision) next[proposal.key] = decision;
      else delete next[proposal.key];
      if (decision === 'yes') onDecide(proposal, true);
    }
    setAccepted(distinct([...accepted, ...chosen]).filter(({ key }) => next[key] === 'yes'));
    setDecisions(next);
  };
  const open = shown.filter(({ key }) => !decisions[key]);
  const sure = open.filter((each) => !each.check && rivalsOf(each).length === 0);

  const nameCode = (index: number, field: LabelField) => {
    const value = codes[index]!.text;
    const proposal = { key: `${field} ${plainNumber(value)}`, field, value, origin: 'You said what this barcode is.', check: false };
    setAdded((before) => [...before.filter(({ key }) => key !== proposal.key), proposal]);
    decide([proposal], 'yes');
  };
  const named = new Set(added.map(({ value }) => value));
  const guesses = (reading?.guesses ?? []).filter(({ code }) => !named.has(codes[code]!.text));

  const confirmed: ConfirmedLabel = {
    codes,
    values: shown.flatMap(({ key, field, value }) =>
      decisions[key] === 'yes' && NUMBERS_AND_NAMES.includes(field as LabelField) ? [{ field: field as LabelField, value }] : [],
    ),
    usedClaude,
  };

  const panel = (
    <div class="label-photos">
      <label class={`button ${busy ? 'button-busy' : ''}`}>
        {busy ? stage : photos.length > 0 ? 'Add another photo' : 'Take a photo of the labels'}
        <input
          type="file"
          accept="image/*"
          multiple
          disabled={busy}
          onChange={(event) => {
            const files = [...(event.currentTarget.files ?? [])];
            event.currentTarget.value = '';
            if (files.length > 0) void read(files);
          }}
        />
      </label>
      <p>
        <small>
          Barcodes are read on this device.
          {service?.host && ` If they are not enough, the photo goes to Claude at ${service.host}.`} You confirm every value.
        </small>
      </p>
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
            {reading.existing.map((thing) => (
              <ThingRow key={thing.id} thing={thing} />
            ))}
          </ul>
          {reading.existing.length === 1 && (
            <a class="button" href={`/move?from=${reading.existing[0]!.code}`}>
              Move it
            </a>
          )}
        </Notice>
      )}
      {reading && shown.length === 0 && !busy && !error && <Notice tone="warn">Nothing was found in that photo.</Notice>}
      {shown.length > 0 && (
        <Questions
          questions={shown.map((each) => ({ ...each, label: FIELD_NAMES[each.field], note: each.origin }))}
          decisions={decisions}
          onDecide={(question, decision) => decide([question], decision)}
        />
      )}
      {!busy && sure.length > 1 && (
        <button type="button" class="wide" onClick={() => decide(sure, 'yes')}>
          Yes to {sure.length === shown.length ? `all ${sure.length}` : `the ${sure.length} that need no check`}
        </button>
      )}
      {!busy && reading && service?.host && photos.length > 0 && (
        <button type="button" class="link" onClick={() => run(() => askClaude(photos, codes, reading))}>
          {usedClaude ? 'Ask Claude again' : 'Something is wrong or missing? Ask Claude'}
        </button>
      )}
      {guesses.length > 0 && (
        <details class="guesses">
          <summary>
            {guesses.length} other {guesses.length === 1 ? 'barcode' : 'barcodes'}
          </summary>
          <ul>
            {guesses.map(({ code, guesses: all }) => {
              const fieldsFor = all.flatMap(({ field, text }) => (field && fields.includes(field) ? [{ field, text }] : []));
              return (
                <li key={code}>
                  <b>{codes[code]!.text}</b>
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
      {photos.length > 0 && (
        <ul class="ticks">
          {photos.map((each) => (
            <li key={each.preview}>
              <label>
                <input type="checkbox" checked={each.keep} onChange={() => update(each, { keep: !each.keep })} />
                <img src={each.preview} alt="" />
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

  return { panel, photos, hasPhotos: photos.length > 0 || busy, confirmed };
}

const NUMBERS_AND_NAMES: readonly LabelField[] = ['serialNumber', 'partNumber', 'vendor', 'identifier', 'name', 'model'];
