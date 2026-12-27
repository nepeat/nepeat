import { useCallback, useEffect, useRef } from 'preact/hooks';
import type { Report } from './types.js';

const untilRendered = () => new Promise((resolve) => setTimeout(resolve));

/**
 * Hands codes to a page one at a time. The next code waits until the page has
 * dealt with the last one and has drawn the result, so fast scans are not lost
 * while the page is busy. `forget` drops the codes that still wait.
 */
export function useDelivery(onCode: (code: string) => unknown): readonly [report: Report, forget: () => void] {
  const latest = useRef(onCode);
  latest.current = onCode;
  const waiting = useRef<string[]>([]);
  const isBusy = useRef(false);

  const forget = useCallback(() => void (waiting.current = []), []);
  useEffect(() => forget, []);

  const report = useCallback<Report>(async (codes) => {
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
  return [report, forget];
}
