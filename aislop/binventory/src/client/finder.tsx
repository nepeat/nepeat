import { useEffect, useState } from 'preact/hooks';
import { destinationProblem } from '../shared/move.js';
import { offeredTypes, OFFERS, type Offer } from '../shared/tree.js';
import type { Thing } from '../shared/types.js';
import { api } from './api.js';
import { useLoad } from './hooks.js';
import { Problem, ThingList } from './ui.js';

export function useSearch(query: string) {
  const [settled, setSettled] = useState(query);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query), 150);
    return () => clearTimeout(timer);
  }, [query]);
  const wanted = settled.trim();
  const { data, error } = useLoad(
    async () => ({ query: wanted, things: wanted ? await api.search(wanted) : [] }),
    [wanted],
  );
  return { results: data?.query === query.trim() ? data.things : undefined, error };
}

interface FinderProps {
  label: string;
  exclude?: (thing: Thing) => boolean;
  onChoose: (thing: Thing) => void;
  onCreate?: (name: string) => void;
}

export function Finder({ label, exclude, onChoose, onCreate }: FinderProps) {
  const [text, setText] = useState('');
  const { results, error } = useSearch(text);
  const name = text.trim();
  const matches = results?.filter((thing) => !exclude?.(thing)).slice(0, 6) ?? [];
  const finish = (work: () => void) => {
    setText('');
    work();
  };

  return (
    <form
      class="finder"
      onSubmit={(event) => {
        event.preventDefault();
        if (name && onCreate) finish(() => onCreate(name));
      }}
    >
      <input
        type="text"
        aria-label={label}
        placeholder={label}
        value={text}
        autocomplete="off"
        enterkeyhint={onCreate ? 'done' : 'search'}
        onInput={(event) => setText(event.currentTarget.value)}
      />
      <Problem text={error} />
      {name && onCreate && (
        <button type="submit" class="wide">
          Add “{name}” as new
        </button>
      )}
      {name && matches.length > 0 && <ThingList things={matches} onChoose={(thing) => finish(() => onChoose(thing))} />}
      {name && results && matches.length === 0 && !onCreate && <p class="empty">Nothing matches “{name}”.</p>}
    </form>
  );
}

const offerOf = (thing: Pick<Thing, 'type' | 'portable'>) =>
  (Object.keys(OFFERS) as Offer[]).find(
    (offer) => OFFERS[offer].type === thing.type && OFFERS[offer].portable === thing.portable,
  );

export function canOffer(thing: Thing, place: Thing): boolean {
  const offer = offerOf(thing);
  return destinationProblem(thing, place) === null && (!offer || offeredTypes(place).includes(offer));
}

interface PlacePickerProps {
  filter?: (place: Thing) => boolean;
  onChoose: (place: Thing) => void;
}

export function PlacePicker({ filter, onChoose }: PlacePickerProps) {
  const [text, setText] = useState('');
  const { data, error } = useLoad(api.overview, []);
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const places = data?.places.filter((place) => {
    if (place.type === 'asset' && words.length === 0) return false;
    const names = [place, ...place.path].map((node) => `${node.code} ${node.name} ${node.elevation}`);
    return words.every((word) => names.join(' ').toLowerCase().includes(word)) && (filter?.(place) ?? true);
  });
  return (
    <div class="finder">
      <input
        type="text"
        aria-label="Filter places"
        placeholder="Type to filter places"
        value={text}
        autocomplete="off"
        onInput={(event) => setText(event.currentTarget.value)}
      />
      <Problem text={error} />
      {places && places.length > 0 && <ThingList things={places} onChoose={onChoose} />}
      {places?.length === 0 && <p class="empty">No place matches.</p>}
    </div>
  );
}
