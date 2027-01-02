import type { PickEntry, PickList } from '../../shared/picks.js';
import type { Order } from '../../shared/orders.js';
import type { Hint } from '../../shared/hints.js';
import { SelectItems } from '../item-actions.js';
import { AddToPicks } from '../add-to-picks.js';
import { FactoryLoginPanel } from '../factory-login.js';
import { Attribution, HintResults, PlaceHint } from '../hints.js';
import { Suggestions } from '../suggestions.js';
import { LendButton, LoanPanel } from '../loans.js';
import { ManualReminder, ThingManuals, TypeManuals } from '../manuals.js';
import { More } from '../pages.js';
import { AssistantsSection } from '../pages/assistants.js';
import { HomeReminders } from '../pages/home.js';
import { HouseholdSection, InviteList } from '../pages/household.js';
import { OwnSignIn, RemovedPeople } from '../pages/household-sign-in.js';
import { WaitingInvoices } from '../pages/invoice.js';
import { LoanList } from '../pages/loans.js';
import { OrderList } from '../pages/orders.js';
import { PlacesPage } from '../pages/places.js';
import { TypesPage } from '../pages/types.js';
import { PairingCard } from '../pairing-fields.js';
import { FinishedPicks } from '../pick-finish.js';
import { OpenPicks } from '../pick-lists.js';
import { PickStops } from '../pick-stops.js';
import { FileList } from '../pictures.js';
import { ChooseScan, RemoveScan } from '../scan3d/adding.js';
import { ScanTile } from '../scan3d/viewer.js';
import { Jobs } from '../printing/jobs.js';
import { CheckedArrivals, ReturnAttention, lineCard } from '../return-checks.js';
import { TakeOrStow } from '../take-or-stow.js';
import { useTally } from '../tally.js';
import { TypeRows, Vendors } from '../type-list.js';
import { Facts, History, Section, ThingList, ThingRow } from '../ui.js';
import { Tree, TreePane } from '../wide/tree.js';
import { useWide } from '../wide/use-wide.js';
import { INVITES } from './answers.js';
import { Block, later, nothing } from './block.js';
import {
  ago, basement, beans, bin, cables, car, dayIn, detailOf, drill, garage, history, house, kitchen, lent, lentMember, lentPart, manual, milk, overview, product, products, put, screws,
  server, standing, rackOf, FRAMES, thing, types, usedUp,
} from './data.js';
import photo from './photo.svg';
import { SCAN } from './scan.js';

const things = [drill, server, screws, beans, milk, cables, manual, lent, lentPart, lentMember, thing('Old monitor', { state: 'for_sale' }), thing('Label maker', { sighting: 'lost' }), usedUp];
const marks = { heading: (name: string) => name, open: ({ code }: { code: string }) => `/${code}`, opened: server.id, lookInside: ({ code }: { code: string }) => `/${code}` };
const shelf = rackOf(FRAMES[0]!, 3);
const inHall = put(house, bin('Hall cupboard', { portable: false }))[0]!;
const found = [drill, server, screws, put(inHall, thing('Impact driver', { serialNumber: 'ID-7781204', assetTag: 'HOME-0003' }))[0]!, beans];
const places = [house, garage, basement, kitchen, car, cables, inHall, standing(shelf) as typeof cables, ...shelf.levels.map(({ level }) => level)];

const entry = (about: typeof drill, more: Partial<PickEntry> = {}): PickEntry =>
  ({ id: about.id, name: about.name, thing: about, requested: 1, gathered: 0, marker: null, markedBy: null, markedAt: null, revision: 1, ...more });
export const ENTRIES = [
  entry(drill, { gathered: 1, markedBy: 'Kim', markedAt: ago(0.1) }), entry(screws, { requested: 20 }), entry(cables), entry(server, { markedBy: 'Robin', markedAt: ago(0.2) }), entry(lent),
];
export const PICKS: PickList = {
  id: 1, name: 'Bring upstairs', createdBy: 'Kim', createdAt: ago(2), closedAt: null, revision: 1, entries: ENTRIES,
  finishes: [{ action: { kind: 'in_use' }, lines: ['Cordless drill is in use'], actor: 'Kim', finisher: 1, at: ago(1), marks: [{ name: drill.name, code: drill.code, quantity: 1, by: 'Kim', at: ago(1) }] }],
};

const PICTURE = { id: `..${photo}`, kind: 'photo' as const, name: 'photo.svg', contentType: 'image/svg+xml', size: 900 };
const HINT: Hint = { revision: '1', note: 'VGA cables, red trackball', empty: false, at: ago(5), actor: 'Kim', changed: true, photo: { ...PICTURE, at: ago(9), actor: 'Robin' } };

const unit = { id: drill.id, code: drill.code, name: drill.name, type: 'asset' as const, serialNumber: drill.serialNumber, serialUnknown: false, quantity: 1, path: drill.path, state: drill.state };
const ORDER: Order = {
  id: 1, seller: 'Example Surplus', orderNumber: '00-12345-67890', purchaseDate: dayIn(-12), paymentDate: null, returnBy: dayIn(4), billingAddress: null, shippingAddress: null,
  currency: 'USD', taxMinor: null, shippingMinor: null, totalMinor: 14_100, fees: [], files: [],
  lines: [{ id: 1, description: 'Cordless drill', quantity: 2, unitMinor: 7050, lineMinor: 14_100, product, received: 2, arrivals: [unit, unit] }],
  checks: [
    { arrival: 1, version: 'a', line: 1, units: [unit], result: 'untested', note: null, by: null, at: null },
    { arrival: 2, version: 'b', line: 1, units: [unit], result: 'problem', note: 'The chuck wobbles', by: 'Kim', at: ago(1) },
  ],
};

function Counted() {
  const { thing, tally } = useTally(screws);
  return <TakeOrStow thing={thing} tally={tally} />;
}

export const Lists = () => (
  <>
    <Block name="Things" wide><ThingList things={things} /></Block>
    {useWide() && (
      <>
        <Block name="Things, one line each" wide><ThingList things={things} dense={marks} /></Block>
        <Block name="Things in one place, one line each" wide><ThingList things={things.slice(0, 5)} showPath={false} canTake dense={marks} /></Block>
      </>
    )}
    <Block name="Things in a place, to take" wide><ThingList things={things.slice(0, 5)} showPath={false} canTake /></Block>
    <Block name="Things to choose from" wide><ThingList things={things.slice(0, 4)} showNumbers onChoose={nothing} /></Block>
    <Block name="Found by a number" wide><div class="home pane-list"><ThingList things={found} query="HOME" canTake dense={marks} /></div></Block>
    <Block name="Choices that do not fit" wide>
      <ul class="rows">
        <ThingRow thing={drill} onChoose={nothing} onAllow={nothing} problem={{ text: 'Cordless drill does not hold things.', allow: drill.code, open: drill.code }} />
        <ThingRow thing={lent} onChoose={nothing} problem={{ text: 'Tile saw has been lent to Robin.' }} />
        <ThingRow thing={cables} onChoose={nothing} note="Last stow" />
      </ul>
    </Block>
    {useWide() ? <Block name="Places"><Tree places={places} current={cables.id} /></Block> : <Block name="Places" wide><PlacesPage filter="" /></Block>}
    <Block name="Types by vendor" wide={!useWide()}>
      {useWide() ? (
        <TreePane name="Types" address="/types" current={product.vendor} action={<a class="button" href="/types/new">Add a type</a>}><Vendors types={types} current={product.vendor} /></TreePane>
      ) : <TypesPage url={new URL('/types', location.origin)} vendor={undefined} />}
    </Block>
    <Block name="Types" wide><TypeRows types={types} withVendor open={({ id }) => `/types/${id}`} opened={String(product.id)} /></Block>
    <Block name="History" wide><History events={history} opened={drill.id} /></Block>
    <Block name="Lent out" wide><LoanList loans={[lent, lentPart, lentMember]} opened={null} /></Block>
    <Block name="Pick list" wide><PickStops entries={ENTRIES} closed={false} pending={new Set([screws.id])} mark={nothing} open={nothing} /></Block>
    <Block name="Sent labels" wide><Jobs overview={overview} onChange={nothing} /></Block>
    <Block name="Arrivals to check" wide><ul class="order-lines"><li class={lineCard}><h3>{drill.name}</h3><CheckedArrivals order={ORDER} line={1} busy={false} unlink={later} /></li></ul></Block>
    <Block name="Invites" wide><InviteList rows={INVITES.rows} total={9} limit={4} setLimit={nothing} reload={nothing} revoke={later} /></Block>
    <Block name="Hints that match" wide><HintResults query="trackball" hits={[{ thing: cables, hint: HINT }]} unavailable={false} more={undefined} /></Block>
    <Block name="Pictures and files">
      <FileList onDelete={nothing} files={[
        { id: 'one', address: photo, name: 'Cable tote', contentType: 'image/svg+xml', caption: 'Photo' }, { id: 'two', address: photo, name: 'Lid', contentType: 'image/svg+xml', caption: 'Photo' },
        { id: 'three', address: photo, name: 'Receipt', contentType: 'application/pdf', caption: 'Receipt' },
      ]} />
    </Block>
    <Block name="3D scan of a type">
      <div class="[&_.files]:grid-cols-[repeat(2,minmax(0,10rem))]">
        <FileList files={[]} first={(
          <ScanTile name="Moth & Kettle Soup can" scan={SCAN}>
            <div class="flex flex-wrap gap-x-4"><ChooseScan choose={nothing} name="Moth & Kettle Soup can" scan={SCAN} /><RemoveScan product={1} scan={SCAN} /></div>
          </ScanTile>
        )} />
      </div>
      <div class="buttons"><ChooseScan choose={nothing} name="Moth & Kettle Soup can" /></div>
    </Block>
    <Block name="Facts"><Facts facts={[['Bought', 'Mar 14, 2025'], ['Price', '$419.00'], ['Seller', 'Example Surplus'], ['Serial number', server.serialNumber]]} /></Block>
    <Block name="More of a list"><More shown={50} total={214} onMore={nothing} /></Block>
    <Block name="Take and stow"><Counted /></Block>
    <Block name="Select items"><SelectItems things={things} /></Block>
    <Block name="Add to a pick list"><div class="ux-row"><AddToPicks things={[drill]} /><AddToPicks things={[drill]} compact /></div></Block>
  </>
);

export const Cards = () => (
  <>
    <Block name="Reminders" wide>
      <HomeReminders overview={{ places, loans: 2, dates: { past: 1, soon: 2 }, returns: { orders: 2, first: dayIn(4) }, lists: { low: 0, missing: 0, to_scan: 0, dates: 1, for_sale: 0, in_use: 0, unplaced: 0, gone: 0 } }} />
    </Block>
    <Block name="Return reminder"><div class="home-reminders"><ReturnAttention due={{ orders: 1, first: dayIn(0) }} /></div></Block>
    <Block name="Open pick lists"><div class="home-reminders"><OpenPicks /></div></Block>
    <Block name="Invoices from papers"><WaitingInvoices /></Block>
    <Block name="Orders">
      <OrderList address={(id) => `/orders/${id}`} orders={[
        { id: 1, seller: 'Example Surplus', orderNumber: 'EX-1001', purchaseDate: dayIn(-3), currency: 'USD', totalMinor: 5800, description: 'Network card', lines: 2, quantity: 3, received: 1 },
      ]} />
    </Block>
    <Block name="Lent"><LoanPanel detail={detailOf(lent)} loan={lent.loan!}><a class="button" href="/loans">All loans</a></LoanPanel></Block>
    <Block name="Lent in part, overdue"><LoanPanel detail={detailOf(lentPart)} loan={lentPart.loan!}>{null}</LoanPanel></Block>
    <Block name="Lend"><LendButton detail={detailOf(drill, { lendVersion: '1' })} busy={false} onLend={nothing} /></Block>
    <Block name="Hint with a photo"><PlaceHint thing={cables} hint={HINT} /></Block>
    <Block name="Suggestion">
      <Suggestions rows={[{
        id: 'example', version: 'example', thing: cables.id, current: cables, source: 'Rack photo',
        at: Date.now(), kind: 'name', value: 'Network cables',
      }]} />
    </Block>
    <Block name="Hint, was empty"><PlaceHint thing={garage} hint={{ ...HINT, photo: null, note: '', empty: true, changed: false }} /></Block>
    <Block name="Who left a hint"><Attribution hint={HINT} /></Block>
    <Block name="No hint yet"><PlaceHint thing={basement} hint={null} /></Block>
    <Block name="Pairing code, Matter"><PairingCard name="Matter code" value="34970112332" /></Block>
    <Block name="Pairing code, not valid"><PairingCard name="Zigbee install code" value="0123" /></Block>
    <Block name="Factory login"><FactoryLoginPanel id={server.id} /></Block>
    <Block name="Manuals"><ThingManuals refresh={later} data={detailOf(drill, { manuals: [manual], typeManuals: [manual] })} /></Block>
    <Block name="Belongs to"><ThingManuals refresh={later} data={detailOf(manual, { forThings: [drill], forTypes: [product] })} /></Block>
    <Block name="Manuals of a type"><TypeManuals product={products[0]!} /></Block>
    <Block name="Manuals still here"><ManualReminder links={{ manuals: [manual] }} /></Block>
    <Block name="Finished pick list"><FinishedPicks list={PICKS} /></Block>
    <Block name="Space"><HouseholdSection /></Block>
    <Block name="Own sign-in"><OwnSignIn /></Block>
    <Block name="Removed people"><RemovedPeople /></Block>
    <Block name="Assistants"><AssistantsSection /></Block>
    <Block name="Section"><Section title="Contents" action={<a href="/stow">Stow here</a>}><p class="empty">Nothing in here yet.</p></Section></Block>
  </>
);
