export const amountError = 'Enter a whole number, >100 or a range like 50-100.';

const valid = (n: number) => Number.isSafeInteger(n) && n >= 0;
const bounds = (estimate: string) => {
  const match = /^(?:>\s*(\d+)|(\d+)\s*[-–]\s*(\d+))$/.exec(estimate.trim());
  if (!match) return;
  const lower = Number(match[1] ?? match[2]);
  const upper = match[3] === undefined ? null : Number(match[3]);
  if (valid(lower) && (upper === null || (valid(upper) && upper > lower))) return { lower, upper };
};

export function shiftEstimate(estimate: string, by: number): string | undefined {
  const range = bounds(estimate);
  if (!range || !valid(range.lower + by)) return;
  if (range.upper === null) return `>${range.lower + by}`;
  if (valid(range.upper + by)) return `${range.lower + by}-${range.upper + by}`;
}

export function parseAmount(text: string) {
  const value = text.trim();
  if (!value) return { quantity: null, estimate: null };
  if (/^\d+$/.test(value) && valid(Number(value))) return { quantity: Number(value), estimate: null };
  const estimate = shiftEstimate(value, 0);
  if (estimate) return { quantity: null, estimate };
}

export const printAmount = ({ quantity, estimate }: { quantity: number | null; estimate?: string | null | undefined }) =>
  estimate ?? String(quantity ?? '');

export const lowerBound = (estimate: string) => bounds(estimate)?.lower;
