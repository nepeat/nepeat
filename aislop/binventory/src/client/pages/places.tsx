import { useLayoutEffect, useRef } from 'preact/hooks';
import { filterAddress, placeAddress } from '../../shared/addresses.js';
import { isPartOfCode, parsePartialCode } from '../../shared/codes.js';
import { isPart, type Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { describeContents } from '../format.js';
import { useAction, useLive } from '../hooks.js';
import { ThingIcon } from '../icons.js';
import { PlaceTree } from '../place-tree.js';
import { navigate } from '../router.js';
import { useDelivery } from '../scanning/delivery.js';
import { listenForScans } from '../scanning/keys.js';
import { destinationOf, openLabel } from '../scanning/open.js';
import { isPlace, Mobility, Name, Problem, ThingList, useTitle } from '../ui.js';

const setText = (text: string) => navigate(filterAddress('/places', text), { replace: true });

export function usePlaceFilter(places: Thing[] | undefined, text: string) {
  const field = useRef<HTMLInputElement>(null);
  const query = text.toLowerCase().trim();
  const part = parsePartialCode(query);
  const words = query.split(/\s+/);
  const matches = query && places ? places.filter((place) => {
    if (part && isPartOfCode(part, place)) return true;
    const path = [...place.path, place].map(({ name, elevation, drawer }) => `${name} ${elevation} ${drawer ?? ''}`).join(' ').toLowerCase();
    return words.every((word) => path.includes(word) || place.binColor?.startsWith(word));
  }) : undefined;
  const input = (!!places?.length || text) && (
    <div class="place-filter">
      <input
        ref={field}
        aria-label="Filter places"
        placeholder="Name, color or code"
        value={text}
        autocomplete="off"
        spellcheck={false}
        onInput={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && text) {
            event.preventDefault();
            setText('');
          }
        }}
      />
      {text && (
        <button type="button" onClick={() => {
          setText('');
          field.current?.focus();
        }}>
          Clear
        </button>
      )}
    </div>
  );
  return { input, matches };
}

export function PlacesPage({ filter }: { filter: string }) {
  useTitle('Places');
  const { data, error } = useLive(api.overview, []);
  const turned = useRef(new Map<string, boolean>());
  const { input, matches } = usePlaceFilter(data?.places, filter);
  const { error: failure, run } = useAction();
  const [report] = useDelivery((code) => run(async () => {
    if (!await openLabel(code)) navigate((await destinationOf(code, { scanned: true })).address);
  }));
  useLayoutEffect(() => listenForScans(report), [report]);
  return (
    <main class="lines">
      <header class="section-head">
        <h1>Places</h1>
        {input}
      </header>
      <Problem text={failure ?? error} />
      {matches?.length === 0 && <p class="empty" role="status">No matching places.</p>}
      {matches ? (
        <ThingList things={matches} open={({ code }) => placeAddress(code)} />
      ) : (
        <PlaceTree places={data?.places ?? []} turned={turned.current}>
          {(place) => (
            <>
              <span class="row-title">
                <ThingIcon thing={place} />
                {place.elevation && <b class="elevation">{place.elevation}</b>}
                <Name of={place} />
              </span>
              <span class="row-meta">
                {isPlace(place) && !isPart(place) && <Mobility portable={place.portable} />}
                <small>{describeContents(place.contentCount)}</small>
              </span>
            </>
          )}
        </PlaceTree>
      )}
      {data?.places.length === 0 && <p class="empty">Start with the biggest place, such as your house.</p>}
      <a class="button wide" href="/new?as=location">
        Add a location
      </a>
    </main>
  );
}
