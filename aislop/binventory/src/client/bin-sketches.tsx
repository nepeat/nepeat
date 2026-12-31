import { isSame } from '../shared/codes.js';
import { drawerPlaces, fitsFrame, isTower, type DrawerRow } from '../shared/drawers.js';
import { slotsOf, type Split } from '../shared/slots.js';
import type { Standing, Thing } from '../shared/types.js';

interface FrontProps {
  reserved?: string[] | undefined;
  rows: DrawerRow[];
  drawers?: (Standing & { firstInside?: string })[] | undefined;
  marked?: string | undefined;
  selected?: string | undefined;
  moving?: Thing | undefined;
  choose?: (place: string) => void;
}

export function Front({ rows, drawers, marked, selected, moving, choose, reserved }: FrontProps) {
  const bins = new Map(drawers?.map((thing) => [thing.drawer, thing]));
  const canTrade = moving?.drawer && bins.get(moving.drawer)?.id === moving.id;
  return (
    <span class={`drawer-front${choose ? '' : ' drawer-sketch'}${isTower(rows) ? ' drawer-tower' : ''}`} aria-hidden={!choose || undefined}>
      {drawerPlaces(rows).map((places, i) => (
        <span class="drawer-row" key={i} style={{ '--height': rows[i]!.height }}>
          {places.map((place) => {
            const bin = bins.get(place);
            if (reserved?.includes(place)) return !choose ? <span key={place} class="drawer-face" /> : (
              <button key={place} type="button" class="drawer-face" disabled aria-label={`${place}: hidden bin`}>
                <b>{place}</b><span>Hidden</span>
              </button>
            );
            const here = drawers ? bin && isSame(bin.id, marked) : place === marked;
            const name = bin?.firstInside || bin?.name;
            const title = bin ? `${place}: ${name}${bin.contentCount ? '' : ', empty drawer'}` : `${place}: no drawer`;
            const look = `drawer-face${!bin && drawers ? ' drawer-hole' : ''}${here ? ' drawer-mark' : ''}`;
            if (!choose) return <span class={look} key={place} />;
            return (
              <button
                key={place} type="button" class={look} title={title} aria-label={title}
                aria-current={here ? 'location' : undefined} aria-pressed={selected === place}
                disabled={!!moving && (moving.id === bin?.id || (!!bin && !canTrade) || !fitsFrame(moving, { organizer: rows }, place))}
                onClick={() => choose(place)}
              >
                <b>{place}</b>
                {bin && <span>{name}</span>}
              </button>
            );
          })}
        </span>
      ))}
    </span>
  );
}

export function DrawerSketch({ rows, place }: { rows: DrawerRow[]; place?: string | undefined }) {
  return <Front rows={rows} marked={place} />;
}

export function SplitSketch({ split, marked }: { split: Split; marked?: string | undefined }) {
  const { axis, cuts, steps = 6 } = split;
  const across = axis === 'across';
  const unit = (across ? 36 : 24) / steps;
  const index = marked ? slotsOf(split).findIndex(({ position }) => position === marked) : -1;
  const start = (cuts[index - 1] ?? 0) * unit;
  const end = (cuts[index] ?? steps) * unit;
  return (
    <svg class="split-sketch" viewBox="-1 -1 38 26" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      {index >= 0 && <rect x={across ? start : 0} y={across ? 0 : 24 - end}
        width={across ? end - start : 36} height={across ? 24 : end - start} fill="var(--label)" stroke="none" />}
      <rect width="36" height="24" rx="3" />
      {cuts.map((cut) => (
        <path key={cut} d={across ? `M${cut * unit} 0v24` : `M0 ${24 - cut * unit}h36`} />
      ))}
    </svg>
  );
}
