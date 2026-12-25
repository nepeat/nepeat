import type { ConfirmedLabel } from '../shared/label-values.js';
import type { ScriptProposal } from '../shared/scripts.js';

let last: { thing: string; label: ConfirmedLabel; proposal?: ScriptProposal } | undefined;

/** Keeps what was confirmed about a label until the page of the saved thing opens. */
export function rememberLabel(thing: string, label: ConfirmedLabel): void {
  last = label.codes.length > 0 ? { thing, label } : undefined;
}

/** Called when nothing more is to be learned from the label. */
export function forgetLabel(): void {
  last = undefined;
}

/** Keeps the script that Claude wrote for the label until the script page opens. */
export function rememberProposal(thing: string, proposal: ScriptProposal): void {
  if (last?.thing === thing) last.proposal = proposal;
}

export const proposalFor = (thing: string | null): ScriptProposal | undefined =>
  last && last.thing === thing ? last.proposal : undefined;

export const confirmedLabelOf = (thing: string): ConfirmedLabel | undefined =>
  last?.thing === thing ? last.label : undefined;
