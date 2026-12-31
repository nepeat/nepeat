import type { ComponentChildren, RefObject } from 'preact';
import { useImperativeHandle, useLayoutEffect, useRef, useState } from 'preact/hooks';

interface Props {
  question?: string | undefined;
  children: ComponentChildren;
  class?: string;
  type?: 'button' | 'submit';
  value?: string;
  disabled?: boolean;
  leavingEvent?: string;
  'aria-label'?: string;
  'aria-description'?: string;
  'aria-disabled'?: 'true' | undefined;
  onClick?: () => void;
  onAbort?: (() => void) | undefined;
  afterCheck?: RefObject<(() => boolean) | null>;
}

export function ConfirmButton({ question, children, afterCheck, onClick, onAbort, leavingEvent, type = 'button', ...props }: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const cancelLeft = useRef(false);
  const [phase, setPhase] = useState<'idle' | 'waiting' | 'ready'>('idle');
  const armed = phase !== 'idle';
  const cancel = () => setPhase('idle');
  const abort = () => {
    cancel();
    button.current?.focus({ preventScroll: true });
    onAbort?.();
  };
  const check = () => {
    if (!armed) setPhase('waiting');
    if (phase !== 'ready') return false;
    cancel();
    return true;
  };
  useImperativeHandle(afterCheck, () => check, [phase]);
  useLayoutEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setPhase('ready'), 450);
    const outside = (event: Event) => {
      if (!button.current?.parentElement?.contains(event.target as Node)) cancel();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      abort();
    };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('click', outside, true);
    window.addEventListener('input', cancel, true);
    window.addEventListener('pagehide', cancel);
    window.addEventListener('popstate', cancel);
    if (leavingEvent) window.addEventListener(leavingEvent, cancel);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('click', outside, true);
      window.removeEventListener('input', cancel, true);
      window.removeEventListener('pagehide', cancel);
      window.removeEventListener('popstate', cancel);
      if (leavingEvent) window.removeEventListener(leavingEvent, cancel);
    };
  }, [armed, leavingEvent]);
  useLayoutEffect(cancel, [question]);
  useLayoutEffect(() => {
    if (armed && !props.disabled) button.current?.focus({ preventScroll: true });
  }, [armed, props.disabled]);

  if (!question) return <button type={type} {...props} onClick={onClick}>{children}</button>;
  const row = props.class?.split(' ').includes('row');
  const cell = 'col-start-1 row-start-1';
  const original = `${props.class ?? ''} ${cell}`;
  const pending = `${original} contain-inline-size w-auto! min-h-touch justify-center! px-0.5! py-0! text-center! text-base! leading-[1.1]! font-semibold! text-balance wrap-anywhere ${cancelLeft.current ? 'ml-12' : 'mr-12'}`;
  return (
    <span class={`inline-grid max-w-full min-w-24 ${row ? 'w-full' : ''}`}>
      <button
        {...props}
        ref={button}
        type={type}
        class={armed ? pending : original}
        aria-label={armed ? question : props['aria-label']}
        aria-disabled={phase === 'waiting' || undefined}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.repeat) event.preventDefault();
        }}
        onClick={(event) => {
          if (!armed) {
            const { left, width } = event.currentTarget.getBoundingClientRect();
            cancelLeft.current = event.detail > 0 && event.clientX > left + width / 2;
          }
          if (phase === 'waiting' || (!afterCheck && !check())) event.preventDefault();
          else onClick?.();
        }}
      >
        {armed ? question : children}
      </button>
      <span aria-hidden="true" class={`invisible ${row ? '' : 'button'} ${armed ? original : pending}`}>
        {armed ? children : question}
      </span>
      {armed && <button type="button" class={`${cell} size-touch min-h-touch self-center p-0 text-2xl ${cancelLeft.current ? 'justify-self-start' : 'justify-self-end'}`} aria-label="Cancel" onClick={abort}>×</button>}
    </span>
  );
}
