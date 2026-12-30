import { useEffect, useState } from 'preact/hooks';
import { useLab } from '../lab.js';
import { read, typed, type Card, type Field } from '../../extras/reader.js';
import './reader.css';

function Value({ field }: { field: Field }) {
  const [shown, show] = useState(!field.secret);
  if (!shown) return <button class="reader-reveal" aria-label={`Show ${field.name}`} onClick={() => show(true)}>Show</button>;
  return <span class={field.bad ? 'reader-bad' : undefined}>{field.value || '–'}</span>;
}

function Result({ card }: { card: Card }) {
  return <section class="panel">
    <h2>{card.title}</h2>
    <dl class="facts">
      {card.fields.map((field, index) => <div key={index}><dt>{field.name}</dt><dd><Value field={field} /></dd></div>)}
    </dl>
    {card.link && <a class="button reader-open" href={card.link} target="_blank" rel="noreferrer noopener">Open</a>}
  </section>;
}

export function Reader() {
  const { scans } = useLab();
  const latest = scans[0];
  const [pasted, setPasted] = useState('');

  useEffect(() => setPasted(''), [latest]);

  const text = pasted ? typed(pasted) : latest?.text;
  return <div class="view reader-view">
    <section class="panel">
      <textarea class="reader-input mono" aria-label="Code text" placeholder="Scan or paste" rows={3} spellcheck={false} value={pasted} onInput={event => setPasted(event.currentTarget.value)} />
      {!pasted && latest && <p><small>{latest.codeName} · {new Date(latest.at).toLocaleTimeString()}</small></p>}
    </section>
    {text && <div key={pasted ? pasted : latest?.at} class="columns">
      {read(text, pasted ? undefined : latest?.codeType).map((card, index) => <Result key={index} card={card} />)}
    </div>}
  </div>;
}
