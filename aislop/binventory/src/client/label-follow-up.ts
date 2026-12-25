import type { ConfirmedLabel } from '../shared/label-values.js';

let last: { thing: string; label: ConfirmedLabel } | undefined;

/** Keeps what was confirmed about a label until the page of the saved thing opens. */
export function rememberLabel(thing: string, label: ConfirmedLabel): void {
  last = label.codes.length > 0 ? { thing, label } : undefined;
}

export const confirmedLabelOf = (thing: string): ConfirmedLabel | undefined =>
  last?.thing === thing ? last.label : undefined;
