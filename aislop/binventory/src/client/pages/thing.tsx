import { createPortal } from 'preact';
import { useEffect, useState } from 'preact/hooks';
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
import type { FileInfo, FileKind, Level, Product, State, Thing, ThingDetail, ThingNote } from '../../shared/types.js';
import { isBin, isGone, isPart, isShelf, isUsedUp, LEVELS } from '../../shared/types.js';
import { AddPicksDialog, AddToPicks, canAddToPicks } from '../add-to-picks.js';
import { AmmoCase } from '../ammo.js';
import { api, NoConnection, Refused } from '../api.js';
import { Attributes } from '../attributes.js';
import { ConfirmButton } from '../confirm-button.js';
import { CurrencySelect } from '../currency.js';
import { DateHint } from '../date-hint.js';
import { ask, Dialog, useContent } from '../dialog.js';
import { FactoryLoginPanel } from '../factory-login.js';
import { PlaceHint } from '../hints.js';
import { Suggestions } from '../suggestions.js';
import { ago, describeType, formatDate, parsePrice, STATE_NAMES, today } from '../format.js';
import { useAction, useDraft, usePendingSaves, useRepeatedSave } from '../hooks.js';
import { useReloadLoss } from '../reload.js';
import { ThingIcon } from '../icons.js';
import { SelectItems } from '../item-actions.js';
import { LendButton, LendDialog, LoanPanel } from '../loans.js';
import { LotStock } from '../lot-stock.js';
import { ManualReminder, ThingManuals } from '../manuals.js';
import { sayAdded } from '../moved.js';
import { blankNote, completeNote, criticalNote, NoteFields, noteOf } from '../notes.js';
import { queries } from '../server.js';
import { More, useListPosition, usePages, usePortion } from '../pages.js';
import { PhotoButton } from '../photo-button.js';
import { shrinkPhoto } from '../photos.js';
import { FileList } from '../pictures.js';
import { AddedLabels, PrintDialog } from '../printing/jobs.js';
import { Drawings, drawsShelvesOf, Reach } from '../rack.js';
import { RackPhotos } from '../rack-photo.js';
import { BinDrawing } from '../slots.js';
import { SplitDialog } from '../split-dialog.js';
import { changeName, DrawerReach, Drawers, OrganizerDialog } from '../drawers.js';
import { Compartments } from '../compartments.js';
import { isFrame } from '../../shared/drawers.js';
import { ScanTile } from '../scan3d/viewer.js';
import { ScriptOffer } from '../script-offer.js';
import { Share } from '../share.js';
import { stowAgain } from '../stow-again.js';
import { tagPatch, TagPicker } from '../tags.js';
import { isUnsaved, tryAgain, useTally } from '../tally.js';
import { sayUsedUp } from '../used-up.js';
import { useRoomy } from '../wide/use-wide.js';
import { AddDialog } from './edit.js';
import { Badges, Choice, Facts, Field, History, isPlace, Names, Notice, PendingPage, Problem, Section, Stepper, Tag, ThingList, useTitle, Whereabouts, type Fact } from '../ui.js';
import { CountForm, shownCount } from '../count-stock.js';
import { ForWriters, isOwn, mayMove, useMayWrite } from '../rights.js';

type Act = (work: () => Promise<unknown>) => Promise<void>;

interface ThingPageProps {
  code: string;
  more: HTMLLIElement | null;
  showInside?: boolean;
  /** Names what to mark on a shelf. */
  marked?: string | undefined;
}

export function ThingPage({ code, showInside = true, marked, more }: ThingPageProps) {
  const key = `thing:${code}`;
  const { data, error: loadError, reload, pages, busy: isLoadingMore, next } = usePages(key, queries.thingPages(code), true);
  const longHistory = (data?.historyTotal ?? 0) >= PAGE_SIZE;
  const recent = usePortion(key, data?.history ?? [], 20);
  useListPosition(key, pages, longHistory);
  const { busy, error, run } = useAction();
  const pick = useRepeatedSave('pick');
  const undoNote = useRepeatedSave('undo-note');
  const undoCorrection = useRepeatedSave('undo-correction');
  const saveTags = useRepeatedSave('tags');
  const undoTags = useRepeatedSave('undo-tags');
  const [editing, setEditing] = useDraft<ThingNote | null>('note', null);
  const [isPrinting, setPrinting] = useState(false);
  const [splitting, setSplitting] = useState<ThingDetail>();
  const [organizing, setOrganizing] = useState<ThingDetail>();
  const [lending, setLending] = useState<ThingDetail>();
  const [counting, setCounting] = useState<Thing>();
  const [isAdding, setAdding] = useDraft('adding', false);
  const [picking, setPicking] = useState(false);
  const roomy = useRoomy();
  const writes = useMayWrite();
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
  const latest = data.history.find((event) => event.thing.id === thing.id);
  const isCorrection = latest?.type === 'counted' && !latest.detail.correctionUndone &&
    (latest.detail.previousQuantity ?? latest.detail.previousEstimate ?? latest.detail.previousLot) !== undefined;
  const noteChange = latest?.detail.noteChange;
  const tagChange = latest?.detail.tagChange;
  const notes = (critical: boolean) => thing.notes?.filter((note) => note.critical === critical).map((note) => (
    <div key={note.id} class={`my-3 grid gap-2 rounded-md p-4 wrap-anywhere ${critical ? criticalNote : 'border border-line bg-surface'}`} role={critical ? 'alert' : undefined}>
      <header class="flex items-center justify-between gap-2">
        <strong>{critical ? 'Critical note' : 'Note'}</strong>
        {!loan && writes && <button class="link" type="button" onClick={() => setEditing(note)}>Edit note</button>}
      </header>
      <p class="m-0 whitespace-pre-wrap">{note.text}</p>
      {note.ai && <small><b>AI</b> · {note.model}</small>}
    </div>
  ));
  const isOut = isUsedUp(thing);
  const isRack = isShelf(thing);
  const holds = loan ? thing.holdsThings : isRack || !holderProblem(thing);
  const isDrawn = drawsShelvesOf(thing, data.racks);
  const reach = !loan && !isOut && data.racks?.[0] && !isRack && !isDrawn && <Reach thing={thing} rack={data.racks[0]} />;
  const drawBin = showInside && thing.split;
  const canAdjust = !loan && thing.type === 'consumable' && !isGone(thing.state);
  const canCount = canAdjust && !thing.lots && !isOut && shownCount(thing) !== null;
  const contents = data.contents.filter((inside) => !inside.slot && !inside.drawer && (!isDrawn || !isShelf(inside)));
  const showContents = showInside && holds && (contents.length > 0 || (isPlace(thing) && !isDrawn && !thing.split && !isFrame(thing) && !thing.grid));
  const newHint = writes && isPlace(thing) && data.hint === null && <PlaceHint thing={thing} hint={null} />;
  const compact = !roomy && isBin(thing) && !isFrame(thing) && !thing.grid;
  const suggestions = !loan && !isOut && !!data.suggestions?.length && <Suggestions rows={data.suggestions} />;
  const rack = <>
    {!drawBin && reach}
    {!loan && data.racks?.[0] && reach && <RackPhotos key={thing.id} rack={data.racks[0]} thing={thing} marked={marked} />}
  </>;
  const description = <>
    {thing.description && <p class="whitespace-pre-line wrap-anywhere">{thing.description}</p>}
    {notes(false)}
  </>;
  const layout = writes && <>
    {data.splitVersion && !isFrame(thing) && !thing.grid && (
      <button type="button" onClick={() => setSplitting(data)}>{thing.split ? 'Change split' : 'Split bin'}</button>
    )}
    {data.splitVersion && !thing.split && !thing.grid && !thing.hideWhenEmpty && (
      <button type="button" onClick={() => setOrganizing(data)}>{changeName(thing) ?? 'Make an organizer'}</button>
    )}
  </>;
  const secondary = <>
    <LendButton detail={data} busy={busy || Boolean(tally && isUnsaved(tally))} onLend={setLending} />
    <button type="button" onClick={() => setPrinting(true)}>Print</button>
    {data.hasPlaces && !thing.hidden && (
      <a class="button" href={`/labels?in=${thing.code}`}>Print inside</a>
    )}
    {writes && <a class="button" href={`/${thing.code}/edit`}>Edit</a>}
  </>;
  const tags = <TagPicker tags={thing.tags} busy={busy} links
    change={loan || !writes ? undefined : (tags) => act(() => saveTags((key) => api.update(thing.id, tagPatch(thing.tags, tags), key)))} />;

  return (
    <main>
      {!loan && <Whereabouts thing={thing} links />}
      <header class="share-head">
        <h1>
          {thing.elevation && <b class="elevation">{thing.elevation}</b>}
          {placedName(thing)}
        </h1>
        {!loan && writes && <button type="button" class="flex-none px-3" onClick={() => setEditing({ id: 0, ...blankNote })}>Add note</button>}
        <Share title={placedName(thing)} path={`/${thing.code}`} />
      </header>
      {notes(true)}
      <p class="title-line">
        <Tag code={thing.code} />
        {thing.oldCode && <small>Old code {thing.oldCode}</small>}
        {!loan && <Badges thing={thing} mobility={false} notes={false} />}
        {!loan && <DateHint place={thing} />}
        {!thing.tags?.length && tags}
      </p>
      <p class="kind flex flex-wrap items-center gap-x-2 gap-y-1">
        <ThingIcon thing={thing} decorative />
        {describeType(thing)}
        {thing.hidden && <b>Empty and hidden</b>}
        {!loan && !isOut && thing.parent && !isPart(thing) && <small class="basis-full">Last seen here {ago(thing.lastSeenAt)}</small>}
      </p>
      {!!thing.tags?.length && tags}
      {loan ? <LoanPanel key={loan.id} detail={data} loan={loan}>{newHint}</LoanPanel> : !isOut && <Sighting thing={thing} />}
      {latest?.type === 'returned' && latest.detail.fromDrawer && (
        <Notice tone="warn">Returned loose. Previous position: {latest.detail.fromDrawer}.</Notice>
      )}
      {!isBin(thing) && suggestions}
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
      {showInside && thing.binLook === 'ammo' && <AmmoCase bin={thing} />}
      {showInside && thing.grid && <Compartments data={data} refresh={reload} marked={marked} />}
      {!loan && !isOut && <DrawerReach {...data} />}
      {!compact && rack}
      {!compact && description}
      <Problem text={error} reveal />
      {!loan && writes && <ScriptOffer thing={thing.code} />}

      {!loan && (
        <div class={compact ? 'buttons [&>*]:grow [&>*]:px-2' : 'buttons'}>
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
          {canCount && (
            <button type="button" disabled={busy || Boolean(tally && isUnsaved(tally))} onClick={() => setCounting(thing)}>Count</button>
          )}
          {holds && (
            <a class={`button ${isPlace(thing) ? 'primary' : ''}`} href={`/stow/${thing.code}`}>
              {isPlace(thing) ? 'Stow here' : 'Put something in it'}
            </a>
          )}
          {!compact && newHint}
          {writes && holds && isPlace(thing) && (
            <button type="button" onClick={() => setAdding(true)}>
              New item
            </button>
          )}
          {holds && thing.contentCount > 0 && (
            <a class="button" href={`/count/${thing.code}`}>
              Count
            </a>
          )}
          {!compact && layout}
          {!isPart(thing) && !isOut && mayMove(thing) && (
            <a class="button" href={`/move?from=${thing.code}`}>
              Move
            </a>
          )}
          {!isGone(thing.state) && thing.type === 'asset' && thing.state !== 'in_use' && (
            <button type="button" disabled={busy} onClick={() => act(() => pick((key) => api.pick(thing.id, { inUse: true }, key)))}>
              Mark in use
            </button>
          )}
          {!compact && secondary}
          {canAdjust && isCorrection && latest.detail.left === thing.quantity && isOwn(latest.actorId ?? null) && (
            <button type="button" disabled={busy} onClick={() => act(() => undoCorrection((key) => api.undoCorrection(thing.id, latest.id, key)))}>
              Undo count correction
            </button>
          )}
          {writes && latest && noteChange && noteChange !== 'undone' && (
            <button type="button" disabled={busy} onClick={() => act(() => undoNote((key) => api.note(thing.id, { undo: latest.id }, key)))}>
              {noteChange === 'removed' ? 'Undo note removal' : noteChange === 'added' ? 'Undo new note' : 'Undo note edit'}
            </button>
          )}
          {writes && latest && tagChange && !tagChange.undone && (
            <button type="button" disabled={busy} onClick={() => act(() => undoTags((key) => api.undoTags(thing.id, latest.id, key)))}>
              {tagChange.household ? 'Undo in this space' : 'Undo tag change'}
            </button>
          )}
          {!compact && <AddToPicks things={[thing]} />}
          {compact && more && createPortal(<>
            <strong class="block truncate">{placedName(thing)}</strong>
            <div class="buttons">
              {newHint}
              {layout}
              {secondary}
              {canAddToPicks(thing) && <button type="button" onClick={() => setPicking(true)}>Add to pick list</button>}
            </div>
          </>, more)}
        </div>
      )}
      {!loan && <AddedLabels on={thing.id} />}
      {isPlace(thing) && data.hint && <PlaceHint thing={thing} hint={data.hint} />}
      <ThingManuals data={data} />

      {canAdjust && thing.lots && <LotStock thing={thing} busy={busy} />}

      {drawBin && <BinDrawing bin={thing} contents={data.contents} inside={data.slotContents ?? []} marked={marked} />}
      {showInside && <Drawings thing={thing} racks={data.racks} marked={marked} />}
      {!loan && isRack && data.racks?.[0] && <RackPhotos key={thing.id} rack={data.racks[0]} thing={thing} marked={marked} />}
      {showContents && (
        <Section
          title={isRack ? 'Levels' : thing.toolbox ? 'Top compartment' : thing.split || thing.organizer ? 'Loose in the bin' : 'Inside'}
          action={!isRack && <>
            <small class={compact ? 'font-condensed' : undefined}>{thing.lastCountedAt ? `Counted ${ago(thing.lastCountedAt)}` : 'Never counted'}</small>
            {!loan && <SelectItems things={contents} />}
          </>}
        >
          {contents.length > 0 ? (
            <ThingList things={contents} showPath={false} canTake={!loan} open={(inside) => `/${inside.code}?in=${thing.code}`} />
          ) : (
            <p class="empty">{data.hint ? 'No items recorded here.' : 'Nothing in here yet.'}</p>
          )}
        </Section>
      )}
      {drawBin && reach}
      {compact && description}
      {compact && rack}
      {isBin(thing) && suggestions}
      {!isPlace(thing) && <Facts facts={factsOf(thing)} />}
      {!loan && !isPlace(thing) && data.attributes && <Attributes thing={thing} values={data.attributes} version={data.version} refresh={reload} />}
      {data.hasFactoryLogin && <FactoryLoginPanel key={data.version} id={thing.id} />}
      {!isPlace(thing) && ((!loan && writes) || data.orders.length > 0) && <Orders thing={thing} orders={data.orders} busy={busy} act={act} />}
      {!isPlace(thing) && ((!loan && writes) || data.files.length > 0 || data.scan) && (
        <Files id={thing.id} files={data.files} scan={data.scan && thing.product && { ...data.scan, name: productName(thing.product) }} busy={busy} act={act} />
      )}
      {!loan && !isOut && !isPlace(thing) && <Liquidate thing={thing} data={data} busy={busy} act={act} />}
      <Section title="History">
        <History events={longHistory ? data.history : recent.rows} about={thing.id} />
        {longHistory ? <More total={data.historyTotal!} shown={data.history.length} busy={isLoadingMore} onMore={next} /> : recent.more}
      </Section>
      {isPrinting && <PrintDialog thing={thing} onClose={() => setPrinting(false)} />}
      {editing && (
        <Dialog title={editing.id ? 'Edit note' : 'Add note'} onClose={() => setEditing(null)}>
          {(close, finish) => <NoteForm thing={thing.id} note={editing} close={close} finish={finish} />}
        </Dialog>
      )}
      {splitting && <SplitDialog data={splitting} refresh={reload} onClose={() => setSplitting(undefined)} />}
      {organizing && <OrganizerDialog data={organizing} refresh={reload} onClose={() => setOrganizing(undefined)} />}
      {counting && (
        <Dialog title={`Count ${tagged(counting)}`} onClose={() => setCounting(undefined)}>
          {(close, finish) => <CountForm thing={counting} cancel={close} finish={(saved) => {
            finish();
            sayUsedUp(saved);
            void act(() => Promise.resolve());
          }} />}
        </Dialog>
      )}
      {lending && <LendDialog detail={lending} onClose={() => setLending(undefined)} />}
      {picking && <AddPicksDialog things={[thing]} close={() => setPicking(false)} />}
      {isAdding && (
        <AddDialog into={thing} offer={(added[0] && openingOf(added[0])) ?? 'asset'} onAdded={(things) => {
          setAdded(things);
          if (things.some((each) => !isUsedUp(each))) sayAdded(things);
        }} onUndone={() => setAdded([])} onClose={() => setAdding(false)} />
      )}
    </main>
  );
}

function NoteForm({ thing, note, close, finish }: { thing: string; note: ThingNote; close: () => void; finish: () => void }) {
  const [draft, setDraft] = useDraft('note-fields', note);
  const save = useRepeatedSave('save-note');
  const { busy, error, run } = useAction();
  const { id, text, critical, ai, model = '' } = draft;
  const dirty = text !== note.text || critical !== note.critical || ai !== note.ai || (ai && model !== note.model);
  useContent({ isUnsaved: dirty, isSending: busy });
  const submit = (remove: boolean) => run(async () => {
    if (remove && !await ask({ question: 'Remove this note?', yes: 'Remove note' })) return;
    await save((key) => api.note(thing, remove ? { id, remove } : { ...(id && { id }), ...noteOf(draft) }, key));
    finish();
  });
  return (
    <form class="form" onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
      <NoteFields note={draft} change={(next) => setDraft({ ...next, id })} />
      <Problem text={error} reveal />
      <div class="buttons">
        <button class="primary" type="submit" disabled={busy || !completeNote(draft)}>Save note</button>
        <button type="button" disabled={busy} onClick={close}>Cancel</button>
        {!!id && <button class="danger" type="button" disabled={busy} onClick={() => submit(true)}>Remove note</button>}
      </div>
    </form>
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
type StockChange = { take: number; exact?: true } | { add: number } | { level: Level; restock: boolean };

function Stock({ thing, busy, act }: { thing: Thing; busy: boolean; act: Act }) {
  const [amount, setAmount] = useDraft('stock amount', 1);
  const save = useRepeatedSave('stock');
  const [retry, setRetry] = useDraft<StockChange | null>('stock retry', null);
  const [offline, setOffline] = useState(false);
  const change = (input: StockChange) => act(async () => {
    setOffline(false);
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
      setOffline('take' in input && failure instanceof NoConnection && !navigator.onLine);
      throw failure;
    }
  });
  useEffect(() => {
    if (!retry || !offline || busy) return;
    const resume = () => void change(retry);
    if (navigator.onLine) return resume();
    addEventListener('online', resume);
    return () => removeEventListener('online', resume);
  }, [retry, offline, busy]);
  if (retry) {
    const label = 'take' in retry ? `Take ${retry.take}` : 'add' in retry ? `Add ${retry.add}` : LEVEL_NAMES[retry.level];
    return <button type="button" disabled={busy} onClick={() => change(retry)}>Try again: {label}</button>;
  }
  if (isUsedUp(thing) && thing.parent) {
    return (
      <div class="stock mt-5 grid grid-cols-[1.3fr_1fr_1fr] gap-2">
        <button type="button" class="primary" disabled={busy} onClick={() => void stowAgain(thing)}>Stow</button>
      </div>
    );
  }
  const order = (level: Level) => LEVELS.indexOf(level);
  const levels = thing.quantity === null && (
    <div inert={busy}>
      <Choice
        label="How much is left?"
        value={thing.level!}
        options={LEVELS.map((level) => [level, LEVEL_NAMES[level]] as const)}
        onChange={(level) => change({ level, restock: order(level) < order(thing.level!) })}
      />
    </div>
  );
  if (levels && !thing.estimate) return levels;
  const tooMany = thing.quantity !== null && amount > thing.quantity;
  return (
    <>
      {levels}
      <div class="stock mt-5 grid grid-cols-[1.3fr_1fr_1fr] gap-2">
        <Stepper label="amount" value={amount} onChange={setAmount} />
        <button type="button" class="primary" disabled={busy || tooMany} onClick={() => change({ take: amount, ...(thing.quantity !== null && { exact: true }) })}>
          Take {amount}
        </button>
        <button type="button" disabled={busy} onClick={() => change({ add: amount })}>
          Add {amount}
        </button>
      </div>
      {tooMany && <Notice tone="warn">Only {thing.quantity} left. <ForWriters><a href={`/${thing.code}/edit`}>Correct count</a></ForWriters></Notice>}
    </>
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
  const target = ({ id, line }: ThingOrder) => `${thing.id}:${id}:${line}`;
  const save = usePendingSaves('unlink orders', orders.map(target));
  const writes = useMayWrite();
  if (orders.length === 0) {
    return thing.type === 'asset' ? (
      <p>
        <a href={`/orders?link=${thing.code}`}>Link to an order</a>
      </p>
    ) : null;
  }
  const unlink = async (order: ThingOrder) => {
    if (await ask({ question: `Unlink ${tagged(thing)} from its order?`, yes: 'Unlink' })) {
      void act(() => save(target(order), (key) => api.unlink(order.id, order.line, thing.id, 1, key)));
    }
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
          {writes && thing.type === 'asset' && (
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
  const writes = useMayWrite();
  const attach = (kind: FileKind) => (chosen: File[]) => act(async () => {
    for (const file of chosen) await api.attach(id, kind, file.name, await shrinkPhoto(file));
  });
  const detach = async (file: FileInfo) => {
    if (await ask({ question: `Delete ${file.name}?`, yes: 'Delete' })) void act(() => api.detach(file.id));
  };
  return (
    <Section title={writes ? 'Photos and receipts' : 'Photos'}>
      <FileList
        files={files.map((file) => ({ ...file, address: `/files/${file.id}`, caption: file.kind === 'receipt' ? 'Receipt' : 'Photo' }))}
        first={scan && <ScanTile name={scan.name} scan={scan} />}
        busy={busy}
        {...(writes && { onDelete: detach })}
      />
      <ForWriters><div class="buttons">
        <PhotoButton multiple disabled={busy} onFiles={attach('photo')}>Add a photo</PhotoButton>
        <PhotoButton multiple pdf disabled={busy} onFiles={attach('receipt')}>Add a receipt</PhotoButton>
      </div></ForWriters>
    </Section>
  );
}

function Liquidate({ thing, data, busy, act }: { thing: Thing; data: ThingDetail; busy: boolean; act: Act }) {
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState(DEFAULT_CURRENCY);
  const [date, setDate] = useState('');
  const [open, setOpen] = useState(thing.state === 'for_sale');
  const last = data.history.find((event) => event.thing.id === thing.id);
  const target = `${thing.id}:${thing.state}:${last?.id}`;
  const save = usePendingSaves('sale', [target]);
  useReloadLoss(!isGone(thing.state) && !!(price || date || currency !== DEFAULT_CURRENCY) && 'the sale details you entered');
  const finish = (state: Exclude<State, 'in_use'>) =>
    act(() => save(target, (key) =>
      api.liquidate(thing.id, { state, priceCents: state === 'sold' ? parsePrice(price, currency) : null, currency, on: date || today() }, key),
    ));

  if (!useMayWrite()) return isGone(thing.state) ? <Notice tone="warn">{STATE_NAMES[thing.state]}.</Notice> : null;
  if (isGone(thing.state)) {
    if (last?.type === 'liquidated' && last.detail.before?.state && last.detail.state === thing.state) {
      return (
        <Notice tone="warn">
          <p>
            {STATE_NAMES[thing.state]}.
            {last.from && <> Was in <Names text={tagged(last.from)} />{last.detail.fromCompartment && `, ${last.detail.fromCompartment}`}.</>}
          </p>
          <button type="button" disabled={busy} onClick={() => act(() => save(target, (key) => api.undoLiquidation(thing.id, last.id, key)))}>
            Undo
          </button>
        </Notice>
      );
    }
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
      <div class="buttons [&>span]:min-w-[5.75rem]">
        <ConfirmButton question="Sell?" disabled={busy} onClick={() => finish('sold')}>
          Sold
        </ConfirmButton>
        <ConfirmButton question="Give away?" disabled={busy} onClick={() => finish('given_away')}>
          Gave it away
        </ConfirmButton>
        <ConfirmButton question={thing.food ? `Throw out ${thing.quantity}?` : 'Throw out?'} disabled={busy} onClick={() => finish('thrown_out')}>
          Threw it out
        </ConfirmButton>
      </div>
    </details>
  );
}
