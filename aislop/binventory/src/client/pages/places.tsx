import { useState } from 'preact/hooks';
import { placeAddress } from '../../shared/addresses.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { describeContents, describeType } from '../format.js';
import { useLoad } from '../hooks.js';
import { Icon } from '../icons.js';
import { isPlace, Mobility, Problem, Tag, useTitle } from '../ui.js';

const DEEPEST_OPEN = 2;

function Branch({ place, places, depth }: { place: Thing; places: Thing[]; depth: number }) {
  const children = places.filter((other) => other.parent === place.code);
  const [open, setOpen] = useState(depth < DEEPEST_OPEN);
  return (
    <li>
      <div class="branch">
        {children.length > 0 ? (
          <button
            type="button"
            class="fold"
            aria-expanded={open}
            aria-label={`Show what is in ${place.name}`}
            onClick={() => setOpen(!open)}
          >
            <Icon name="chevron" />
          </button>
        ) : (
          <span class="fold" />
        )}
        <a href={placeAddress(place.code)}>
          <span class="row-title">
            <Icon name={place.type} label={describeType(place)} />
            {place.elevation && <b class="elevation">{place.elevation}</b>}
            {place.name}
          </span>
          <span class="row-meta">
            <Tag code={place.code} />
            {isPlace(place) && <Mobility portable={place.portable} />}
            <small>{describeContents(place.contentCount)}</small>
          </span>
        </a>
      </div>
      {open && children.length > 0 && (
        <ul>
          {children.map((child) => (
            <Branch key={child.code} place={child} places={places} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function PlacesPage() {
  useTitle('Places');
  const { data, error } = useLoad(api.overview, []);
  const roots = data?.places.filter((place) => place.path.length === 0) ?? [];
  return (
    <main>
      <h1>Places</h1>
      <Problem text={error} />
      <ul class="tree">
        {roots.map((place) => (
          <Branch key={place.code} place={place} places={data!.places} depth={0} />
        ))}
      </ul>
      {data && roots.length === 0 && <p class="empty">Start with the biggest place, such as your house.</p>}
      <a class="button wide" href="/new?as=location">
        Add a location
      </a>
    </main>
  );
}
