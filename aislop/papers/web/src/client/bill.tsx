import { useRedaction } from './cover.js';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Key, Paper } from '../shared/types.js';
import { Answers, editor, useFieldEditor, type Decisions } from './decisions.js';
import { Focus } from './pages.js';
import { charge, difference, long, money } from './rules.js';
import { Unsure, estimate, onPage } from './ui.js';

const line = 'line grid min-h-touch w-full content-center items-baseline gap-3 rounded-none bg-transparent px-4 py-1 leading-tight focus-visible:-outline-offset-[3px]';

export function Price({ doc }: { doc: Paper }) {
  const { hide } = useRedaction();
  const [rate, setRate] = useState(false);
  return doc.amount && <div class="price mt-0.5 mb-2 flex flex-wrap items-baseline gap-x-3"><b class="font-condensed text-[2rem] leading-tight font-bold">{hide(money(doc.amount))}</b>
    {doc.estimate && <button class="about min-h-10 bg-transparent p-0 font-sans text-base leading-tight font-normal text-quiet underline decoration-dotted underline-offset-4" aria-expanded={rate} onClick={() => setRate(!rate)}>{hide(estimate(doc))}</button>}
    {rate && doc.estimate && <small class="basis-full">1 {doc.amount.slice(0, 3)} = {doc.estimate.rate} USD, {hide(long(doc.estimate.day))}</small>}
  </div>;
}

export function Bill({ doc, decisions }: { doc: Paper; decisions: Decisions }) {
  const { hide } = useRedaction();
  const { active: open, toggle, escape } = useFieldEditor<Key | 'off'>(doc, decisions);
  const [all, setAll] = useState(false);
  const more = useRef<HTMLLIElement>(null);
  const folding = useRef(false);
  useLayoutEffect(() => {
    if (folding.current) more.current?.scrollIntoView({ block: 'center' });
    folding.current = false;
  }, [all]);
  if (!doc.lines?.length) return null;
  const items = doc.lines.filter(line => line.kind === 'item');
  const extra = doc.lines.filter(line => line.kind !== 'item' && charge(line));
  const seen = items.filter((line, i) => items.length <= 8 || i < 3 || line.amount.unsure || line.key === open);
  const diff = doc.amount && difference(doc.amount, doc.lines);
  function row(id: Key | 'off', name: string, quantity?: string, extra = false) {
    const edit = editor(doc, id === 'off' ? 'amount' : id, decisions);
    const { value } = edit;
    const unsure = id === 'off' ? !value?.corrected : value?.unsure;
    const total = id === 'amount';
    const amount = id === 'off' ? diff : id === 'amount' ? doc.amount : value?.value;
    return <li key={id} class={total ? 'border-t-2! border-ink!' : ''}>
      <button class={`${line} grid-cols-[minmax(0,1fr)_auto] justify-stretch text-left ${total ? 'font-condensed text-xl font-bold' : `font-sans text-base font-normal ${extra ? 'text-quiet' : ''}`}`} {...toggle(id)}>
        <span>{hide(name)}{quantity && <small class="ml-1 font-condensed text-sm leading-tight font-medium whitespace-nowrap"> {hide(quantity.replace(' x ', ' × '))}</small>}</span>
        <b class={`inline-flex flex-none items-center gap-1 font-condensed leading-tight tabular-nums ${total ? 'text-xl font-bold' : `text-lg ${extra && !unsure ? 'font-medium' : 'font-semibold'}`} ${unsure ? 'text-warn' : ''}`}>{amount && hide(money(amount, id === 'amount'))}{unsure && <Unsure />}</b>
      </button>
      {open === id && <div class={onPage} onKeyDown={escape}>
        {value && <Focus doc={doc} value={value} />}
        <Answers edit={edit} confirm={unsure} />
      </div>}
    </li>;
  }
  function aside(kind: 'subtotal' | 'payment', title: string) {
    const lines = doc.lines?.filter(line => line.kind === kind);
    return lines?.length ? <li class="pt-3">
      <h3 class="px-4 font-condensed text-base font-semibold text-quiet">{title}</h3>
      <ul>{lines.map(line => row(line.key, line.name, line.quantity, true))}</ul>
    </li> : null;
  }
  return <ul class="rows bill mb-4 overflow-clip">
    {(all ? items : seen).map(line => row(line.key, line.name, line.quantity))}
    {seen.length < items.length && <li class={`more-lines ${all ? 'sticky bottom-0 z-2 bg-surface' : ''}`} ref={more}>
      <button class={`${line} justify-center text-lg text-quiet`} aria-expanded={all} onClick={() => { folding.current = all; setAll(!all); }}>
        <span>{all ? 'Fewer' : `${items.length - seen.length} more`}</span>
      </button>
    </li>}
    {extra.map(line => row(line.key, line.name, line.quantity, true))}
    {(diff || open === 'off') && row('off', 'Not in the lines', undefined, true)}
    {(doc.amount || open === 'amount') && row('amount', 'Total')}
    {aside('subtotal', 'Subtotals')}
    {aside('payment', 'Payments')}
  </ul>;
}
