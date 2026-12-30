import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { moveInMenu } from './menu.js';

/** The last button of a phone's bar, with a menu of what has no button there. */
export function MoreMenu({ icon, children }: { icon: ComponentChildren; children: ComponentChildren }) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const pages = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  function close() {
    setOpen(false);
    button.current?.focus();
  }
  useLayoutEffect(() => {
    if (!open) return;
    const back = () => setOpen(false);
    const press = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return moveInMenu(event, pages.current!);
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    const elsewhere = ({ target }: Event) => {
      if (!menu.current?.contains(target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', press);
    document.addEventListener('click', elsewhere);
    window.addEventListener('popstate', back);
    return () => {
      document.removeEventListener('keydown', press);
      document.removeEventListener('click', elsewhere);
      window.removeEventListener('popstate', back);
    };
  }, [open]);
  const chosen = ({ target }: Event) => target instanceof Element && !!target.closest('a, button');
  return <div class="more-menu" ref={menu} onFocusOut={({ relatedTarget }) => {
    if (relatedTarget && !menu.current?.contains(relatedTarget as Node)) setOpen(false);
  }}>
    <button type="button" ref={button} aria-expanded={open} aria-controls="more-pages"
      onClick={() => setOpen(!open)}>
      <span class="more-icon">{icon}</span>More
    </button>
    {open && <>
      <div class="more-outside" onClick={close} />
      <div id="more-pages" class="more-pages" ref={pages}
        onClickCapture={event => {
          // Before a dialog opens, which gives the focus back to where it was.
          if (chosen(event)) button.current?.focus();
        }}
        onClick={event => {
          if (chosen(event)) setOpen(false);
        }}>{children}</div>
    </>}
  </div>;
}
