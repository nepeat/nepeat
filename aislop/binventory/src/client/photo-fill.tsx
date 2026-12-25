import { useEffect, useRef, useState } from 'preact/hooks';
import {
  MAX_PHOTOS,
  onlyEmpty,
  suggestValues,
  untouched,
  type SuggestedField,
  type SuggestedValues,
  type Suggestion,
} from '../shared/suggestions.js';
import type { FileKind } from '../shared/types.js';
import { api } from './api.js';
import { useAction, useLoad } from './hooks.js';
import type { Draft } from './pages/edit.js';
import { redrawPhoto } from './photos.js';
import { Notice, Problem } from './ui.js';

export interface TakenPhoto {
  photo: Blob;
  preview: string;
  name: string;
  kind: FileKind;
  keep: boolean;
}

const loadDecoder = () => import('./decoder.js');

async function readCode(file: File, photo: Blob): Promise<string | null> {
  const { decode } = await loadDecoder();
  return (await decode(photo).catch(() => null)) ?? (await decode(file).catch(() => null));
}

async function preparePhoto(file: File): Promise<TakenPhoto> {
  const redrawn = await redrawPhoto(file);
  if (!redrawn) throw new Error(`This browser cannot open ${file.name}.`);
  const { photo } = redrawn;
  const name = `${file.name.replace(/\.\w+$/, '')}.jpg`;
  return { photo, preview: URL.createObjectURL(photo), name, kind: 'photo', keep: true };
}

export async function keepPhotos(code: string, photos: TakenPhoto[]): Promise<void> {
  let failed = 0;
  for (const { photo, name, kind, keep } of photos) {
    if (keep) await api.attach(code, kind, name, photo).catch(() => (failed += 1));
  }
  if (failed > 0) alert('The item is saved, but not every photo was. You can add them again on its page.');
}

interface PhotoFillOptions {
  draft: Draft;
  setDraft: (draft: Draft) => void;
  canSetType: boolean;
  canSetQuantity: boolean;
  submit: string;
}

export function usePhotoFill({ draft, setDraft, canSetType, canSetQuantity, submit }: PhotoFillOptions) {
  const { data: service } = useLoad(api.photoService, []);
  const { busy, error, run } = useAction();
  const [photos, setPhotos] = useState<TakenPhoto[]>([]);
  const [values, setValues] = useState<SuggestedValues>({});
  const [type, setType] = useState<{ from: Draft['offer']; to: Draft['offer'] }>();
  const [found, setFound] = useState<number>();
  const latest = useRef({ draft, canSetType, canSetQuantity });
  latest.current = { draft, canSetType, canSetQuantity };

  const previews = useRef<string[]>([]);
  previews.current = photos.map(({ preview }) => preview);
  useEffect(() => () => previews.current.forEach((preview) => URL.revokeObjectURL(preview)), []);

  const fill = (suggestion: Suggestion | null, codes: string[]) => {
    const now = latest.current;
    const { quantity, ...rest } = suggestValues(suggestion, codes);
    const filled = onlyEmpty(now.draft, now.canSetQuantity ? { quantity, ...rest } : rest);
    const offer = (now.canSetType && suggestion?.kind) || now.draft.offer;
    const next = { ...now.draft, offer };
    for (const [field, { value }] of Object.entries(filled)) next[field as SuggestedField] = value;
    setDraft(next);
    setValues((before) => ({ ...before, ...filled }));
    if (offer !== now.draft.offer) setType({ from: now.draft.offer, to: offer });
    setFound(Object.keys(filled).length);
  };

  const update = ({ preview }: TakenPhoto, change: Partial<TakenPhoto>) =>
    setPhotos((before) => before.map((each) => (each.preview === preview ? { ...each, ...change } : each)));

  const read = (files: File[]) =>
    run(async () => {
      if (files.length > MAX_PHOTOS) throw new Error(`Choose at most ${MAX_PHOTOS} photos at a time.`);
      setFound(undefined);
      const taken: TakenPhoto[] = [];
      for (const file of files) taken.push(await preparePhoto(file));
      setPhotos((before) => [...before, ...taken]);

      const answer = api.suggest(taken.map(({ photo }) => photo)).then(
        (suggestion) => ({ suggestion, problem: undefined }),
        (problem: unknown) => ({ suggestion: null, problem }),
      );
      const codes: string[] = [];
      for (const [index, { photo }] of taken.entries()) {
        const code = await readCode(files[index]!, photo);
        if (code) codes.push(code);
      }
      const { suggestion, problem } = await answer;
      for (const position of suggestion?.receiptPhotos ?? []) {
        const receipt = taken[position - 1];
        if (receipt) update(receipt, { kind: 'receipt' });
      }
      if (suggestion || codes.length > 0) fill(suggestion, codes);
      if (problem) throw problem;
    });

  const suggested = untouched(draft, values);
  const typeIsSuggested = type?.to === draft.offer;

  const clear = () => {
    const next = { ...draft, offer: typeIsSuggested ? type.from : draft.offer };
    for (const field of suggested) next[field] = '';
    setDraft(next);
    setValues({});
    setType(undefined);
    setFound(undefined);
  };

  const note = (field: string) => {
    const value = suggested.includes(field as SuggestedField) ? values[field as SuggestedField] : undefined;
    return value && <small class={`suggested ${value.check ? 'suggested-check' : ''}`}>{value.note}</small>;
  };

  const panel = service?.host && (
    <div class="photo-fill">
      <label class={`button ${busy ? 'button-busy' : ''}`}>
        {busy ? 'Reading the photo…' : photos.length > 0 ? 'Fill in from another photo' : 'Fill in from a photo'}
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
          Take one of the item, its label or its receipt. It is sent to the AI service at {service.host}. Nothing is saved
          until you press {submit}.
        </small>
      </p>
      <Problem text={error} />
      {found === 0 && !error && <Notice tone="warn">Nothing could be added from that photo.</Notice>}
      {(suggested.length > 0 || typeIsSuggested) && !busy && (
        <Notice tone="good">
          <p>Some of the form was filled in for you. AI gets things wrong, so check the marked fields.</p>
          <button type="button" class="link" onClick={clear}>
            Clear the suggestions
          </button>
        </Notice>
      )}
      {photos.length > 0 && (
        <ul class="ticks">
          {photos.map((each) => (
            <li key={each.preview}>
              <label>
                <input
                  type="checkbox"
                  checked={each.keep}
                  onChange={() => update(each, { keep: !each.keep })}
                />
                <img src={each.preview} alt="" />
                <span>{each.kind === 'receipt' ? 'Keep as a receipt' : 'Keep this photo'}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return {
    panel,
    photos,
    note,
    typeNote: typeIsSuggested && <small class="suggested">Suggested by the AI.</small>,
  };
}
