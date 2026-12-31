import { useStore } from '@aislop/frontend/store';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { pieceLabel } from '../../shared/amazon.js';
import { completeCode, isNamedBy, readId } from '../../shared/codes.js';
import { isNvidiaBox } from '../../shared/label-rules.js';
import { lotLabel, wholeYear, type Lot } from '../../shared/lots.js';
import { holderProblem } from '../../shared/move.js';
import { MAX_NAME } from '../../shared/names.js';
import type { Order, OrderLine } from '../../shared/orders.js';
import { sizeName } from '../../shared/printers.js';
import type { Thing } from '../../shared/types.js';
import { readPpid, unitKey } from '../../shared/units.js';
import { api } from '../api.js';
import { forAccount } from '../account-storage.js';
import { ConfirmButton } from '../confirm-button.js';
import { ask } from '../dialog.js';
import { takeDraft, watchDraft } from '../draft-storage.js';
import { ThingPicker } from '../finder.js';
import { groupFlowUnits, productCode } from '../flow-photos.js';
import { useAction } from '../hooks.js';
import { own, useOwn } from '../server.js';
import { useReloadLoss } from '../reload.js';
import { LotFields, newLot } from '../lot-fields.js';
import { PackagePhoto } from '../lot-stock.js';
import { Icon, ThingIcon } from '../icons.js';
import { PhotoButton } from '../photo-button.js';
import { NameField } from '../name-field.js';
import { usePrinting } from '../printing/jobs.js';
import { SizeChoice, useLabelLength } from '../printing/label.js';
import { PrinterPicker, usePrinter } from '../printing/picker.js';
import { createReceipt, type Receipt as PageState } from '../receive-order.js';
import { chooseBin, discardDelivery, found, key, productLines, reference, scan, selectProduct, submit, takeNext, target, useDeliveries, useReceiving, type Draft, type Flow, type Receipt, type Update } from '../receiving.js';
import { navigate } from '../router.js';
import { ScanPanel } from '../scanner.js';
import { cleanCode } from '../scanning/codes.js';
import { useDelivery } from '../scanning/delivery.js';
import { listenForScans } from '../scanning/keys.js';
import { arrival, Field, Name, Names, Notice, PendingPage, PickerEntry, Problem, tick, useTitle } from '../ui.js';
import { BinColors } from './edit.js';

const page = '[&_.field]:block [&_.lot-precision_input]:min-h-0! [&_details]:mt-3 [&_p]:wrap-anywhere [&_section]:mt-3 pointer-coarse:[&_.button]:min-h-touch pointer-coarse:[&_button]:min-h-touch pointer-coarse:[&_input:not([type=file])]:min-h-touch pointer-coarse:[&_summary]:min-h-touch';
const line = 'flex items-center justify-between gap-2';

const title = (line: OrderLine) => line.product?.name || line.description;
const counted = (line: OrderLine) => line.arrivals[0]?.type === 'consumable';
const left = (line: OrderLine) => line.quantity - line.received;
const sum = (receipts: Receipt[]) => receipts.reduce((n, entry) => n + entry.quantity, 0);

export function FlowPage({ id }: { id: number }) {
  const { data: order, error, reload, gone } = useOwn(own(['delivery', id], () => api.order(id)));
  const queued = useDeliveries().has(id);
  const action = useAction();
  useTitle(`Receive · ${order?.seller ?? 'Order'}`);
  if (gone && queued) return (
    <main>
      <Problem text={action.error ?? error} />
      <button type="button" disabled={action.busy} onClick={() => void action.run(async () => {
        if (!await ask({ question: 'Discard this delivery?', note: 'Unsent entries and photos on this device will be lost.', yes: 'Discard' })) return;
        await discardDelivery(id);
        navigate('/orders', { replace: true });
      })}>Discard delivery</button>
    </main>
  );
  if (!order) return <PendingPage error={error} />;
  return <Receiving order={order} refresh={reload} />;
}

interface Props {
  order: Order;
  flow: Flow;
  update: Update;
  chain: ReturnType<typeof createReceipt>;
  entry: NonNullable<PageState['draft']['delivery']>;
}

function Receiving({ order, refresh }: { order: Order; refresh: () => Promise<void> }) {
  const { flow, update, storageError, failure, retry } = useReceiving(order);
  const { data: overview, error: placesError } = useOwn(own(['delivery places'], api.overview));
  const [chain] = useState(() => createReceipt(order.id));
  const { draft, step, choosing, error } = useStore(chain.store);
  useLayoutEffect(() => chain.leave, [chain]);
  useLayoutEffect(() => { if (flow) chain.queued(flow); }, [flow]);
  const entry = draft.delivery ?? {};
  const changing = choosing || !!entry.bin;
  const [scanningPrinter, setScanningPrinter] = useState(false);
  const finished = step === 'summary';
  const where = flow?.bin;
  const path = `/orders/${order.id}`;
  useEffect(() => {
    if (flow) navigate(`${path}/receive${where ? `?in=${where.code}` : ''}`, { replace: true });
  }, [where?.code, !!flow]);
  if (!flow || !overview) return <PendingPage error={storageError ?? placesError} />;
  const props = { order, flow, update, chain, entry };
  const place = overview.places.find((place) => place.id === where?.id);
  const current = flow.jobs[0];
  const addingBin = flow.jobs.some((job) => job.kind === 'bin');
  const choosingBin = changing || addingBin;
  const done = () => {
    if (!flow.jobs.length && !flow.checks.length) chain.finish();
  };
  const pick = (bin: Thing) => update((flow) => chooseBin(flow, bin), chain.closePicker);
  const enter = async (code: string, binOnly = false) => {
    const label = completeCode(code, location.host);
    const id = label ?? readId(code);
    const named = id && (overview.places.find((place) => isNamedBy(id, place)) ?? overview.hiddenBins?.find((place) => isNamedBy(id, place)));
    if (named && named.type !== 'asset') {
      const issue = holderProblem(named);
      if (issue) {
        chain.choose(true);
        return update((flow) => { flow.note = issue.text; });
      }
      return pick(named);
    }
    if (binOnly) return update((flow) => {
      flow.next = null;
      flow.note = 'Scan a bin label or enter the quantity by hand.';
    });
    if (id && /^(bin|loc)-/i.test(id)) {
      chain.choose(true);
      return update((flow) => { flow.note = 'Choose the new bin before scanning more.'; });
    }
    const typed = code.trim().toLowerCase();
    if (overview.places.some(({ type, name }) => type !== 'asset' && name.toLowerCase() === typed)) {
      chain.choose(true);
      return update((flow) => { flow.note = `${code.trim()} is the name of a place. Choose it in the list or scan its label.`; });
    }
    await update(await scan(order, label ?? code, flow));
  };
  return (
    <main class={page}>
      <header class={`min-h-touch wrap-anywhere text-quiet ${line}`}>
        <a class="inline-flex min-h-touch items-center" href={path}>{order.seller ?? 'Order'} · {order.orderNumber ?? order.id}</a>
        {where && !finished && (
          <button type="button" class="flex-none" disabled={!!current || !!flow.checks.length} onClick={done}>Finish</button>
        )}
      </header>
      <Problem text={error} />
      {storageError && (
        <Notice tone="bad">{storageError} <button type="button" onClick={() => void update()}>Try again</button></Notice>
      )}
      {finished ? (
        <>
          <h1>Received this time · {sum(flow.done)}</h1>
          <Progress {...props} />
          <Summary {...props} />
          <div class="buttons">
            <button type="button" onClick={chain.resume}>Keep receiving</button>
            <button type="button" class="primary" disabled={!!current || !!flow.checks.length} onClick={async () => {
              const pending = entry.serial || entry.entered?.amount || entry.batch || entry.bin;
              if (pending && !await ask({ question: 'Discard the unfinished entry?', yes: 'Discard', no: 'Keep it' })) return;
              await chain.end(update, () => navigate(path));
            }}>Back to order</button>
          </div>
        </>
      ) : !where || choosingBin ? (
        <Destination {...props} onPick={pick} onCancel={chain.closePicker} adding={addingBin} />
      ) : (
        <>
          <div class={`flow-bin [position:sticky] top-(--inset-top) z-2 mt-2 rounded-md border-l-[5px] border-label bg-surface px-3 py-2 shadow-[0_0_0_0.4rem_var(--ground)] desk:top-0 ${line}`}>
            {place ? <ThingIcon thing={place} decorative /> : <Icon name="bin" />}
            <div class="min-w-0 flex-1">
              <small>Receiving into</small>
              <h1 class="m-0 text-[1.5rem] [&_.words]:mr-0 [&_.words]:line-clamp-2 [&_.words]:wrap-anywhere [&_.name-tag]:block"><Name of={place ? reference(place) : where} /></h1>
            </div>
            <button type="button" class="flex-none px-2" onClick={() => chain.choose(true)}>Change bin</button>
          </div>
          <Progress {...props} />
        </>
      )}
      {!finished && where && (
        <div hidden={choosingBin}>
          <Capture {...props} enter={enter} paused={scanningPrinter || choosingBin} />
        </div>
      )}
      {current && (
        <Notice tone={failure ? 'warn' : 'good'}>
          {failure ? (
            <>
              <p>{failure} Still on this device.</p>
              <button type="button" onClick={() => { retry(); void refresh(); }}>Try again</button>
              {(current.kind === 'photo' || current.kind === 'print') && (
                <button type="button" onClick={async () => {
                  await update((state) => { state.jobs = state.jobs.filter((job) => job.key !== current.key); });
                  retry();
                }}>Skip {current.kind === 'photo' ? 'photo' : 'label'}</button>
              )}
            </>
          ) : current.kind === 'photo' ? 'Reading labels on this device…' : `Saving… ${flow.jobs.length} pending`}
        </Notice>
      )}
      {flow.note && <p role="status" class="flow-note py-2 text-quiet"><Names text={flow.note} /></p>}
      {flow.checks.length > 0 && (
        <section>
          <h2>Check before receiving · {flow.checks.length}</h2>
          {flow.checks.map((draft) => <Review key={draft.key} {...props} draft={draft} />)}
        </section>
      )}
      {!finished && where && !changing && (
        <>
          {flow.done.length > 0 && <Recent {...props} entries={flow.done} />}
          <Printing {...props} onScanning={setScanningPrinter} />
        </>
      )}
    </main>
  );
}

function Destination({ flow, update, adding, onPick, onCancel, entry, chain }: Props & {
  adding: boolean;
  onPick: (thing: Thing) => Promise<void>;
  onCancel: () => void;
}) {
  const { bin } = entry;
  const { data, error } = useOwn(own(['new bin', bin?.parent], () => api.detail(bin!.parent!)), undefined, bin?.parent ?? false);
  const inside = data && reference(data.thing);
  const [choosing, setChoosing] = useState(false);
  return (
    <>
      <header class="section-head">
        <h1>{bin ? 'New bin' : 'Receive into which bin?'}</h1>
        {!bin && !adding && <button type="button" onClick={() => chain.delivery({ bin: { key: key(), name: '', color: null } })}><Icon name="add" />New bin</button>}
      </header>
      {flow.bin && <p>Current bin: <Name of={flow.bin} /> {!adding && <button type="button" class="link" onClick={onCancel}>Cancel</button>}</p>}
      {!adding && (bin ? (
        <>
          <NameField label="Bin name" value={bin.name} maxLength={MAX_NAME} unnamed="Bin" onChange={(name) => chain.delivery({ bin: { ...bin, name } })} />
          <BinColors value={bin.color} onChange={(color) => chain.delivery({ bin: { ...bin, color } })} />
          <Problem text={error} />
          <p>{inside ? <>In <Name of={inside} /></> : 'On its own'} · <button type="button" class="link" onClick={() => setChoosing(!choosing)}>
            {choosing ? 'Cancel' : 'Choose a place'}
          </button></p>
          {choosing && <ThingPicker places camera label="Place for the new bin" check={holderProblem} onPick={(place) => {
            chain.delivery({ bin: { ...bin, parent: place.id } });
            setChoosing(false);
          }} />}
          <div class="buttons">
            <button type="button" onClick={() => { chain.choose(true); chain.delivery({ bin: undefined }); }}>Existing bin</button>
            <button type="button" class="primary" disabled={choosing || (!!bin.parent && !inside)} onClick={() => {
              void update((flow) => {
                if (!flow.jobs.some((job) => job.kind === 'bin')) flow.jobs.push({ kind: 'bin', name: bin.name, parent: inside?.id ?? null, binColor: bin.color, key: bin.key });
              });
            }}>Create and use bin</button>
          </div>
        </>
      ) : <ThingPicker places binsFirst camera label="Code or name of the bin" check={holderProblem} onPick={onPick} />)}
    </>
  );
}

function Progress({ order, flow }: Props) {
  const lines = order.lines.map((line) => (
    <li key={line.id} class="mt-3">
      <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 wrap-anywhere">
        <strong>{line.description}</strong>
        <span class="text-quiet tabular-nums">{line.received} of {line.quantity} in · <b class="text-ink">{left(line)} left</b></span>
      </div>
      <progress class="mt-1 block h-[0.6rem] w-full accent-good" value={line.received} max={line.quantity} aria-label={line.description} />
    </li>
  ));
  const list = <ul class="flow-lines" aria-label="Order progress">{lines}</ul>;
  if (lines.length <= 2) return list;
  const last = order.lines.find(({ id }) => id === flow.done[0]?.line);
  return (
    <details>
      <summary>{last ? `${title(last)} · ${last.received} in · ${left(last)} left` : `${lines.length} lines · ${order.lines.reduce((n, line) => n + left(line), 0)} left`}</summary>
      {list}
    </details>
  );
}

function Capture({ order, flow, update, enter, paused, chain, entry }: Props & { enter: (text: string, binOnly?: boolean) => Promise<void>; paused: boolean }) {
  const { entered, selected = 0, byQuantity, batch, serial = '' } = entry;
  const field = useRef<HTMLInputElement>(null);
  useReloadLoss(!!serial && 'the serial number or bin code you typed');
  const setBatch = (batch: typeof entry.batch) => chain.delivery({ batch });
  const lines = order.lines.filter((line) => line.arrivals[0]?.type !== 'asset' && left(line) > 0);
  const quantityOnly = order.lines.every((line) => counted(line) || !left(line));
  const quantity = lines.length > 0 && (byQuantity || quantityOnly);
  const [report, forget] = useDelivery((code) => enter(code, quantity));
  useLayoutEffect(() => {
    if (!quantity || paused) return void forget();
    return listenForScans(report);
  }, [quantity, paused, report, forget]);
  const single = lines.length === 1 ? lines[0] : lines.find((line) => line.id === selected);
  const amount = entered && entered.line === single?.id ? entered.amount : '';
  const valid = Number.isSafeInteger(Number(amount)) && Number(amount) > 0 && single && Number(amount) <= left(single);
  const food = batch && batch.line === single?.id ? batch.lot : null;
  const changeLot = (lot: Lot) => single && setBatch({ line: single.id, lot });
  if (quantity) return (
    <form class="flow-quantity mt-3 wrap-anywhere" onSubmit={(event) => {
      event.preventDefault();
      if (!valid || !single || !entered || flow.jobs.length) return;
      void update((state) => {
        if (state.jobs.length) return;
        takeNext(state, flow);
        submit(state, {
          ...target(flow, order), line: single.id, key: entered.key, serial: '', extra: '', quantity: Number(amount),
          ...(food && { foodLot: { number: food.number.trim(), kind: food.kind, date: wholeYear(food.date) } }),
        }, undefined, single.received);
      });
    }}>
      {lines.length > 1 && <LinePicker lines={lines} line={selected} choose={(selected) => chain.delivery({ selected })} />}
      <div class="beside">
        <Field label={`Quantity${single ? ` · ${title(single)}` : ''}`}>
          <input type="number" min="1" inputMode="numeric" value={amount} disabled={!single}
            onInput={(e) => single && chain.amount(single.id, e.currentTarget.value)} />
        </Field>
        {single && (
          <button type="button" onClick={() => chain.amount(single.id, String(left(single)))}>
            All {left(single)}
          </button>
        )}
      </div>
      {single && Number(amount) > left(single) && <Notice tone="warn">Only {left(single)} left. Check the quantity.</Notice>}
      {single && (
        <>
          <label class="mt-2 flex min-h-touch cursor-pointer items-center gap-2">
            <input type="checkbox" class={tick} checked={!!food} onChange={() => setBatch(food ? undefined : { line: single.id, lot: newLot(true) })} />
            New food batch
          </label>
          {food && (
            <>
              <LotFields key={single.id} lot={food} onChange={changeLot} />
              <PackagePhoto key={`photo-${single.id}`} lot={food} food onChange={changeLot} submit="Receive quantity" />
            </>
          )}
        </>
      )}
      <div class="buttons">
        <ConfirmButton question={food ? `Receive ${amount}?` : undefined} class="primary" type="submit" disabled={!valid || !!flow.jobs.length}>Receive quantity</ConfirmButton>
        {!quantityOnly && <button type="button" onClick={() => chain.delivery({ byQuantity: false })}>Back to scanning</button>}
      </div>
    </form>
  );
  return (
    <div class="group mt-4 grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] gap-x-2 [&_.camera]:col-span-full [&_.camera]:mb-2 [&_.camera]:rounded-md [&_.camera-open]:mb-2 [&_.camera-open]:rounded-md [&_.entry]:col-span-full [&_.entry_button]:flex-none [&_.entry_button]:rounded-none [&_.entry_button]:rounded-r-md [&_.entry_input]:rounded-none [&_.entry_input]:rounded-l-md [&_.link]:justify-self-start [&_.scan-panel]:contents [&_video]:aspect-auto [&_video]:h-[clamp(10rem,35svh,19rem)]">
      <PickerEntry.Provider value={{ field, text: serial, onText: (serial) => chain.delivery({ serial }), onEnter: (text) => {
        report([cleanCode(text)]);
        chain.delivery({ serial: '' });
      } }}>
        <ScanPanel paused={paused} label="Serial number or bin code" button="Receive" onCode={async (code, sightings) => {
          if (!sightings) return enter(code);
          const piece = pieceLabel(code);
          const product = productCode(code);
          const isKnown = readPpid(code) !== null || isNvidiaBox(code);
          if (!piece && !product && !isKnown && !/^S.{2}/.test(code)) return enter(code);
          const units = await groupFlowUnits(sightings);
          const unit = units.find(({ serialNumber, identifiers, partNumbers }) => {
            if (piece) return identifiers.includes(piece.identifier);
            if (product) return identifiers.some((id) => pieceLabel(id)) && partNumbers.includes(product);
            return isKnown ? unitKey(code) === unitKey(serialNumber) || identifiers.includes(code) : code === `S${serialNumber}`;
          });
          if (!unit) return enter(code);
          await update((state) => found(state, order, [unit], target(flow, order), takeNext(state, flow)));
        }} />
      </PickerEntry.Provider>
      <PhotoButton class="relative col-start-2 row-start-1 mb-2 overflow-hidden rounded-md group-has-[.camera]:row-start-3 group-has-[.camera]:mt-2" multiple inputLabel="Photos of labels" onFiles={(files) => update((state) => {
        const next = takeNext(state, flow);
        files.forEach((file, index) => state.jobs.push({ kind: 'photo', key: key(), file, next: index ? null : next, ...target(flow, order) }));
      })}>
        Photos
      </PhotoButton>
      {lines.length > 0 && <button type="button" class="link" onClick={() => chain.delivery({ byQuantity: true })}>Receive by quantity</button>}
    </div>
  );
}

function LinePicker({ lines, line, choose }: { lines: OrderLine[]; line: number | null; choose: (id: number) => void }) {
  return (
    <Field label="Order line">
      <select aria-label="Order line" value={line ?? 0} onChange={(event) => choose(Number(event.currentTarget.value))}>
        <option value="0">Choose a line</option>
        {lines.map((each, index) => (
          <option key={each.id} value={each.id}>{index + 1}. {each.description} · {left(each)} left</option>
        ))}
      </select>
    </Field>
  );
}

function Review({ order, flow, update, draft }: Props & { draft: Draft }) {
  const { existing } = draft;
  const piece = !draft.serial && pieceLabel(draft.extra);
  const storage = forAccount(`review:${order.id}:${draft.key}`);
  const [pending] = useState(() => new Map<string, [string, unknown]>());
  const patch = (change: Partial<Draft>) => {
    const edits = Object.entries(change);
    for (const edit of edits) pending.set(edit[0], edit);
    return update((state) => {
      const item = state.checks.find((item) => item.key === draft.key);
      if (item) Object.assign(item, change);
    }, () => {
      for (const edit of edits) if (pending.get(edit[0]) === edit) pending.delete(edit[0]);
    });
  };
  useLayoutEffect(() => {
    const kept = takeDraft<Partial<Draft>>(storage);
    if (kept) void patch(kept);
    return watchDraft(storage, () => pending.size ? Object.fromEntries(pending.values()) : undefined);
  }, [storage]);
  const lines = draft.productCode ? productLines(order.lines, draft.productCode) : piece ? [] : order.lines;
  const line = lines.find(({ id }) => id === draft.line);
  const valid = line && (draft.quantity === null ? (draft.serial.trim() || piece) && !counted(line) : line.arrivals[0]?.type !== 'asset' && draft.quantity > 0 && Number.isInteger(draft.quantity))
    && (draft.quantity ?? 1) <= left(line);
  const decide = (receive: boolean) => update((state) => {
    const index = state.checks.findIndex((item) => item.key === draft.key);
    if (index === -1) return;
    const [item] = state.checks.splice(index, 1);
    if (receive) submit(state, { ...item!, version: order.version! }, existing?.thing.id, line?.received);
  });
  return (
    <div class="flow-review mt-2 rounded-md border-2 border-warn bg-surface p-3 wrap-anywhere [&_.field]:mt-4 [&_p:first-child]:mt-0">
      {piece && <p><strong>{piece.gtin ? 'GS1 label' : 'Transparency label'}</strong><br />{piece.identifier}</p>}
      {draft.productCode && <p>{line && <strong>{line.description} · </strong>}{draft.productCode}</p>}
      {existing ? (
        <p><Name of={existing.thing} /> is already here. Link it without moving it{existing.parent && <> from <Name of={existing.parent} /></>}?</p>
      ) : (
        <>
          {draft.problem ? <p><Names text={draft.problem} /></p>
            : piece ? !draft.productCode && <p>Scan the product barcode or ASIN.</p>
            : <p>Check the numbers.</p>}
          <small>Into <Name of={draft.into} /></small>
          {flow.bin && flow.bin.id !== draft.into.id && (
            <button type="button" class="link" onClick={() => void patch({ into: flow.bin! })}>Use current bin</button>
          )}
        </>
      )}
      {lines.length > 0 && (lines.length > 1 || !line) && <LinePicker lines={lines} line={draft.line} choose={(line) => void patch({ line })} />}
      {piece ? null : draft.quantity === null ? (
        existing ? <p>{existing.serialNumber || draft.serial}</p> : (
          <>
            <Field label="Serial number">
              <input defaultValue={draft.serial} onInput={(event) => void patch({ serial: event.currentTarget.value })} />
            </Field>
            <Field label="Other numbers · one per line">
              <textarea rows={1} defaultValue={draft.extra} onInput={(event) => void patch({ extra: event.currentTarget.value })} />
            </Field>
          </>
        )
      ) : (
        <Field label="Quantity">
          <input type="number" min={1} defaultValue={draft.quantity} onInput={(event) => void patch({ quantity: Number(event.currentTarget.value) })} />
        </Field>
      )}
      {line && !left(line) && <p>Nothing left on this line. <a href={`/orders/${order.id}/edit`}>Check the order</a></p>}
      {draft.foodLot && <p>New food batch · {lotLabel({ ...draft.foodLot, quantity: draft.quantity! })}</p>}
      <div class="buttons">
        {flow.loose && piece && !draft.productCode && draft.into.id === flow.bin?.id && (
          <button type="button" onClick={() => void update((state) => {
            const item = state.checks.find((item) => item.key === draft.key);
            if (item && state.loose) selectProduct(state, order, state.loose, item.into, item);
          })}>This is {flow.loose}</button>
        )}
        <button type="button" class="primary" disabled={!valid} onClick={() => void decide(true)}>{existing ? 'Link to order' : 'Confirm and receive'}</button>
        <button type="button" onClick={() => void decide(false)}>Skip</button>
      </div>
    </div>
  );
}

function Recent({ entries, flow, update, summary }: Props & { entries: Receipt[]; summary?: boolean }) {
  return (
    <section class={summary ? 'mt-0!' : undefined}>
      {!summary && <h2>Received this time · {sum(entries)}</h2>}
      <ul class="arrivals">
        {entries.map(({ key: request, serialNumber, quantity, parent, thing, status, piece }) => (
          <li key={request} class={`${arrival} pt-1! pb-2!`}>
            <a class="no-underline hover:underline min-[40rem]:max-[56rem]:flex min-[40rem]:max-[56rem]:flex-wrap min-[40rem]:max-[56rem]:items-baseline min-[40rem]:max-[56rem]:gap-x-4 min-[40rem]:max-[56rem]:gap-y-1" href={`/${thing.code}`}>
              {serialNumber || piece || <><Name of={thing} /> × {quantity}</>}
              <small class="text-good">
                {status === 'linked' ? 'Linked' : 'Received'}
                {(piece || (summary && serialNumber)) && <> · <Name of={thing} /></>}
                {!summary && parent && <> · <Name of={parent} /></>}
              </small>
            </a>
            <button type="button" class="link flex-none px-2" disabled={flow.jobs.some((job) => job.kind === 'undo' && job.receipt === request)}
              onClick={() => void update((state) => {
                if (state.done.some((entry) => entry.key === request) && !state.jobs.some((job) => job.kind === 'undo' && job.receipt === request)) {
                  state.jobs.push({ kind: 'undo', receipt: request, key: key() });
                }
              })}>Undo</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Summary(props: Props) {
  const { done } = props.flow;
  const bins = new Map(done.map(({ parent }) => [parent?.id, parent]));
  return (
    <>
      {[...bins].map(([id, bin]) => {
        const entries = done.filter((receipt) => receipt.parent?.id === id);
        return (
          <section key={id} class="flow-group wrap-anywhere">
            <h2>{bin ? <Name of={bin} /> : 'Not in a bin'} · {sum(entries)}</h2>
            <Recent {...props} entries={entries} summary />
          </section>
        );
      })}
    </>
  );
}

function Printing({ flow, update, onScanning }: Props & { onScanning: (active: boolean) => void }) {
  const [savedLength, setLength] = useLabelLength();
  const length = flow.print ?? savedLength;
  const [open, setOpen] = useState(false);
  const active = open || !!flow.print;
  const { overview: data, error, load: reload } = usePrinting(active);
  const picker = usePrinter(data, {
    reload,
    initialId: flow.printerId ?? (flow.print ? 0 : undefined),
    onChoose: (printer) => void update((state) => {
      state.printerId = printer.id;
      const job = state.jobs[0];
      if (job?.kind === 'print' && !data?.printers.some(({ id }) => id === job.printerId)) job.printerId = printer.id;
    }),
  });
  const { printer } = picker;
  const media = printer?.media === '2x1' ? '2 × 1 in' : sizeName(length);
  const printed = flow.jobs.some((job) => job.kind === 'print' && job.thing.id === flow.bin!.id);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Labels · {flow.print ? printer ? `${media} for each item · ${printer.name}` : 'Choose a printer' : 'Off'}</summary>
      {(!error || data) && <PrinterPicker {...picker} onScanning={onScanning} />}
      {error && <><Problem text={error} /><button type="button" onClick={reload}>Try again</button></>}
      {printer?.media === 'tape' && <SizeChoice length={length} onLength={(value) => {
        setLength(value);
        void update((flow) => { if (flow.print) flow.print = value; });
      }} />}
      <div class="ticks">
        <label>
          <input type="checkbox" checked={!!flow.print} disabled={!flow.print && !printer} onChange={() => void update((flow) => {
            flow.print = flow.print ? null : length;
            if (printer) flow.printerId = printer.id;
          })} />
          Print a label for each item I receive
        </label>
      </div>
      <button type="button" disabled={printed || !printer} onClick={() => void update((state) => {
        if (printer && !state.jobs.some((job) => job.kind === 'print' && job.thing.id === flow.bin!.id)) {
          state.jobs.push({ kind: 'print', key: key(), thing: flow.bin!, length, printerId: printer.id });
        }
      })}>Print bin label</button>
    </details>
  );
}
