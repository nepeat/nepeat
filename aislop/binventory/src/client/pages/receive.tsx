import { useEffect, useRef, useState } from 'preact/hooks';
import { holderProblem } from '../../shared/move.js';
import { defaultName, MAX_NAME } from '../../shared/names.js';
import type { Order, OrderLine } from '../../shared/orders.js';
import type { Product, Thing } from '../../shared/types.js';
import { isUnitNumberOf, plainNumber } from '../../shared/units.js';
import { api } from '../api.js';
import { useDefaultName } from '../default-name.js';
import { HolderNotice, isTouch, ThingPicker } from '../finder.js';
import { useAction, useDraft, useLive } from '../hooks.js';
import { keepPhotos, useLabelPhotos, type ConfirmField, type Proposal } from '../label-photos.js';
import { addLine, linesOf, removeLine } from '../lines.js';
import { ProductFields, typeOf, typeToSave } from '../product-fields.js';
import { RETURNED } from '../returns.js';
import { navigate } from '../router.js';
import { ScanPanel } from '../scanner.js';
import { Arrived, Choice, Field, Notice, PickerEntry, Problem, Section, Stepper, Tag, ThingRow, useTitle, Whereabouts } from '../ui.js';

interface PageProps {
  id: number;
  lineId: number;
  place: string | null;
}

/** Turns what is expected into things in the house. It can be left at any time and continued later. */
export function ReceivePage({ id, lineId, place }: PageProps) {
  // What is received here loads the order again itself, together with an empty form for the next unit.
  const { data: order, error, reload } = useLive(() => api.order(id), [id], [RETURNED]);
  const { data: into, error: placeError } = useLive(async () => (place ? (await api.detail(place)).thing : null), [place]);
  const [chosen, setChosen] = useDraft<OrderLine['arrivals'][number]['type'] | undefined>('type', undefined);
  const [name, setName] = useDraft<string | undefined>('name', undefined);
  const [done, setDone] = useState<{ code: string; note: string }[]>([]);
  const [finishing, setFinishing] = useState(false);
  const line = order?.lines.find((line) => line.id === lineId);
  const title = line?.product?.name ?? line?.description ?? 'Receive';
  useTitle(`Receive ${title}`);
  if (!order || !line) {
    return <main>{(error || order) && <Problem text={error ?? 'That line is not on this order.'} />}</main>;
  }

  const type = chosen ?? line.arrivals[0]?.type ?? 'asset';
  const finish = async (code: string, note: string) => {
    setFinishing(true);
    await reload();
    setDone((before) => [{ code, note }, ...before.filter((each) => each.code !== code)]);
    setFinishing(false);
  };
  const destination = into?.code === place ? into : null;
  const shared = { order, line, into: destination, typed: name, suggested: title.slice(0, MAX_NAME), onName: setName, onDone: finish };
  return (
    <main>
      <p class="eyebrow">Receiving</p>
      <h1>{title}</h1>
      <p class="title-line">
        <Arrived received={line.received} quantity={line.quantity} />
        <a href={`/orders/${id}`}>Back to the order</a>
      </p>
      {finishing ? (
        <p role="status">Updating the order…</p>
      ) : error ? (
        <>
          <Problem text={error} />
          <button type="button" onClick={() => void reload()}>Refresh the order</button>
        </>
      ) : line.received >= line.quantity ? (
        <Notice tone="good">Everything on this line has arrived.</Notice>
      ) : (
        <>
          {line.arrivals.length === 0 && (
            <Choice
              label="What are they?"
              value={type}
              options={[
                ['asset', 'Assets, one by one'],
                ['consumable', 'A consumable'],
              ]}
              onChange={setChosen}
            />
          )}
          <Where id={id} lineId={lineId} into={destination} />
          <Problem text={placeError} />
          {type === 'consumable' ? (
            <Supply {...shared} />
          ) : (
            into && <Unit {...shared} />
          )}
        </>
      )}
      {done.length > 0 && (
        <Section
          title={`Received just now (${done.length})`}
          action={<a href={`/labels?codes=${done.map(({ code }) => code).join(',')}`}>Print labels</a>}
        >
          <ul class="arrivals">
            {done.map(({ code, note }) => (
              <li key={code}>
                <a href={`/${code}`}>
                  <Tag code={code} /> {note}
                </a>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </main>
  );
}

/** The place is part of the address, so a reload keeps it. */
function Where({ id, lineId, into }: { id: number; lineId: number; into: Thing | null }) {
  const [choosing, setChoosing] = useState(false);
  const isAsking = choosing || !into;
  return (
    <Section
      title="Where do they go?"
      action={
        into && (
          <button type="button" class="link" onClick={() => setChoosing(!choosing)}>
            {choosing ? 'Cancel' : 'Change'}
          </button>
        )
      }
    >
      {into && !choosing && (
        <>
          <Whereabouts thing={{ ...into, path: [...into.path, into] }} />
          <HolderNotice
            holder={into}
            onLevel={(level) => navigate(`/orders/${id}/receive/${lineId}?in=${level.code}`, { replace: true })}
          />
        </>
      )}
      {isAsking && (
        <ThingPicker
          camera
          places
          label="Code or name of the place"
          check={holderProblem}
          onPick={(place) => {
            setChoosing(false);
            navigate(`/orders/${id}/receive/${lineId}?in=${place.code}`, { replace: true });
          }}
        />
      )}
    </Section>
  );
}

interface StepProps {
  order: Order;
  line: OrderLine;
  into: Thing | null;
  /** The name, once someone has changed it. */
  typed: string | undefined;
  suggested: string;
  onName: (name: string) => void;
  onDone: (code: string, note: string) => Promise<void>;
}

interface UnitDraft {
  product: Product | null;
  typeName: string;
  vendor: string;
  model: string;
  partNumbers: string;
  identifiers: string;
  serialNumber: string;
}

const EMPTY: UnitDraft = { product: null, typeName: '', vendor: '', model: '', partNumbers: '', identifiers: '', serialNumber: '' };
const UNIT_FIELDS: readonly ConfirmField[] = ['serialNumber', 'identifier'];
const TYPE_FIELDS: readonly ConfirmField[] = ['product', 'name', 'vendor', 'model', 'partNumber'];

function apply(draft: UnitDraft, { field, value, product }: Proposal, isWanted: boolean): UnitDraft {
  switch (field) {
    case 'product':
      return { ...draft, product: isWanted ? product! : null };
    case 'identifier':
      return { ...draft, identifiers: (isWanted ? addLine : removeLine)(draft.identifiers, value) };
    case 'partNumber':
      return { ...draft, partNumbers: (isWanted ? addLine : removeLine)(draft.partNumbers, value) };
    case 'name':
    case 'serialNumber':
    case 'vendor':
    case 'model': {
      const key = field === 'name' ? 'typeName' : field;
      return isWanted || draft[key] === value ? { ...draft, [key]: isWanted ? value : '' } : draft;
    }
  }
  return draft;
}

/** One asset. The next one starts with a new copy of this. */
function Unit({ order, line, into, typed, suggested, onName, onDone }: StepProps) {
  const [draft, setDraft] = useDraft<UnitDraft>('unit', { ...EMPTY, product: line.product });
  // Once the type has a name, that says more than the text on the receipt.
  const name = typed ?? (draft.product || draft.typeName.trim() ? '' : suggested);
  const [requestId] = useDraft('unit request', crypto.randomUUID());
  const checked = useRef<string>(undefined);
  const [taken, setTaken] = useState<Thing>();
  const [hint, setHint] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const { busy, error, run } = useAction();
  const { unnamed } = useDefaultName('asset', typeOf({ ...draft, name }));
  const change = (next: Partial<UnitDraft>) => setDraft((before) => ({ ...before, ...next }));
  const label = useLabelPhotos({
    fields: line.product ? UNIT_FIELDS : [...UNIT_FIELDS, ...TYPE_FIELDS],
    onDecide: (proposal, isWanted) => setDraft((before) => apply(before, proposal, isWanted)),
    submit: 'Receive',
    ...(line.product && { needs: ['serialNumber'] as const }),
  });

  useEffect(() => {
    if (!isTouch()) field.current?.focus();
  }, []);

  /** The same readers as for a photo say what the barcode is. */
  const scanned = async (code: string) => {
    setTaken(undefined);
    const box = { x: 0, y: 0, width: 0, height: 0 };
    const { findings } = await api.readLabel('detect', [{ text: code, format: '', box }]).catch(() => ({ findings: [] }));
    const serial = findings.find((finding) => finding.field === 'serialNumber')?.value;
    const isPart = [...(line.product?.partNumbers ?? []), ...findings.flatMap((each) => (each.field === 'partNumber' ? [each.value] : []))].some(
      (value) => plainNumber(value) === plainNumber(code),
    );
    if (!serial && isPart) return setHint(`${code} is the part number, which every unit shares. Scan the serial number.`);
    setHint(undefined);
    change({ serialNumber: serial ?? code });
    root.current?.querySelector<HTMLElement>('.entry button')?.focus();
  };

  const link = (thing: Thing) =>
    run(async () => {
      await api.link(order.id, line.id, thing.code);
      await onDone(thing.code, `${thing.name}, was already here`);
    });
  const receive = (serialNumber: string, isAnother = false) =>
    run(async () => {
      if (!into) throw new Error('Choose a place first.');
      const numbers = JSON.stringify([serialNumber, draft.identifiers]);
      if (!isAnother && checked.current !== numbers) {
        for (const number of [serialNumber, ...linesOf(draft.identifiers)]) {
          const same = number && (await api.scan(number)).find((thing) => isUnitNumberOf(number, thing));
          if (same) return setTaken(same);
        }
      }
      checked.current = numbers;
      const { code } = await api.receive(order.id, line.id, {
        as: 'asset',
        name,
        parent: into.code,
        serialNumber,
        identifiers: linesOf(draft.identifiers),
        product: typeToSave({ ...draft, name }),
      }, requestId);
      await keepPhotos(code, label.photos);
      await onDone(code, serialNumber || 'No serial number');
    });

  const isHere = taken && line.arrivals.some(({ code }) => code === taken.code);
  return (
    <div class="unit" ref={root}>
      <h2>
        Number {line.received + 1} of {line.quantity}
      </h2>
      {label.panel}
      <PickerEntry.Provider
        value={{
          field,
          text: draft.serialNumber,
          onText: (serialNumber) => {
            change({ serialNumber });
            setTaken(undefined);
          },
          onEnter: (serialNumber) => void receive(serialNumber),
        }}
      >
        <ScanPanel label="Serial number" button="Receive" onCode={scanned} />
      </PickerEntry.Provider>
      {hint && <Notice tone="warn">{hint}</Notice>}
      <Problem text={error} />
      {taken && (
        <Notice tone="warn">
          <p>{isHere ? 'You have already received this one.' : 'This number is already in binventory. Is it the same thing?'}</p>
          <ul class="rows">
            <ThingRow thing={taken} />
          </ul>
          <div class="buttons">
            {!isHere && (
              <button type="button" class="primary" disabled={busy} onClick={() => link(taken)}>
                Yes, link it
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => receive(draft.serialNumber, true)}>
              No, it is another one
            </button>
          </div>
        </Notice>
      )}
      <button type="button" class="link" disabled={busy || draft.serialNumber !== ''} onClick={() => receive('')}>
        It has no serial number
      </button>
      <Field label="Name">
        <input type="text" autocomplete="off" placeholder={unnamed} value={name} onInput={(event) => onName(event.currentTarget.value)} />
      </Field>
      <Field label="Other numbers of this unit" hint="One per line, such as a MAC address.">
        <textarea
          rows={Math.max(1, linesOf(draft.identifiers).length)}
          spellcheck={false}
          value={draft.identifiers}
          onInput={(event) => change({ identifiers: event.currentTarget.value })}
        />
      </Field>
      {!line.product && <ProductFields draft={{ ...draft, name }} onChange={change} />}
    </div>
  );
}

/** Adds to a consumable that is here, or starts a new one. */
function Supply({ order, line, into, typed, suggested, onName, onDone }: StepProps) {
  const name = typed ?? suggested;
  const open = line.quantity - line.received;
  const [amount, setAmount] = useDraft('amount', open);
  const [requestId] = useDraft('supply request', crypto.randomUUID());
  const [target, setTarget] = useState<{ code: string; name: string } | undefined>(line.arrivals.find(({ type }) => type === 'consumable'));
  const { busy, error, run } = useAction();
  const { unnamed } = useDefaultName('consumable', null);
  const quantity = Math.min(amount, open);
  const receive = (input: Parameters<typeof api.receive>[2], to: string) =>
    run(async () => {
      const { code } = await api.receive(order.id, line.id, input, requestId);
      await onDone(code, `${quantity} added to ${to.trim() || defaultName({ type: 'consumable', code, product: null })}`);
    });
  return (
    <>
      <Section title="How many arrived?">
        <Stepper label="amount" value={quantity} onChange={setAmount} />
      </Section>
      {target ? (
        <div class="buttons">
          <button
            type="button"
            class="primary"
            disabled={busy}
            onClick={() => receive({ as: 'restock', thing: target.code, quantity }, target.name)}
          >
            Add {quantity} to {target.name}
          </button>
          <button type="button" onClick={() => setTarget(undefined)}>
            Add to something else
          </button>
        </div>
      ) : (
        <>
          <Section title="Add to one you have">
            <ThingPicker
              camera
              label="Name, code or barcode"
              check={(thing) => (thing.type === 'consumable' ? null : { text: 'Only a consumable has a quantity.' })}
              onPick={setTarget}
            />
          </Section>
          <Section title="Or start a new one">
            <Field label="Name">
              <input type="text" autocomplete="off" placeholder={unnamed} value={name} onInput={(event) => onName(event.currentTarget.value)} />
            </Field>
            <button
              type="button"
              class="primary wide"
              disabled={busy || !into}
              onClick={() => into && receive({ as: 'consumable', name, parent: into.code, quantity }, name)}
            >
              {into ? `Add ${quantity} to ${into.name}` : 'Choose a place first'}
            </button>
          </Section>
        </>
      )}
      <Problem text={error} />
    </>
  );
}
