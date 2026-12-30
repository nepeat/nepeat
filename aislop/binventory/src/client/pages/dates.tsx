import { useEffect, useState } from 'preact/hooks';
import type { Disposal } from '../../shared/inputs.js';
import { dateLabel, daysLeft, lotKey, lotStatus, SOON_DAYS, today, type Lot } from '../../shared/lots.js';
import { compareThings } from '../../shared/tree.js';
import { isShelf, type PathNode, type RackView, type Thing } from '../../shared/types.js';
import { api, NoConnection } from '../api.js';
import { ask } from '../dialog.js';
import { describeStock } from '../format.js';
import { useAction } from '../hooks.js';
import { warningColor } from '../lot-fields.js';
import { useReloadLoss } from '../reload.js';
import { queries, useServer } from '../server.js';
import { Reach } from '../rack.js';
import { History, Name, Path, Problem, Stepper, useTitle } from '../ui.js';
import { useHistory } from './history.js';

interface Row {
  item: Thing;
  lot: Lot;
}

function walk(a: Row, b: Row) {
  const left = a.item.path;
  const right = b.item.path;
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const x = left[i]!;
    const y = right[i]!;
    if (x.id !== y.id) return compareThings(x, y) || x.id.localeCompare(y.id);
  }
  return left.length - right.length || compareThings(a.item, b.item);
}

const units = (count: number) => `${count} ${count === 1 ? 'item' : 'items'}`;
const sum = (rows: Row[]) => rows.reduce((n, { lot }) => n + lot.quantity, 0);

function when(lot: Lot) {
  const days = daysLeft(lot);
  const interval = `${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'}`;
  return days < 0 ? `${interval} ago` : days > 0 ? `in ${interval}` : 'today';
}

const between = 'flex items-center justify-between gap-2';
const action = 'min-h-touch px-3 py-2 wrap-anywhere';
const buttons = 'flex flex-wrap items-center gap-1 [&_.stepper_button]:min-h-touch';
const dated = 'group grid min-w-0 flex-[1_1_13rem] wrap-anywhere no-underline @min-[37rem]/dates:flex @min-[37rem]/dates:flex-wrap ' +
  '@min-[37rem]/dates:items-baseline @min-[37rem]/dates:gap-x-3 @min-[37rem]/dates:gap-y-0.5 @min-[37rem]/dates:py-2 @min-[37rem]/dates:font-condensed';

interface Actions {
  busy: boolean;
  dispose: (rows: Row[], amount?: number) => void;
}

function DateRow({ row: { item, lot }, busy, dispose }: { row: Row } & Actions) {
  const [part, setPart] = useState(false);
  const [quantity, setQuantity] = useState(1);
  useReloadLoss(part && 'the quantity you chose to throw out');
  return (
    <li class="date-row flex flex-wrap items-center justify-between gap-2 border-t border-line py-3 @min-[37rem]/dates:py-1">
      <a class={dated} href={`/${item.code}?list=dates`}>
        <b class="group-hover:underline"><Name of={item} /> × {lot.quantity}</b>
        <span class={`font-condensed text-base leading-[1.4] font-semibold ${warningColor[lotStatus(lot)!]}`}>{dateLabel(lot)} · {when(lot)}</span>
        {lot.number && <small>Lot {lot.number}</small>}
        {item.loan && <small>{describeStock(item)}</small>}
      </a>
      {item.loan ? <div class={buttons}><a class="button" href={`/${item.code}`}>It is back</a></div> : <div class={`${buttons} ${!part && lot.quantity > 1 ? '@max-[26rem]/dates:flex-col @max-[26rem]/dates:items-stretch' : ''}`}>
        {part && <Stepper label="How many to throw out" most={lot.quantity} value={quantity} onChange={setQuantity} />}
        <button type="button" class={`text-bad ${action}`} disabled={busy} onClick={() => dispose([{ item, lot }], part ? quantity : lot.quantity)}>
          Throw out {part ? quantity : lot.quantity}
        </button>
        {lot.quantity > 1 && <button type="button" class={action} disabled={busy} onClick={() => setPart(!part)}>{part ? 'Cancel' : 'Some'}</button>}
      </div>}
    </li>
  );
}

function rackForLots(rack: RackView, rows: Row[]): RackView {
  return {
    shelf: rack.shelf,
    levels: rack.levels.map(({ level, things }) => ({
      level,
      things: things.map(({ firstDate, directDates, rack, ...box }) => {
        if (rack) return { ...box, rack: rackForLots(rack, rows) };
        if (box.type === 'consumable') {
          const row = rows.find(({ item }) => item.id === box.id);
          return row ? { ...box, firstDate: row.lot } : box;
        }
        if (!rows[0]!.item.path.some((place) => place.id === box.id)) return box;
        return { ...box, directDates: rows.map(({ item, lot }) => ({ code: item.code, date: lot.date })) };
      }),
    })),
  };
}

function LotsByPlace({ rows, racks, past, scope, ...actions }: { rows: Row[]; racks: RackView[]; past: boolean; scope: string | null } & Actions) {
  const groups = new Map<string | null, Row[]>();
  const byShelf = new Map(racks.map((rack) => [rack.shelf.id, rack]));
  const scopes = new Map<string, Row[]>();
  for (const row of rows.sort(walk)) {
    const { parent, path } = row.item;
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent)!.push(row);
    if (!past || scope || row.item.loan) continue;
    for (const place of path) {
      if (place.type !== 'bin' || isShelf(place) || place.slot) continue;
      if (!scopes.has(place.id)) scopes.set(place.id, []);
      scopes.get(place.id)!.push(row);
    }
  }
  const confirm = async (place: PathNode, inside: Row[]) => {
    const count = sum(inside);
    if (await ask({
      question: `Throw out ${units(count)} in ${place.name}?`,
      note: `This removes ${inside.length} lots past their date, including any past a best-by date. Other lots stay.`,
      yes: `Throw out all ${count}`,
    })) actions.dispose(inside);
  };
  return (
    <section class={`mt-4 ${past ? 'date-past' : 'date-soon'}`}>
      <h2 class={`border-b-2 border-line py-1 ${between}`}>{past ? 'Past date' : `Soon · next ${SOON_DAYS} days`} <span>{rows.length}</span></h2>
      {rows.length === 0 && <p class="empty">{past ? 'Nothing past its date.' : 'Nothing coming up.'}</p>}
      {[...groups].map(([id, inside]) => {
        const first = inside[0]!;
        const { item } = first;
        const shelf = [...item.path].reverse().find(({ id }) => byShelf.has(id));
        const rack = shelf && byShelf.get(shelf.id);
        return (
          <div key={id ?? ''} class="date-place border-line py-2 [.date-place+&]:border-t-2 [&>.path]:m-0 [&>.path]:text-base [&>.reach]:my-2">
            {id ? <Path path={item.path} links /> : <strong>No location recorded</strong>}
            {rack && <Reach thing={item} rack={rackForLots(rack, inside)} />}
            <ul>
              {inside.map((row) => <DateRow key={`${row.item.id}:${lotKey(row.lot)}:${row.lot.quantity}`} row={row} {...actions} />)}
            </ul>
            {item.path.map((place) => {
              const lots = scopes.get(place.id);
              return lots && inside.includes(lots[0]!) && lots.length > 1 && (
                <button key={place.id} type="button" class={`my-1 mr-2 ${action}`} disabled={actions.busy} onClick={() => void confirm(place, lots)}>
                  Throw out all {sum(lots)} past date in {place.name}…
                </button>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}

function Disposed() {
  const { events, error, more } = useHistory('disposals');
  return (
    <>
      <Problem text={error} />
      {!error && !events.length && <p class="empty">No lots thrown out.</p>}
      <History events={events} open={(code) => `/${code}?list=dates`} />
      {more}
    </>
  );
}

export function DatesPage({ url }: { url: URL }) {
  useTitle('Lot dates');
  const [history, setHistory] = useState(false);
  const { data, error, reload } = useServer(queries.dates);
  const { busy, error: problem, run } = useAction();
  const [undo, setUndo] = useState<{ events: number[]; count: number }>();
  const [retry, setRetry] = useState<() => void>();
  useReloadLoss(!!retry && 'the option to retry the lot change');
  useReloadLoss(!!undo && !retry && 'the option to undo the disposal');
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(undefined), 30_000);
    return () => clearTimeout(timer);
  }, [undo]);
  const save = (work: () => Promise<void>) => {
    const send = () => run(async () => {
      setRetry(undefined);
      try {
        await work();
      } catch (failure) {
        if (failure instanceof NoConnection) setRetry(() => send);
        else await reload();
        throw failure;
      }
    });
    void send();
  };
  const dispose = (rows: Row[], amount?: number) => {
    const key = crypto.randomUUID();
    const input: Disposal = {
      day: today(),
      entries: rows.map(({ item, lot }) => ({
        id: item.id, path: item.path.map(({ id }) => id),
        lot, amount: amount ?? lot.quantity,
      })),
    };
    save(async () => setUndo({ events: await api.discard(input, key), count: amount ?? sum(rows) }));
  };
  const restore = (events: number[]) => {
    const key = crypto.randomUUID();
    save(async () => {
      await api.restore(events, key);
      setUndo(undefined);
    });
  };
  const groups: Record<'past' | 'soon', Row[]> = { past: [], soon: [] };
  const under = url.searchParams.get('under');
  const scope = under || url.searchParams.get('in');
  let place: PathNode | undefined;
  for (const item of data?.things ?? []) {
    if (scope) {
      const holder = under ? item.path.find((node) => node.code === scope) : item.path.at(-1);
      if (holder?.code !== scope) continue;
      place = holder;
    }
    for (const lot of item.lots ?? []) {
      const status = lotStatus(lot);
      if (status) groups[status].push({ item, lot });
    }
  }
  return (
    <main class="@container/dates w-full max-w-[54rem]">
      <div class={between}>
        <h1>Lot dates</h1>
        <button type="button" onClick={() => setHistory(!history)}>{history ? 'Show dates' : 'Disposed'}</button>
      </div>
      {scope && !history && <p>
        {place && <>{under ? 'Anywhere in' : 'Directly in'} <Name of={place} /> · </>}
        <a href="/list/dates">All lot dates</a>
      </p>}
      <Problem text={error} />
      {(undo || problem) && <div class="date-result [position:sticky] top-(--inset-top) z-4 border-b-2 border-ink bg-ground py-2">
        <Problem text={problem} />
        {retry ? <button type="button" disabled={busy} onClick={retry}>Try again</button> : undo && (
          <div class={between} role="status">Threw out {units(undo.count)}.<button type="button" disabled={busy} onClick={() => restore(undo.events)}>Undo</button></div>
        )}
      </div>}
      {history ? <Disposed /> : data && (['past', 'soon'] as const).map((status) => (
        <LotsByPlace key={status} rows={groups[status]} past={status === 'past'} scope={scope}
          racks={data.racks} busy={busy || Boolean(retry)} dispose={dispose} />
      ))}
    </main>
  );
}
