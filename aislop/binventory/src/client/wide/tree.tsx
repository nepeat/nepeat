import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { placeAddress } from '../../shared/addresses.js';
import type { Thing } from '../../shared/types.js';
import { describeType } from '../format.js';
import { Icon } from '../icons.js';

const DEEPEST_OPEN = 2;
const turned = new Map<string, boolean>();

interface BranchProps {
  place: Thing;
  inside: ReadonlyMap<string | null, Thing[]>;
  depth: number;
  current: string | null | undefined;
  /** The one place that Tab stops at. The arrow keys reach the others. */
  tabStop: string | undefined;
  onTurn: (code: string, open: boolean) => void;
}

function Branch({ place, depth, ...tree }: BranchProps) {
  const children = tree.inside.get(place.code) ?? [];
  const open = turned.get(place.code) ?? depth < DEEPEST_OPEN;
  return (
    <li>
      <div class="branch">
        {children.length > 0 ? (
          <button
            type="button"
            class="fold"
            tabIndex={-1}
            aria-expanded={open}
            aria-label={`Show what is in ${place.name}`}
            onClick={() => tree.onTurn(place.code, !open)}
          >
            <Icon name="chevron" />
          </button>
        ) : (
          <span class="fold" />
        )}
        <a
          href={placeAddress(place.code)}
          title={`${place.name}, ${place.code}`}
          tabIndex={place.code === tree.tabStop ? 0 : -1}
          aria-current={place.code === tree.current ? 'true' : undefined}
        >
          {place.type !== 'bin' && <Icon name={place.type} label={describeType(place)} />}
          {place.elevation && <b class="elevation">{place.elevation}</b>}
          <span>{place.name}</span>
          {place.contentCount > 0 && <small>{place.contentCount}</small>}
        </a>
      </div>
      {open && children.length > 0 && (
        <ul>
          {children.map((child) => (
            <Branch key={child.code} place={child} depth={depth + 1} {...tree} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function Tree({ places, current }: { places: Thing[]; current: string | null | undefined }) {
  const [, redraw] = useState(0);
  const pane = useRef<HTMLElement>(null);
  const inside = useMemo(() => {
    const groups = new Map<string | null, Thing[]>();
    for (const place of places) {
      const parent = place.path.at(-1)?.code ?? null;
      groups.set(parent, [...(groups.get(parent) ?? []), place]);
    }
    return groups;
  }, [places]);
  const around = places.find((place) => place.code === current);

  const revealed = useRef<string>(undefined);
  if (around && revealed.current !== around.code) {
    revealed.current = around.code;
    for (const { code } of [...around.path, around]) turned.set(code, true);
  }
  useEffect(() => {
    pane.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [around?.code]);

  return (
    <nav class="pane pane-tree" aria-label="Places" ref={pane}>
      <header class="pane-head">
        <h2 class="pane-title">
          <a href="/places">Places</a>
        </h2>
        <a class="button" href="/new?as=location">
          Add a location
        </a>
      </header>
      <ul class="tree">
        {inside.get(null)?.map((place) => (
          <Branch
            key={place.code}
            place={place}
            inside={inside}
            depth={0}
            current={current}
            tabStop={around?.code ?? inside.get(null)?.[0]?.code}
            onTurn={(code, open) => {
              turned.set(code, open);
              redraw((count) => count + 1);
            }}
          />
        ))}
      </ul>
    </nav>
  );
}
