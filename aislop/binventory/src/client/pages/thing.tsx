import { useState } from 'preact/hooks';
import { clearAsin, pieceLabel } from '../../shared/amazon.js';
import { DEFAULT_CURRENCY, formatMoney } from '../../shared/money.js';
import { holderProblem } from '../../shared/move.js';
import { fullName, nameOfPlace, placedName, tagged } from '../../shared/names.js';
import { PAGE_SIZE } from '../../shared/pages.js';
import type { ThingOrder } from '../../shared/orders.js';
import type { Scan3d } from '../../shared/scan3d.js';
import { CheckSummary, Deadline } from '../return-checks.js';
import { otherNumbers, productName, withoutVendor } from '../../shared/products.js';
import { openingOf } from '../../shared/tree.js';
import type { FileInfo, FileKind, Level, Product, State, Thing, ThingDetail } from '../../shared/types.js';
import { isGone, isPart, isShelf, isUsedUp, LEVELS } from '../../shared/types.js';
import { AddToPicks } from '../add-to-picks.js';
import { api, Refused } from '../api.js';
import { Attributes } from '../attributes.js';
import { CurrencySelect } from '../currency.js';
import { DateHint } from '../date-hint.js';
import { ask } from '../dialog.js';
import { FactoryLoginPanel } from '../factory-login.js';
import { PlaceHint } from '../hints.js';
import { ago, describeType, formatDate, parsePrice, STATE_NAMES, today } from '../format.js';
import { useAction, useDraft, useLive, useRepeatedSave } from '../hooks.js';
import { useReloadLoss } from '../reload.js';
import { ThingIcon } from '../icons.js';
import { LendButton, LoanPanel } from '../loans.js';
import { LotStock } from '../lot-stock.js';
import { ManualReminder, ThingManuals } from '../manuals.js';
import { More, useListPosition, usePageCount, usePortion } from '../pages.js';
import { shrinkPhoto } from '../photos.js';
import { FileList } from '../pictures.js';
import { AddedLabels, PrintDialog } from '../printing/jobs.js';
import { Drawings, drawsShelvesOf, Reach } from '../rack.js';
import { BinDrawing } from '../slots.js';
import { SplitDialog } from '../split-dialog.js';
import { changeName, DrawerReach, Drawers, OrganizerDialog } from '../drawers.js';
import { Compartments } from '../compartments.js';
import { isFrame } from '../../shared/drawers.js';
import { ScanTile } from '../scan3d/viewer.js';
import { ScriptOffer } from '../script-offer.js';
import { stowAgain } from '../stow-again.js';
import { isUnsaved, tryAgain, useTally } from '../tally.js';
import { sayUsedUp } from '../used-up.js';
import { AddDialog } from './edit.js';
import { Badges, Choice, Facts, Field, History, isPlace, Name, Names, Notice, PendingPage, Problem, Section, Stepper, Tag, ThingList, useTitle, Whereabouts, type Fact } from '../ui.js';

type Act = (work: () => Promise<unknown>) => Promise<void>;

interface ThingPageProps {
  code: string;
  showInside?: boolean;
  /** Names what to mark on a shelf. */
  marked?: string | undefined;
}

export function ThingPage({ code, showInside = true, marked }: ThingPageProps) {
  const key = `thing:${code}`;
  const pages = usePageCount(key, true);
  const { data, error: loadError, reload } = useLive(() => api.detail(code, pages.current), [code]);
  const longHistory = (data?.historyTotal ?? 0) >= PAGE_SIZE;
  const recent = usePortion(key, data?.history ?? [], 20);
  useListPosition(key, pages.current, longHistory);
  const { busy, error, run } = useAction();
  const pick = useRepeatedSave('pick');
  const [isPrinting, setPrinting] = useState(false);
  const [splitting, setSplitting] = useState<ThingDetail>();
  const [organizing, setOrganizing] = useState<ThingDetail>();
  const [isAdding, setAdding] = useDraft('adding', false);
  const [added, setAdded] = useState<Thing[]>([]);
  const { thing, tally } = useTally(data?.thing);
  useTitle(thing ? fullName(thing) : code);
  if (!data || !thing) return <PendingPage error={loadError} />;

  const act: Act = (work) =>
    run(async () => {
      await work();
      await reload();
    });
  const { loan } = thing;
  const isOut = isUsedUp(thing);
  const isRack = isShelf(thing);
  const holds = loan ? thing.holdsThings : isRack || !holderProblem(thing);
  const isDrawn = drawsShelvesOf(thing, data.racks);
  const reach = !loan && !isOut && data.racks?.[0] && !isRack && !isDrawn && <Reach thing={thing} rack={data.racks[0]} />;
  const drawBin = showInside && thing.split;
  const canAdjust = !loan && thing.type === 'consumable' && !isGone(thing.state);
  const contents = data.contents.filter((inside) => !inside.slot && !inside.drawer && (!isDrawn || !isShelf(inside)));
  const showContents = showInside && holds && (contents.length > 0 || (isPlace(thing) && !isDrawn && !thing.split && !isFrame(thing) && !thing.grid));
  const newHint = isPlace(thing) && data.hint === null && <PlaceHint thing={thing} hint={null} />;

  return (
    <main>
      {!loan && <Whereabouts thing={thing} links />}
      <h1>
        {thing.elevation && <b class="elevation">{thing.elevation}</b>}
        {placedName(thing)}
      </h1>
      <p class="title-line">
        <Tag code={thing.code} />
        {thing.oldCode && <small>Old code {thing.oldCode}</small>}
        {!loan && <Badges thing={thing} mobility={false} />}
        {!loan && <DateHint place={thing} />}
      </p>
      <p class="kind">
        <ThingIcon thing={thing} decorative />
        {describeType(thing)}
        {!loan && !isOut && thing.parent && !isPart(thing) && <small>Last seen here {ago(thing.lastSeenAt)}</small>}
      </p>
      {loan ? <LoanPanel key={loan.id} detail={data} loan={loan}>{newHint}</LoanPanel> : !isOut && <Sighting thing={thing} />}
      {canAdjust && tally?.problem && tally.sent && (
        <Notice tone="warn">
          {tally.sent.by < 0 ? 'Take' : 'Stow'} {Math.abs(tally.sent.by)}: {tally.problem}{' '}
          <button type="button" disabled={tally.isSending} onClick={() => tryAgain(thing.id)}>Try again</button>
        </Notice>
      )}
      {canAdjust && !thing.lots && (
        <Stock thing={thing} busy={busy || Boolean(tally && isUnsaved(tally))} act={act} />
      )}
      {showInside && isFrame(thing) && <Drawers data={data} refresh={reload} marked={marked} />}
      {showInside && thing.grid && <Compartments data={data} refresh={reload} marked={marked} />}
      {!loan && !isOut && <DrawerReach {...data} />}
      {!drawBin && reach}
      {thing.description && <p class="description">{thing.description}</p>}
      <Problem text={error} reveal />
      {!loan && <ScriptOffer thing={thing.code} />}

      {!loan && (
        <div class="buttons">
          {thing.state === 'in_use' && thing.parent && (
            <button
              type="button"
              class="primary"
              disabled={busy}
              onClick={() => act(() => api.move(thing.id, { from: thing.parent, fromState: thing.state, to: thing.parent }))}
            >
              Put back in <Names text={nameOfPlace(thing.path)!} />
            </button>
          )}
          {holds && (
            <a class={`button ${isPlace(thing) ? 'primary' : ''}`} href={`/stow/${thing.code}`}>
              {isPlace(thing) ? 'Stow here' : 'Put something in it'}
            </a>
          )}
          {newHint}
          {holds && isPlace(thing) && (
            <button type="button" onClick={() => setAdding(true)}>
              New item
            </button>
          )}
          {holds && thing.contentCount > 0 && (
            <a class="button" href={`/count/${thing.code}`}>
              Count
            </a>
          )}
          {data.splitVersion && !isFrame(thing) && !thing.grid && (
            <button type="button" onClick={() => setSplitting(data)}>{thing.split ? 'Change split' : 'Split bin'}</button>
          )}
          {data.splitVersion && !thing.split && !thing.grid && (
            <button type="button" onClick={() => setOrganizing(data)}>{changeName(thing) ?? 'Make an organizer'}</button>
          )}
          {!isPart(thing) && !isOut && (
            <a class="button" href={`/move?from=${thing.code}`}>
              Move
            </a>
          )}
          {!isGone(thing.state) && thing.type === 'asset' && thing.state !== 'in_use' && (
            <button type="button" disabled={busy} onClick={() => act(() => pick((key) => api.pick(thing.id, { inUse: true }, key)))}>
              Mark in use
            </button>
          )}
          <LendButton detail={data} busy={busy || Boolean(tally && isUnsaved(tally))} />
          <button type="button" onClick={() => setPrinting(true)}>
            Print
          </button>
          {data.hasPlaces && (
            <a class="button" href={`/labels?in=${thing.code}`}>
              Print inside
            </a>
          )}
          <a class="button" href={`/${thing.code}/edit`}>
            Edit
          </a>
          <AddToPicks things={[thing]} />
        </div>
      )}
      {!loan && added.some((each) => !isUsedUp(each)) && (
        <Notice tone="good">
          {added.map((each, index) => (
            <span key={each.id}>
              {index > 0 && ', '}
              <a href={`/${each.code}`}>
                <Name of={each} />
              </a>
            </span>
          ))}{' '}
          {added.length === 1 ? 'is' : 'are'} in here now.
        </Notice>
      )}
      {!loan && <AddedLabels on={thing.id} />}
      {isPlace(thing) && data.hint && <PlaceHint thing={thing} hint={data.hint} />}
      <ThingManuals data={data} />

      {canAdjust && thing.lots && <LotStock thing={thing} busy={busy} />}

      {drawBin && <BinDrawing bin={thing} contents={data.contents} inside={data.slotContents ?? []} marked={marked} />}
      {showInside && <Drawings thing={thing} racks={data.racks} marked={marked} />}
      {showContents && (
        <Section
          title={isRack ? 'Levels' : thing.toolbox ? 'Top compartment' : thing.split || thing.organizer ? 'Loose in the bin' : 'Inside'}
          action={!isRack && <small>{thing.lastCountedAt ? `Counted ${ago(thing.lastCountedAt)}` : 'Never counted'}</small>}
        >
          {contents.length > 0 ? (
            <ThingList things={contents} showPath={false} canTake={!loan} open={(inside) => `/${inside.code}?in=${thing.code}`} />
          ) : (
            <p class="empty">{data.hint ? 'No items recorded here.' : 'Nothing in here yet.'}</p>
          )}
        </Section>
      )}
      {drawBin && reach}
      {!isPlace(thing) && <Facts facts={factsOf(thing)} />}
      {!loan && !isPlace(thing) && data.attributes && <Attributes thing={thing} values={data.attributes} version={data.version} refresh={reload} />}
      {data.hasFactoryLogin && <FactoryLoginPanel key={data.version} id={thing.id} />}
      {!isPlace(thing) && (!loan || data.orders.length > 0) && <Orders thing={thing} orders={data.orders} busy={busy} act={act} />}
      {!isPlace(thing) && (!loan || data.files.length > 0 || data.scan) && (
        <Files id={thing.id} files={data.files} scan={data.scan && thing.product && { ...data.scan, name: productName(thing.product) }} busy={busy} act={act} />
      )}
      {!loan && !isPlace(thing) && <Liquidate thing={thing} data={data} busy={busy} act={act} />}
      <Section title="History">
        <History events={longHistory ? data.history : recent.rows} about={thing.id} />
        {longHistory ? <More total={data.historyTotal!} shown={data.history.length} busy={busy} onMore={() => run(async () => {
          pages.current = Math.ceil(data.history.length / PAGE_SIZE) + 1;
          await reload();
        })} /> : recent.more}
      </Section>
      {isPrinting && <PrintDialog thing={thing} onClose={() => setPrinting(false)} />}
      {splitting && <SplitDialog data={splitting} refresh={reload} onClose={() => setSplitting(undefined)} />}
      {organizing && <OrganizerDialog data={organizing} refresh={reload} onClose={() => setOrganizing(undefined)} />}
      {isAdding && (
        <AddDialog into={thing} offer={(added[0] && openingOf(added[0])) ?? 'asset'} onAdded={setAdded} onUndone={() => setAdded([])} onClose={() => setAdding(false)} />
      )}
    </main>
  );
}

function Sighting({ thing }: { thing: Thing }) {
  if (thing.sighting === 'seen') return null;
  return (
    <Notice tone="warn">
      {thing.sighting === 'lost'
        ? 'Missed in two counts. This is the last place it was seen.'
        : 'Not seen in the last count here. Another miss marks it lost.'}
    </Notice>
  );
}

const LEVEL_NAMES: Record<Level, string> = { plenty: 'Plenty', low: 'Low', out: 'Out' };
type StockChange = { take: number } | { add: number } | { level: Level; restock: boolean };

function Stock({ thing, busy, act }: { thing: Thing; busy: boolean; act: Act }) {
  const [amount, setAmount] = useDraft('stock amount', 1);
  const save = useRepeatedSave('stock');
  const [retry, setRetry] = useDraft<StockChange | null>('stock retry', null);
  const change = (input: StockChange) => act(async () => {
    try {
      const saved = await save((key) => {
        if ('take' in input) return api.pick(thing.id, input, key);
        if ('add' in input) return api.restock(thing.id, input, key);
        const send = input.restock ? api.restock : api.pick;
        return send(thing.id, { level: input.level }, key);
      });
      setRetry(null);
      sayUsedUp(saved);
    } catch (failure) {
      setRetry(failure instanceof Refused ? null : input);
      throw failure;
    }
  });
  if (retry) {
    const label = 'take' in retry ? `Take ${retry.take}` : 'add' in retry ? `Add ${retry.add}` : LEVEL_NAMES[retry.level];
    return <button type="button" disabled={busy} onClick={() => change(retry)}>Try again: {label}</button>;
  }
  if (isUsedUp(thing) && thing.parent) {
    return (
      <div class="stock">
        <button type="button" class="primary" disabled={busy} onClick={() => void stowAgain(thing)}>Stow</button>
      </div>
    );
  }
  if (thing.quantity === null) {
    const order = (level: Level) => LEVELS.indexOf(level);
    return (
      <div inert={busy}>
        <Choice
          label="How much is left?"
          value={thing.level!}
          options={LEVELS.map((level) => [level, LEVEL_NAMES[level]] as const)}
          onChange={(level) => change({ level, restock: order(level) < order(thing.level!) })}
        />
      </div>
    );
  }
  return (
    <div class="stock">
      <Stepper label="amount" value={amount} onChange={setAmount} />
      <button type="button" class="primary" disabled={busy || thing.quantity === 0} onClick={() => change({ take: amount })}>
        Take {amount}
      </button>
      <button type="button" disabled={busy} onClick={() => change({ add: amount })}>
        Add {amount}
      </button>
    </div>
  );
}

export const numberFacts = (product: Product): Fact[] => [
  ['Part numbers', otherNumbers(product).filter((number) => !clearAsin(number)).join(', ')],
  ['ASIN', otherNumbers(product).filter(clearAsin).join(', ')],
];

const factsOfType = (product: Product): Fact[] => [
  ['Vendor', product.vendor],
  ['Type', [withoutVendor(product.name, product.vendor), product.model].filter(Boolean).join(', ')],
  ...numberFacts(product),
];

const factsOf = (thing: Thing): Fact[] => [
  ...(thing.product ? factsOfType(thing.product) : []),
  ['Serial number', thing.serialNumber || (thing.serialUnknown && 'Unknown')],
  ['Transparency', thing.identifiers.filter((value) => /^(?:AZ|ZA):/i.test(value) && pieceLabel(value)).join(', ')],
  ['GS1 unit', thing.identifiers.filter((value) => pieceLabel(value)?.gtin).join(', ')],
  ['Other numbers', thing.identifiers.filter((value) => !pieceLabel(value)).join(', ')],
  ['Asset tag', thing.assetTag],
  ['Barcode', thing.barcode],
  ['Bought', thing.purchaseDate && formatDate(thing.purchaseDate)],
  ['Price', thing.priceCents === null ? null : formatMoney(thing.priceCents, thing.currency)],
  ['Seller', thing.seller],
  ['Sold for', thing.soldPriceCents === null ? null : formatMoney(thing.soldPriceCents, thing.soldCurrency)],
  [STATE_NAMES[thing.state], thing.disposedOn && formatDate(thing.disposedOn)],
];

function Orders({ thing, orders, busy, act }: { thing: Thing; orders: ThingOrder[]; busy: boolean; act: Act }) {
  if (orders.length === 0) {
    return thing.type === 'asset' ? (
      <p>
        <a href={`/orders?link=${thing.code}`}>Link to an order</a>
      </p>
    ) : null;
  }
  const unlink = async ({ id, line }: ThingOrder) => {
    if (await ask({ question: `Unlink ${tagged(thing)} from its order?`, yes: 'Unlink' })) void act(() => api.unlink(id, line, thing.id, 1));
  };
  return (
    <Section title={orders.length === 1 ? 'Order' : 'Orders'}>
      {orders.map((order) => (
        <div key={order.line}>
          <Facts
            facts={[
              ['Order', <a href={`/orders/${order.id}`}>{order.orderNumber ?? 'Without a number'}</a>],
              ['Seller', order.seller],
              ['Bought', order.purchaseDate && formatDate(order.purchaseDate)],
              ['Return by', order.check && <Deadline date={order.check.returnBy} />],
              ['Test result', order.check && <CheckSummary check={order.check} />],
              ['Price', order.unitMinor !== null && order.currency && formatMoney(order.unitMinor, order.currency)],
            ]}
          />
          {thing.type === 'asset' && (
            <button type="button" class="link" disabled={busy} onClick={() => unlink(order)}>
              Unlink from the order
            </button>
          )}
        </div>
      ))}
    </Section>
  );
}

interface FilesProps {
  /** Of the thing. */
  id: string;
  files: FileInfo[];
  /** Of its type, with the name of that. */
  scan?: (Scan3d & { name: string }) | null | undefined;
  busy: boolean;
  act: Act;
}

function Files({ id, files, scan, busy, act }: FilesProps) {
  const attach = (kind: FileKind) => async (event: Event & { currentTarget: HTMLInputElement }) => {
    const input = event.currentTarget;
    const chosen = [...(input.files ?? [])];
    await act(async () => {
      for (const file of chosen) await api.attach(id, kind, file.name, await shrinkPhoto(file));
    });
    input.value = '';
  };
  const detach = async (file: FileInfo) => {
    if (await ask({ question: `Delete ${file.name}?`, yes: 'Delete' })) void act(() => api.detach(file.id));
  };
  return (
    <Section title="Photos and receipts">
      <FileList
        files={files.map((file) => ({ ...file, address: `/files/${file.id}`, caption: file.kind === 'receipt' ? 'Receipt' : 'Photo' }))}
        first={scan && <ScanTile name={scan.name} scan={scan} />}
        busy={busy}
        onDelete={detach}
      />
      <div class="buttons">
        <label class="button">
          Add a photo
          <input type="file" accept="image/*" multiple disabled={busy} onChange={attach('photo')} />
        </label>
        <label class="button">
          Add a receipt
          <input type="file" accept="image/*,application/pdf" multiple disabled={busy} onChange={attach('receipt')} />
        </label>
      </div>
    </Section>
  );
}

function Liquidate({ thing, data, busy, act }: { thing: Thing; data: ThingDetail; busy: boolean; act: Act }) {
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState(DEFAULT_CURRENCY);
  const [date, setDate] = useState('');
  const [open, setOpen] = useState(thing.state === 'for_sale');
  useReloadLoss(!isGone(thing.state) && !!(price || date || currency !== DEFAULT_CURRENCY) && 'the sale details you entered');
  const finish = (state: Exclude<State, 'in_use'>) =>
    act(() =>
      api.liquidate(thing.id, { state, priceCents: state === 'sold' ? parsePrice(price, currency) : null, currency, on: date || today() }),
    );

  if (isGone(thing.state)) {
    return (
      <Notice tone="warn">
        {STATE_NAMES[thing.state]}. If that was a mistake, move it into a bin to bring it back.
      </Notice>
    );
  }
  return (
    <details class="liquidate" open={thing.state === 'for_sale'} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Sell or get rid of it</summary>
      <ManualReminder links={data} />
      <div class="buttons">
        {thing.state === 'for_sale' ? (
          <button type="button" disabled={busy} onClick={() => finish('stored')}>
            Keep it after all
          </button>
        ) : (
          <button type="button" disabled={busy} onClick={() => finish('for_sale')}>
            Mark to sell
          </button>
        )}
      </div>
      <div class="pair">
        <div class="money">
          <Field label="Sold for">
            <input
              type="text"
              inputMode="decimal"
              placeholder="0.00"
              value={price}
              onInput={(event) => setPrice(event.currentTarget.value)}
            />
          </Field>
          <CurrencySelect value={currency} onChange={setCurrency} />
        </div>
        <Field label="Date">
          <input type="date" value={date || (open ? today() : '')} onInput={(event) => setDate(event.currentTarget.value)} />
        </Field>
      </div>
      <div class="buttons">
        <button type="button" disabled={busy} onClick={() => finish('sold')}>
          Sold
        </button>
        <button type="button" disabled={busy} onClick={() => finish('given_away')}>
          Gave it away
        </button>
        <button type="button" disabled={busy} onClick={() => finish('thrown_out')}>
          Threw it out
        </button>
      </div>
    </details>
  );
}
