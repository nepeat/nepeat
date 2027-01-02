import type { Lot } from './lots.js';
import { tagged } from './names.js';
import { isBin, type Reference, type Thing } from './types.js';

/** Who has it: a name, or somebody of the space, whose name then stays as it was. */
export interface Borrower {
  borrower: string;
  member?: number | undefined;
}

export interface LoanTerms extends Borrower {
  due?: string | undefined;
  note?: string | undefined;
  quantity?: number | undefined;
  lot?: Lot | undefined;
}

export interface Loan extends LoanTerms {
  id: number;
  root: Reference;
  since: number;
  lender: number;
  remaining?: number;
  home: Reference | null;
}

export interface LoanReturn {
  loan: number;
  to: string | null;
  quantity?: number | undefined;
  remaining?: number | undefined;
  keepRest?: boolean | undefined;
}

export function canLend(thing: Thing) {
  if (thing.loan || (thing.state !== 'stored' && thing.state !== 'in_use')) return false;
  return thing.type === 'asset' || (isBin(thing) && thing.portable) ||
    (thing.type === 'consumable' && thing.quantity !== null && thing.quantity > 0);
}

const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

const toWhom = ({ borrower, since }: Loan) => `to ${borrower} since ${day.format(since)}`;
export const loanLabel = (loan: Loan) => `Lent ${toWhom(loan)}`;

export const loanProblem = (thing: Thing) => thing.loan
  ? { text: `${tagged(thing)} has been lent ${toWhom(thing.loan)}. Choose “It is back” first.`, open: thing.loan.root.code }
  : null;
