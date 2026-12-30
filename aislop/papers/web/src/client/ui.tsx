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

/** `short` stands for the title where there is little room. */
export function Dialog({ title, short, close, children, look = '', tools }: {
  title: string; short?: string; close: () => void; children: ComponentChildren; look?: string; tools?: ComponentChildren;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog class={`dialog ${look}`} ref={ref} aria-label={title} {...useDismiss(close)}>
    <header class="dialog-head"><h2>{short ? <><span class="long">{title}</span><span class="short" aria-hidden="true">{short}</span></> : title}</h2>{tools}<button aria-label="Close" onClick={close}><Icon name="close" /></button></header>
    {children}
  </dialog>;
}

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
