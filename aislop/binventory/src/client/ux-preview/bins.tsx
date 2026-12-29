import { BIN_COLORS, type BinColor } from '../../shared/types.js';
import type { Split } from '../../shared/slots.js';
import { DEFAULT_ROWS, DrawerReach, Drawers, DrawerSketch, RowPicker } from '../drawers.js';
import { BinColors } from '../pages/edit.js';
import { BinDrawing, SplitPicker, SplitSketch } from '../slots.js';
import { SlotLinks, ThingList } from '../ui.js';
import { Block, Kept, later } from './block.js';
import { basement, bin, cables, detailOf, FRAMES, organizer, rackOf, splitBin, toolbox } from './data.js';
import { DEFAULT_GRID, type Grid } from '../../shared/cases.js';
import { CaseSketch } from '../case.js';
import { Compartments } from '../compartments.js';
import { BinLooks, GridPicker, LayoutPicker, NewCases, type BinLayout } from '../layouts.js';
import { AmmoCase } from '../ammo.js';
import { ToolboxSketch } from '../toolbox.js';

const HALF: Split = { axis: 'across', cuts: [3] };
const SPLITS: [string, Split][] = [
  ['Half', HALF],
  ['Thirds', { axis: 'across', cuts: [2, 4] }],
  ['One third and two thirds', { axis: 'across', cuts: [2] }],
  ['Four slots', { axis: 'across', cuts: [2, 3, 4] }],
  ['Half, front to back', { axis: 'deep', cuts: [3] }],
  ['Thirds, front to back', { axis: 'deep', cuts: [2, 4] }],
  ['Sevenths, front to back', { axis: 'deep', steps: 7, cuts: [1, 2, 3, 4, 5, 6] }],
];
const splits = SPLITS.map(([name, split]) => ({ name, ...splitBin('Hardware tote', split) }));
const colored = [undefined, ...BIN_COLORS].map((binColor) => {
  const name = binColor ?? 'no color';
  const { whole, contents, inside } = splitBin(`Tote, ${name}`, HALF, { binColor });
  // Without a number of things in it, a slot is only drawn and not listed too.
  return { name, whole, contents: contents.map((slot) => ({ ...slot, contentCount: 0 })), inside: inside.slice(0, 1) };
});

const flat = Array.from({ length: 10 }, () => ({ columns: 6, height: 1 }));
const small = organizer('Small parts', DEFAULT_ROWS, 34);
const even = organizer('Resistor cabinet', flat, 60);

const fasteners = toolbox('Fasteners', 'yellow');
const plain = toolbox('Bits and bobs');
const parts = fasteners.open.contents;

const rack = rackOf(FRAMES[0]!, 2, () => []);
const KINDS = [
  cables, bin('Tool chest', { portable: false }), splits[0]!.whole, splits[0]!.contents[0]!, small.thing, small.contents[0]!, fasteners.box.thing, fasteners.open.thing, rack.shelf, rack.levels[0]!.level, basement,
];

export const Bins = () => (
  <>
    <Block name="Kinds" wide><ThingList things={KINDS} /></Block>
    <Block name="Colors in a list" wide><ThingList things={colored.map(({ whole }) => whole)} showPath={false} /></Block>
    <Block name="Colors to choose from" wide><Kept initial={BIN_COLORS[1] as BinColor | null}>{(color, choose) => <BinColors value={color} onChange={choose} />}</Kept></Block>
    {colored.map(({ name, whole, contents, inside }) => (
      <Block key={name} name={`Half, ${name}`}><BinDrawing bin={whole} contents={contents} inside={inside} /></Block>
    ))}
    {splits.map(({ name, whole, contents, inside }) => (
      <Block key={name} name={`Split, ${name}`}><BinDrawing bin={whole} contents={contents} inside={inside} marked={inside[0]!.id} /></Block>
    ))}
    <Block name="Split, empty"><BinDrawing bin={splits[1]!.whole} contents={splits[1]!.contents.map((slot) => ({ ...slot, contentCount: 0 }))} inside={[]} /></Block>
    <Block name="Splits, small">
      <div class="ux-row">{SPLITS.map(([name, split]) => <figure key={name}><SplitSketch split={split} /><figcaption>{name}</figcaption></figure>)}</div>
    </Block>
    <Block name="How to split, left to right"><Kept initial={HALF as Split | null}>{(split, change) => <SplitPicker value={split} color="blue" onChange={change} />}</Kept></Block>
    <Block name="How to split, front to back"><Kept initial={SPLITS[6]![1] as Split | null}>{(split, change) => <SplitPicker value={split} onChange={change} />}</Kept></Block>
    <Block name="Slots to stow in"><SlotLinks action="stow" contents={splits[1]!.contents} /></Block>
    <Block name="Drawers to count"><SlotLinks action="count" contents={small.contents.slice(0, 6)} /></Block>
    <Block name="Organizer, small over large drawers"><Drawers data={small} refresh={later} marked={small.contents[9]!.id} /></Block>
    <Block name="Organizer, all drawers alike"><Drawers data={even} refresh={later} /></Block>
    <Block name="Organizers, small">
      {[DEFAULT_ROWS, flat].map((rows) => <div key={rows.length} class="row-preview"><DrawerSketch rows={rows} /></div>)}
    </Block>
    <Block name="Where to reach, in an organizer"><DrawerReach {...detailOf(small.contents[9]!, { nearbyDrawers: small.contents })} /></Block>
    <Block name="Rows of an organizer"><Kept initial={DEFAULT_ROWS}>{(rows, change) => <RowPicker rows={rows} change={change} />}</Kept></Block>
    <Block name="Toolbox"><Drawers data={fasteners.box} refresh={later} marked={fasteners.open.thing.id} /></Block>
    <Block name="Toolbox without a color"><Drawers data={plain.box} refresh={later} /></Block>
    <Block name="Bin look"><Kept initial={'ammo' as 'ammo' | null}>{(value, change) => <BinLooks value={value} change={change} />}</Kept></Block>
    <Block name="Ammo cases">
      <div class="ux-row">
        {[undefined, ...BIN_COLORS].map((color) => <AmmoCase key={color} bin={bin('Spare cables', { binColor: color })} />)}
      </div>
    </Block>
    <Block name="Case from above"><Compartments data={fasteners.open} refresh={later} marked={parts[6]!.id} /></Block>
    <Block name="Where to reach, in a toolbox"><DrawerReach {...detailOf(parts[6]!, { nearbyDrawers: fasteners.open.nearbyDrawers! })} /></Block>
    <Block name="Where to reach, for a case"><DrawerReach {...fasteners.open} /></Block>
    <Block name="Things in compartments"><ThingList things={parts.slice(0, 3)} showPath={false} canTake /></Block>
    <Block name="Cases to stow in"><SlotLinks action="stow" contents={fasteners.box.contents} /></Block>
    <Block name="Toolboxes and cases, small">
      <div class="ux-row">
        {[undefined, ...BIN_COLORS].map((color) => <figure key={color}><ToolboxSketch toolbox={{ slots: 4 }} binColor={color} /><figcaption>{color ?? 'no color'}</figcaption></figure>)}
        <figure><CaseSketch grid={fasteners.open.thing.grid!} full={['A1', 'A5']} marked="B4" /><figcaption>Case</figcaption></figure>
      </div>
    </Block>
    <Block name="Dividers of a case"><Kept initial={DEFAULT_GRID}>{(grid, change) => <GridPicker grid={grid} change={change} />}</Kept></Block>
    <Block name="Kinds of organizers"><Kept initial={{ toolbox: { slots: 4 } } as BinLayout}>{(layout, change) => <LayoutPicker layout={layout} binColor="yellow" change={change} canTurn />}</Kept></Block>
    <Block name="Cases of a new toolbox">
      <Kept initial={{ names: ['Screws', 'Fuses'], grid: DEFAULT_GRID as Grid }}>
        {({ names, grid }, change) => <NewCases slots={4} names={names} grid={grid} change={(next) => change({ names, grid, ...next })} />}
      </Kept>
    </Block>
  </>
);
