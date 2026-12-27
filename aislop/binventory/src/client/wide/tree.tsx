import { useEffect, useRef } from 'preact/hooks';
import { isShelf, type Thing } from '../../shared/types.js';
import { describeType } from '../format.js';
import { Icon, iconOf } from '../icons.js';
import { PlaceTree } from '../place-tree.js';
import { useWide } from './use-wide.js';

const turned = new Map<string, boolean>();

export function Tree({ places, current }: { places: Thing[]; current: string | null | undefined }) {
  const pane = useRef<HTMLElement>(null);
  const wide = useWide();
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
      <PlaceTree
        places={places}
        turned={turned}
        tabStop={wide ? (around?.code ?? places.find(({ path }) => path.length === 0)?.code ?? '') : undefined}
        link={({ name, code }) => ({ title: `${name}, ${code}`, 'aria-current': code === current ? 'true' : undefined })}
      >
        {(place) => (
          <>
            {(place.type !== 'bin' || isShelf(place)) && <Icon name={iconOf(place)} label={describeType(place)} />}
            {place.elevation && <b class="elevation">{place.elevation}</b>}
            <span>{place.name}</span>
            {place.contentCount > 0 && <small>{place.contentCount}</small>}
          </>
        )}
      </PlaceTree>
    </nav>
  );
}
