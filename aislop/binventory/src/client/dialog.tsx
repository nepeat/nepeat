import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef } from 'preact/hooks';

interface DialogProps {
  class?: string;
  title: string;
  /** Stands next to the title. */
  action?: ComponentChildren;
  /** Without it, the focus goes to the first thing that can take it. */
  focusNothing?: boolean;
  onClose: () => void;
  /** Closing it, and not only removing it, gives the focus back to the button that opened it. */
  children: (close: () => void) => ComponentChildren;
}

/** Stands over the page, which stays as it is. Render it outside of any form. */
export function Dialog({ class: look = '', title, action, focusNothing = false, onClose, children }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    dialog.current?.showModal();
    if (focusNothing) dialog.current?.focus();
  }, []);
  return (
    <dialog ref={dialog} class={`dialog ${look}`} aria-labelledby={id} tabIndex={-1} onClose={onClose}>
      <header class="section-head">
        <h2 id={id}>{title}</h2>
        {action}
      </header>
      {children(() => dialog.current?.close())}
    </dialog>
  );
}
