import { useState } from 'preact/hooks';
import { placedName, tagged } from '../shared/names.js';
import { loanLabel } from '../shared/loans.js';
import type { PickEntry } from '../shared/picks.js';
import { compareThings } from '../shared/tree.js';
import { isGone, isTier, isUsedUp, type PathNode } from '../shared/types.js';
import { Dialog } from './dialog.js';
import { STATE_NAMES } from './format.js';
import { Icon } from './icons.js';
import { Name, Numbers, Stepper, Whereabouts } from './ui.js';
import { isOwn } from './rights.js';

type Mark = (entry: PickEntry, quantity: number | null) => void;

function byPlace(a: PickEntry, b: PickEntry) {
  const left = a.thing?.path ?? [];
  const right = b.thing?.path ?? [];
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const first = left[i]!;
    const next = right[i]!;
    if (first.id !== next.id) return compareThings(first, next) || first.id.localeCompare(next.id);
  }
  return left.length - right.length || (a.thing && b.thing && a.thing.compartment !== b.thing.compartment ? compareThings(a.thing, b.thing) : 0) || a.name.localeCompare(b.name, undefined, { numeric: true });
}

function stop(entry: PickEntry) {
  const path = entry.thing?.loan ? [] : entry.thing?.path ?? [];
  const level = path.map(isTier).lastIndexOf(true);
  const end = level >= 0 ? level : Math.max(0, path.map((place) => place.type).lastIndexOf('location'));
  return { at: path[end], path: path.slice(0, end + 1), inside: path.slice(end + 1) };
}

const names = (nodes: PathNode[]) => nodes.map((node) => [node.elevation, node.compartment && `${node.compartment}:`, placedName(node)].filter(Boolean).join(' ')).join(' › ');
const time = (at: number) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const remark = 'block min-[40rem]:max-w-[40%]';

interface Props {
  entries: PickEntry[];
  closed: boolean;
  pending: Set<string>;
  mark: Mark;
  open: (entry: PickEntry) => void;
}

export function PickStops({ entries, closed, pending, mark, open }: Props) {
  const stops = new Map<string | undefined, PickEntry[]>();
  for (const entry of [...entries].sort(byPlace)) {
    const id = stop(entry).at?.id;
    const group = stops.get(id);
    if (group) group.push(entry);
    else stops.set(id, [entry]);
  }
  return [...stops].map(([id, group]) => {
    const { at, path } = stop(group[0]!);
    return (
      <section class="mt-3" key={id ?? 'loose'}>
        <h2 class="flex min-h-touch items-center gap-2 [&>.icon]:w-5">
          <Icon name={at && isTier(at) ? 'shelf' : 'location'} />
          {at ? <a class="inline-flex min-h-touch items-center no-underline" href={`/${at.code}`}>{names(path)}</a> : 'No location recorded'}
        </h2>
        <ul class="divide-y divide-line rounded-md bg-surface">
          {group.map((entry) => {
            const { thing, name, requested, gathered, markedAt, markedBy } = entry;
            const saving = pending.has(entry.id);
            const picked = gathered > 0;
            const inside = stop(entry).inside;
            const note = !thing ? 'Removed' : [
              thing.loan ? loanLabel(thing.loan) : [names(inside), thing.compartment].filter(Boolean).join(' › '), thing.type === 'bin' && 'Whole bin', !thing.portable && 'Stationary',
              isUsedUp(thing) && 'Out', thing.state !== 'stored' && STATE_NAMES[thing.state], thing.serialNumber || thing.assetTag,
            ].filter(Boolean).join(' · ');
            return (
              <li key={entry.id} class="flex items-center">
                {!closed && (
                  <button class="min-w-12 self-stretch bg-transparent px-3 py-2" disabled={saving || (!!markedAt && !isOwn(entry.marker)) || (!markedAt && (!thing || !!thing.loan || isGone(thing.state) || isUsedUp(thing)))}
                    aria-label={`${markedAt ? 'Undo mark for' : 'Gather'} ${name}`}
                    onClick={() => markedAt ? mark(entry, null) : requested > 1 ? open(entry) : mark(entry, 1)}>
                    <span class={`grid size-[1.4rem] place-content-center rounded-sm border-[1.5px] ${
                      picked ? 'border-good bg-good text-surface' : markedAt ? 'border-warn text-warn' : 'border-quiet'}`}>{saving ? '…' : picked ? <Icon name="check" /> : markedAt ? '–' : ''}</span>
                  </button>
                )}
                <button class={`min-w-0 flex-1 self-stretch bg-transparent pt-2 pr-3 pb-3 text-left wrap-anywhere [font:inherit] [&>.icon]:w-4 [&>.icon]:text-quiet ${closed ? 'pl-3' : 'pl-0'}`} onClick={() => open(entry)}>
                  <span class="min-w-0 flex-1 min-[40rem]:flex min-[40rem]:items-center min-[40rem]:gap-3">
                    <b class="min-[40rem]:flex-1">{thing ? <Name of={thing} /> : name}{requested > 1 && ` × ${requested}`}</b>
                    {note && <small class={remark}>{note}</small>}
                    {markedAt && <small class={`${remark} ${picked ? 'text-good' : 'text-warn'}`}>{picked ? `Gathered${gathered < requested ? ` ${gathered} of ${requested}` : ''}` : 'Not there'} · {markedBy} · {time(markedAt)}</small>}
                  </span>
                  <Icon name="chevron" />
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    );
  });
}

interface ItemProps {
  entry: PickEntry;
  readOnly: boolean;
  mark: Mark;
  remove: false | (() => void);
  close: () => void;
}

export function PickDetails({ entry, readOnly, mark, remove, close }: ItemProps) {
  const { thing, requested, gathered, markedAt } = entry;
  const most = Math.min(requested, thing?.quantity ?? 1);
  const [quantity, setQuantity] = useState(gathered || most);
  return (
    <Dialog title={thing ? tagged(thing) : entry.name} onClose={close} focusNothing>
      {(cancel) => (
        <>
          {markedAt && <p>{gathered ? `Gathered ${gathered} of ${requested}` : 'Not there'} · {entry.markedBy} · {time(markedAt)}</p>}
          {thing && (
            <>
              <Whereabouts thing={thing} links />
              <Numbers thing={thing} />
              {thing.loan ? <a class="button wide" href={`/${thing.loan.root.code}`}>It is back</a>
                : <a class="button wide" href={`/${thing.code}`}>Open {thing.type === 'bin' ? 'bin' : 'item'} <Icon name="chevron" /></a>}
            </>
          )}
          {!readOnly && (
            <>
              {!thing?.loan && !gathered && requested > 1 && most > 0 && (
                <>
                  <p>Gathered out of {requested} requested</p>
                  <Stepper label="Quantity gathered" value={quantity} most={most} onChange={setQuantity} />
                </>
              )}
              <div class="buttons">
                {!gathered && thing && !thing.loan && !isGone(thing.state) && most > 0 && (
                  <button class="primary" onClick={() => mark(entry, quantity)}>Gather{requested > 1 && ` ${quantity}`}</button>
                )}
                {markedAt ? isOwn(entry.marker) && <button onClick={() => mark(entry, null)}>Undo mark</button> :
                  !thing?.loan && <button onClick={() => mark(entry, 0)}>Not there</button>}
                {!!thing && !thing.loan && !markedAt && <small class="self-center">“Not there” only marks this list.</small>}
              </div>
              {!gathered && remove && <button class="link" onClick={remove}>Remove from list</button>}
            </>
          )}
          <button class="wide" onClick={cancel}>Done</button>
        </>
      )}
    </Dialog>
  );
}
