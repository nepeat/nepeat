import { useEffect, useState } from 'preact/hooks';
import type { HintInput } from '../shared/hints.js';
import { accountId, forAccount } from './account-storage.js';
import { api, Refused } from './api.js';
import { messageOf } from './hooks.js';
import { shrinkPhoto } from './photos.js';
import { RETURNED } from './returns.js';

export interface HintDraft {
  thing: string;
  code: string;
  name: string;
  input: HintInput;
  photo?: File;
  requestId: string;
  status: 'draft' | 'pending' | 'failed';
  error?: string;
}

type Queue = { drafts: HintDraft[]; ready: boolean; error?: string };
type Stored = Omit<HintDraft, 'photo'> & { photo?: string };
type Picture = Pick<File, 'name' | 'type' | 'lastModified'> & { bytes: ArrayBuffer };

let queue: Queue = { drafts: [], ready: false };
const watchers = new Set<(value: Queue) => void>();
const photoIds = new WeakMap<File, string>();
const prepared = new WeakMap<File, Promise<Blob>>();
const sending = new Set<string>();
let retry: number | undefined;
let opening: Promise<IDBDatabase> | undefined;
let writing = Promise.resolve();
let typing: { draft: HintDraft; saved: Promise<void> } | undefined;
let shrinking = Promise.resolve();

function show(value: Queue) {
  queue = value;
  for (const watch of watchers) watch(queue);
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!accountId) throw new Error('Sign in to use hints.');
    const request = indexedDB.open(forAccount('binventory-hints'), 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('drafts');
      request.result.createObjectStore('photos');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = db.onversionchange = () => {
        opening = undefined;
        db.close();
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
}

function storageError(reason: unknown) {
  const error = reason instanceof Error && !(reason instanceof DOMException) ? reason.message
    : 'Could not keep hints on this device. Check storage permissions and free storage, then try again.';
  show({ ...queue, error });
  return new Error(error);
}

async function transact(mode: IDBTransactionMode, work: (drafts: IDBObjectStore, photos: IDBObjectStore) => void) {
  const db = await (opening ??= open().catch((error: unknown) => {
    opening = undefined;
    throw error;
  }));
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['drafts', 'photos'], mode);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    work(tx.objectStore('drafts'), tx.objectStore('photos'));
  });
}

async function load() {
  await writing;
  const drafts: HintDraft[] = [];
  await transact('readonly', (store, photos) => {
    const all = store.getAll();
    all.onsuccess = () => {
      for (const { photo: photoId, ...data } of all.result as Stored[]) {
        const draft: HintDraft = data;
        drafts.push(draft);
        if (!photoId) continue;
        const known = queue.drafts.find((each) => each.thing === draft.thing)?.photo;
        if (known && photoIds.get(known) === photoId) draft.photo = known;
        else {
          const read = photos.get(draft.thing);
          read.onsuccess = () => {
            const { bytes, name, type, lastModified } = read.result as Picture;
            draft.photo = new File([bytes], name, { type, lastModified });
            photoIds.set(draft.photo, photoId);
          };
        }
      }
    };
  });
  show({ drafts, ready: true });
}

async function write(thing: string, next?: HintDraft, sent?: HintDraft) {
  const photo = next?.photo;
  const photoId = photo && (photoIds.get(photo) ?? crypto.randomUUID());
  const same = photo && queue.drafts.some((draft) => draft.thing === thing && draft.photo === photo);
  const bytes = photo && !same ? await photo.arrayBuffer() : undefined;
  let changed = false;
  await transact('readwrite', (store, photos) => {
    const read = store.get(thing);
    read.onsuccess = () => {
      const previous = read.result as Stored | undefined;
      if (sent && (previous?.requestId !== sent.requestId || previous.status !== sent.status)) return;
      if (same && previous?.photo !== photoId) return;
      changed = true;
      if (!next) {
        store.delete(thing);
        photos.delete(thing);
        return;
      }
      if (photo && bytes) {
        const { name, type, lastModified } = photo;
        photos.put({ bytes, name, type, lastModified } satisfies Picture, thing);
      } else if (!photo && previous?.photo) photos.delete(thing);
      store.put({ ...next, photo: photoId } satisfies Stored, thing);
    };
  });
  if (!changed) {
    retryHints();
    if (!sent) throw new Error('The draft changed in another window.');
    return;
  }
  if (photo && photoId) photoIds.set(photo, photoId);
  const drafts = queue.drafts.filter((each) => each.thing !== thing);
  if (next) drafts.unshift(next);
  show({ drafts, ready: true });
}

function change(thing: string, next?: HintDraft, sent?: HintDraft) {
  if (next?.status === 'draft' && typing?.draft.thing === thing) {
    typing.draft = next;
    return typing.saved;
  }
  const saved: Promise<void> = writing.then(() => {
    if (typing === edit) typing = undefined;
    return write(thing, edit?.draft ?? next, sent);
  }).catch((error: unknown) => { throw storageError(error); });
  const edit = next?.status === 'draft' ? { draft: next, saved } : undefined;
  typing = edit;
  writing = saved.catch(() => {});
  return saved;
}

function prepare(photo: File) {
  const known = prepared.get(photo);
  if (known) return known;
  const file = shrinking.then(() => shrinkPhoto(photo));
  prepared.set(photo, file);
  shrinking = file.then(() => {}, () => { prepared.delete(photo); });
  return file;
}

async function send(draft: HintDraft) {
  const { thing, photo, input, requestId } = draft;
  let uploading = false;
  let failure: HintDraft | undefined;
  try {
    const file = photo && await prepare(photo);
    await writing;
    if (!queue.drafts.some((item) => item.thing === thing && item.status === 'pending' && item.requestId === requestId)) return;
    uploading = true;
    await api.saveHint(thing, input, file, requestId);
  } catch (error) {
    const transient = uploading && !(error instanceof Refused);
    failure = { ...draft, status: transient ? 'pending' : 'failed', error: messageOf(error) };
    if (transient) retry ??= window.setTimeout(retryHints, 15_000);
  }
  await change(thing, failure, draft);
}

function start(draft: HintDraft) {
  const { thing, requestId } = draft;
  if (draft.status !== 'pending' || sending.has(thing)) return;
  sending.add(thing);
  void send(draft).finally(() => {
    sending.delete(thing);
    const newer = queue.drafts.find((each) => each.thing === thing);
    if (newer && newer.requestId !== requestId) start(newer);
  }).catch(() => {});
}

export function retryHints(): void {
  clearTimeout(retry);
  retry = undefined;
  void load().then(() => queue.drafts.forEach(start), storageError);
}

export async function putHint(draft: HintDraft): Promise<void> {
  await change(draft.thing, draft);
  start(draft);
}

export const forgetHint = (thing: string) => change(thing);

export function useHintQueue(): Queue {
  const [value, setValue] = useState(queue);
  useEffect(() => {
    watchers.add(setValue);
    setValue(queue);
    if (watchers.size === 1) {
      addEventListener('online', retryHints);
      addEventListener(RETURNED, retryHints);
      retryHints();
    }
    return () => {
      watchers.delete(setValue);
      if (watchers.size) return;
      removeEventListener('online', retryHints);
      removeEventListener(RETURNED, retryHints);
      clearTimeout(retry);
      retry = undefined;
    };
  }, []);
  return value;
}
