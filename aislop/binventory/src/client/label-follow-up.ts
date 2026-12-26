import type { ConfirmedLabel } from '../shared/label-values.js';
import type { ScriptProposal } from '../shared/scripts.js';

interface FollowUp {
  thing: string;
  label: ConfirmedLabel;
  proposal?: ScriptProposal;
}

/** Kept for this tab, so that a reload does not lose it. After an update, the next version reads what this one saved. */
const KEY = 'label-follow-up';

function read(thing: string | null): FollowUp | undefined {
  try {
    const last = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as FollowUp | null;
    return last && last.thing === thing ? last : undefined;
  } catch {
    return undefined;
  }
}
const save = (last: FollowUp) => sessionStorage.setItem(KEY, JSON.stringify(last));

/** Called when nothing more is to be learned from the label. */
export const forgetLabel = () => sessionStorage.removeItem(KEY);

/** Keeps what was confirmed about a label until the page of the saved thing opens. */
export function rememberLabel(thing: string, label: ConfirmedLabel): void {
  if (label.codes.length > 0) save({ thing, label });
  else forgetLabel();
}

/** Keeps the script that Claude wrote for the label until the script page opens. */
export function rememberProposal(thing: string, proposal: ScriptProposal): void {
  const last = read(thing);
  if (last) save({ ...last, proposal });
}

export const proposalFor = (thing: string | null): ScriptProposal | undefined => read(thing)?.proposal;

export const confirmedLabelOf = (thing: string): ConfirmedLabel | undefined => read(thing)?.label;
