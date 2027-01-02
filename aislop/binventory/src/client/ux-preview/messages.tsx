import { useEffect, useRef } from 'preact/hooks';
import type { ConfirmedLabel } from '../../shared/label-values.js';
import { HolderNotice } from '../finder.js';
import { rememberLabel } from '../label-follow-up.js';
import { MovedNotice, tell } from '../moved.js';
import { FirstPlace } from '../pages/home.js';
import { CurrentHousehold, Households } from '../pages/household.js';
import { LoanList } from '../pages/loans.js';
import { batchOf } from '../printing/batch.js';
import { AddedLabels, PrintCorner } from '../printing/jobs.js';
import { saveSent } from '../printing/label.js';
import { sendNewLabel } from '../printing/new-label.js';
import { ScriptOffer } from '../script-offer.js';
import { Tabs } from '../tabs.js';
import { NoTypes } from '../type-list.js';
import { WritersOnly } from '../rights.js';
import { NameLink, Names, Notice, PendingPage, Problem, ReloadButton } from '../ui.js';
import { Desk } from '../wide/desk.js';
import { useWide } from '../wide/use-wide.js';
import { shelf } from './answers.js';
import { Block, later, nothing, Screen } from './block.js';
import { basement, cables, drill, garage, lent, PRINTERS, STUCK, types } from './data.js';

const NEEDS_RELOAD = 'Binventory was updated while this page was open. Reload it to go on.';
const moved = () => tell({ tone: 'good', about: cables, text: ` moved from ${garage.name} to ${basement.name}.`, undo: moved, stays: true });
const refused = () => tell({ tone: 'bad', text: `${drill.name} is an asset. Only locations and bins can be dragged.`, stays: true, link: { address: `/move?from=${drill.code}`, label: 'Move it' } });

const LABEL: ConfirmedLabel = {
  codes: [{ text: 'SDR-5550192', format: 'Code128', box: { x: 0.2, y: 0.3, width: 0.5, height: 0.1 } }], values: [{ field: 'serialNumber', value: 'DR-5550192' }], usedClaude: true,
};

function Corner() {
  useEffect(() => {
    saveSent([STUCK]);
    moved();
    void sendNewLabel(batchOf([{ thing: cables, design: undefined }], PRINTERS.tape, 100));
  }, []);
  return <Screen class="ux-corner"><PrintCorner path="/"><MovedNotice /></PrintCorner></Screen>;
}

function Offer() {
  rememberLabel(drill.id, LABEL);
  return <ScriptOffer thing={drill.id} />;
}

export const Messages = () => (
  <>
    <Block name="Good"><Notice tone="good">The login was added. You can use it from now on.</Notice></Block>
    <Block name="Warning"><Notice tone="warn"><p>Later scans were skipped. Check this one, then scan again.</p></Notice></Block>
    <Block name="Error"><Problem text="No connection. Try this save again to check whether it went through." /></Block>
    <Block name="Error, reload"><Problem text={NEEDS_RELOAD} /></Block>
    <Block name="Reload"><ReloadButton /></Block>
    <Block name="With Undo"><Notice tone="good"><NameLink of={cables} /> moved. <button type="button">Undo</button></Notice></Block>
    <Block name="In the corner, with Undo">
      <Corner />
      <div class="buttons"><button type="button" onClick={moved}>Moved</button><button type="button" onClick={refused}>Refused</button></div>
    </Block>
    <Block name="Label not sent"><AddedLabels /></Block>
    <Block name="Does not hold things"><HolderNotice holder={drill} onLevel={nothing} /></Block>
    <Block name="Lent out, holds nothing"><HolderNotice holder={lent} onLevel={nothing} /></Block>
    <Block name="Choose a level"><HolderNotice holder={shelf.shelf} onLevel={later} /></Block>
    <Block name="Offer of a script"><Offer /></Block>
    <Block name="No connection"><Screen class="ux-note"><div class="connection-note" role="status">Offline · Stay here. Save when back online.</div></Screen></Block>
    <Block name="Loading"><PendingPage error={undefined} /></Block>
    <Block name="Page that failed"><PendingPage error="The server did not answer as expected." /></Block>
    <Block name="Page for writers"><WritersOnly /></Block>
    <Block name="Empty, first page"><FirstPlace /></Block>
    <Block name="Empty list"><LoanList loans={[]} opened={null} /></Block>
    <Block name="Empty, types"><NoTypes types={[]} shown={[]} /></Block>
    <Block name="Empty, types that match"><NoTypes types={types} shown={[]} /></Block>
    <Block name="Empty, search"><p role="status"><Names text="Nothing matches “trackball”." /></p></Block>
  </>
);

const at = (path: string) => new URL(path, location.origin);

/** Opens the menu as a tap on it would. */
function OpenTabs() {
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => frame.current?.querySelector<HTMLElement>('.more > button')?.click());
    return () => clearTimeout(timer);
  }, []);
  return <div ref={frame}><Tabs url={at('/history')} update /></div>;
}

export function Navigation() {
  const wide = useWide();
  return (
    <Households>
      {wide ? (
        <Block name="Desktop" wide><Screen class="ux-desk"><div class="desk desk-page"><Desk url={at('/scan')} update /></div></Screen></Block>
      ) : (
        <>
          <Block name="Tabs" wide><Screen class="ux-tabs"><Tabs url={at('/places')} update={false} /></Screen></Block>
          <Block name="Tabs, update"><Screen class="ux-tabs"><Tabs url={at('/history')} update /></Screen></Block>
          <Block name="Menu" wide><Screen class="ux-menu"><OpenTabs /></Screen></Block>
        </>
      )}
      <Block name="Current space"><CurrentHousehold /></Block>
    </Households>
  );
}
