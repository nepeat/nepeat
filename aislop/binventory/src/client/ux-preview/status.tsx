import { tagged } from '../../shared/names.js';
import { CatLink, CatNews, CatSound, Emma, moods, Pet } from '../cat.js';
import type { Mood } from '../../shared/cat.js';
import { STATES, THING_TYPES, type Thing } from '../../shared/types.js';
import { DateBadge, DateHint, DrawingHint } from '../date-hint.js';
import { Icon, ICONS, ThingIcon } from '../icons.js';
import { LotStock } from '../lot-stock.js';
import { DateFlag } from '../pages/home.js';
import { CheckSummary, Deadline } from '../return-checks.js';
import { PrinterHint, PrinterIcon } from '../printing/status.js';
import { Printers } from '../printing/printers.js';
import { Arrived, Badges, Mobility, Name, NameLink, Names, Numbers, Path, Tag, Whereabouts } from '../ui.js';
import { Block, nothing } from './block.js';
import { ago, beans, bin, cables, car, dayIn, drill, FRAMES, garage, house, kitchen, LATER, lent, longName, manual, milk, overview, PRINTER_STATES, rackOf, screws, splitBin, supply, thing } from './data.js';

const rack = rackOf(FRAMES[0]!, 3);
const slot = splitBin('Hardware tote', { axis: 'across', cuts: [3] }).contents[0]!;
const KINDS: Thing[] = [...THING_TYPES.map((type) => thing(type, { type })), rack.shelf, rack.levels[0]!.level, slot, manual, beans];
const words = (text: string) => text.replaceAll('_', ' ');

export const Status = () => (
  <>
    <Block name="Household cat" wide>
      <div class="ux-row">{(Object.keys(moods) as Mood[]).map((mood) =>
        <div key={mood}><Emma mood={mood} seat="bin" />{moods[mood]}</div>)}</div>
      <Pet.Provider value={{ cat: { name: 'Emma', seat: 'bin', mood: 'content', level: 5, points: 240, day: '', task: 'Add 3 things', goal: 3, done: 1 }, up: true }}>
        <CatLink /><CatNews /><CatSound />
      </Pet.Provider>
    </Block>
    <Block name="Icons" wide>
      <div class="ux-icons">{ICONS.map((name) => <figure key={name}><Icon name={name} /><figcaption>{name}</figcaption></figure>)}</div>
    </Block>
    <Block name="Icons of things" wide>
      <div class="ux-icons">{KINDS.map((each) => <figure key={each.id}><ThingIcon thing={each} /><figcaption>{each.name}</figcaption></figure>)}</div>
    </Block>
    <Block name="Badges, state"><div class="ux-row">{STATES.map((state) => <span key={state}>{words(state)} <Badges thing={thing('Lamp', { state })} /></span>)}</div></Block>
    <Block name="Badges, seen"><div class="ux-row">{(['seen', 'unverified', 'lost'] as const).map((sighting) => <span key={sighting}>{sighting} <Badges thing={bin('Tote', { sighting })} /></span>)}</div></Block>
    <Block name="Badges, stock">
      <div class="ux-row">
        {[screws, supply('Tape', { quantity: 0 }), supply('Salt', { level: 'plenty' }), supply('Salt', { level: 'low' }), supply('Salt', { level: 'out' })].map((each) => <Badges key={each.id} thing={each} />)}
      </div>
    </Block>
    <Block name="Portable and stationary"><div class="ux-row"><Mobility portable /><Mobility portable={false} /></div></Block>
    <Block name="Codes"><div class="ux-row"><Tag code={garage.code} /><Tag code={cables.code} /><Tag code={drill.code} /></div></Block>
    <Block name="Names">
      <p><Name of={cables} /></p>
      <p><Names text={`${tagged(cables)} moved to ${tagged(garage)}`} /></p>
      <p><NameLink of={cables} /> moved.</p>
      <p><Name of={{ name: longName, code: drill.code }} /></p>
    </Block>
    <Block name="Numbers"><div class="ux-row"><Numbers thing={drill} /></div></Block>
    <Block name="Where it is"><Path path={[house, garage, rack.shelf, rack.levels[0]!.level]} links /><Whereabouts thing={lent} /><Whereabouts thing={car} /></Block>
    <Block name="Printer status"><div class="ux-row">{(['ready', 'attention', 'offline'] as const).map((state) => <span key={state}><PrinterIcon state={state} /> {state}</span>)}</div></Block>
    <Block name="Printer, what is wrong">
      <ul class="ux-lines">{PRINTER_STATES.slice(2).map((printer) => <li key={printer.id}><b>{printer.name}</b><PrinterHint printer={printer} overview={overview} /></li>)}</ul>
    </Block>
    <Block name="Printers" wide><Printers overview={overview} reload={nothing} /></Block>
    <Block name="Arrived"><p><Arrived received={0} quantity={4} /></p><p><Arrived received={3} quantity={4} /></p><p><Arrived received={4} quantity={4} /></p></Block>
    <Block name="Return checks">
      {([['untested', null], ['passed', null], ['problem', 'The left port is dead']] as const).map(([result, note]) => (
        <p key={result}><CheckSummary check={{ result, note, by: result === 'untested' ? null : 'Kim', at: result === 'untested' ? null : ago(1) }} /></p>
      ))}
    </Block>
    <Block name="Return deadline">{[12, 0, -3].map((days) => <p key={days}><Deadline date={dayIn(days)} /></p>)}</Block>
  </>
);

const dated = bin('Snacks', { directDates: kitchen.directDates! });
export const Dates = () => (
  <>
    <Block name="Badges"><div class="ux-row"><DateBadge thing={beans} /><DateBadge thing={milk} /></div></Block>
    <Block name="Marks"><div class="ux-row"><DateBadge thing={beans} mark /><DateBadge thing={milk} mark /></div></Block>
    <Block name="Dates inside a place"><DateHint place={dated} /><br /><DateHint place={dated} compact /></Block>
    <Block name="Dates inside a drawing"><DrawingHint place={dated}><span class="ux-box">Snacks</span></DrawingHint></Block>
    <Block name="On the first page"><div class="home-reminders"><DateFlag dates={{ past: 1, soon: 2 }} /></div></Block>
    <Block name="Lots"><LotStock thing={beans} /></Block>
    <Block name="No lots"><LotStock thing={supply('Lamp oil', { lots: [] })} /></Block>
    <Block name="Lots in a list"><LotStock thing={supply('Lamp oil', { lots: [LATER], quantity: 5 })} compact /></Block>
    <Block name="Food"><div class="ux-row"><ThingIcon thing={beans} /><Badges thing={beans} /></div></Block>
  </>
);
