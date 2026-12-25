import { useEffect, useRef, useState } from 'preact/hooks';
import { isProductCode } from '../shared/label-rules.js';
import {
  MAX_PHOTOS,
  type ConfirmedLabel,
  type Extra,
  type ExtraField,
  type LabelReading,
} from '../shared/label-values.js';
import type { LabelCode, LabelField } from '../shared/labels.js';
import type { FileKind, Product } from '../shared/types.js';
import { plainNumber } from '../shared/units.js';
import { api } from './api.js';
import { useAction, useLoad } from './hooks.js';
import { redrawPhoto } from './photos.js';
import { Notice, Problem, ThingRow } from './ui.js';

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
  original: Blob;
  photo: Blob;
  preview: string;
  name: string;
  kind: FileKind;
  keep: boolean;
}

async function preparePhoto(file: File): Promise<TakenPhoto> {
  const redrawn = await redrawPhoto(file);
  if (!redrawn) throw new Error(`This browser cannot open ${file.name}.`);
  const { photo } = redrawn;
  const name = `${file.name.replace(/\.\w+$/, '')}.jpg`;
  return { original: file, photo, preview: URL.createObjectURL(photo), name, kind: 'photo', keep: true };
}

export async function keepPhotos(code: string, photos: TakenPhoto[]): Promise<void> {
  let failed = 0;
  for (const { photo, name, kind, keep } of photos) {
    if (keep) await api.attach(code, kind, name, photo).catch(() => (failed += 1));
  }
  if (failed > 0) alert('The item is saved, but not every photo was. You can add them again on its page.');
}

const nameOf = ({ vendor, name }: Product) => [vendor, name].filter(Boolean).join(' ');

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
      add('product', nameOf(product), `Has the part number ${product.partNumbers.join(', ')}.`, {
        key: `product ${product.id}`,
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

type Decision = 'yes' | 'no';

interface LabelPhotosOptions {
  /** The fields that the form has at the moment. */
  fields: readonly ConfirmField[];
  /** Puts a confirmed value into the form, or takes it out again. */
  onDecide: (proposal: Proposal, isWanted: boolean) => void;
  submit: string;
}

/** The button for photos of a label, and the questions about what they say. Only a "Yes" reaches the form. */
export function useLabelPhotos({ fields, onDecide, submit }: LabelPhotosOptions) {
  const { data: service } = useLoad(api.photoService, []);
  const { busy, error, run } = useAction();
  const [photos, setPhotos] = useState<TakenPhoto[]>([]);
  const [codes, setCodes] = useState<LabelCode[]>([]);
  const [reading, setReading] = useState<LabelReading>();
  const [added, setAdded] = useState<Proposal[]>([]);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [stage, setStage] = useState('');
  const [usedClaude, setUsedClaude] = useState(false);

  const previews = useRef<string[]>([]);
  previews.current = photos.map(({ preview }) => preview);
  useEffect(() => () => previews.current.forEach((preview) => URL.revokeObjectURL(preview)), []);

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
      const taken: TakenPhoto[] = [];
      for (const file of files) taken.push(await preparePhoto(file));
      const all = [...photos, ...taken];
      setPhotos(all);

      const { decodeAll } = await import('./decoder.js');
      const found = [...codes];
      for (const code of await decodeAll(taken.map(({ original }) => original))) {
        if (!found.some(({ text, format }) => text === code.text && format === code.format)) found.push(code);
      }
      setCodes(found);
      const detected = await api.readLabel('detect', found);
      const known = detected.products.length > 0 ? detected : await api.readLabel('ideas', found);
      setReading(known);
      if (known.isIncomplete && service?.host) await askClaude(all, found, known);
    });

  const proposals = [...(reading ? propose(reading, codes) : []), ...added];
  const type = proposals.find(({ key, field }) => field === 'product' && decisions[key] === 'yes')?.product;
  const isAnswered = ({ field, value }: Proposal) =>
    type !== undefined &&
    (field === 'vendor' ||
      field === 'model' ||
      (field === 'partNumber' && type.partNumbers.some((each) => plainNumber(each) === plainNumber(value))));
  const shown = proposals.filter((each) => (each.field === 'product' ? fields.includes('serialNumber') : fields.includes(each.field)) && !isAnswered(each));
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
              <ThingRow key={thing.code} thing={thing} />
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
        <ul class="proposals" aria-label="Is this right?">
          {shown.map((each) => {
            const decision = decisions[each.key];
            const answer = (wanted: Decision) => () => decide([each], decision === wanted ? null : wanted);
            return (
              <li key={each.key} class={decision ? `decided-${decision}` : undefined}>
                <span>
                  <small>{FIELD_NAMES[each.field]}</small>
                  <b>{each.value}</b>
                  <small class={each.check ? 'needs-check' : undefined}>{each.origin}</small>
                </span>
                {(['yes', 'no'] as const).map((wanted) => (
                  <button
                    key={wanted}
                    type="button"
                    aria-pressed={decision === wanted}
                    aria-label={`${wanted === 'yes' ? 'Yes' : 'No'}, ${FIELD_NAMES[each.field]} ${each.value}`}
                    onClick={answer(wanted)}
                  >
                    {wanted === 'yes' ? 'Yes' : 'No'}
                  </button>
                ))}
              </li>
            );
          })}
        </ul>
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

  return { panel, photos, confirmed };
}

const NUMBERS_AND_NAMES: readonly LabelField[] = ['serialNumber', 'partNumber', 'vendor', 'identifier', 'name', 'model'];
