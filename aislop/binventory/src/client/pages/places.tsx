import { useLayoutEffect, useRef } from 'preact/hooks';
import { filterAddress, placeAddress } from '../../shared/addresses.js';
import { isNamedBy, isPartOfCode, parsePartialCode, readAddressed } from '../../shared/codes.js';
import { closeNames } from '../../shared/match.js';
import { placedName } from '../../shared/names.js';
import { isPart, type Overview } from '../../shared/types.js';
import { FilterField } from '../filter-field.js';
import { describeContents } from '../format.js';
import { useAction } from '../hooks.js';
import { queries, useServer } from '../server.js';
import { ThingIcon } from '../icons.js';
import { PlaceTree } from '../place-tree.js';
import { navigate } from '../router.js';
import { useDelivery } from '../scanning/delivery.js';
import { listenForScans } from '../scanning/keys.js';
import { destinationOf, openLabel } from '../scanning/open.js';
import { isPlace, Mobility, Name, Problem, ThingList, useTitle } from '../ui.js';
import { ForWriters, mayWrite } from '../rights.js';

const setText = (text: string) => navigate(filterAddress('/places', text), { replace: true });

export function usePlaceFilter(overview: Overview | undefined, text: string) {
  const { places, hiddenBins = [] } = overview ?? {};
  const query = text.toLowerCase().trim();
  const code = readAddressed(query);
  const part = parsePartialCode(query);
  const words = query.split(/\s+/);
  const found = query && places ? places.filter((place) => {
    if (part && isPartOfCode(part, place)) return true;
    const path = [...place.path, place].map((node) => `${placedName(node)} ${node.elevation} ${node.compartment ?? ''}`).join(' ').toLowerCase();
    return words.every((word) => path.includes(word) || place.binColor?.startsWith(word));
  }) : undefined;
  if (code && found) found.push(...hiddenBins.filter((place) => isNamedBy(code, place)));
  const matches = found?.length === 0 && places
    ? closeNames(places, query, (place) => [...place.path, place].map((node) => node.name).join(' ')) : found;
  const input = (!!places?.length || !!hiddenBins.length || text) && (
    <FilterField label="Filter places" placeholder="Name, color or code" value={text} onChange={setText} />
  );
  const hidden = !query && hiddenBins.length > 0 && (
    <details>
      <summary>Hidden bins ({hiddenBins.length})</summary>
      <ThingList things={hiddenBins} open={({ code }) => `/${code}`} />
    </details>
  );
  return { input, matches, hidden };
}

export function PlacesPage({ filter }: { filter: string }) {
  useTitle('Places');
  const { data, error } = useServer(queries.overview);
  const turned = useRef(new Map<string, boolean>());
  const { input, matches, hidden } = usePlaceFilter(data, filter);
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
      {hidden}
      {matches?.length === 0 && <p class="empty" role="status">No matching places.</p>}
      {matches ? (
        <ThingList things={matches} searchResult open={({ code }) => placeAddress(code)} />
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
      {data?.places.length === 0 && !hidden && <p class="empty">{mayWrite() ? 'Start with the biggest place, such as your house.' : 'No places yet.'}</p>}
      <ForWriters><a class="button wide" href="/new?as=location">
        Add a location
      </a></ForWriters>
    </main>
  );
}
