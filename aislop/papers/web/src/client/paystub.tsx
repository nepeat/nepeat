import { useState } from 'preact/hooks';
import { useRedaction } from './cover.js';
import type { Money, Paper, PayRow } from '../shared/types.js';
import { Answers, Correction, editor, type Decisions } from './decisions.js';
import { Icon } from './icons.js';
import { label, long, money } from './rules.js';
import { Unsure, onPage } from './ui.js';

const dates = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const part = '[tbody+&>tr:first-child>*]:border-t [tbody+&>tr:first-child>*]:border-line';
const first = 'pr-1 pl-3 text-left';
const cell = 'px-1 text-right font-medium';
const column = `${cell} text-sm text-quiet`;
const last = 'pr-3!';
const rowLook = '*:pt-[0.35rem] *:pb-[0.35rem] last:*:pb-[0.65rem] tight:*:pt-[0.1rem] tight:*:pb-[0.1rem] tight:last:*:pb-[0.4rem]';

export function Paystub({ doc, decisions }: { doc: Paper; decisions: Decisions }) {
  const { hide } = useRedaction();
  const [open, setOpen] = useState<'gross' | 'amount'>();
  const { start, end, rows = [], failed = [] } = doc.paystub ?? {};
  const period = start?.length === 10 && end?.length === 10 && start <= end ? dates.formatRange(new Date(start), new Date(end))
    : start && end ? `${long(start)} – ${long(end)}` : start ? `From ${long(start)}` : end && `Through ${long(end)}`;
  const currency = (doc.amount ?? doc.gross)?.slice(0, 3);
  const figure = (value?: Money) => value && hide(money(value, value.slice(0, 3) !== currency));

  function group(key: PayRow['group'], name: string) {
    const items = rows.filter(row => row.group === key);
    if (!items.length) return null;
    const earnings = key === 'earnings';
    return <tbody class={part}>
      <tr class="pay-head *:pt-[0.65rem] *:pb-[0.35rem] *:leading-[1.1] tight:*:pt-[0.4rem] tight:*:pb-[0.1rem]">
        <th class={`${first} text-[1.05rem] font-bold`} scope="rowgroup" colSpan={earnings ? 1 : 3}>{name}</th>
        {earnings && <><th class={column} scope="col">Hours</th><th class={column} scope="col">Rate</th></>}
        <th class={column} scope="col">This period</th><th class={`${column} ${last}`} scope="col">{items.some(row => row.ytd) && 'Year to date'}</th>
      </tr>
      {items.map((row, i) => <tr key={i} class={rowLook}>
        <th class={`${first} font-medium`} scope="row" colSpan={earnings ? 1 : 3}>{hide(row.name)}</th>
        {earnings && <><td class={cell}>{hide(row.hours)}</td><td class={cell}>{hide(row.rate)}</td></>}
        <td class={cell}>{figure(row.current)}</td><td class={`${cell} ${last}`}>{figure(row.ytd)}</td>
      </tr>)}
    </tbody>;
  }

  function total(field: 'gross' | 'amount') {
    const edit = editor(doc, field, decisions);
    const unsure = edit.value?.unsure;
    return <tr class="pay-total"><td class="p-0 text-right font-medium" colSpan={5}>
      <button class={`grid min-h-touch w-full grid-cols-[1fr_auto_25%] gap-0 rounded-none px-0 py-2 tabular-nums focus-visible:-outline-offset-[3px] [&>.icon]:mr-3 [&>.icon]:size-4 [&>.icon]:justify-self-end [&>.icon]:text-quiet ${field === 'amount' ? 'bg-fill text-xl font-bold' : 'bg-transparent'}`} aria-expanded={open === field} onClick={() => setOpen(open === field ? undefined : field)}>
        <span class="pl-3 text-left">{label(field, doc.kind)}</span>
        <b class="pr-1">{doc[field] ? hide(money(doc[field])) : unsure ? 'Unknown' : 'Add'}</b>
        {unsure ? <Unsure look="mr-3 justify-self-end" /> : <Icon name="edit" />}
      </button>
      {open === field && <div class={onPage}>
        {edit.value?.value || unsure ? <Correction edit={edit} /> : <Answers edit={edit} write />}
      </div>}
    </td></tr>;
  }

  return <section class="paystub mt-3 mb-4 font-condensed text-base leading-[1.25] font-medium" aria-label="Paystub">
    {period && <p class="pay-period mb-2 flex flex-wrap justify-between gap-1 text-lg"><span class="text-quiet">Pay period</span><span>{hide(period)}</span></p>}
    {failed.length > 0 && <p class="pay-check mb-2 text-warn">Check: {hide(failed.join(', '))}</p>}
    <table class="w-full table-fixed overflow-hidden rounded-md bg-surface tabular-nums [border-spacing:0] [font:inherit]" aria-label="Pay breakdown">
      <colgroup><col /><col class="w-[12%]" /><col class="w-[17%]" /><col class="w-[22%]" /><col class="w-[25%]" /></colgroup>
      {group('earnings', 'Earnings')}
      {group('statutory', 'Statutory deductions')}
      {group('other', 'Other deductions')}
      <tbody class={part}>{total('gross')}{total('amount')}</tbody>
      {group('benefits', 'Benefits')}
      {group('payments', 'Payments')}
    </table>
  </section>;
}
