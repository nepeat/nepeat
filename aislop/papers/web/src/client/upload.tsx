import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { useRedaction } from './cover.js';
import { Icon } from './icons.js';
import { Thumb } from './preview.js';
import { canBeLong, isLong, letters, pdf, problem, toggle, without, type Draft } from './sheets.js';
import { Dialog, LetterBreak, answers, scroll, small, still } from './ui.js';

/** Opens the picker of the device. An iPhone makes JPEG of its HEIC photos because only that is in the list. */
export function PickFiles({ receive, children, look, single, disabled }: {
  receive: (files: File[]) => void; children: ComponentChildren; look?: string; single?: boolean; disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input hidden type="file" multiple={!single} accept="application/pdf,image/jpeg,image/png,image/webp" ref={input} onChange={e => {
      const files = Array.from(e.currentTarget.files ?? []);
      e.currentTarget.value = '';
      if (files.length) receive(files);
    }} />
    <button class={look} disabled={disabled} onClick={() => input.current?.click()}>{children}</button>
  </>;
}

/** The bar between the photos of a long page. */
const bar = "relative before:absolute before:-top-2 before:left-8 before:h-4 before:w-1 before:rounded-sm before:bg-label before:content-['']";

export function Discard({ what, keep, close }: { what: string; keep: () => void; close: () => void }) {
  return <div class={answers} role="group" aria-label="Discard">
    <button class="flex-[1_0_auto]" onClick={keep}>Keep</button>
    <button class="primary flex-[1_0_auto]" onClick={close}>Discard {what}</button>
  </div>;
}

export function SendLabel({ sending, error, text }: { sending: boolean; error?: string; text: string }) {
  return sending ? <>Uploading…</> : <><Icon name="check" />{error === 'No connection' || error?.includes('Try again') ? 'Try again' : text}</>;
}

const size = (bytes: number) => bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` :
  `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;

export function UploadList({ draft, change, close, send, receive, sending, preparing, error, note }: {
  draft: Draft; change: (update: (draft: Draft) => Draft) => void; close: () => void; send: () => void; receive: (files: File[]) => void;
  sending: boolean; preparing: boolean; error?: string; note?: string;
}) {
  const { hide, match } = useRedaction();
  const { sheets } = draft;
  const count = sheets.length;
  const [leaving, setLeaving] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [count]);
  const wrong = problem(sheets) ?? error;
  function remove(at: number) {
    if (count > 1 || preparing) change(draft => ({ ...draft, sheets: without(draft.sheets, at) }));
    else close();
  }
  const mark = (at: number, key: 'start' | 'long') => change(draft => ({ ...draft, sheets: toggle(draft.sheets, at, key) }));
  let at = 0;
  const rows = letters(sheets).flatMap(letter => {
    const long = isLong(letter);
    const first = at;
    return letter.map(({ file }, n) => {
      const i = at++;
      const cut = i > 0 && !pdf(file) && !pdf(sheets[i - 1]!.file) && !(long && n);
      return <li key={i} class={long && n ? 'border-t-0!' : ''}>
        {cut && <LetterBreak pressed={!n} toggle={() => mark(i, 'start')}>{n ? 'Split here' : 'New letter'}</LetterBreak>}
        <div class={`row py-2 short:py-1 [&>img]:max-h-[5rem] [&>img]:w-[2.35rem] [&>img]:object-contain short:[&>img]:w-[1.85rem] ${long && n ? bar : ''}`}>{match ? <Icon name="paper" /> : <Thumb file={file} />}
          <span class="row-main"><span class="row-title">{hide(file.name)}</span><small>{size(file.size)}</small></span>
          <button class={small} aria-label={`Remove ${hide(file.name, true)}`} onClick={() => remove(i)}><Icon name="close" /></button>
        </div>
        {n === letter.length - 1 && (long || canBeLong(letter)) && <button class="min-h-touch w-full rounded-none bg-transparent text-base text-quiet aria-pressed:bg-label aria-pressed:text-on-label [&>.icon]:size-[1.15rem]" aria-pressed={long}
          onClick={() => mark(first, 'long')}><Icon name="join" />Long page</button>}
      </li>;
    });
  });
  return <Dialog title={draft.digitalFor ? 'Upload digital version' : 'Upload'} close={() => setLeaving(!leaving)} look={`upload ${still}`}>
    <ul class={`rows empty:hidden ${scroll}`} ref={list}>{rows}</ul>
    {wrong && <p class="font-semibold text-bad" role="alert">{hide(wrong)}</p>}
    {note && <small role="status">{note}</small>}
    {leaving ? <Discard what={count === 1 ? '1 file' : `${count} files`} keep={() => setLeaving(false)} close={close} /> :
      <div class={answers}>
        {!draft.digitalFor && <PickFiles receive={receive} look="grow"><Icon name="add" />More files</PickFiles>}
        <button class="main grow" disabled={!count || preparing || sending || !!problem(sheets)} onClick={send}>
          {preparing ? 'Preparing…' : <SendLabel sending={sending} error={error} text="Upload" />}</button>
      </div>}
  </Dialog>;
}
