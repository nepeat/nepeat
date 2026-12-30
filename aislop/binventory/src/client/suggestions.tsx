import { useState } from 'preact/hooks';
import type { Suggestion, SuggestionChoice } from '../shared/suggestions.js';
import { api, Refused } from './api.js';
import { ago } from './format.js';
import { messageOf, useAction } from './hooks.js';
import { queries, useServer } from './server.js';
import { Icon } from './icons.js';
import { tell } from './moved.js';
import { RETURNED } from './returns.js';
import { navigate } from './router.js';
import { NameLink, PendingPage, Problem, useTitle } from './ui.js';
import './suggestions.css';

const reasons = { design: 'Old design', code: 'Old code', illegible: 'Hard to read', name: 'Name changed' };
const describe = (color: string | null | undefined, look: string | null | undefined) =>
  [color, look === 'ammo' ? 'ammo case' : 'bin'].filter(Boolean).join(' ');

function change(row: Suggestion) {
  const { current } = row;
  switch (row.kind) {
    case 'label': return ['New label', reasons[row.value]];
    case 'name': return [current.name, row.value];
    case 'place': return [row.from ?? 'Unplaced', row.to];
    case 'bin': {
      const { binColor = current.binColor, binLook = current.binLook } = row.value;
      return [describe(current.binColor, current.binLook), describe(binColor, binLook)];
    }
  }
}

function Crop({ photo, box }: NonNullable<Suggestion['picture']>) {
  const xs = box.map(([x]) => x);
  const ys = box.map(([, y]) => y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const width = Math.max(...xs) - x;
  const height = Math.max(...ys) - y;
  if (width <= 0 || height <= 0) return null;
  return (
    <a class="suggestion-crop" href={`/files/${photo}`} target="_blank" rel="noopener">
      <img src={`/files/${photo}`} loading="lazy" alt="Open photo" style={{
        width: `${100 / width}%`, height: `${100 / height}%`, left: `${-100 * x / width}%`, top: `${-100 * y / height}%`,
      }} />
    </a>
  );
}

async function undo(choice: SuggestionChoice, key: string) {
  tell(undefined);
  try {
    await api.chooseSuggestions(choice, key);
    tell({ tone: 'good', text: 'Undone.' });
  } catch (error) {
    const retry = error instanceof Refused ? {} : { undo: () => void undo(choice, key) };
    tell({ tone: 'bad', text: messageOf(error), stays: true, ...retry });
    dispatchEvent(new Event(RETURNED));
  }
}

export function Suggestions({ rows, grouped = false }: { rows: Suggestion[]; grouped?: boolean }) {
  const { busy, error, run } = useAction();
  const [picked, pick] = useState<string[]>([]);
  const selected = rows.filter(row => picked.includes(row.version));
  const choose = (action: SuggestionChoice['action'], selection: Suggestion[]) => run(async () => {
    const labels = action === 'apply' ? selection.filter(row => row.kind === 'label') : [];
    const items = selection.filter(row => action === 'skip' || row.kind !== 'label').map(({ id, version }) => ({ id, version }));
    if (items.length) {
      const key = crypto.randomUUID();
      const choice = { action, items };
      try {
        await api.chooseSuggestions(choice, key);
      } catch (failure) {
        dispatchEvent(new Event(RETURNED));
        throw failure;
      }
      const verb = action === 'apply' ? 'Applied' : 'Skipped';
      const undoKey = crypto.randomUUID();
      tell({
        tone: 'good', text: `${verb} ${items.length === 1 ? 'suggestion' : `${items.length} suggestions`}.`,
        undo: () => void undo({ ...choice, undo: key }, undoKey),
      });
    }
    pick(picked.filter(version => !selection.some(row => row.version === version)));
    if (labels.length) navigate(`/labels?codes=${labels.map(row => row.current.code).join(',')}`);
  });
  const groups = new Map<string, Suggestion[]>();
  for (const row of rows) {
    const group = groups.get(row.thing);
    if (group) group.push(row);
    else groups.set(row.thing, [row]);
  }
  return (
    <>
      {grouped && (
        <header class="suggestion-head">
          <h1>Suggestions <small>{rows.length}</small></h1>
          {!!selected.length && (
            <button type="button" class="primary" disabled={busy} onClick={() => choose('apply', selected)}>Apply {selected.length}</button>
          )}
        </header>
      )}
      <Problem text={error} reveal />
      {[...groups].map(([thing, items]) => (
        <section class="suggestions" key={thing} aria-label={grouped ? items[0]!.current.name : 'Suggestions'}>
          {grouped && <h2><NameLink of={items[0]!.current} /></h2>}
          {items.map(row => {
            const [from, to] = change(row);
            const checked = selected.includes(row);
            return (
              <div key={row.id} class="suggestion-row">
                {grouped && (
                  <input type="checkbox" checked={checked} disabled={busy || (!checked && selected.length >= 250)}
                    aria-label={`Select ${from} → ${to} for ${row.current.name}`}
                    onChange={() => pick(checked ? picked.filter(v => v !== row.version) : [...picked, row.version])} />
                )}
                {row.picture && <Crop {...row.picture} />}
                <div class="suggestion-change">
                  {row.kind === 'label'
                    ? <><b>{from}</b> · {to}</>
                    : <>{from} → <b>{to}</b></>}
                  <small>{row.reason && `${row.reason} · `}{row.source} · {ago(row.at)}</small>
                </div>
                <div class="suggestion-actions">
                  <button type="button" disabled={busy} onClick={() => choose('apply', [row])}>
                    {row.kind === 'label' && <Icon name="labels" />}Apply
                  </button>
                  <button type="button" class="link" disabled={busy} onClick={() => choose('skip', [row])}>Skip</button>
                </div>
              </div>
            );
          })}
        </section>
      ))}
    </>
  );
}

export function SuggestionsPage() {
  useTitle('Suggestions');
  const { data, error } = useServer(queries.suggestions);
  if (!data) return <PendingPage error={error} />;
  return (
    <main>
      <Problem text={error} />
      {data.length ? <Suggestions rows={data} grouped /> : <p class="empty">No suggestions. <a href="/">Home</a></p>}
    </main>
  );
}
