import { createContext, render, type ComponentChildren } from 'preact';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { plainText } from '../shared/names.js';
import { holdBack } from './router.js';
import { Names } from './ui.js';

/** The second tap of a double tap comes within this time. */
export const DOUBLE_TAP = 350;

interface Content {
  /** Closing the dialog would throw away something that was typed, chosen or photographed. */
  isUnsaved: boolean;
  /** Closing the dialog would hide whether it worked. */
  isSending: boolean;
}

const Around = createContext<((content: Content | undefined) => void) | undefined>(undefined);

/** True where dialogs are part of the page, as on the one that shows all of them. */
export const InPage = createContext(false);

/** For everything in a dialog that is filled in or sends something. On a page it does nothing. */
export function useContent({ isUnsaved, isSending }: Content) {
  const tell = useContext(Around);
  useLayoutEffect(() => tell?.({ isUnsaved, isSending }), [tell, isUnsaved, isSending]);
  useLayoutEffect(() => () => tell?.(undefined), [tell]);
}

interface DialogProps {
  class?: string;
  title: string;
  /** Stands next to the title. */
  action?: ComponentChildren;
  /** Without it, the focus goes to the first thing that can take it. */
  focusNothing?: boolean;
  onClose: () => void;
  /**
   * `close` is for the button that closes it, and the same as Escape or a tap outside. It asks before something is
   * lost. `finish` is for when the work is done. Both give the focus back to the button that opened it.
   */
  children: (close: () => void, finish: () => void, isSending: boolean) => ComponentChildren;
}

/** Stands over the page, which stays as it is. Render it outside of any form. */
export function Dialog({ class: look = '', title, action, focusNothing = false, onClose, children }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [content, setContent] = useState<Content>();
  const { isUnsaved = false, isSending = false } = content ?? {};
  const isAsking = useRef(false);
  const shownAt = useRef(0);
  const beganOutside = useRef(false);
  const isClosed = useRef(false);
  const inPage = useContext(InPage);

  useEffect(() => {
    if (inPage) return;
    dialog.current?.showModal();
    shownAt.current = performance.now();
    if (focusNothing) dialog.current?.focus();
  }, []);

  // The browser tells this one frame later, which is too late for a scan or a key that follows at once.
  const tellClosed = () => {
    if (isClosed.current) return;
    isClosed.current = true;
    onClose();
  };
  const finish = () => {
    dialog.current?.close();
    tellClosed();
  };
  const close = async () => {
    if (isSending || isAsking.current) return;
    if (isUnsaved) {
      isAsking.current = true;
      const isYes = await ask({ question: 'Discard what you filled in?', note: 'It is not saved yet.', yes: 'Discard', no: 'Keep it' });
      isAsking.current = false;
      if (!isYes) return;
    }
    finish();
  };

  const onBack = useRef<() => boolean>(() => false);
  onBack.current = () => {
    void close();
    return isUnsaved || isSending;
  };
  const isHoldingBack = content !== undefined && !inPage;
  useEffect(() => (isHoldingBack ? holdBack(() => onBack.current()) : undefined), [isHoldingBack]);

  const isOutside = ({ target, clientX: x, clientY: y }: MouseEvent) => {
    if (target !== dialog.current) return false;
    const { left, right, top, bottom } = dialog.current!.getBoundingClientRect();
    return x < left || x > right || y < top || y > bottom;
  };
  return (
    <dialog
      ref={dialog}
      class={`dialog ${look}`}
      open={inPage || undefined}
      aria-label={plainText(title)}
      tabIndex={-1}
      onClose={tellClosed}
      onCancel={(event) => {
        // A file field tells this too, when no file was chosen.
        if (event.target !== dialog.current) return;
        event.preventDefault();
        void close();
      }}
      onKeyDown={(event) => {
        // Without this, Chrome closes it after a few in a row, whatever `onCancel` says.
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        if (!event.repeat) void close();
      }}
      onPointerDown={(event) => {
        // The second tap of a double tap on the button that opened it is not meant for the dialog.
        beganOutside.current = isOutside(event) && event.timeStamp - shownAt.current > DOUBLE_TAP;
      }}
      onClick={(event) => {
        if (beganOutside.current && isOutside(event)) void close();
      }}
    >
      <header class="section-head">
        <h2>
          <Names text={title} />
        </h2>
        {action}
      </header>
      <Around.Provider value={setContent}>{children(() => void close(), finish, isSending)}</Around.Provider>
    </dialog>
  );
}

interface Asked {
  question: string;
  note?: string | undefined;
  /** What the button for it says. */
  yes: string;
  no?: string;
  isHarmless?: boolean;
}

/** Everything but the button for yes means no. Nothing has the focus, so the Enter at the end of a scan does not answer it. */
export function Question({ question, note, yes, no = 'Cancel', isHarmless = false, onAnswer }: Asked & { onAnswer: (isYes: boolean) => void }) {
  const isYes = useRef(false);
  return (
    <Dialog title={question} focusNothing onClose={() => onAnswer(isYes.current)}>
      {(close) => (
        <>
          {note && (
            <p>
              <Names text={note} />
            </p>
          )}
          <div class="buttons sticky">
            <button type="button" onClick={close}>
              {no}
            </button>
            <button
              type="button"
              class={isHarmless ? 'primary' : 'danger'}
              onClick={() => {
                isYes.current = true;
                close();
              }}
            >
              {yes}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}

/** Asks on top of whatever is open. Going back to another page means no. */
export function ask(asked: Asked): Promise<boolean> {
  const holder = document.createElement('div');
  document.body.append(holder);
  return new Promise((resolve) => {
    const answer = (isYes: boolean) => {
      removeEventListener('popstate', refuse);
      render(null, holder);
      holder.remove();
      resolve(isYes);
    };
    const refuse = () => {
      holder.querySelector('dialog')?.close();
      answer(false);
    };
    addEventListener('popstate', refuse);
    render(<Question {...asked} onAnswer={answer} />, holder);
  });
}
