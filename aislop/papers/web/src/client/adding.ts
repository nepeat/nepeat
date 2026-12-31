import { createStore } from '@aislop/frontend/store';
import type { Upload } from '../shared/types.js';
import { api, Gone, Refused } from './api.js';
import { forget, keep, separate, unsent } from './drafts.js';
import { messageOf, poll } from './hooks.js';
import { intake } from './intake.js';
import { client, queries, refresh } from './server.js';
import { append, batches, type Batch, type Draft } from './sheets.js';

/** What is being added on this device. What the server knows of an upload is in `queries.upload`. */
export interface Adding {
  isChoosing: boolean;
  draft?: Draft;
  error?: string;
  /** Whether the draft is on the device, so that it is still there when the app ends. */
  isKept: boolean;
  /** How many choices of files are being looked at. */
  preparing: number;
  sending?: { current: number; total: number };
  /** The uploads that the server reads. */
  reading: string[];
}

export interface Listener {
  fail: (message?: string) => void;
  /** Gets the papers that arrived. */
  done: (papers: Upload['papers'], digitalFor?: Draft['digitalFor']) => void;
}

const empty = (mode: Draft['mode']): Draft => ({ id: crypto.randomUUID(), at: Date.now(), mode, sheets: [] });

/** The files that waited go first. */
function together(waiting: Draft, now?: Draft): Draft {
  if (!now) return waiting;
  const [first, ...rest] = now.sheets;
  const sheets = [...waiting.sheets, ...first ? [{ ...first, start: true }, ...rest] : []];
  return { ...now, digitalFor: undefined, at: waiting.at, sheets, next: first ? now.next : { ...now.next, start: true } };
}

/**
 * All from choosing or photographing to the paper in the list:
 *
 * 1. `take` looks at each file and puts it into the draft, or `scan` begins one for the camera.
 * 2. `change` is every correction of the draft. Each is kept on the device.
 * 3. `send` uploads one paper after the other. What has arrived leaves the draft at once.
 * 4. `follow` waits until the server has read an upload, and then `finish` hands over the papers.
 *
 * When an upload fails, the rest is a draft again (`reopen`), and `send` goes on with the part that was missing.
 * `discard` gives a draft up, and what is on its way to it gets into nothing else.
 */
export function createAdding(profile: string, listener: () => Listener) {
  const store = createStore<Adding>()(() => ({ isChoosing: false, isKept: true, preparing: 0, reading: [] }));
  const { getState: now, setState: set } = store;
  /** Another person has signed in. */
  let isOver = false;
  let discarded = 0;
  let reopened = 0;
  /** Files are taken one choice after the other. */
  let queue = Promise.resolve();
  /** The drafts that went into another one, until that is on the device. */
  const merged = new Map<string, string[]>();
  /** Since the last time that nothing was left to send. `begun` is the paper that went only in part. */
  let batch: { accepted: Promise<Upload['papers']>[]; begun?: Batch & { sent: number; job?: string } } = { accepted: [] };

  const isStopped = () => isOver || api.leaving();
  const show = (draft?: Draft) => set(({ draft: before, isKept }) => ({ draft, isKept: draft?.id === before?.id ? isKept : true }));

  async function save(draft: Draft) {
    const replaces = merged.get(draft.id) ?? [];
    const isKept = await (draft.sheets.length ? keep(draft, profile, replaces) : forget([draft.id, ...replaces]));
    if (isKept && replaces.length) merged.set(draft.id, merged.get(draft.id)!.filter(id => !replaces.includes(id)));
    if (now().draft?.id === draft.id) set({ isKept });
  }

  function take(files: File[], digitalFor?: Draft['digitalFor']) {
    set(({ preparing }) => ({ isChoosing: false, preparing: preparing + 1 }));
    listener().fail();
    const before = { discarded, reopened, joins: !!now().draft };
    queue = queue.then(async () => {
      let isFirst = true;
      const refused = await intake(files, file => {
        if (isOver || before.discarded !== discarded) return false;
        if (!now().draft) show({ ...empty('upload'), digitalFor });
        else if (now().draft?.digitalFor) {
          set({ error: 'Choose one file for the digital version.' });
          return false;
        }
        // An upload that failed meanwhile has another letter.
        const start = isFirst && !before.joins && before.reopened !== reopened;
        isFirst = false;
        change(draft => append(start ? { ...draft, next: { ...draft.next, start } } : draft, [file]));
        return true;
      });
      set(({ preparing }) => ({ preparing: preparing - 1 }));
      const { draft } = now();
      if (draft?.mode === 'upload' && !draft.sheets.length) show();
      if (!refused || isOver) return;
      if (now().draft) set({ error: refused });
      else listener().fail(refused);
    });
  }

  /** `id`: only if it is still this draft, because a photo can come after its scan was closed. */
  function change(update: (draft: Draft) => Draft, id = now().draft?.id) {
    const { draft } = now();
    if (!draft || draft.id !== id) return;
    const next = update(draft);
    set({ error: undefined });
    show(next);
    void save(next);
  }

  async function send() {
    const { draft, sending } = now();
    if (!draft || sending) return;
    const papers = batches(draft.sheets);
    const total = papers.reduce((sum, { parts }) => sum + (parts?.length ?? 1), 0);
    let current = 0;
    show();
    set({ error: undefined, sending: { current, total } });
    listener().fail();
    const mine = batch;
    let left = draft;
    try {
      for (const paper of papers) {
        if (isStopped()) return;
        let job!: Upload;
        if (paper.parts) {
          const begun = mine.begun = goesOn(mine.begun, paper) ? mine.begun : { ...paper, sent: 0 };
          let first = 1;
          for (const [i, photos] of paper.parts.entries()) {
            current++;
            if (isStopped()) return;
            if (i >= begun.sent) {
              set({ sending: { current, total } });
              job = await api.uploadPhotos(photos, { long: !!paper.long, first, more: i + 1 < paper.parts.length, job: begun.job });
              begun.job = job.job;
              begun.sent = i + 1;
            }
            first += photos.length;
          }
          mine.begun = undefined;
        } else {
          set({ sending: { current: ++current, total } });
          job = await api.upload(paper.files, paper.starts);
        }
        const rest = left.sheets.slice(paper.files.length);
        let pending: Draft | undefined;
        if (paper.parts && !job.papers.length) {
          pending = { ...left, id: rest.length ? crypto.randomUUID() : left.id, assembly: job.job, sheets: left.sheets.slice(0, paper.files.length) };
          if (!rest.length) void save(pending);
          else if (!await separate(left.id, pending)) {
            while (!job.papers.length && (job.state === 'waiting' || job.state === 'reading')) {
              const next = await poll(() => isStopped() ? Promise.resolve(undefined) : api.progress(job.job));
              if (!next || isStopped()) return;
              job = next;
            }
            if (!job.papers.length) throw new Error(job.error ?? 'Could not assemble the photos. Try again or split the letter.');
            pending = undefined;
          }
        }
        left = { ...left, sheets: rest };
        if (!pending) void save(left);
        mine.accepted.push(follow(job, pending));
      }
    } catch (err) {
      if (isStopped()) return;
      if (err instanceof Refused && err.status !== 429) mine.begun = undefined;
      reopen(left);
      set({ error: messageOf(err) });
      refresh();
      return;
    } finally {
      set({ sending: undefined });
    }
    await finish(draft.digitalFor);
  }

  function goesOn(begun: typeof batch.begun, { long, files }: Batch): begun is NonNullable<typeof begun> {
    return !!begun && begun.long === long && begun.files.length === files.length && begun.files.every((file, n) => file === files[n]);
  }

  function reopen(waiting: Draft) {
    reopened++;
    const { draft } = now();
    const next = together(waiting, draft);
    set({ isChoosing: false });
    show(next);
    if (draft) merged.set(draft.id, [...merged.get(draft.id) ?? [], waiting.id, ...merged.get(waiting.id) ?? []]);
    void save(next);
  }

  async function follow(job: Upload, pending?: Draft): Promise<Upload['papers']> {
    if (isStopped()) return [];
    const { job: id } = job;
    const query = queries.upload(id);
    client.setQueryData(query.queryKey, job);
    set(({ reading }) => ({ reading: [...reading.filter(one => one !== id), id] }));
    try {
      let isListed = false;
      while (job.state === 'waiting' || job.state === 'reading') {
        if (!isListed && job.papers[0]) {
          isListed = true;
          if (pending) void forget([pending.id]);
          pending = undefined;
          refresh();
        }
        const next = await poll(async () => isStopped() ? undefined : client.fetchQuery(query));
        // It belongs to somebody who is not here any more.
        if (!next || isStopped()) return [];
        job = next;
      }
      if (pending && job.state === 'failed' && !job.papers.length) {
        reopen({ ...pending, assembly: undefined });
        set({ error: job.error ?? 'Could not assemble the photos. Try again or split the letter.' });
        return [];
      }
      if (pending) void forget([pending.id]);
      if (job.state === 'failed') listener().fail(job.error ?? 'Upload failed');
      else if (job.joined === false) listener().fail('Could not join the photos. They were saved as separate pages.');
      return job.papers;
    } catch (err) {
      if (isStopped()) return [];
      // Its papers were deleted while they were read.
      if (pending) {
        reopen({ ...pending, assembly: undefined });
        set({ error: messageOf(err) });
      } else if (!(err instanceof Gone)) listener().fail(messageOf(err));
      return [];
    } finally {
      refresh();
      set(({ reading }) => ({ reading: reading.filter(one => one !== id) }));
    }
  }

  async function finish(digitalFor?: Draft['digitalFor']) {
    const { accepted } = batch;
    batch = { accepted: [] };
    const papers = (await Promise.all(accepted)).flat();
    if (papers.length) listener().done(papers, digitalFor);
  }

  function discard() {
    discarded++;
    const { draft, sending } = now();
    if (draft) void save({ ...draft, sheets: [] });
    show();
    set({ error: undefined });
    if (!sending) void finish();
  }

  return {
    store, take, change, send, discard,
    choose: (isChoosing: boolean) => set({ isChoosing }),
    scan() {
      set({ isChoosing: false });
      show(empty('scan'));
    },
    refuse: (error: string) => set({ error }),
    /** Brings back what was not sent when the app ended. Returns what ends all this. */
    start() {
      void unsent(profile).then(found => {
        if (isOver) return;
        for (const draft of found.reverse()) {
          if (draft.assembly) void follow({ job: draft.assembly, state: 'waiting', papers: [] }, draft);
          else reopen(draft);
        }
      });
      return () => { isOver = true; };
    },
  };
}
