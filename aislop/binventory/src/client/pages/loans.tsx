import { isSame } from '../../shared/codes.js';
import type { Thing } from '../../shared/types.js';
import { accountId } from '../account-storage.js';
import { formatDate } from '../format.js';
import { queries, useServer } from '../server.js';
import { Icon, ThingIcon } from '../icons.js';
import { Name, Problem, useTitle } from '../ui.js';
import './loans.css';

export function LoansPage() {
  useTitle('Lent out');
  const { data, error } = useServer(queries.loans);
  return (
    <main>
      <h1>Lent out</h1>
      <Problem text={error} />
      {data && <LoanList loans={data} opened={null} />}
    </main>
  );
}

const row = 'grid min-h-touch grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2 p-2 no-underline aria-[current=true]:bg-fill ' +
  'aria-[current=true]:shadow-[inset_3px_0_var(--label)] [&>.icon:last-child]:w-4 [&>.icon:last-child]:text-quiet ' +
  '@max-[310px]:grid-cols-[1fr_auto] @max-[310px]:gap-0 @max-[310px]:[&>.icon:first-child]:hidden';

export function LoanList({ loans, opened }: { loans: Thing[]; opened: string | null }) {
  if (!loans.length) return <p class="empty">Nothing is lent out.</p>;
  const groups = new Map<string, Thing[]>();
  for (const thing of loans) {
    const { borrower, member } = thing.loan!;
    const key = member === undefined ? borrower.toLowerCase() : `member:${member}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(thing);
  }
  const isMine = ([thing]: Thing[]) => thing!.loan!.member !== undefined && String(thing!.loan!.member) === accountId;
  return (
    <div class="loan-list @container wrap-anywhere in-[.pane]:px-4">
      {[...groups].sort(([, a], [, b]) => Number(isMine(b)) - Number(isMine(a)) || a[0]!.loan!.borrower.localeCompare(b[0]!.loan!.borrower)).map(([key, items]) => {
        const { borrower, member } = items[0]!.loan!;
        return (
          <section key={key}>
            <h2 class="mt-4 mb-2 [&>.icon]:mr-1 [&>.icon]:inline [&>.icon]:size-5 [&>.icon]:align-[-0.2em]">{member !== undefined && <Icon name="account" />}{borrower}{isMine(items) && ' (you)'}</h2>
            <ul class="mt-3 divide-y divide-line overflow-hidden rounded-md bg-surface">
              {items.sort((a, b) => (a.loan!.due ?? 'z').localeCompare(b.loan!.due ?? 'z')).map((thing) => {
                const { due, remaining, since } = thing.loan!;
                return (
                  <li key={thing.id}>
                    <a class={row} href={`/${thing.code}?list=loans`} aria-current={isSame(opened, thing.id) ? 'true' : undefined}>
                      <ThingIcon thing={thing} />
                      <span class="min-w-0 items-baseline gap-3 @min-[560px]:flex">
                        <b class="font-condensed text-[1.05rem]">{remaining && `${remaining} × `}<Name of={thing} /></b>
                        <small class="block whitespace-nowrap">Since {new Date(since).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</small>
                      </span>
                      <span class="text-end font-condensed text-[0.95rem] @max-[310px]:row-start-2 @max-[310px]:text-start">{due ? `Due ${formatDate(due)}` : 'No date set'}</span>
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
