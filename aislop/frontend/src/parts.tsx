/** What pages are put together from, for the apps that use Tailwind's classes with theme.css. */
import type { ComponentChildren, HTMLAttributes, InputHTMLAttributes } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { useDismiss } from './dialog.js';

const join = (...classes: (string | undefined)[]) => classes.filter(Boolean).join(' ');

export function Panel({ class: more, ...rest }: HTMLAttributes<HTMLElement> & { class?: string }) {
  return <section class={join(panel, more)} {...rest} />;
}

export const panel = 'grid min-w-0 grid-cols-1 content-start gap-3 rounded-md bg-surface p-4';

/** Buttons and what belongs to them, in lines. */
export function Actions({ class: more, ...rest }: HTMLAttributes<HTMLDivElement> & { class?: string }) {
  return <div class={join('flex flex-wrap items-center gap-2', more)} {...rest} />;
}

export function Notice({ tone, class: more, ...rest }: HTMLAttributes<HTMLDivElement> & { tone: 'warn' | 'bad'; class?: string }) {
  return <div class={join('rounded-md border-2 bg-surface px-4 py-3', tone === 'bad' ? 'border-bad' : 'border-warn', more)} {...rest} />;
}

export function Badge({ class: more, ...rest }: HTMLAttributes<HTMLSpanElement> & { class?: string }) {
  return <span class={join('rounded-full bg-label px-2 text-xs font-semibold whitespace-nowrap text-on-label', more)} {...rest} />;
}

/** A label above its field, which takes the whole width. */
export function Field({ label, children }: { label: ComponentChildren; children: ComponentChildren }) {
  return <label class="grid min-w-0 gap-1 *:w-full">{label}{children}</label>;
}

export function Check({ checked, disabled, onChange, children }: {
  checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void; children: ComponentChildren;
}) {
  return <label class="flex min-h-touch items-center gap-2">
    <input type="checkbox" class="m-0 size-5 shrink-0" checked={checked} disabled={disabled} onChange={event => onChange(event.currentTarget.checked)} />
    {children}
  </label>;
}

export function Switch(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'role' | 'class'>) {
  return <input type="checkbox" role="switch" class="relative m-0 h-[1.75rem] w-12 shrink-0 cursor-pointer appearance-none rounded-full border-0 bg-line p-0 before:absolute before:inset-x-0 before:-inset-y-2 before:content-[''] after:absolute after:top-1 after:left-1 after:size-5 after:rounded-full after:bg-surface after:transition-[translate] after:content-[''] checked:bg-good checked:after:translate-x-5 disabled:cursor-default disabled:opacity-45" {...props} />;
}

/** Names and values, one pair to a line. */
export function Facts({ facts, class: more }: { facts: [name: string, value: ComponentChildren][]; class?: string }) {
  return <dl class={join('divide-y divide-line', more)}>
    {facts.map(([name, value], index) => <div key={index} class="grid grid-cols-[minmax(7rem,1fr)_2fr] gap-3 py-2 last:pb-0">
      <dt class="text-quiet">{name}</dt><dd class="m-0 min-w-0 wrap-anywhere">{value}</dd>
    </div>)}
  </dl>;
}

/** The browser's own dialog: it keeps the focus inside, gives it back, and lies above everything. */
export function Dialog({ label, width = 'w-[min(34rem,100vw-2rem)]', class: more, close, onKeyDown, children }: {
  label: string;
  width?: string;
  class?: string;
  close: () => void;
  /** Called for the keys that do not close it. */
  onKeyDown?: (event: KeyboardEvent) => void;
  children: ComponentChildren;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useDismiss(close);
  useLayoutEffect(() => {
    const shown = dialog.current!;
    shown.showModal();
    return () => shown.close();
  }, []);
  return <dialog ref={dialog} aria-label={label} {...dismiss}
    class={join('m-auto max-h-[calc(100dvh-2rem)] max-w-none grid-cols-1 gap-4 overflow-auto rounded-md border-0 bg-surface p-5 text-ink open:grid backdrop:bg-black/50', width, more)}
    onKeyDown={event => {
      dismiss.onKeyDown(event);
      if (!event.defaultPrevented) onKeyDown?.(event);
    }}>{children}</dialog>;
}
