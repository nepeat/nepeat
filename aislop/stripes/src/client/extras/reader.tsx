import { useEffect, useState } from 'preact/hooks';
import { Facts, Panel } from '@aislop/frontend/parts';
import { useLab } from '../lab.js';
import { columns } from '../parts.js';
import { read, typed, type Card, type Field } from '../../extras/reader.js';

function Value({ field }: { field: Field }) {
  const [shown, show] = useState(!field.secret);
  if (!shown) return <button class="px-3 text-base" aria-label={`Show ${field.name}`} onClick={() => show(true)}>Show</button>;
  return <span class={field.bad ? 'font-semibold whitespace-pre-wrap text-bad' : 'whitespace-pre-wrap'}>{field.value || '–'}</span>;
}

function Result({ card }: { card: Card }) {
  return <Panel>
    <h2>{card.title}</h2>
    <Facts facts={card.fields.map(field => [field.name, <Value field={field} />])} />
    {card.link && <a class="button justify-self-start" href={card.link} target="_blank" rel="noreferrer noopener">Open</a>}
  </Panel>;
}

export function Reader() {
  const { scans } = useLab();
  const latest = scans[0];
  const [pasted, setPasted] = useState('');

  useEffect(() => setPasted(''), [latest]);

  const text = pasted ? typed(pasted) : latest?.text;
  return <div class="grid grid-cols-1 gap-4">
    <Panel>
      <textarea class="resize-y font-mono text-sm" aria-label="Code text" placeholder="Scan or paste" rows={3} spellcheck={false} value={pasted} onInput={event => setPasted(event.currentTarget.value)} />
      {!pasted && latest && <p><small>{latest.codeName} · {new Date(latest.at).toLocaleTimeString()}</small></p>}
    </Panel>
    {text && <div key={pasted ? pasted : latest?.at} class={columns}>
      {read(text, pasted ? undefined : latest?.codeType).map((card, index) => <Result key={index} card={card} />)}
    </div>}
  </div>;
}
