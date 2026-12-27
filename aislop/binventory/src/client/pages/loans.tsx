import { isSame } from '../../shared/codes.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { formatDate } from '../format.js';
import { useLive } from '../hooks.js';
import { Icon, ThingIcon } from '../icons.js';
import { Name, Problem, useTitle } from '../ui.js';
import './loans.css';

export function LoansPage() {
  useTitle('Lent out');
  const { data, error } = useLive(api.loans, []);
  return (
    <main>
      <h1>Lent out</h1>
      <Problem text={error} />
      {data && <LoanList loans={data} opened={null} />}
    </main>
  );
}

export function LoanList({ loans, opened }: { loans: Thing[]; opened: string | null }) {
  if (!loans.length) return <p class="empty">Nothing is lent out.</p>;
  const groups = new Map<string, Thing[]>();
  for (const thing of loans) {
    const key = thing.loan!.borrower.toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(thing);
  }
  return (
    <div class="loan-list">
      {[...groups.keys()].sort((a, b) => a.localeCompare(b)).map((key) => {
        const items = groups.get(key)!;
        return (
          <section key={key}>
            <h2>{items[0]!.loan!.borrower}</h2>
            <ul class="lists">
              {items.sort((a, b) => (a.loan!.due ?? 'z').localeCompare(b.loan!.due ?? 'z')).map((thing) => {
                const { due, remaining, since } = thing.loan!;
                return (
                  <li key={thing.id}>
                    <a href={`/${thing.code}?list=loans`} aria-current={isSame(opened, thing.id) ? 'true' : undefined}>
                      <ThingIcon thing={thing} />
                      <span>
                        <b>{remaining && `${remaining} × `}<Name of={thing} /></b>
                        <small>Since {new Date(since).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</small>
                      </span>
                      <span>{due ? `Due ${formatDate(due)}` : 'No date set'}</span>
                      <Icon name="chevron" />
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
