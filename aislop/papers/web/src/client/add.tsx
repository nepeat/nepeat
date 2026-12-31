import { useQueries } from '@aislop/frontend/query';
import { useStore } from '@aislop/frontend/store';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { createAdding, type Listener } from './adding.js';
import { useMedia } from './hooks.js';
import { Icon } from './icons.js';
import { Scan } from './scan.js';
import { client, queries } from './server.js';
import type { Draft } from './sheets.js';
import { Dialog } from './ui.js';
import { PickFiles, UploadList } from './upload.js';

/** The two ways to add papers, as two large buttons. */
const ways = 'ways open:grid w-[min(24rem,100%-1.5rem)] grid-cols-2 gap-3 [&>header]:col-span-full [&>header]:m-0';
const way = 'min-h-[8.5rem] flex-col bg-surface text-xl font-bold [&>.icon]:size-[2.6rem] [&>.icon]:stroke-[1.6]';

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

/** The buttons and dialogs for adding, and files that are dropped or pasted. All that happens with them is in `adding.ts`. */
export function useAdd({ wide, profile, ...listener }: Listener & { wide: boolean; profile: string }) {
  const scans = useScans(wide);
  const latest = useRef(listener);
  latest.current = listener;
  const [adding] = useState(() => createAdding(profile, () => latest.current));
  const { take, choose, change, discard, send, refuse } = adding;
  const { isChoosing, draft, error, isKept, preparing, sending, reading } = useStore(adding.store);
  const jobs = useQueries({ queries: reading.map(queries.upload) }, client).flatMap(({ data }) => data ?? []);
  const [drag, setDrag] = useState(false);
  useEffect(adding.start, []);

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
      if (files.length) take(files);
    }
    /** What is copied from a text program brings a picture of itself along. */
    function paste(e: ClipboardEvent) {
      const files = [...e.clipboardData?.files ?? []];
      if (!files.length || e.clipboardData!.types.includes('text/plain')) return;
      e.preventDefault();
      take(files);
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

  const button = (children: ComponentChildren, look?: string) => scans ?
    <button class={look} onClick={() => choose(true)}>{children}</button> : <PickFiles receive={take} look={look}>{children}</PickFiles>;
  const props = draft && {
    draft, close: discard, change: (update: (draft: Draft) => Draft) => change(update, draft.id),
    error, sending: !!sending, preparing: preparing > 0, send: () => void send(),
    note: isKept ? undefined : 'Not saved on this device',
  };
  const dialogs = <>
    {isChoosing && <Dialog title="Add" look={ways} close={() => choose(false)}>
      <button class={way} onClick={adding.scan}><Icon name="camera" />Scan</button>
      <PickFiles receive={take} look={way}><Icon name="upload" />Upload</PickFiles>
    </Dialog>}
    {props && (props.draft.mode === 'scan' ? <Scan {...props} setError={refuse} /> : <UploadList {...props} receive={take} />)}
    {drag && <div class="drop pointer-events-none fixed inset-0 z-7 grid place-items-center bg-[rgb(20_24_26/0.45)] font-condensed text-2xl leading-[1.1] font-bold text-on-label before:absolute before:inset-3 before:rounded-[1rem] before:border-4 before:border-dashed before:border-label before:content-['']"><span class="grid justify-items-center gap-3 rounded-[1rem] bg-label px-12 pt-8 pb-[4.5rem] [&>.icon]:size-12"><Icon name="drop" />Add</span></div>}
  </>;
  return { button, dialogs, jobs, sending, preparing: preparing > 0 && !draft, take };
}
