import { useEffect, useRef, useState } from 'preact/hooks';
import { Glyph, paths } from '@aislop/frontend/icons';
import { fail, useLab } from '../lab.js';
import { change, emptyStock, fromCsv, newList, scanned, toCsv, undo, type Item, type List, type Stock } from '../../extras/count.js';
import { flash, signal, Signal } from '../../extras/dex-signal.js';
import './count.css';

const KEY = 'stripes.count';

function load(): Stock {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Stock | null;
    return stored?.lists.length ? stored : emptyStock();
  } catch (error) {
    fail(error);
    return emptyStock();
  }
}

const number = (value: string) => Math.max(0, Math.floor(Number(value) || 0));

export function Count() {
  const { scanner } = useLab();
  const [stock, setStock] = useState(load);
  const [last, setLast] = useState<{ code: string; duplicate: boolean }>();
  const current = useRef(stock);
  const file = useRef<HTMLInputElement>(null);
  const active = stock.lists.find(one => one.id === stock.active) ?? stock.lists[0]!;

  const keep = (next: Stock) => {
    current.current = next;
    setStock(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch (error) {
      fail(error);
    }
  };
  const activeOf = (from: Stock) => from.lists.find(one => one.id === from.active) ?? from.lists[0]!;
  const put = (list: List) => keep({ ...current.current, lists: current.current.lists.map(one => one.id === list.id ? list : one) });

  const add = (code: string, amount = 1) => {
    const { list, outcome } = scanned(activeOf(current.current), code, current.current.names, amount);
    setLast({ code, duplicate: outcome === 'duplicate' });
    put(list);
    return outcome;
  };

  useEffect(() => scanner?.on('scan', scan => {
    if (!scan.text) return;
    const outcome = add(scan.text);
    if (outcome === 'duplicate') void signal(scanner, fail, Signal.lowThree);
    else if (outcome === 'unknown') void signal(scanner, fail, Signal.lowTwo);
    else flash(scanner, fail);
  }), [scanner]);

  const open = (list: List) => {
    setLast(undefined);
    keep({ ...current.current, active: list.id, lists: [...current.current.lists, list] });
  };
  const name = (code: string, value: string) => {
    const names = { ...current.current.names, [code]: value };
    if (!value) delete names[code];
    keep({ ...current.current, names });
  };
  const edit = (item: Item, more: Partial<Item>) => put(change(active, item.code, { ...item, ...more }));

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const code = data.get('code') as string;
    if (!code) return;
    add(code, number(data.get('amount') as string) || 1);
    form.reset();
  };

  const save = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([toCsv(active, stock.names)], { type: 'text/csv' }));
    link.download = `${active.name.replace(/[^\p{L}\p{N} _-]/gu, '') || 'list'}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const restore = async (input: HTMLInputElement) => {
    const chosen = input.files?.[0];
    input.value = '';
    if (!chosen) return;
    try {
      const { items, names } = fromCsv(await chosen.text());
      keep({ ...current.current, names: { ...names, ...current.current.names } });
      open(newList(String(Date.now()), chosen.name.replace(/\.csv$/i, ''), items));
    } catch (error) {
      fail(error);
    }
  };

  const sum = active.items.reduce((all, item) => all + item.count, 0);
  return <div class="view count-view">
    <section class="panel count-lists">
      <div class="count-row">
        <select aria-label="List" value={active.id} onChange={event => { setLast(undefined); keep({ ...stock, active: event.currentTarget.value }); }}>
          {stock.lists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}
        </select>
        <button onClick={() => open(newList(String(Date.now()), `List ${stock.lists.length + 1}`))}>New list</button>
      </div>
      <div class="count-row">
        <input aria-label="List name" value={active.name} onChange={event => put({ ...active, name: event.currentTarget.value.trim() || active.name })} />
        <button aria-label="Delete list" onClick={() => {
          if (active.items.length && !confirm(`Delete "${active.name}"?`)) return;
          const lists = stock.lists.filter(one => one.id !== active.id);
          if (!lists.length) lists.push(newList(String(Date.now()), 'List 1'));
          keep({ ...stock, lists, active: lists[0]!.id });
        }}><Glyph path={paths.bin} /></button>
      </div>
      <label class="count-check"><input type="checkbox" checked={active.unique} onChange={event => put({ ...active, unique: event.currentTarget.checked })} /> Each code once</label>
    </section>

    {last && <p class={last.duplicate ? 'count-last duplicate' : 'count-last'} role="status">
      <b>{last.duplicate ? 'Already counted' : stock.names[last.code] ?? last.code}</b>
      <span>{last.duplicate ? stock.names[last.code] ?? last.code : active.items.find(item => item.code === last.code)?.count}</span>
    </p>}

    <section class="panel">
      <div class="count-head">
        <h2 class="count-title">{active.name}</h2>
        <b>{active.items.length} codes · {sum} pieces</b>
      </div>
      <form class="count-add" onSubmit={submit}>
        <input name="code" aria-label="Code" placeholder="Code" autocomplete="off" />
        <input name="amount" type="number" min="1" inputMode="numeric" aria-label="Quantity" placeholder="1" />
        <button>Add</button>
      </form>
      {active.items.length > 0 && <table class="count-table">
        <thead><tr><th>Name</th><th>Count</th><th>Target</th><th><span class="hidden">Remove</span></th></tr></thead>
        <tbody>
          {active.items.map(item => <tr key={item.code} class={item.target === undefined ? undefined : item.count === item.target ? 'met' : item.count > item.target ? 'over' : 'short'}>
            <td>
              <input aria-label={`Name of ${item.code}`} placeholder="Name" value={stock.names[item.code] ?? ''} onChange={event => name(item.code, event.currentTarget.value.trim())} />
              <code>{item.code}</code>
            </td>
            <td><input type="number" min="0" inputMode="numeric" aria-label={`Count of ${item.code}`} value={item.count} onChange={event => edit(item, { count: number(event.currentTarget.value) })} /></td>
            <td><input type="number" min="0" inputMode="numeric" aria-label={`Target of ${item.code}`} value={item.target ?? ''} onChange={event => edit(item, { target: event.currentTarget.value ? number(event.currentTarget.value) : undefined })} /></td>
            <td><button aria-label={`Remove ${item.code}`} onClick={() => put(change(active, item.code, undefined))}><Glyph path={paths.close} /></button></td>
          </tr>)}
        </tbody>
      </table>}
      <div class="actions count-tools">
        <button disabled={!active.undo.length} onClick={() => { setLast(undefined); put(undo(active)); }}>Undo</button>
        <button disabled={!active.items.length} onClick={save}>Export CSV</button>
        <button onClick={() => file.current?.click()}>Import CSV</button>
        <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={event => void restore(event.currentTarget)} />
        <button disabled={!active.items.length} onClick={() => print()}>Print</button>
      </div>
    </section>
  </div>;
}
