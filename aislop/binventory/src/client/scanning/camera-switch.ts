import { useLayoutEffect, useRef, useState } from 'preact/hooks';

const NEXT_STEP_WITHIN = 5000;

/** Pages that belong to one flow share the first part of their address, such as /stow and /stow/bin-k7f3qx. */
const currentFlow = () => location.pathname === '/scan/hints' ? 'hints' : location.pathname.split('/')[1]!;

let carriedOver: { flow: string; until: number } | undefined;

export function requestHintCamera() {
  carriedOver = { flow: 'hints', until: Date.now() + NEXT_STEP_WITHIN };
}

/**
 * Keeps the camera off until it is asked for. It goes off again when the page
 * is hidden or left, but stays on into the next step of the same flow. While it
 * is paused it does not run, so hiding the page does not switch it off either.
 */
export function useCameraSwitch(paused = false, carry = true) {
  const flow = useRef(currentFlow());
  const [isOn, setOn] = useState(false);
  const latest = useRef(isOn);
  latest.current = isOn;
  const isPaused = useRef(paused);
  isPaused.current = paused;

  useLayoutEffect(() => {
    if (carry && carriedOver?.flow === flow.current && Date.now() < carriedOver.until) setOn(true);
    carriedOver = undefined;
    const turnOffWhenHidden = () => {
      if (document.visibilityState === 'hidden' && !isPaused.current) setOn(false);
    };
    document.addEventListener('visibilitychange', turnOffWhenHidden);
    return () => {
      document.removeEventListener('visibilitychange', turnOffWhenHidden);
      if (carry && latest.current && currentFlow() === flow.current) {
        carriedOver = { flow: flow.current, until: Date.now() + NEXT_STEP_WITHIN };
      }
    };
  }, []);

  return [isOn, setOn] as const;
}
