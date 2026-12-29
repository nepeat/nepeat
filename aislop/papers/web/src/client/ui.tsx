import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Icon } from './icons.js';
import { money } from './rules.js';
import type { Card, Hit, Link } from '../shared/types.js';

export type Open = (doc: Card, passage?: Hit['passages'][number]) => void;
export type ShowLink = (link: Link) => void;

export function Dialog({ title, close, children, look = '' }: {
  title: string; close: () => void; children: ComponentChildren; look?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog class={`dialog ${look}`} ref={ref} aria-label={title} onCancel={close}
    onClick={e => { if (e.target === e.currentTarget && !e.currentTarget.matches(':hover')) close(); }}>
    <header class="dialog-head"><h2>{title}</h2><button aria-label="Close" onClick={close}><Icon name="close" /></button></header>
    {children}
  </dialog>;
}

/** The Enter that ends a Japanese or Chinese conversion is not one. Safari only says so with the old key code. */
export const isEnter = (e: KeyboardEvent) => e.key === 'Enter' && !e.isComposing && e.keyCode !== 229;

export const estimate = ({ estimate }: Card) => estimate && `about $${Math.round(estimate.usd).toLocaleString('en-US')}`;

export function Amount({ doc }: { doc: Card }) {
  if (!doc.amount) return null;
  return <span class="amount"><b>{money(doc.amount)}</b>{doc.estimate && <small>{estimate(doc)}</small>}</span>;
}

export function ErrorMessage({ error, retry }: { error: string; retry: () => void }) {
  return <div role="alert" class="nothing"><p>{error}</p><button onClick={retry}>Try again</button></div>;
}
