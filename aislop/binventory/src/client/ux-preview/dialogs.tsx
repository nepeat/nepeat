import { AddPicksDialog } from '../add-to-picks.js';
import { CountForm } from '../count-stock.js';
import { CompartmentDestination, SpotDialog } from '../compartments.js';
import { Dialog, Question } from '../dialog.js';
import { DEFAULT_ROWS, DrawerDestination, OrganizerDialog } from '../drawers.js';
import { MoveQuestion } from '../move-question.js';
import { AddDialog } from '../pages/edit.js';
import { FinishPicks } from '../pick-finish.js';
import { ListDialog } from '../pick-lists.js';
import { PickDetails } from '../pick-stops.js';
import { LendDialog } from '../loans.js';
import { PrintDialog } from '../printing/jobs.js';
import { AddPrinter } from '../printing/printers.js';
import { Reroute } from '../printing/reroute.js';
import { AddScanDialog, ScanHeight } from '../scan3d/adding.js';
import { ScanDialog } from '../scan3d/viewer.js';
import { SplitDialog } from '../split-dialog.js';
import { StowAgain } from '../stow-again.js';
import { NewTypeDialog } from '../type-form.js';
import { Block, DialogBlock, later, nothing } from './block.js';
import {
  basement, beans, cables, car, detailOf, drill, garage, LATER, organizer, overview, PAST, screws, splitBin, toolbox, usedUp, usedUpFood,
} from './data.js';
import { ENTRIES, PICKS } from './lists.js';
import { readCan, SCAN } from './scan.js';

const halves = splitBin('Hardware tote', { axis: 'across', cuts: [3] });
const small = organizer('Small parts', DEFAULT_ROWS, 20);
const fasteners = toolbox('Fasteners', 'yellow');
const TYPE = { typeName: '', vendor: '', model: '', partNumbers: '' };

export const Dialogs = () => (
  <>
    <DialogBlock name="Question">{(close) => <Question question="Send another copy?" note="Just sent 2 labels to Desk Zebra." yes="Send again" isHarmless onAnswer={close} />}</DialogBlock>
    <DialogBlock name="Lend">{(close) => <LendDialog detail={detailOf(drill, { lendVersion: '1' })} onClose={close} />}</DialogBlock>
    <DialogBlock name="Question before a loss">{(close) => <Question question="Discard what you filled in?" note="It is not saved yet." yes="Discard" no="Keep it" onAnswer={close} />}</DialogBlock>
    <DialogBlock name="Move something stationary">{(close) => <MoveQuestion thing={garage} to={car} onAnswer={close} />}</DialogBlock>
    <DialogBlock name="Stow what was used up">{(close) => <StowAgain thing={usedUp} canAdd onAnswer={close} />}</DialogBlock>
    <DialogBlock name="Stow what was used up, with lots">{(close) => <StowAgain thing={usedUpFood} onAnswer={close} />}</DialogBlock>
    <DialogBlock name="Stow several lots that were typed">{(close) => <StowAgain thing={usedUpFood} canAdd food lots={[PAST, LATER]} onAnswer={close} />}</DialogBlock>
    <DialogBlock name="Print a label">{(close) => <PrintDialog thing={cables} onClose={close} />}</DialogBlock>
    <DialogBlock name="Change printer">
      {(close) => <Dialog title="Change printer" focusNothing onClose={close}>{(_, finish) => <Reroute job={overview.jobs[5]!} overview={overview} onChange={nothing} close={finish} />}</Dialog>}
    </DialogBlock>
    <DialogBlock name="Add a printer">
      {(close) => <Dialog title="Add printer" onClose={close}>{(cancel, finish) => <AddPrinter overview={overview} onAdded={finish} cancel={cancel} />}</Dialog>}
    </DialogBlock>
    <DialogBlock name="Add to a pick list">{(close) => <AddPicksDialog things={[screws, drill, beans]} close={close} />}</DialogBlock>
    <DialogBlock name="New pick list">{(close) => <ListDialog close={close} />}</DialogBlock>
    <DialogBlock name="Gather">{(close) => <PickDetails entry={ENTRIES[1]!} readOnly={false} mark={nothing} remove={nothing} close={close} />}</DialogBlock>
    <DialogBlock name="Split a bin">{(close) => <SplitDialog data={detailOf(cables, { splitVersion: '1', contents: [drill] })} refresh={later} onClose={close} />}</DialogBlock>
    <DialogBlock name="Change a split">{(close) => <SplitDialog data={detailOf(halves.whole, { splitVersion: '1', contents: halves.contents })} refresh={later} onClose={close} />}</DialogBlock>
    <DialogBlock name="Rows of an organizer">{(close) => <OrganizerDialog data={small} refresh={later} onClose={close} />}</DialogBlock>
    <DialogBlock name="Move a drawer">{(close) => <DrawerDestination owner={small.thing} bin={small.contents[4]!} busy={false} move={nothing} cancel={close} />}</DialogBlock>
    <DialogBlock name="Move a case">{(close) => <DrawerDestination owner={fasteners.box.thing} bin={fasteners.open.thing} busy={false} move={nothing} cancel={close} />}</DialogBlock>
    <DialogBlock name="Compartments of a case">{(close) => <OrganizerDialog data={fasteners.open} refresh={later} onClose={close} />}</DialogBlock>
    <DialogBlock name="Compartment with things">{(close) => <SpotDialog data={fasteners.open} spot="B4" refresh={later} onClose={close} />}</DialogBlock>
    <DialogBlock name="Empty compartment">{(close) => <SpotDialog data={fasteners.open} spot="B5" next="B6" refresh={later} onClose={close} />}</DialogBlock>
    <DialogBlock name="Top compartment">{(close) => <SpotDialog data={fasteners.box} refresh={later} onClose={close} />}</DialogBlock>
    <DialogBlock name="Put into a compartment">{(close) => <CompartmentDestination owner={fasteners.open.thing} thing={screws} busy={false} move={nothing} cancel={close} />}</DialogBlock>
    <DialogBlock name="3D scan">{(close) => <ScanDialog name="Moth & Kettle Soup can" scan={SCAN} onClose={close} />}</DialogBlock>
    <DialogBlock name="Add a 3D scan">{(close) => <AddScanDialog product={1} name="Moth & Kettle Soup can" read={readCan} onClose={close} />}</DialogBlock>
    <Block name="Height of a 3D scan"><ScanHeight size={SCAN.size} busy={false} onHeight={nothing} close={nothing} /></Block>
    <DialogBlock name="New type">{(close) => <NewTypeDialog initial={TYPE} onChosen={nothing} onClose={close} />}</DialogBlock>
    <DialogBlock name="Count">{(close) => <Dialog title="Count Wood screws" onClose={close}>{(cancel, finish) => <CountForm thing={screws} cancel={cancel} finish={finish} />}</Dialog>}</DialogBlock>
    <DialogBlock name="New item">{(close) => <AddDialog into={basement} offer="asset" onAdded={nothing} onClose={close} />}</DialogBlock>
    <Block name="Finish a pick list"><FinishPicks list={PICKS} close={nothing} /></Block>
  </>
);
