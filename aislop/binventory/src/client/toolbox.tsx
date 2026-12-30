import { isSame } from '../shared/codes.js';
import { framePlaces } from '../shared/drawers.js';
import { CASE, type Toolbox } from '../shared/cases.js';
import type { BinColor, Standing, Thing } from '../shared/types.js';
import { describeCount } from './format.js';
import { Icon } from './icons.js';
import './toolbox.css';

type InSlot = Standing & { firstInside?: string };

interface SketchProps {
  toolbox: Toolbox;
  binColor?: BinColor | null | undefined;
  /** Without them, there is one in every slot. */
  cases?: readonly Standing[] | undefined;
  marked?: string | undefined;
  place?: string | undefined;
}

/** A small one with nothing to read. */
export const ToolboxSketch = ({ toolbox, binColor, cases, marked, place: selected }: SketchProps) => (
  <span class="toolbox-sketch" data-bin-color={binColor} aria-hidden="true">
    <i /><i />
    <span>
      {framePlaces({ toolbox }).map((place) => {
        const here = cases?.find((each) => each.drawer === place);
        const lit = here ? isSame(here.id, marked) : place === selected;
        return <i key={place} class={cases && !here ? 'toolbox-hole' : lit ? 'toolbox-mark' : undefined} />;
      })}
    </span>
    <i />
  </span>
);

/** What a case is called on its front, where its number stands beside it. */
const labelOf = ({ name, firstInside, contentCount }: InSlot): [string, string] =>
  name !== CASE ? [name, describeCount(contentCount)]
    : firstInside ? [firstInside, contentCount > 1 ? `and ${contentCount - 1} more` : describeCount(1)]
    : [CASE, describeCount(contentCount)];

interface FrontProps {
  box: Pick<Thing, 'name' | 'code' | 'binColor'> & { toolbox: Toolbox };
  cases: readonly InSlot[];
  marked?: string | undefined;
  /** For choosing a slot. Without it, a tap on a case opens it. */
  choose?: { selected: string | undefined; canTake: (place: string) => boolean; onSlot: (place: string) => void };
  /** What to do with a slot, and with the open compartment on top. */
  actions?: { top: readonly Thing[]; onTop: () => void; onSlot: (place: string) => void };
}

/** The box from the front, with its lid closed. */
export function ToolboxFront({ box, cases, marked, choose, actions }: FrontProps) {
  const { top = [] } = actions ?? {};
  return (
    <div class="toolbox" data-bin-color={box.binColor} role="group" aria-label={`${box.name} from the front`}>
      <span class="toolbox-lid" />
      {actions ? (
        <button type="button" class="toolbox-top" onClick={actions.onTop}>
          Top compartment
          <small>{top.length ? top.map(({ name }) => name).join(', ') : 'Empty'}</small>
        </button>
      ) : <span class="toolbox-top" />}
      <span class="toolbox-latch" />
      <div class="toolbox-flap">
        {framePlaces(box).map((place) => {
          const here = cases.find((each) => each.drawer === place);
          if (!here) {
            return (
              <button
                key={place} type="button" class="toolbox-hole" aria-label={`Slot ${place}: no case`}
                aria-pressed={choose && choose.selected === place} disabled={choose && !choose.canTake(place)}
                onClick={() => (choose ?? actions)?.onSlot(place)}
              >
                <b>{place}</b>No case
              </button>
            );
          }
          const [name, count] = labelOf(here);
          const isMarked = isSame(here.id, marked);
          const label = `${CASE} ${place}: ${name}, ${count}`;
          const text = (
            <>
              <b>{place}</b>
              <i class="toolbox-clip" />
              <span class="toolbox-name"><span>{name}</span><small>{count}</small></span>
              <i class="toolbox-clip" />
            </>
          );
          return (
            <div key={place} class={`toolbox-case ${isMarked ? 'toolbox-mark' : ''}`}>
              {choose ? (
                <button type="button" class="toolbox-open" aria-label={label} aria-pressed={choose.selected === place}
                  disabled={!choose.canTake(place)} onClick={() => choose.onSlot(place)}>
                  {text}
                </button>
              ) : (
                <a class="toolbox-open button" href={`/${here.code}?in=${box.code}`} aria-label={label} aria-current={isMarked ? 'location' : undefined}>{text}</a>
              )}
              {actions && (
                <button type="button" class="toolbox-more" aria-label={`Move or count case ${place}`} onClick={() => actions.onSlot(place)}>
                  <Icon name="more" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <span class="toolbox-foot" />
    </div>
  );
}
