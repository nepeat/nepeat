import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Card, Upload } from '../shared/types.js';
import { api, Gone } from './api.js';
import { forget, keep, unsent } from './drafts.js';
import { messageOf, poll, useMedia } from './hooks.js';
import { Icon } from './icons.js';
import { intake } from './intake.js';
import { Scan } from './scan.js';
import { refresh } from './server.js';
import { append, batches, type Batch, type Draft } from './sheets.js';
import { Dialog } from './ui.js';
import { PickFiles, UploadList } from './upload.js';

/** The two ways to add papers, as two large buttons. */
const ways = 'ways open:grid w-[min(24rem,100%-1.5rem)] grid-cols-2 gap-3 [&>header]:col-span-full [&>header]:m-0';
const way = 'min-h-[8.5rem] flex-col bg-surface text-xl font-bold [&>.icon]:size-[2.6rem] [&>.icon]:stroke-[1.6]';

const empty = (mode: Draft['mode']): Draft => ({ id: crypto.randomUUID(), at: Date.now(), mode, sheets: [] });

/** The files that waited go first. */
function together(waiting: Draft, now?: Draft): Draft {
  if (!now) return waiting;
  const [first, ...rest] = now.sheets;
  const sheets = [...waiting.sheets, ...first ? [{ ...first, start: true }, ...rest] : []];
  return { ...now, at: waiting.at, sheets, next: first ? now.next : { ...now.next, start: true } };
}

/** Phones and tablets have a camera to scan with. A wide touch screen has to say that it has one. */
function useScans(wide: boolean) {
  const touch = useMedia('(pointer: coarse)');
  const [camera, setCamera] = useState(false);
  useEffect(() => {
    if (!touch || !wide) return;
    navigator.mediaDevices?.enumerateDevices().then(list => setCamera(list.some(one => one.kind === 'videoinput')), () => undefined);
  }, [touch, wide]);
  return touch && (!wide || camera);
}

/** All from choosing or photographing to the paper in the list. `done` gets the papers that arrived. */
export function useAdd({ wide, profile, fail, done }: {
  wide: boolean; profile: string; fail: (message?: string) => void; done: (papers: Card[]) => void;
}) {
  const scans = useScans(wide);
  const [choosing, choose] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState<string>();
  const [preparing, prepare] = useState(0);
  const [drag, setDrag] = useState(false);
  const [jobs, setJobs] = useState<Upload[]>([]);
  const [sending, setSending] = useState<{ current: number; total: number }>();
  const latest = useRef<Draft | undefined>(undefined);
  const busy = useRef(false);
  /** How often a dialog was closed, and how often a failed upload came back. */
  const times = useRef({ closed: 0, reopened: 0 });
  /** The drafts that went into another one, until that is on the device. */
  const merged = useRef(new Map<string, string[]>());
  /** Another person has signed in. */
  const gone = useRef(false);
  /** Files are taken one batch after the other. */
  const queue = useRef(Promise.resolve());
  const [unkept, setUnkept] = useState(false);
  const batch = useRef<{ accepted: Promise<Card[]>[]; begun?: Batch & { sent: number; job?: string } }>({ accepted: [] });

  function show(next?: Draft) {
    if (next?.id !== latest.current?.id) setUnkept(false);
    latest.current = next;
    setDraft(next);
  }
  const stopped = () => gone.current || api.leaving();
  async function save(next: Draft) {
    const replaces = merged.current.get(next.id) ?? [];
    const done = await (next.sheets.length ? keep(next, profile, replaces) : forget([next.id, ...replaces]));
    if (done && replaces.length) merged.current.set(next.id, merged.current.get(next.id)!.filter(id => !replaces.includes(id)));
    if (latest.current?.id === next.id) setUnkept(!done);
    return done;
  }
  function change(update: (draft: Draft) => Draft) {
    if (!latest.current) return;
    setError(undefined);
    show(update(latest.current));
    void save(latest.current);
  }
  function close() {
    times.current.closed++;
    if (latest.current) void save({ ...latest.current, sheets: [] });
    show();
    setError(undefined);
    if (!busy.current) void finish();
  }
  function reopen(waiting: Draft) {
    times.current.reopened++;
    const now = latest.current;
    const next = together(waiting, now);
    choose(false);
    show(next);
    const { current: into } = merged;
    if (now) into.set(now.id, [...into.get(now.id) ?? [], waiting.id, ...into.get(waiting.id) ?? []]);
    void save(next);
  }
  function receive(files: File[]) {
    choose(false);
    fail();
    prepare(n => n + 1);
    const before = { ...times.current, joins: !!latest.current };
    queue.current = queue.current.then(async () => {
      let first = true;
      const refused = await intake(files, file => {
        if (gone.current || before.closed !== times.current.closed) return false;
        if (!latest.current) show(empty('upload'));
        // An upload that failed meanwhile has another letter.
        const start = first && !before.joins && before.reopened !== times.current.reopened;
        first = false;
        change(draft => append(start ? { ...draft, next: { ...draft.next, start } } : draft, [file]));
        return true;
      });
      prepare(n => n - 1);
      if (latest.current?.mode === 'upload' && !latest.current.sheets.length) show();
      if (!refused || gone.current) return;
      if (latest.current) setError(refused);
      else fail(refused);
    });
  }

  useEffect(() => {
    void unsent(profile).then(found => { if (!gone.current) found.reverse().forEach(reopen); });
    return () => { gone.current = true; };
  }, []);

  const taking = useRef(receive);
  taking.current = receive;
  useEffect(() => {
    const hasFiles = (data: DataTransfer | null) => !!data?.types.includes('Files');
    function over(e: DragEvent) {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      setDrag(true);
    }
    function leave(e: DragEvent) { if (!e.relatedTarget) setDrag(false); }
    function drop(e: DragEvent) {
      setDrag(false);
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      const files = [...e.dataTransfer!.files];
      if (files.length) taking.current(files);
    }
    /** What is copied from a text program brings a picture of itself along. */
    function paste(e: ClipboardEvent) {
      const files = [...e.clipboardData?.files ?? []];
      if (!files.length || e.clipboardData!.types.includes('text/plain')) return;
      e.preventDefault();
      taking.current(files);
    }
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      window.removeEventListener('paste', paste);
    };
  }, []);

  async function follow(job: Upload) {
    const id = job.job;
    try {
      let started = false;
      while (job.state === 'waiting' || job.state === 'reading') {
        const now = job;
        setJobs(list => list.some(one => one.job === id) ? list.map(one => one.job === id ? now : one) : [...list, now]);
        if (!started && job.papers[0]) {
          started = true;
          refresh();
        }
        job = await poll(() => api.progress(id));
      }
      if (job.state === 'failed') fail(job.error ?? 'Upload failed');
      else if (job.joined === false) fail('Could not join the photos. They were saved as separate pages.');
      return job.papers;
    } catch (err) {
      // Its papers were deleted while they were read.
      if (!(err instanceof Gone)) fail(messageOf(err));
      return [];
    } finally {
      refresh();
      setJobs(list => list.filter(one => one.job !== id));
    }
  }
  async function finish() {
    const { accepted } = batch.current;
    batch.current = { accepted: [] };
    const papers = (await Promise.all(accepted)).flat();
    if (papers.length) done(papers);
  }
  async function send() {
    const waiting = latest.current;
    if (!waiting || busy.current) return;
    busy.current = true;
    show();
    setError(undefined);
    fail();
    const papers = batches(waiting.sheets);
    const total = papers.reduce((sum, { parts }) => sum + (parts?.length ?? 1), 0);
    const now = batch.current;
    let current = 0;
    let left = waiting;
    try {
      for (const paper of papers) {
        if (stopped()) return;
        let job!: Upload;
        if (paper.parts) {
          const before = now.begun;
          const goesOn = before && before.long === paper.long && before.files.length === paper.files.length &&
            before.files.every((file, n) => file === paper.files[n]);
          const begun: NonNullable<typeof before> = now.begun = goesOn ? before : { ...paper, sent: 0 };
          let first = 1;
          for (const [i, photos] of paper.parts.entries()) {
            current++;
            if (stopped()) return;
            if (i >= begun.sent) {
              setSending({ current, total });
              job = await api.uploadPhotos(photos, { long: !!paper.long, first, more: i + 1 < paper.parts.length, job: begun.job });
              begun.job = job.job;
              begun.sent = i + 1;
            }
            first += photos.length;
          }
          now.begun = undefined;
        } else {
          setSending({ current: ++current, total });
          job = await api.upload(paper.files, paper.starts);
        }
        left = { ...left, sheets: left.sheets.slice(paper.files.length) };
        void save(left);
        now.accepted.push(follow(job));
      }
    } catch (err) {
      if (stopped()) return;
      if (err instanceof Gone) now.begun = undefined;
      reopen(left);
      setError(messageOf(err));
      refresh();
      return;
    } finally {
      busy.current = false;
      setSending(undefined);
    }
    await finish();
  }

  const button = (children: ComponentChildren, look?: string) => scans ?
    <button class={look} onClick={() => choose(true)}>{children}</button> : <PickFiles receive={receive} look={look}>{children}</PickFiles>;
  const props = draft && {
    draft, close,
    /** A photo can come after its scan was closed. */
    change: (update: (draft: Draft) => Draft) => { if (latest.current?.id === draft.id) change(update); },
    error, sending: !!sending, preparing: preparing > 0, send: () => void send(),
    note: unkept ? 'Not saved on this device' : undefined,
  };
  const dialogs = <>
    {choosing && <Dialog title="Add" look={ways} close={() => choose(false)}>
      <button class={way} onClick={() => {
        choose(false);
        show(empty('scan'));
      }}><Icon name="camera" />Scan</button>
      <PickFiles receive={receive} look={way}><Icon name="upload" />Upload</PickFiles>
    </Dialog>}
    {props && (props.draft.mode === 'scan' ? <Scan {...props} setError={setError} /> : <UploadList {...props} receive={receive} />)}
    {drag && <div class="drop"><span><Icon name="drop" />Add</span></div>}
  </>;
  return { button, dialogs, jobs, sending, preparing: preparing > 0 && !draft };
}
