import { useCallback, useEffect, useRef } from 'preact/hooks';
import type { Report, Sighting } from './types.js';

const untilRendered = () => new Promise((resolve) => setTimeout(resolve));

/**
 * Hands codes to a page one at a time. The next code waits until the page has
 * dealt with the last one and has drawn the result, so fast scans are not lost
 * while the page is busy. `forget` drops the codes that still wait.
 */
export function useDelivery(onCode: (code: string, frame?: Sighting[]) => unknown): readonly [report: Report, forget: () => void] {
  const latest = useRef(onCode);
  latest.current = onCode;
  const waiting = useRef<{ code: string; frame: Sighting[] | undefined }[]>([]);
  const isBusy = useRef(false);

  const forget = useCallback(() => void (waiting.current = []), []);
  useEffect(() => forget, []);

  const deliver = useCallback(async () => {
    isBusy.current = true;
    for (let next = waiting.current.shift(); next; next = waiting.current.shift()) {
      try {
        if (next.frame) await latest.current(next.code, next.frame);
        else await latest.current(next.code);
      } catch (error) {
        console.error(error);
      }
      await untilRendered();
    }
    isBusy.current = false;
  }, []);
  const report = useCallback<Report>((codes, frame) => {
    waiting.current.push(...codes.map((code) => ({ code, frame })));
    if (!isBusy.current) void deliver();
  }, [deliver]);
  return [report, forget];
}
