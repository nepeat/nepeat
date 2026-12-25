import { useCallback, useEffect, useRef } from 'preact/hooks';
import type { Report } from './types.js';

const untilRendered = () => new Promise((resolve) => setTimeout(resolve));

/**
 * Hands codes to a page one at a time. The next code waits until the page has
 * dealt with the last one and has drawn the result, so fast scans are not lost
 * while the page is busy.
 */
export function useDelivery(onCode: (code: string) => unknown): Report {
  const latest = useRef(onCode);
  latest.current = onCode;
  const waiting = useRef<string[]>([]);
  const isBusy = useRef(false);

  useEffect(() => () => void (waiting.current = []), []);

  return useCallback(async (codes) => {
    waiting.current.push(...codes);
    if (isBusy.current) return;
    isBusy.current = true;
    for (let code = waiting.current.shift(); code !== undefined; code = waiting.current.shift()) {
      try {
        await latest.current(code);
      } catch (error) {
        console.error(error);
      }
      await untilRendered();
    }
    isBusy.current = false;
  }, []);
}
