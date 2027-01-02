import { loanProblem, type Loan, type LoanTerms } from '../shared/loans.js';
import type { Thing } from '../shared/types.js';
import { fail } from './context.js';
import { readReference, referenceTo } from './history.js';

export interface LoanColumns {
  loan_event: number | null;
  loan_at: number;
  lender: number;
  loan_detail: string;
  remaining: number | null;
}

export const LOAN_COLUMNS = `li.loan_event, li.remaining, lending.at AS loan_at, lending.actor AS lender, lending.detail AS loan_detail,
  ${referenceTo('lent', 'lent')}, ${referenceTo('home', 'home')}`;

export const LOAN_JOINS = `
  LEFT JOIN loan_items li ON li.thing_id = t.id
  LEFT JOIN events lending ON lending.id = li.loan_event
  LEFT JOIN things lent ON lent.id = lending.thing_id
  LEFT JOIN things home ON home.id = lending.from_id AND home.removed_at IS NULL`;

export function readLoan(row: LoanColumns): Loan {
  const { loan } = JSON.parse(row.loan_detail) as { loan: LoanTerms };
  return {
    ...loan,
    id: row.loan_event!,
    since: row.loan_at,
    lender: row.lender,
    root: readReference(row, 'lent')!,
    home: readReference(row, 'home'),
    ...(row.remaining !== null && { remaining: row.remaining }),
  };
}

export function requireAvailable(thing: Thing) {
  const problem = loanProblem(thing);
  if (problem) throw fail(409, problem.text);
}
