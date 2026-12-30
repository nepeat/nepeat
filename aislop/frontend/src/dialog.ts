import { useRef } from 'preact/hooks';
import type { TargetedKeyboardEvent, TargetedMouseEvent } from 'preact';

// A dialog gives the focus to its first button as it opens. iOS draws a ring around that, also after a touch.
if (typeof document !== 'undefined') {
  const root = document.documentElement;
  document.addEventListener('pointerdown', ({ pointerType }) => {
    root.toggleAttribute('data-touch', pointerType === 'touch');
  }, true);
  document.addEventListener('keydown', () => root.removeAttribute('data-touch'), true);
}

export const DOUBLE_TAP = 350;

function outside({ target, currentTarget, clientX: x, clientY: y }: TargetedMouseEvent<HTMLDialogElement>) {
  if (target !== currentTarget) return false;
  const { left, right, top, bottom } = currentTarget.getBoundingClientRect();
  return x < left || x > right || y < top || y > bottom;
}

export function useDismiss(close: () => void) {
  const shownAt = useRef(performance.now());
  const beganOutside = useRef(false);
  return {
    onCancel(event: Event) {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      close();
    },
    onKeyDown(event: TargetedKeyboardEvent<HTMLDialogElement>) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) close();
    },
    onPointerDown(event: TargetedMouseEvent<HTMLDialogElement>) {
      beganOutside.current = outside(event) && event.timeStamp - shownAt.current > DOUBLE_TAP;
    },
    onClick(event: TargetedMouseEvent<HTMLDialogElement>) {
      if (beganOutside.current && outside(event)) close();
    },
  };
}
