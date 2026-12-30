import type { ComponentChildren } from 'preact';
import { dateLabel, dateStatus, lotStatus, printedDate, today, type Lot } from '../shared/lots.js';
import type { PathNode, Standing, Thing } from '../shared/types.js';
import { Icon } from './icons.js';

const past = { best_by: 'Past best-by:', use_by: 'Past use-by:', expires: 'Expired' };

export function lotWarning(lot: Lot) {
  const status = lotStatus(lot);
  if (!status) return;
  const text = status === 'past' ? `${past[lot.kind]} ${printedDate(lot.date)}` : `${dateLabel(lot)} (soon)`;
  return { status, text };
}

export function dateWarning({ type, firstDate }: PathNode) {
  return type === 'consumable' && firstDate ? lotWarning(firstDate) : undefined;
}

const round = 'inline-grid flex-none place-content-center rounded-full border border-surface font-condensed text-sm leading-[1] font-bold ' +
  '[&_.icon]:size-[1.2em] [&_.icon]:stroke-[2.5]';
const onDrawing = `date-mark pointer-events-auto size-[1.6em] bg-surface text-quiet shadow-[0_0_0_1px_var(--quiet)] ${round}`;

export function DateBadge({ thing, mark = false, named = true }: { thing: PathNode; mark?: boolean; named?: boolean }) {
  const warning = dateWarning(thing);
  if (!warning) return null;
  const tone = warning.status === 'past' ? 'badge-bad' : 'badge-warn';
  return mark ? (
    <span class={`date-mark size-[1.25em] text-surface ${warning.status === 'past' ? 'bg-bad' : 'bg-warn'} ${round} ${tone}`} title={warning.text} role="img" aria-label={named ? warning.text : `${thing.name}, ${warning.text}`}>
      {warning.status === 'past' ? '!' : <Icon name="soon" />}
    </span>
  ) : (
    <span class={`date-badge max-w-full font-condensed text-sm leading-tight font-semibold text-balance whitespace-normal ${tone}`}>{warning.text}</span>
  );
}

export type DatesInside = NonNullable<Thing['directDates']>;

export function dateHint(place: Standing, below?: DatesInside) {
  const dates = below ?? place.directDates;
  if (!dates?.length) return;
  const day = today();
  let past = 0;
  let soon = 0;
  const items = new Set<string>();
  for (const lot of dates) {
    const status = dateStatus(lot, day);
    if (!status) continue;
    if (status === 'past') past++;
    else soon++;
    items.add(lot.code);
  }
  if (!items.size) return;
  const text = [past && `${past} past ${past === 1 ? 'date' : 'dates'}`, soon && `${soon} soon`].filter(Boolean).join(' · ');
  const short = [past && `${past} past`, soon && `${soon} soon`].filter(Boolean).join(' · ');
  const href = items.size === 1 ? `/${items.values().next().value}` : `/list/dates?${below ? 'under' : 'in'}=${place.code}`;
  return { text, short, href, label: `${text} in ${place.name}`, past };
}

export function DateHint({ place, below, compact = false }: { place: Standing; below?: DatesInside | undefined; compact?: boolean }) {
  const hint = dateHint(place, below);
  return hint && <a class="date-hint" href={hint.href} aria-label={hint.label}>{compact ? hint.short : hint.text}</a>;
}

export function DrawingHint({ place, children, opening = 'link' }: { place: Standing; children: ComponentChildren; opening?: 'link' | 'tap' | 'nothing' }) {
  const hint = dateHint(place);
  if (!hint) return <>{children}</>;
  const icon = <Icon name={hint.past ? 'dates' : 'soon'} />;
  return (
    <span class="dated-box relative min-w-0">
      {children}
      {opening === 'nothing'
        ? <span class={onDrawing} role="img" aria-label={hint.label} title={hint.label}>{icon}</span>
        : <a class={onDrawing} href={hint.href} tabIndex={opening === 'tap' ? -1 : undefined} aria-label={hint.label} title={hint.label}>{icon}</a>}
    </span>
  );
}
