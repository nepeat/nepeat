import type { ComponentChildren, RefObject } from 'preact';
import { useImperativeHandle, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { LEAVING } from './router.js';

interface Props {
  action?: string | undefined;
  children: ComponentChildren;
  class?: string;
  type?: 'button' | 'submit';
  value?: string;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-disabled'?: 'true' | undefined;
  onClick?: () => void;
  onAbort?: (() => void) | undefined;
  afterCheck?: RefObject<(() => boolean) | null>;
}

export function ConfirmButton({ action, children, afterCheck, onClick, onAbort, type = 'button', ...props }: Props) {
  const button = useRef<HTMLButtonElement>(null);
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
    window.addEventListener(LEAVING, cancel);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('click', outside, true);
      window.removeEventListener('input', cancel, true);
      window.removeEventListener('pagehide', cancel);
      window.removeEventListener('popstate', cancel);
      window.removeEventListener(LEAVING, cancel);
    };
  }, [armed]);
  useLayoutEffect(cancel, [action]);
  useLayoutEffect(() => {
    if (armed && !props.disabled) button.current?.focus({ preventScroll: true });
  }, [armed, props.disabled]);

  if (!action) return <button type={type} {...props} onClick={onClick}>{children}</button>;
  const question = `Confirm ${action}?`;
  return (
    <span class={`inline-grid max-w-full grid-cols-[minmax(0,1fr)_2.75rem] items-center gap-1 ${props.class === 'row' ? 'w-full pr-2' : ''}`}>
      <button
        {...props}
        ref={button}
        type={type}
        class={`${props.class ?? ''} grid! min-h-touch min-w-0 gap-0! px-2 wrap-anywhere`}
        aria-label={armed ? question : props['aria-label']}
        aria-disabled={phase === 'waiting' || undefined}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.repeat) event.preventDefault();
        }}
        onClick={(event) => {
          if (phase === 'waiting' || (!afterCheck && !check())) event.preventDefault();
          else onClick?.();
        }}
      >
        <span class={`col-start-1 row-start-1 flex min-w-0 items-center justify-center gap-2 ${armed ? 'invisible' : ''}`}>{children}</span>
        <span class={`col-start-1 row-start-1 text-center font-semibold ${armed ? '' : 'invisible'}`}>{question}</span>
      </button>
      {armed && <button type="button" class="size-touch min-h-touch p-0 text-2xl" aria-label={`Cancel ${action}`} onClick={abort}>×</button>}
    </span>
  );
}
