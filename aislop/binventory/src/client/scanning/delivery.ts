import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Report, Sighting } from './types.js';

const untilRendered = () => new Promise((resolve) => setTimeout(resolve));

export type WaitingScans = { code: string; frame?: Sighting[] | undefined }[];

export interface ScanFlow {
  waiting?: WaitingScans | undefined;
  busy?: boolean;
  stop?: unknown;
  onReading?: (reading: boolean) => void;
}

/**
 * Hands codes to a page one at a time. The next code waits until the page has
 * dealt with the last one and has drawn the result, so fast scans are not lost
 * while the page is busy. `forget` drops the codes that still wait.
 */
export function useDelivery(onCode: (code: string, frame?: Sighting[]) => unknown, flow?: ScanFlow) {
  const latest = useRef(onCode);
  latest.current = onCode;
  const waiting = useRef<WaitingScans>(flow?.waiting ?? []);
  const { busy, stop, onReading } = flow ?? {};
  const held = useRef(busy);
  held.current = busy;
  const isBusy = useRef(false);
  const [skipped, setSkipped] = useState(false);

  const forget = useCallback(() => waiting.current.splice(0).length, []);
  useLayoutEffect(() => () => { waiting.current = []; }, []);
  useLayoutEffect(() => {
    if (stop && forget()) setSkipped(true);
    if (!stop) setSkipped(false);
  }, [stop, forget]);

  const deliver = useCallback(async () => {
    if (held.current || isBusy.current || !waiting.current.length) return;
    isBusy.current = true;
    setSkipped(false);
    onReading?.(true);
    while (waiting.current.length && !held.current) {
      const next = waiting.current.shift()!;
      try {
        if (next.frame) await latest.current(next.code, next.frame);
        else await latest.current(next.code);
      } catch (error) {
        console.error(error);
      }
      await untilRendered();
    }
    isBusy.current = false;
    onReading?.(false);
  }, [onReading]);
  useLayoutEffect(() => {
    if (!busy) void deliver();
  }, [deliver, busy]);
  const report = useCallback<Report>((codes, frame) => {
    waiting.current.push(...codes.map((code) => ({ code, frame })));
    void deliver();
  }, [deliver]);
  return [report, forget, skipped] as const;
}
