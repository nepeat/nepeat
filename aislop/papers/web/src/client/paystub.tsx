import { useState } from 'preact/hooks';
import { useRedaction } from './cover.js';
import type { Money, Paper, PayRow } from '../shared/types.js';
import { Answers, Correction, editor, type Decisions } from './decisions.js';
import { Icon } from './icons.js';
import { label, long, money } from './rules.js';

const dates = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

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
    return <tbody>
      <tr class="pay-head">
        <th scope="rowgroup" colSpan={earnings ? 1 : 3}>{name}</th>
        {earnings && <><th scope="col">Hours</th><th scope="col">Rate</th></>}
        <th scope="col">This period</th><th scope="col">{items.some(row => row.ytd) && 'Year to date'}</th>
      </tr>
      {items.map((row, i) => <tr key={i}>
        <th scope="row" colSpan={earnings ? 1 : 3}>{hide(row.name)}</th>
        {earnings && <><td>{hide(row.hours)}</td><td>{hide(row.rate)}</td></>}
        <td>{figure(row.current)}</td><td>{figure(row.ytd)}</td>
      </tr>)}
    </tbody>;
  }

  function total(field: 'gross' | 'amount') {
    const edit = editor(doc, field, decisions);
    const unsure = edit.value?.unsure;
    return <tr class="pay-total"><td colSpan={5}>
      <button aria-expanded={open === field} onClick={() => setOpen(open === field ? undefined : field)}>
        <span>{label(field, doc.kind)}</span>
        <b>{doc[field] ? hide(money(doc[field])) : unsure ? 'Unknown' : 'Add'}</b>
        {unsure ? <i class="mark-unsure">?</i> : <Icon name="edit" />}
      </button>
      {open === field && <div class="on-page">
        {edit.value?.value || unsure ? <Correction edit={edit} /> : <Answers edit={edit} write />}
      </div>}
    </td></tr>;
  }

  return <section class="paystub" aria-label="Paystub">
    {period && <p class="pay-period"><span>Pay period</span><span>{hide(period)}</span></p>}
    {failed.length > 0 && <p class="pay-check">Check: {hide(failed.join(', '))}</p>}
    <table aria-label="Pay breakdown">
      <colgroup><col /><col class="hours" /><col class="rate" /><col class="current" /><col class="ytd" /></colgroup>
      {group('earnings', 'Earnings')}
      {group('statutory', 'Statutory deductions')}
      {group('other', 'Other deductions')}
      <tbody>{total('gross')}{total('amount')}</tbody>
      {group('benefits', 'Benefits')}
      {group('payments', 'Payments')}
    </table>
  </section>;
}
