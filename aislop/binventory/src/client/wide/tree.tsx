import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { isSame } from '../../shared/codes.js';
import { plainText, tagged } from '../../shared/names.js';
import type { Thing } from '../../shared/types.js';
import { ThingIcon } from '../icons.js';
import { PlaceTree } from '../place-tree.js';
import { Name } from '../ui.js';
import { useWide } from './use-wide.js';
import { ForWriters } from '../rights.js';

const turned = new Map<string, boolean>();

interface TreePaneProps {
  name: string;
  address: string;
  /** What adds something to it. */
  action: ComponentChildren;
  /** What is chosen in it. It stays in view. */
  current: unknown;
  children: ComponentChildren;
}

/** Below a desktop's width, the link is as high as a finger. */
export const paneTitle = 'pane-title m-0 text-[1.4rem] leading-tight wrap-anywhere desk:text-[1.3rem] [&>a]:no-underline desk:[&>a]:hover:underline ' +
  'max-desk:[&>a]:-my-[0.3rem] max-desk:[&>a]:inline-block max-desk:[&>a]:py-[0.6rem]';

/** The first column of a page that starts with a tree. */
export function TreePane({ name, address, action, current, children }: TreePaneProps) {
  const pane = useRef<HTMLElement>(null);
  useEffect(() => {
    pane.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  return (
    <nav class="pane pane-tree" aria-label={name} ref={pane}>
      <header class="pane-head">
        <h2 class={paneTitle}>
          <a href={address}>{name}</a>
        </h2>
        {action}
      </header>
      {children}
    </nav>
  );
}

export function Tree({ places, current }: { places: Thing[]; current: string | null | undefined }) {
  const wide = useWide();
  const around = places.find((place) => isSame(place.id, current));

  const revealed = useRef<string>(undefined);
  if (around && revealed.current !== around.id) {
    revealed.current = around.id;
    for (const { id } of [...around.path, around]) turned.set(id, true);
  }

  return (
    <TreePane name="Places" address="/places" current={around?.id} action={<ForWriters><a class="button" href="/new?as=location">Add a location</a></ForWriters>}>
      <PlaceTree
        places={places}
        turned={turned}
        tabStop={wide ? (around?.id ?? places.find(({ path }) => path.length === 0)?.id ?? '') : undefined}
        link={(place) => ({ 'aria-current': place.id === around?.id ? 'true' : undefined })}
      >
        {(place) => (
          <>
            <ThingIcon thing={place} />
            {place.elevation && <b class="elevation m-0">{place.elevation}</b>}
            <span title={plainText(tagged(place))}>
              <Name of={place} />
            </span>
            {place.contentCount > 0 && <small class="ml-auto">{place.contentCount}</small>}
          </>
        )}
      </PlaceTree>
    </TreePane>
  );
}
