let ticker: Worker | undefined;
let last = 0;
const waiting = new Map<number, () => void>();

function start(): Worker {
  const started = new Worker(new URL('./ticker.ts', import.meta.url), { type: 'module' });
  started.addEventListener('message', ({ data }: MessageEvent<number>) => waiting.get(data)?.());
  return started;
}

/**
 * Waits as long as asked in a hidden tab too. Chrome runs the timers of a hidden page only once a second, but not those
 * of its workers, and a short label can start and finish within a second. The page's own timer takes over when the
 * worker cannot be loaded because the connection is lost.
 */
export const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    const id = ++last;
    const finish = () => {
      waiting.delete(id);
      resolve();
    };
    waiting.set(id, finish);
    setTimeout(finish, milliseconds);
    (ticker ??= start()).postMessage({ id, milliseconds });
  });
