import { z } from 'zod';
import { printedDate } from '../shared/lots.js';
import type { OrderDraft } from '../shared/orders.js';
import { listOf, pastDate, record, text } from './claude.js';

const EVENTS = ['purchase', 'order', 'payment', 'shipment', 'delivery', 'pickup', 'invoice'] as const;

export const returnFields = {
  returnBy: text('The printed return deadline as YYYY-MM-DD, or an empty string.'),
  returnWindow: listOf(
    record({
      period: text('The duration exactly as printed, with the unit and any modifiers, e.g. "30 calendar days" or "2 weeks". Never convert units.'),
      after: { type: 'string', enum: EVENTS, description: 'Which event the return terms explicitly count from.' },
      date: text('The printed date of that event as YYYY-MM-DD, even when also given in purchaseDate or paymentDate. Not an expected date.'),
    }),
    'One period of whole days or weeks, or an empty list when returnBy is given or anything is unclear.',
  ),
};

const returnTerms = z.object({
  returnBy: z.union([z.literal(''), z.iso.date()]).nullish(),
  returnWindow: z.array(z.object({ period: z.string().trim().max(40), after: z.enum(EVENTS), date: pastDate })).max(1).nullish(),
});

export function returnDeadline(json: unknown, { purchaseDate, paymentDate }: Pick<OrderDraft, 'purchaseDate' | 'paymentDate'>) {
  const terms = returnTerms.safeParse(json);
  if (!terms.success) return {};
  const { returnBy, returnWindow } = terms.data;
  const window = returnWindow?.[0];
  if (returnBy) return !window && returnBy >= (purchaseDate ?? '1970-01-01') ? { returnBy } : {};
  if (!window?.date) return {};

  const { period, after, date } = window;
  if ((after === 'purchase' || after === 'order') && date !== purchaseDate) return {};
  if (after === 'payment' && date !== paymentDate) return {};
  if (purchaseDate && date < purchaseDate) return {};
  const duration = /^([1-9]\d{0,3})[ -]((?:calendar )?day|week)s?$/.exec(period.toLowerCase().replace(/\s+/g, ' '));
  if (!duration) return {};
  const count = Number(duration[1]);
  const unit = duration[2];
  const days = unit === 'week' ? count * 7 : count;
  const deadline = new Date(date);
  deadline.setUTCDate(deadline.getUTCDate() + days);
  return {
    returnBy: deadline.toISOString().slice(0, 10),
    returnByNote: `${count} ${unit}${count === 1 ? '' : 's'} after ${after} on ${printedDate(date)}.`,
  };
}
