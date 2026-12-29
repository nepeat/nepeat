import type { Look } from '../../shared/types.js';
import { Drawings, Racks, RackDrawing, RackSketch, Reach } from '../rack.js';
import { RackPhotos } from '../rack-photo.js';
import { Choice } from '../ui.js';
import { Block, Kept } from './block.js';
import { beans, bin, doorsOf, FRAMES, FULL, garage, milk, put, rackOf, standing, supply, thing } from './data.js';

const LEVELS = [1, 5, 10];
const counted = (levels: number) => `${levels} ${levels === 1 ? 'level' : 'levels'}`;
const frameOf = (look: Look, doors = 0) => FRAMES.find((frame) => frame.look === look && frame.doors === doors)!;
const [steel, wire, hinged] = [frameOf('steel'), frameOf('wire'), frameOf('built-in', 2)];

const every = FRAMES.map((frame) => ({ name: frame.name, racks: LEVELS.map((levels) => rackOf(frame, levels)) }));
const small = FRAMES.map((frame) => rackOf(frame, 5, undefined, frame.name));

const chosen = bin('Camping stove', { binColor: 'orange' });
const marked = rackOf(steel, 4, (tier) => (tier === 2 ? [bin('Tent', { binColor: 'green' }), chosen] : []));
const inner = rackOf(wire, 3, (tier) => [bin(`Kites ${tier}`, { binColor: 'red' }), bin('Model trains')], 'Tower');
const outer = rackOf(steel, 3, (tier) => (tier === 2 ? [standing(inner), bin('Winter gear', { binColor: 'blue' })] : [bin('Paint cans')]));
const away = rackOf(steel, 2, () => [bin('Tool chest', { sighting: 'lost' }), thing('Cordless drill', { state: 'in_use' }), bin('Spare tiles', { sighting: 'unverified' })]);
const dated = rackOf(steel, 2, () => [
  supply('Black beans', { firstDate: beans.firstDate }), supply('Oat milk', { firstDate: milk.firstDate }),
  bin('Snacks', { binColor: 'yellow', directDates: garage.directDates ?? [{ code: beans.code, date: beans.firstDate!.date }] }),
]);
const behind = rackOf(hinged, 4, () => [bin('Board games', { binColor: 'red' })], 'Hall cupboard');

/** Something on that level, which knows the way to it. */
function on({ levels }: typeof outer, at: number, name = 'Lamp oil') {
  return put(levels[at]!.level, bin(name, { binColor: 'yellow' }))[0]!;
}
const nested = on(inner, 1);
nested.path = [...outer.shelf.path, outer.shelf, outer.levels[1]!.level, inner.shelf, inner.levels[1]!.level];

const REACHES = [
  { name: 'Where to reach, on a level', rack: marked, thing: chosen },
  { name: 'Where to reach, behind a door', rack: behind, thing: on(behind, 1) },
  { name: 'Where to reach, on a shelf on a shelf', rack: outer, thing: nested },
];

export const Shelves = () => (
  <>
    {every.map(({ name, racks }) => (
      <Block key={name} name={name} wide>
        <div class="ux-racks">
          {racks.map((rack) => <figure key={rack.shelf.id}><RackDrawing rack={rack} /><figcaption>{counted(rack.levels.length)}</figcaption></figure>)}
        </div>
      </Block>
    ))}
    <Block name="Empty"><RackDrawing rack={rackOf(steel, 4, () => [])} /></Block>
    <Block name="Rack photo"><RackPhotos rack={marked} thing={marked.shelf} /></Block>
    <Block name="Full"><RackDrawing rack={rackOf(steel, 4, FULL)} /></Block>
    <Block name="Marked level"><RackDrawing rack={marked} marked={marked.levels[1]!.level.id} /></Block>
    <Block name="Marked bin"><RackDrawing rack={marked} marked={chosen.id} /></Block>
    <Block name="Shelf on a shelf"><RackDrawing rack={outer} /></Block>
    <Block name="Shelf on a shelf, marked bin"><RackDrawing rack={outer} marked={inner.levels[1]!.things[0]!.id} /></Block>
    <Block name="In use, lost and unverified"><RackDrawing rack={away} /></Block>
    <Block name="Past and soon dates"><RackDrawing rack={dated} /></Block>
    <Block name="Small, in a place" wide><Racks racks={small} /></Block>
    <Block name="Small, one shelf in a place" wide><Drawings thing={garage} racks={[outer]} /></Block>
    {REACHES.map(({ name, ...reach }) => <Block key={name} name={name}><Reach {...reach} /></Block>)}
    <Block name="Sketches" wide>
      <div class="ux-row">
        {FRAMES.flatMap((frame) => (frame.look === 'built-in' ? LEVELS : [4]).map((levels) => (
          <figure key={frame.name + levels}>
            <RackSketch look={frame.look} portable={frame.portable} levels={levels} doors={doorsOf(frame, levels)} />
            <figcaption>{frame.name}{frame.look === 'built-in' && `, ${counted(levels)}`}</figcaption>
          </figure>
        )))}
      </div>
    </Block>
    <Block name="Sketches to choose from" wide>
      <Kept initial={steel.name}>
        {(name, choose) => (
          <Choice label="What does it look like?" value={name} onChange={choose} options={FRAMES.map((frame) => [
            frame.name, <><RackSketch look={frame.look} portable={frame.portable} doors={doorsOf(frame, 4)} />{frame.name}</>,
          ])} />
        )}
      </Kept>
    </Block>
  </>
);
