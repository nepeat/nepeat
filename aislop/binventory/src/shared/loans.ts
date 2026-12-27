import type { Lot } from './lots.js';
import { isBin, type Reference, type Thing } from './types.js';

export interface LoanTerms {
  borrower: string;
  due?: string | undefined;
  note?: string | undefined;
  quantity?: number | undefined;
  lot?: Lot | undefined;
}

export interface Loan extends LoanTerms {
  id: number;
  root: Reference;
  since: number;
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

export const loanLabel = (loan: Loan) => `Lent to ${loan.borrower} since ${day.format(loan.since)}`;

export const loanProblem = (thing: Thing) => thing.loan
  ? { text: `${loanLabel(thing.loan)}. Choose “It is back” first.`, open: thing.loan.root.code }
  : null;
