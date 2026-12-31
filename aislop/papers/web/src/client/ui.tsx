import { useDismiss } from '@aislop/frontend/dialog';
import { useRedaction } from './cover.js';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Icon } from './icons.js';
import { about, money } from './rules.js';
import type { Card, Hit, Link } from '../shared/types.js';

export type Open = (doc: Card, passage?: Hit['passages'][number]) => void;
export type ShowLink = (link: Link) => void;

export { DOUBLE_TAP } from '@aislop/frontend/dialog';
export { isEnter } from '@aislop/frontend/events';

const dialogs: HTMLDialogElement[] = [];
let returning = false;

export function syncDialogs() {
  if (returning) return;
  const depth = history.state?.dialogs ?? 0;
  if (dialogs.length > depth) {
    history.pushState({ ...history.state, dialogs: dialogs.length }, '');
  } else if (dialogs.length < depth) {
    returning = true;
    history.go(dialogs.length - depth);
  }
}

export function dismissDialog() {
  if (returning) {
    returning = false;
    syncDialogs();
    return true;
  }
  const top = dialogs.at(-1);
  if (!top) {
    if (!history.state?.dialogs) return false;
    syncDialogs();
    return true;
  }
  top.dispatchEvent(new Event('cancel', { cancelable: true }));
  queueMicrotask(syncDialogs);
  return true;
}

/** `short` stands for the title where there is little room. */
export function Dialog({ title, short, close, children, look = '', tools }: {
  title: string; short?: string; close: () => void; children: ComponentChildren; look?: string; tools?: ComponentChildren;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialogs.push(dialog);
    queueMicrotask(syncDialogs);
    return () => {
      dialog.close();
      dialogs.splice(dialogs.indexOf(dialog), 1);
      queueMicrotask(syncDialogs);
    };
  }, []);
  return <dialog class={`dialog ${look}`} ref={ref} aria-label={title} {...useDismiss(close)}>
    <header class="dialog-head"><h2>{short !== undefined ? <><span class="long">{title}</span><span class="short" aria-hidden="true">{short}</span></> : title}</h2>{tools}<button aria-label="Close" onClick={close}><Icon name="close" /></button></header>
    {children}
  </dialog>;
}

/** A dialog that stands still around the one part that scrolls. */
export const still = 'open:flex flex-col gap-3 overflow-hidden wrap-anywhere *:m-0 *:shrink-0 short:gap-2 short:p-3 ' +
  '[&_:is(button,select):focus-visible]:-outline-offset-[3px]';
const scrolls = 'overflow-y-auto overscroll-contain [scrollbar-width:thin]';
/** The name is for installed.ts, which keeps the place in it. */
export const scroll = `scroll min-h-0 shrink! ${scrolls}`;
/** Scrolls under the field that finds a filter. */
export const filterList = `scroll-pt-[4rem] ${scrolls}`;
/** The button over a whole card. */
export const over = 'over absolute inset-0 z-1 min-h-0 w-full bg-transparent p-0';
/** A button that is only an icon, at the end of a row. */
export const small = 'min-h-touch w-touch flex-none p-0';

/** Nothing to show, or not yet. */
export const blank = 'grid content-center justify-items-center gap-4 [&>.icon]:size-12 [&>.icon]:text-good';
export const path = 'text-[0.925rem] text-quiet';
/** The paper that is open, in a list. */
export const chosen = 'current [&_.sheet]:outline-[3px] [&_.sheet]:outline-offset-2 [&_.sheet]:outline-ink';
/** The other pages of a hit. They lie over the button of its card. */
export const also = 'relative z-2 flex flex-wrap gap-2 pointer-events-none *:pointer-events-auto *:min-h-[2.3rem] *:px-3 *:py-0.5 *:text-base';
export const slider = 'turn flex min-h-10 items-center gap-3 [&>input]:min-h-10 [&>input]:min-w-0 [&>input]:flex-1 [&>input]:border-0 [&>input]:bg-transparent [&>input]:p-0 [&>input]:accent-ink';
/** What can be answered, or the fields for it. */
export const fields = 'answers min-w-0 gap-2 [&_.icon]:size-[1.1rem] [&_button]:px-[0.85rem] [&_button]:wrap-anywhere';
export const answers = `${fields} flex flex-wrap`;
export const outlined = 'bg-transparent shadow-[inset_0_0_0_1.5px_var(--line)]';
export const onPage = 'grid gap-3 px-[0.9rem] pt-0.5 pb-4 [&_.pageview]:h-[5rem]';
/** The lines of a receipt that were found. */
export const bought = 'max-w-[26rem] [&_b]:font-condensed [&_b]:text-[1.05rem] [&_b]:leading-[1.35] [&_b]:font-semibold *:grid *:grid-cols-[minmax(0,1fr)_auto] *:items-baseline *:gap-3';
export const round = 'inline-grid size-5 flex-none place-content-center rounded-full bg-warn not-italic [font:700_0.85rem/1_var(--condensed)]';
/** Behind what is not certain. */
export const Unsure = ({ look = '', title }: { look?: string; title?: string }) => <i class={`mark-unsure text-surface ${round} ${look}`} title={title}>?</i>;

/** The line between two pages, which can start another paper there. */
export function LetterBreak({ label, pressed, toggle, children }: { label?: string; pressed: boolean; toggle: () => void; children: string }) {
  const line = "before:flex-1 before:border-0 before:border-t-[1.5px] before:border-dashed before:border-current before:content-[''] " +
    "after:flex-1 after:border-0 after:border-t-[1.5px] after:border-dashed after:border-current after:content-['']";
  return <button class={`letter-break flex min-h-touch w-full bg-transparent px-3 py-0 text-base text-quiet aria-pressed:bg-label aria-pressed:text-on-label ${line}`}
    aria-label={label} aria-pressed={pressed} onClick={toggle}>{children}</button>;
}

export const estimate = ({ estimate }: Card) => estimate && about(estimate.usd);

const amount = 'amount inline-flex flex-wrap items-baseline gap-x-[0.45rem]';
const sum = 'font-condensed text-[1.05rem] leading-[1.25] font-semibold';
const beside = 'text-[0.85rem] whitespace-nowrap';

export function Amount({ doc }: { doc: Card }) {
  const { hide } = useRedaction();
  if (doc.kind === 'Paystub' && (doc.amount || doc.gross)) return <span class={amount}>
    {doc.amount && <b class={sum}>Net {hide(money(doc.amount))}</b>}
    {doc.gross && <small class={beside}>Gross {hide(money(doc.gross))}{doc.unsure.indexOf('gross') > 0 && <> <Unsure /></>}</small>}
  </span>;
  if (!doc.amount) return null;
  return <span class={amount}><b class={sum}>{hide(money(doc.amount))}</b>{doc.estimate && <small class={beside}>{hide(estimate(doc))}</small>}</span>;
}

export function ErrorMessage({ error, retry }: { error: string; retry: () => void }) {
  const { hide } = useRedaction();
  return <div role="alert" class={`${blank} py-12`}><p>{hide(error)}</p><button onClick={retry}>Try again</button></div>;
}
