import { useRef } from 'preact/hooks';
import { api } from '../api.js';
import { describeContents, describeType } from '../format.js';
import { useLive } from '../hooks.js';
import { Icon } from '../icons.js';
import { PlaceTree } from '../place-tree.js';
import { isPlace, Mobility, Problem, Tag, useTitle } from '../ui.js';

export function PlacesPage() {
  useTitle('Places');
  const { data, error } = useLive(api.overview, []);
  const turned = useRef(new Map<string, boolean>());
  return (
    <main class="lines">
      <h1>Places</h1>
      <Problem text={error} />
      <PlaceTree places={data?.places ?? []} turned={turned.current}>
        {(place) => (
          <>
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
          </>
        )}
      </PlaceTree>
      {data?.places.length === 0 && <p class="empty">Start with the biggest place, such as your house.</p>}
      <a class="button wide" href="/new?as=location">
        Add a location
      </a>
    </main>
  );
}
