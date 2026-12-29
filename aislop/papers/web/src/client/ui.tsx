import { useRedaction } from './cover.js';
import type { ComponentChildren, TargetedMouseEvent } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Icon } from './icons.js';
import { about, money } from './rules.js';
import type { Card, Hit, Link } from '../shared/types.js';

export type Open = (doc: Card, passage?: Hit['passages'][number]) => void;
export type ShowLink = (link: Link) => void;

/** The second tap of a double tap comes within this time. */
export const DOUBLE_TAP = 350;

export function Dialog({ title, close, children, look = '', tools }: {
  title: string; close: () => void; children: ComponentChildren; look?: string; tools?: ComponentChildren;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const shownAt = useRef(performance.now());
  function outside({ target, currentTarget, clientX: x, clientY: y }: TargetedMouseEvent<HTMLDialogElement>) {
    if (target !== currentTarget) return false;
    const { left, right, top, bottom } = currentTarget.getBoundingClientRect();
    return x < left || x > right || y < top || y > bottom;
  }
  return <dialog class={`dialog ${look}`} ref={ref} aria-label={title}
    onCancel={e => {
      // A file field tells this too, when no file was chosen.
      if (e.target !== e.currentTarget) return;
      e.preventDefault();
      close();
    }}
    onKeyDown={e => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) close();
    }}
    onClick={e => { if (outside(e) && performance.now() - shownAt.current > DOUBLE_TAP) close(); }}>
    <header class="dialog-head"><h2>{title}</h2>{tools}<button aria-label="Close" onClick={close}><Icon name="close" /></button></header>
    {children}
  </dialog>;
}

/** The Enter that ends a Japanese or Chinese conversion is not one. Safari only says so with the old key code. */
export const isEnter = (e: KeyboardEvent) => e.key === 'Enter' && !e.isComposing && e.keyCode !== 229;

export const estimate = ({ estimate }: Card) => estimate && about(estimate.usd);

export function Amount({ doc }: { doc: Card }) {
  const { hide } = useRedaction();
  if (doc.kind === 'Paystub' && (doc.amount || doc.gross)) return <span class="amount">
    {doc.amount && <b>Net {hide(money(doc.amount))}</b>}
    {doc.gross && <small>Gross {hide(money(doc.gross))}{doc.unsure.indexOf('gross') > 0 && <> <i class="mark-unsure">?</i></>}</small>}
  </span>;
  if (!doc.amount) return null;
  return <span class="amount"><b>{hide(money(doc.amount))}</b>{doc.estimate && <small>{hide(estimate(doc))}</small>}</span>;
}

export function ErrorMessage({ error, retry }: { error: string; retry: () => void }) {
  const { hide } = useRedaction();
  return <div role="alert" class="nothing"><p>{hide(error)}</p><button onClick={retry}>Try again</button></div>;
}
