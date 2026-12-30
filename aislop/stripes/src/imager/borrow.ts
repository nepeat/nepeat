/** Settings changed until the scanner restarts, with the old values kept so they can be put back. */
import type { Attribute, Scanner } from '../protocol/types.js';

class Borrowed {
  private readonly old = new Map<number, Attribute>();

  constructor(private readonly scanner: Scanner) {}

  /** Returns the numbers that the scanner does not know. */
  async set(wanted: [number, number][]): Promise<number[]> {
    const current = await this.scanner.getAttributes(wanted.map(([id]) => id));
    const unknown: number[] = [];
    for (const [id, value] of wanted) {
      const attribute = current.get(id);
      if (!attribute) {
        unknown.push(id);
      } else if (attribute.value !== value) {
        if (!this.old.has(id)) this.old.set(id, attribute);
        await this.scanner.setAttribute({ ...attribute, value }, false);
      }
    }
    return unknown;
  }

  /** Puts back in reverse order, goes on after a failure and keeps what failed for another try. */
  async restore(ids: number[]): Promise<void> {
    let failure: unknown;
    for (const [id, attribute] of [...this.old].reverse()) {
      if (!ids.includes(id)) continue;
      try {
        await this.scanner.setAttribute(attribute, false);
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

const queues = new WeakMap<Scanner, Promise<unknown>>();

/** One after the other for each scanner, also across a page that was left and opened again. */
export function inTurn<T>(scanner: Scanner, run: () => Promise<T>): Promise<T> {
  const next = (queues.get(scanner) ?? Promise.resolve()).then(run);
  queues.set(scanner, next.catch(() => {}));
  return next;
}
