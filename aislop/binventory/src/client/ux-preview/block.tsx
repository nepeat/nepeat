import { createPortal, type ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { InPage } from '../dialog.js';

interface BlockProps {
  name: string;
  /** Takes the whole width, for what does in the app too. */
  wide?: boolean;
  children: ComponentChildren;
}

export const Block = ({ name, wide = false, children }: BlockProps) => (
  <div class={wide ? 'ux-block ux-wide' : 'ux-block'}>
    <h3>{name}</h3>
    {children}
  </div>
);

/** Stands for the whole screen, for what the app fixes to an edge of it. */
export const Screen = ({ class: look = '', children }: { class?: string; children: ComponentChildren }) => <div class={`ux-screen ${look}`}>{children}</div>;

/** A dialog as a part of the page, only to look at. The button opens the same one over the page. */
export function DialogBlock({ name, children }: { name: string; children: (close: () => void) => ComponentChildren }) {
  const [open, setOpen] = useState(false);
  return (
    <div class="ux-block">
      <div class="section-head">
        <h3>{name}</h3>
        <button type="button" aria-label={`Open ${name}`} onClick={() => setOpen(true)}>Open</button>
      </div>
      <div class="ux-dialog" inert>
        <InPage.Provider value>{children(() => undefined)}</InPage.Provider>
      </div>
      {open && createPortal(children(() => setOpen(false)), document.body)}
    </div>
  );
}

/** Keeps what is chosen, for a component that leaves that to the page around it. */
export function Kept<T>({ initial, children }: { initial: T; children: (value: T, change: (next: T) => void) => ComponentChildren }) {
  const [value, setValue] = useState(initial);
  return <>{children(value, (next) => setValue(() => next))}</>;
}

export const nothing = () => undefined;
export const later = () => Promise.resolve();
