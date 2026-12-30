import type { Scanner } from '../protocol/types.js';

/** Beeper and light patterns of attribute 6000. */
export const Signal = { lowOne: 5, lowTwo: 6, lowThree: 7, fanfare: 24, greenOff: 42, greenOn: 43 } as const;

export async function signal(scanner: Scanner | undefined, fault: (error: unknown) => void, ...values: number[]): Promise<void> {
  if (!scanner?.can.manage) return;
  try {
    for (const value of values) await scanner.action(6000, value);
  } catch (error) {
    fault(error);
  }
}

export function flash(scanner: Scanner | undefined, fault: (error: unknown) => void, ...before: number[]): void {
  void signal(scanner, fault, ...before, Signal.greenOn);
  setTimeout(() => void signal(scanner, fault, Signal.greenOff), 700);
}
