import type { Draft, Sheet } from './sheets.js';

/** Safari does not keep files everywhere, but it keeps bytes. */
type Stored = { bytes: ArrayBuffer; name: string; type: string; lastModified: number };
type Kept = Omit<Draft, 'sheets'> & { profile: string; sheets: (Omit<Sheet, 'file'> & { key: string })[] };

const available = globalThis.location?.protocol !== 'file:' && 'indexedDB' in globalThis;
const keys = new WeakMap<File, string>();
const mine = new Map<string, Promise<boolean>>();
let database: Promise<IDBDatabase> | undefined;
let last: Promise<unknown> = Promise.resolve();
let over = false;

const answer = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

function open() {
  if (database) return database;
  const request = indexedDB.open('papers-unsent', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('drafts', { keyPath: 'id' });
    request.result.createObjectStore('files');
  };
  database = answer(request).then(db => {
    db.onclose = () => { database = undefined; };
    return db;
  });
  return database;
}

async function transact<T>(work: (drafts: IDBObjectStore, files: IDBObjectStore) => Promise<T>) {
  const transaction = (await open()).transaction(['drafts', 'files'], 'readwrite');
  const done = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
  done.catch(() => undefined);
  try {
    const value = await work(transaction.objectStore('drafts'), transaction.objectStore('files'));
    await done;
    return value;
  } catch (error) {
    try { transaction.abort(); } catch { /* It has ended by itself. */ }
    throw error;
  }
}

/** One after the other. Undefined when it did not work, for lack of room or permission. */
function inTurn<T>(work: () => Promise<T>): Promise<T | undefined> {
  if (!available) return Promise.resolve(undefined);
  const result = last.then(work).catch(() => {
    void database?.then(db => db.close(), () => undefined);
    database = undefined;
    return undefined;
  });
  last = result;
  return result;
}

/** False while another tab has it open. A tab that is gone holds nothing. */
function claim(id: string) {
  let held = mine.get(id);
  if (!held) {
    held = new Promise(resolve => {
      if (!navigator.locks) return resolve(true);
      void navigator.locks.request(`papers unsent ${id}`, { ifAvailable: true }, lock => {
        resolve(!!lock);
        if (!lock) mine.delete(id);
        return lock ? new Promise(() => {}) : undefined;
      }).catch(() => resolve(true));
    });
    mine.set(id, held);
  }
  return held;
}

const filesOf = (id: string) => IDBKeyRange.bound(`${id}:`, `${id};`, false, true);

/** After signing out nothing more is written, whatever is still on its way. */
export function stopKeeping() {
  over = true;
}

/**
 * So that nothing is lost when a phone ends the app in the background. The files of the drafts that it `replaces` come all
 * at once with those drafts going, so that no file is in two of them.
 */
export async function keep({ sheets, ...draft }: Draft, profile: string, replaces: string[] = []) {
  if (!available) return true;
  const { id } = draft;
  void claim(id);
  const done = await inTurn(async () => {
    const old = await transact((_, files) => answer(files.getAllKeys(filesOf(id)))) as string[];
    const kept = sheets.map(({ file, start, long }) => {
      let key = keys.get(file);
      if (!key?.startsWith(`${id}:`)) keys.set(file, key = `${id}:${crypto.randomUUID()}`);
      return { key, start, long };
    });
    const there = new Set(old);
    /** The bytes never come without the draft that names them. */
    const write = (fresh: Map<string, Stored>, work?: (drafts: IDBObjectStore, files: IDBObjectStore) => void) => transact(async (drafts, files) => {
      if (over) throw new Error('Signed out');
      for (const [key, stored] of fresh) {
        files.put(stored, key);
        there.add(key);
      }
      work?.(drafts, files);
      drafts.put({ ...draft, profile, sheets: kept.filter(sheet => there.has(sheet.key)) } satisfies Kept);
    });
    const fresh = new Map<string, Stored>();
    for (const [i, { file }] of sheets.entries()) {
      const { key } = kept[i]!;
      if (there.has(key)) continue;
      const { name, type, lastModified } = file;
      fresh.set(key, { bytes: await file.arrayBuffer(), name, type, lastModified });
      if (replaces.length) continue;
      await write(fresh);
      fresh.clear();
    }
    await write(fresh, (drafts, files) => {
      for (const key of old) if (!kept.some(sheet => sheet.key === key)) files.delete(key);
      for (const other of replaces) erase(other, drafts, files);
    });
    return true;
  });
  return !!done;
}

function erase(id: string, drafts: IDBObjectStore, files: IDBObjectStore) {
  drafts.delete(id);
  files.delete(filesOf(id));
}

/** Move a whole letter out of a longer draft while it waits for assembly. Both survive a restart. */
export async function separate(id: string, pending: Draft) {
  if (!available) return true;
  void claim(pending.id);
  const moved = await inTurn(() => transact(async (drafts, files) => {
    const draft = await answer(drafts.get(id) as IDBRequest<Kept | undefined>);
    if (!draft || over || draft.sheets.length < pending.sheets.length) return;
    const sheets = draft.sheets.splice(0, pending.sheets.length);
    for (const sheet of sheets) {
      const old = sheet.key;
      sheet.key = `${pending.id}:${crypto.randomUUID()}`;
      const bytes = await answer(files.get(old));
      if (!bytes) throw new Error('Missing draft photo');
      files.delete(old);
      files.put(bytes, sheet.key);
    }
    drafts.put(draft);
    drafts.put({ ...draft, id: pending.id, assembly: pending.assembly, sheets } satisfies Kept);
    return sheets;
  }));
  moved?.forEach(({ key }, i) => keys.set(pending.sheets[i]!.file, key));
  return !!moved;
}

export async function forget(ids: string[]) {
  const done = await inTurn(() => transact(async (drafts, files) => {
    for (const id of ids) erase(id, drafts, files);
    return true;
  }));
  return !!done;
}

/** On signing out. If it cannot be done one by one, everything goes. */
export async function forgetAll(profile: string) {
  const done = await inTurn(() => transact(async (drafts, files) => {
    for (const { id, profile: whose } of await answer(drafts.getAll() as IDBRequest<Kept[]>)) {
      if (whose === profile) erase(id, drafts, files);
    }
    return true;
  }));
  if (done || !available) return;
  await new Promise<void>(resolve => {
    const request = indexedDB.deleteDatabase('papers-unsent');
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
}

/** What this person had not sent when the app was closed, the oldest first. */
export async function unsent(profile: string) {
  const found: Draft[] = [];
  const all = await inTurn(() => transact(drafts => answer(drafts.getAll() as IDBRequest<Kept[]>))) ?? [];
  for (const { id, profile: whose } of all) {
    if (whose !== profile || !await claim(id)) continue;
    // Another tab can have changed it until it let go.
    const draft = await inTurn(() => transact(async (drafts, files) => {
      const kept = await answer(drafts.get(id) as IDBRequest<Kept | undefined>);
      if (!kept) return;
      const back = await Promise.all(kept.sheets.map(({ key }) => answer(files.get(key) as IDBRequest<Stored | undefined>)));
      const sheets = kept.sheets.flatMap(({ key, start, long }, i) => {
        if (!back[i]) return [];
        const { bytes, name, type, lastModified } = back[i];
        const file = new File([bytes], name, { type, lastModified });
        keys.set(file, key);
        return [{ file, start, long }];
      });
      return { id, at: kept.at, mode: kept.mode, next: kept.next, digitalFor: kept.digitalFor, assembly: kept.assembly, sheets };
    }));
    if (draft?.sheets.length) found.push(draft);
  }
  return found.sort((a, b) => a.at - b.at);
}
