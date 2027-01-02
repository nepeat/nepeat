/** Settings changed until the scanner restarts, with the old values kept so they can be put back. */
import { Refused, Silent, type Attribute, type Scanner } from '../protocol/types.js';
import { write } from '../settings/settings.js';

/** Without storing, and only done when the scanner says the value back. */
async function put(scanner: Scanner, attribute: Attribute): Promise<void> {
  const { after, refusal } = await write(scanner, attribute, false);
  if (!after) throw refusal ?? new Error(`Setting ${attribute.id} did not take ${String(attribute.value)}`);
}

class Borrowed {
  private readonly old = new Map<number, Attribute>();

  constructor(private readonly scanner: Scanner) {}

  /** Returns the numbers that the scanner does not know or did not take. */
  async set(wanted: [number, number][]): Promise<number[]> {
    const current = await this.scanner.getAttributes(wanted.map(([id]) => id));
    const failed: number[] = [];
    for (const [id, value] of wanted) {
      const attribute = current.get(id);
      if (!attribute) {
        failed.push(id);
      } else if (attribute.value !== value) {
        if (!this.old.has(id)) this.old.set(id, attribute);
        try {
          await put(this.scanner, { ...attribute, value });
        } catch (error) {
          if (error instanceof Silent) throw error;
          failed.push(id);
        }
      }
    }
    return failed;
  }

  /** Puts back in reverse order, goes on after a failure and keeps what failed for another try. */
  async restore(ids: number[]): Promise<void> {
    let failure: unknown;
    for (const [id, attribute] of [...this.old].reverse()) {
      if (!ids.includes(id)) continue;
      try {
        await put(this.scanner, attribute);
        this.old.delete(id);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure) throw failure;
  }
}

const all = new WeakMap<Scanner, Borrowed>();

export function borrowed(scanner: Scanner): Borrowed {
  const one = all.get(scanner) ?? new Borrowed(scanner);
  all.set(scanner, one);
  return one;
}

/** Goes on after a failure and throws the first one at the end. A refusal is an answer and counts for less than silence. */
export async function every(steps: (() => Promise<unknown>)[]): Promise<void> {
  let failure: unknown;
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      if (!failure || failure instanceof Refused) failure = error;
    }
  }
  if (failure) throw failure;
}

/** Barcodes first, as a page that is closed gets no further than the first command; trigger and aim off, and these borrowed settings as they were. */
export const backToBarcodes = (scanner: Scanner, settings: number[]) => every([
  () => scanner.mode('barcode'),
  () => scanner.trigger(false),
  () => scanner.aim(false),
  () => borrowed(scanner).restore(settings),
]);

const queues = new WeakMap<Scanner, Promise<unknown>>();

/** One after the other for each scanner, also across a page that was left and opened again. */
export function inTurn<T>(scanner: Scanner, run: () => Promise<T>): Promise<T> {
  const next = (queues.get(scanner) ?? Promise.resolve()).then(run);
  queues.set(scanner, next.catch(() => {}));
  return next;
}
