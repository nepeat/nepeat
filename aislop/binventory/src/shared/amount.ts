export const amountError = 'Enter a whole number, >100 or a range like 50-100.';

const valid = (n: number) => Number.isSafeInteger(n) && n >= 0;
export const rangeFields = (value: string) => /^(\d*)\s*[-–]\s*(\d*)$/.exec(value.trim());

const bounds = (estimate: string) => {
  const more = /^>\s*(\d+)$/.exec(estimate.trim());
  const range = rangeFields(estimate);
  if (!more && !(range?.[1] && range[2])) return;
  const lower = Number(more?.[1] ?? range?.[1]);
  const upper = range ? Number(range[2]) : null;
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
