import { useEffect, useRef, useState } from 'preact/hooks';
import { Camera, instead, stage } from './camera.js';
import { useRedaction } from './cover.js';
import { Icon } from './icons.js';
import { intake } from './intake.js';
import { Preview, Thumb } from './preview.js';
import { append, canBeLong, isFull, isLong, letterAt, pdf, problem, swap, toggle, without, type Draft } from './sheets.js';
import { Dialog } from './ui.js';
import { Discard, SendLabel } from './upload.js';

const look = 'scan open:flex h-[min(100dvh,54rem)] flex-col gap-3 *:shrink-0 [&_.icon]:size-[1.15rem] [&>header]:m-0 [&>header>h2]:mr-auto ' +
  'flat:open:grid flat:w-[min(52rem,100%-1.5rem)] flat:grid-cols-[minmax(0,1fr)_15rem] flat:grid-rows-[auto_auto_auto_minmax(0,1fr)] flat:gap-y-2 flat:p-3 ' +
  'flat:*:col-start-2 flat:[&>header]:gap-2 flat:[&>header>h2]:whitespace-nowrap';
const marked = 'aria-pressed:bg-label aria-pressed:text-on-label';
const tile = 'relative h-[4.3rem] min-h-0 w-[3.25rem] overflow-hidden bg-fill p-0 disabled:opacity-100 flat:h-[3.4rem] flat:w-[2.6rem]';
/** The dashed line before another letter, and the bar between the photos of a long page. */
const first = "first ml-1 pl-3 before:absolute before:inset-y-0 before:left-0 before:border-0 before:border-l-2 before:border-dashed before:border-quiet before:content-['']";
const joined = "joined -ml-2 pl-0.5 before:absolute before:top-1/2 before:left-[calc(1px-0.5rem)] before:z-1 before:-mt-0.5 before:h-1 before:w-4 before:rounded-sm before:bg-label before:content-['']";
const edge = 'col-span-2! flat:[&>.icon]:hidden';

/** Starts in the camera, or at the last page when there are pages already. */
export function Scan({ draft, change, close, send, sending, preparing, error, note, setError }: {
  draft: Draft; change: (update: (draft: Draft) => Draft) => void; close: () => void; send: () => void;
  sending: boolean; preparing: boolean; error?: string; note?: string; setError: (error: string) => void;
}) {
  const { hide } = useRedaction();
  const { sheets, next } = draft;
  const count = sheets.length;
  /** The page that is shown, by its photo: files can come in front of it. */
  const [shown, show] = useState(sheets.at(-1)?.file);
  const [again, retake] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [paused, pause] = useState(false);
  const [busy, setBusy] = useState(false);
  const native = useRef<HTMLInputElement>(null);
  const strip = useRef<HTMLOListElement>(null);
  const at = shown ? sheets.findIndex(sheet => sheet.file === shown) : -1;
  const page = at < 0 ? undefined : at;
  const retaking = again && page !== undefined;
  const framing = page === undefined || retaking;
  useEffect(() => {
    if (!paused) return;
    const back = () => pause(false);
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [paused]);
  useEffect(() => {
    const tile = page === undefined ? strip.current?.lastElementChild : strip.current?.children[page];
    tile?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [page, count, next?.start]);

  const { from, to } = letterAt(sheets, page ?? count - 1);
  const letter = sheets.slice(from, to);
  const fresh = page === undefined && (!count || !!next?.start);
  const long = fresh ? !!next?.long : !!letter[0]?.long;
  const before = retaking ? page! - 1 : count - 1;
  const guide = long && !fresh && before >= from ? sheets[before]?.file : undefined;
  const wrong = problem(sheets) ?? error;
  const waits = busy || preparing || sending;
  const replaced = useRef<File | undefined>(undefined);
  replaced.current = retaking ? sheets[page!]!.file : undefined;

  /** Whatever happened since the shutter: only a retake that was canceled drops its photo. */
  function add(file: File) {
    const old = retaking ? sheets[page!]!.file : undefined;
    if (!old) return change(draft => append(draft, [file]));
    if (replaced.current !== old) return;
    change(draft => ({ ...draft, sheets: draft.sheets.map(sheet => sheet.file === old ? { ...sheet, file } : sheet) }));
    show(file);
    retake(false);
  }
  async function takeNative(file: File) {
    setBusy(true);
    const refused = await intake([file], photo => {
      add(photo);
      return true;
    });
    setBusy(false);
    if (refused) setError(refused);
  }
  const update = (sheets: Draft['sheets'], next = draft.next) => change(draft => ({ ...draft, sheets, next }));
  function setLong() {
    if (fresh) change(draft => ({ ...draft, next: { ...draft.next, long: !long } }));
    else update(toggle(sheets, from, 'long'));
  }
  const move = (by: number) => update(swap(sheets, page!, page! + by));
  function remove() {
    update(without(sheets, page!), count > 1 ? next : undefined);
    show((sheets[page! + 1] ?? sheets[page! - 1])?.file);
  }
  function leave() {
    if (retaking) retake(false);
    else if (count || busy) setLeaving(!leaving);
    else close();
  }
  const openNative = () => {
    native.current?.click();
    pause(true);
  };
  const longPage = <button class={marked} aria-pressed={long} disabled={busy || !long && !fresh && letter.length > 1 && !canBeLong(letter)}
    onClick={setLong}><Icon name="join" />Long page</button>;
  const done = <button class="done bg-ink text-ground" disabled={!count || waits || !!problem(sheets)} onClick={send}>
    <SendLabel sending={sending} error={error} text="Done" />{!sending && !!count && <b class="tabular-nums opacity-75">{count}</b>}</button>;
  const pages = !!count && <ol class="taken -m-[3px] flex gap-2 overflow-x-auto p-[3px] [scrollbar-width:none] [&_img]:block [&_img]:size-full [&_img]:object-cover" ref={strip}>
    {sheets.map(({ file }, i) => {
      const { from, to } = letterAt(sheets, i);
      const joins = i > from && isLong(sheets.slice(from, to));
      return <li key={i} class={`relative flex-none ${joins ? joined : i && i === from ? first : ''}`}>
        <button class={`${tile} aria-pressed:bg-fill aria-pressed:text-ink aria-pressed:shadow-[0_0_0_3px_var(--label)]`} aria-label={`Page ${i + 1}`} aria-pressed={i === page} disabled={retaking} onClick={() => show(file)}><Thumb file={file} /><b class="absolute right-0.5 bottom-0.5 min-w-5 rounded-sm bg-on-label/80 px-1 font-condensed text-sm font-bold text-white">{i + 1}</b></button>
      </li>;
    })}
    {framing && !retaking && !leaving && <li class={`relative flex-none ${next?.start ? first : ''}`}><button class={`${tile} ${marked} text-sm text-quiet`} aria-pressed={!!next?.start} disabled={busy}
      onClick={() => change(draft => ({ ...draft, next: next?.start ? undefined : { start: true } }))}>New letter</button></li>}
  </ol>;
  const seen = page ?? count - 1;
  const seenFile = sheets[seen]?.file;
  const proof = seenFile && <div class={`proof ${stage} [&>img]:block [&>img]:size-full [&>img]:object-contain`}>{pdf(seenFile) ? <p class={instead}><Icon name="paper" />{hide(seenFile.name)}</p> :
    <Preview file={seenFile} alt={`Page ${seen + 1}`} />}</div>;
  return <Dialog title={retaking ? `Retake ${page! + 1}` : page === undefined ? 'Scan' : `Page ${page + 1}`} close={leave} look={look}
    tools={framing && !leaving && <button class="px-3! text-base whitespace-nowrap flat:px-2!" disabled={busy} onClick={openNative}>Phone camera</button>}>
    <input hidden type="file" accept="image/jpeg,image/png" capture="environment" ref={native} onCancel={() => pause(false)}
      onChange={e => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = '';
        if (file) void takeNative(file);
        pause(false);
      }} />
    {leaving ? <>
      {proof}{pages}
      <Discard what={count + Number(busy) === 1 ? '1 page' : `${count + Number(busy)} pages`} keep={() => setLeaving(false)} close={close} />
    </> : framing ? <>
      <Camera previous={guide} take={add} native={openNative} paused={paused} resume={() => pause(false)} busy={busy} setBusy={setBusy}
        full={!retaking && !fresh && long && isFull(letter)}
        left={retaking ? <button onClick={() => retake(false)}>Cancel</button> : longPage} right={retaking ? <span /> : done}>{pages}</Camera>
      {wrong && <p class="font-semibold text-bad" role="alert">{hide(wrong)}</p>}
      {note && <small role="status">{note}</small>}
    </> : <>
      {proof}{pages}
      {wrong && <p class="font-semibold text-bad" role="alert">{hide(wrong)}</p>}
      {note && <small role="status">{note}</small>}
      <div class="grid grid-cols-6 gap-2 *:col-span-3 *:min-w-0 *:gap-1 *:px-1 *:text-base *:whitespace-nowrap flat:*:min-h-10">
        <button class={edge} disabled={pdf(sheets[page]!.file)} onClick={() => retake(true)}><Icon name="camera" />Retake</button>
        <button class="col-span-1!" aria-label="Move earlier" disabled={!page} onClick={() => move(-1)}><Icon name="back" /></button>
        <button class="col-span-1! [&>.icon]:-scale-x-100" aria-label="Move later" disabled={page === count - 1} onClick={() => move(1)}><Icon name="back" /></button>
        <button class={edge} onClick={remove}><Icon name="delete" />Remove</button>
        {longPage}
        <button class={marked} aria-pressed={!!page && from === page} disabled={!page}
          onClick={() => update(toggle(sheets, page, 'start'))}><Icon name="split" />New letter</button>
        <button onClick={() => show(undefined)}><Icon name="add" />Next page</button>
        {done}
      </div>
    </>}
  </Dialog>;
}
