import { pieceLabel } from '../shared/amazon.js';
import { useContext, useRef } from 'preact/hooks';
import { pairingName } from '../shared/pairing.js';
import { totalOf } from '../shared/lots.js';
import { confirmedMove } from '../shared/move.js';
import { OFFERS } from '../shared/tree.js';
import type { ThingPatch } from '../shared/inputs.js';
import { tagged } from '../shared/names.js';
import type { Thing } from '../shared/types.js';
import { isShelf } from '../shared/types.js';
import { api, Conflict, PairingWarning } from './api.js';
import type { useAttributes, DraftAttribute } from './attributes.js';
import { ask } from './dialog.js';
import type { useFactoryFields } from './factory-login.js';
import { useAction, type useRepeatedSave } from './hooks.js';
import { rememberLabel } from './label-follow-up.js';
import { keepPhotos, type useLabelPhotos, type TakenPhoto } from './label-photos.js';
import type { ConfirmedLabel } from '../shared/label-values.js';
import { isUnitNumberOf } from '../shared/units.js';
import { noteOf, type NoteDraft } from './notes.js';
import type { useLabelOption } from './printing/label-option.js';
import { navigate } from './router.js';
import { stowAgain, usedUpTwin } from './stow-again.js';
import { sayStowed } from './used-up.js';
import { tagPatch } from './tags.js';
import { isPlace } from './ui.js';
import { Kept, useKeptDraft } from './unfinished.js';
import { toPatch, type Draft, type NamedPatch } from './thing-draft.js';

/** `print` is there when the labels of what was added are wanted. */
export type SaveThing = (
  patch: NamedPatch,
  photos: TakenPhoto[],
  label: ConfirmedLabel,
  repeat: DraftAttribute[] | undefined,
  print?: (added: readonly Thing[]) => void,
  confirmAdd?: () => boolean,
) => Promise<unknown>;

interface Submission {
  draft: Draft;
  portable: boolean;
  saved: Thing | undefined;
  login: ReturnType<typeof useFactoryFields>;
  extra: ReturnType<typeof useAttributes>;
  label: ReturnType<typeof useLabelPhotos>;
  print: ReturnType<typeof useLabelOption>;
  onSave: SaveThing;
  setStale: (stale: boolean) => void;
}

export function useThingSave({ draft, portable, saved, login, extra, label, print, onSave, setStale }: Submission) {
  const { busy, error, run } = useAction();
  const addCheck = useRef<() => boolean>(null);
  const nextCheck = useRef<() => boolean>(null);
  const accepted = useRef<string>(undefined);
  const { type } = OFFERS[draft.offer];
  const isNew = !saved;
  const item = !isPlace(OFFERS[draft.offer]);
  const save = (another: boolean) => {
    const repeat = another
      ? extra.fields.filter(({ name }) => pairingName(name)).map((field) => ({ ...field, value: '' }))
      : undefined;
    void run(async () => {
      const patch = {
        ...toPatch(draft, portable, saved),
        ...(isNew ? draft.tags?.length && { tags: draft.tags } : draft.tags && tagPatch(draft.originalTags, draft.tags)),
        ...(isNew && draft.note && { notes: [noteOf(draft.note)] }),
        ...(type === 'asset' && login.patch),
        ...(item && extra.patch.length > 0 && { attributes: extra.patch }),
      };
      const key = JSON.stringify(patch.attributes);
      let confirmed = false;
      const confirmAdd = () => confirmed ||= (repeat ? nextCheck : addCheck).current?.() ?? false;
      const send = (keep: boolean) => onSave(keep && patch.attributes
        ? { ...patch, attributes: patch.attributes.map((edit) => ({ ...edit, keepAnyway: true })) }
        : patch, label.photos, label.confirmed, repeat, print.print, confirmAdd);
      try {
        await send(!!key && accepted.current === key);
      } catch (error) {
        if (saved && error instanceof Conflict && error.message.startsWith('This changed while you were editing')) setStale(true);
        if (!(error instanceof PairingWarning)) throw error;
        if (await ask({ question: 'Keep the pairing code anyway?', note: error.message, yes: 'Keep anyway', no: 'Check again' })) {
          accepted.current = key;
          await send(true);
        }
      }
    });
  };
  return { busy, error, run, save, addCheck, nextCheck };
}

/** Different makers can use the same short serial number, so this asks and does not refuse. */
async function isMeantToBeAnother({ serialNumber, identifiers = [] }: ThingPatch): Promise<boolean> {
  for (const number of [serialNumber ?? '', ...identifiers]) {
    if (!number.trim()) continue;
    const taken = (await api.scan(number)).find((thing) => isUnitNumberOf(number, thing));
    if (!taken) continue;
    if (pieceLabel(number)) throw new Error(`This is the same piece as ${tagged(taken)}. Its label is already saved.`);
    const note = `${tagged(taken)} already has the number ${number}.`;
    return ask({ question: 'Add another thing with the same number?', note, yes: 'Add another', isHarmless: true });
  }
  return true;
}

interface AddOptions {
  target: Thing | null;
  compartment: string | undefined;
  onAdded: (things: Thing[]) => void;
  onUndone: ((thing: Thing) => void) | undefined;
  repeatWith: (created: Thing, note: NoteDraft | undefined, fields: DraftAttribute[]) => void;
}

export function useAddThing({ target, compartment, onAdded, onUndone, repeatWith }: AddOptions): SaveThing {
  const values = useContext(Kept);
  const [pending, setPending] = useKeptDraft<string | null>('addRequest', null);
  const checked = useRef<string>(undefined);
  return async ({ shelves, ...patch }, photos, label, repeat, print, confirmAdd) => {
    const twin = patch.type === 'consumable' && (await usedUpTwin(patch.name, patch.barcode));
    if (patch.food && !twin && !confirmAdd?.()) return;
    const requestId = pending ?? crypto.randomUUID();
    setPending(requestId);
    const into = target?.id ?? null;
    if (shelves !== undefined) {
      const { name, description = '', portable = false, look = 'steel', tiers = 1 } = patch;
      const input = { name, description, portable, look, tiers, notes: patch.notes, tags: patch.tags, count: shelves, parent: into, ...(patch.doors && { doors: patch.doors }) };
      const added = await api.createShelves(input, requestId);
      print?.(added);
      onAdded(added.filter(isShelf));
      return;
    }
    const numbers = JSON.stringify([patch.serialNumber, patch.identifiers]);
    if (checked.current !== numbers && !(await isMeantToBeAnother(patch))) return;
    checked.current = numbers;
    if (twin) {
      const { lots, quantity, level, food } = patch;
      const isDescribed = lots?.some(({ number, date }) => number.trim() || date);
      const answer = await stowAgain(twin, {
        into: target ?? undefined, level: level ?? undefined, estimate: patch.estimate ?? undefined, canAdd: true, hasNewNote: !!patch.notes, hasNewTags: !!patch.tags,
        // A food starts with one that nobody typed.
        amount: lots && quantity === 1 ? undefined : quantity ?? undefined,
        ...(lots && isDescribed && { lots, food, onLots: (lots) => { patch = { ...patch, lots, quantity: totalOf(lots) }; } }),
      });
      if (!answer) return;
      if (answer !== 'new') {
        await keepPhotos(answer.id, photos);
        if (compartment && into) await api.move(answer.id, { ...confirmedMove(answer, target), compartment });
        onAdded([answer]);
        sayStowed(answer, () => onUndone?.(answer));
        return;
      }
    }
    const created = await api.create({ ...patch, parent: into, ...(compartment && { compartment }) }, requestId);
    print?.([created, ...(created.toolbox ? (await api.detail(created.id)).contents : [])]);
    if (!isPlace(created)) {
      rememberLabel(created.id, label);
      await keepPhotos(created.id, photos);
    }
    if (created.oneOffKind || repeat) {
      if (values) {
        for (const photo of photos) URL.revokeObjectURL(photo.preview);
        values.clear();
        values.set('preset', created.product);
      }
      checked.current = undefined;
      setPending(null);
      repeatWith(created, patch.notes?.[0], repeat ?? []);
      return;
    }
    onAdded([created]);
  };
}

export function saveEdit(thing: Thing, save: ReturnType<typeof useRepeatedSave>): SaveThing {
  return async ({ holdsThings, shelves: _, ...patch }, photos, label) => {
    if (patch.levels && !(await ask({
      question: `Make ${tagged(thing)} a shelf?`,
      note: 'The locations inside become fixed levels. They can no longer be moved separately.',
      yes: 'Make shelf',
    }))) return;
    if (isShelf(thing) && patch.type === 'location' && !(await ask({
      question: `Make ${tagged(thing)} a location?`,
      note: `Its levels become locations inside it.${thing.doors?.length ? ' Its doors are not kept.' : ''}`,
      yes: 'Make location',
    }))) return;
    // Someone may have allowed it elsewhere since this form was opened.
    const saved = await save((key) => api.update(thing.id, holdsThings === thing.holdsThings ? patch : { ...patch, holdsThings }, key));
    rememberLabel(thing.id, label);
    await keepPhotos(thing.id, photos);
    navigate(`/${saved.code}`, { replace: true });
  };
}
