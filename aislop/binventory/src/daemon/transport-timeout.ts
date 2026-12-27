class PrinterTimeout extends Error {}

export async function within<T>(ms: number, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    const error = new PrinterTimeout('Printer operation timed out');
    timeout.reject(error);
    controller.abort(error);
  }, ms);
  try {
    return await Promise.race([task(controller.signal), timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}

export async function readWithin(ms: number, task: (signal: AbortSignal) => Promise<Uint8Array>): Promise<Uint8Array> {
  try {
    return await within(Math.min(ms, 30_000), task);
  } catch (error) {
    if (error instanceof PrinterTimeout) return new Uint8Array();
    throw error;
  }
}
