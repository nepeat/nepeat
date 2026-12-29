import { useRedaction } from './cover.js';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Key, Paper } from '../shared/types.js';
import { Answers, editor, type Decisions } from './decisions.js';
import { Focus } from './pages.js';
import { difference, long, money } from './rules.js';
import { estimate } from './ui.js';

export function Price({ doc }: { doc: Paper }) {
  const { hide } = useRedaction();
  const [rate, setRate] = useState(false);
  return doc.amount && <div class="price"><b>{hide(money(doc.amount))}</b>
    {doc.estimate && <button class="about" aria-expanded={rate} onClick={() => setRate(!rate)}>{hide(estimate(doc))}</button>}
    {rate && doc.estimate && <small>1 {doc.amount.slice(0, 3)} = {doc.estimate.rate} USD, {hide(long(doc.estimate.day))}</small>}
  </div>;
}

export function Bill({ doc, decisions }: { doc: Paper; decisions: Decisions }) {
  const { hide } = useRedaction();
  const [open, setOpen] = useState<string>();
  const [all, setAll] = useState(false);
  const more = useRef<HTMLLIElement>(null);
  const folding = useRef(false);
  useLayoutEffect(() => {
    if (folding.current) more.current?.scrollIntoView({ block: 'center' });
    folding.current = false;
  }, [all]);
  if (!doc.lines?.length) return null;
  const items = doc.lines.filter(line => line.kind === 'item');
  const extra = doc.lines.filter(line => line.kind !== 'item');
  const seen = items.filter((line, i) => items.length <= 8 || i < 3 || line.amount.unsure);
  const diff = doc.amount && difference(doc.amount, doc.lines);
  function row(id: Key | 'off', name: string, quantity?: string, look = '') {
    const edit = editor(doc, id === 'off' ? 'amount' : id, decisions);
    const { value } = edit;
    const unsure = id === 'off' ? !value?.corrected : value?.unsure;
    const amount = id === 'off' ? diff : id === 'amount' ? doc.amount : value?.value;
    return <li key={id} class={`${look}${open === id ? ' open' : ''}`}>
      <button class="line" aria-expanded={open === id} onClick={() => setOpen(open === id ? undefined : id)}>
        <span>{hide(name)}{quantity && <small> {hide(quantity.replace(' x ', ' × '))}</small>}</span>
        <b class={unsure ? 'uncertain' : ''}>{amount && hide(money(amount, id === 'amount'))}{unsure && <i class="mark-unsure">?</i>}</b>
      </button>
      {open === id && <div class="on-page">
        {value && <Focus doc={doc} value={value} />}
        <Answers edit={edit} confirm={unsure} />
      </div>}
    </li>;
  }
  return <ul class="rows bill">
    {(all ? items : seen).map(line => row(line.key, line.name, line.quantity))}
    {seen.length < items.length && <li class="more-lines" ref={more}>
      <button class="line" aria-expanded={all} onClick={() => { folding.current = all; setAll(!all); }}>
        <span>{all ? 'Fewer' : `${items.length - seen.length} more`}</span>
      </button>
    </li>}
    {extra.map(line => row(line.key, line.name, line.quantity, 'extra'))}
    {diff && row('off', 'Not in the lines', undefined, 'extra')}
    {doc.amount && row('amount', 'Total', undefined, 'total')}
  </ul>;
}
