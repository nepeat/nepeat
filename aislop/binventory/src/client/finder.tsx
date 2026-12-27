import { useEffect, useRef, useState } from 'preact/hooks';
import { completeCode } from '../shared/codes.js';
import { tagged } from '../shared/names.js';
import { namedInFull, SEARCH_LIMIT, settle } from '../shared/match.js';
import { holderProblem, type Problem as Refusal } from '../shared/move.js';
import { isTier, type Thing } from '../shared/types.js';
import { isSameUnitNumber, isUnitNumberOf, plainNumber } from '../shared/units.js';
import { api } from './api.js';
import { useAction, useLive } from './hooks.js';
import { Icon } from './icons.js';
import { ScanPanel } from './scanner.js';
import { cleanCode } from './scanning/codes.js';
import { CodeEntry, Names, Notice, PickerEntry, Problem, Section, ThingList, ThingRow } from './ui.js';

const SHOWN = 8;

export function useSearch(query: string) {
  const [settled, setSettled] = useState(query);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query), 150);
    return () => clearTimeout(timer);
  }, [query]);
  const wanted = settled.trim();
  const { data, error } = useLive(
    async () => ({ query: wanted, things: wanted ? await api.search(wanted) : [] }),
    [wanted],
  );
  return { results: data?.query === query.trim() ? data.things : undefined, error };
}

interface Matches {
  text: string;
  matches: Thing[];
  available: number;
  shown: number;
  /** None can be chosen yet, but one tap would change that. */
  isUpToThem: boolean;
  isAsked: boolean;
}

function describeMatches({ text, matches, available, shown, isUpToThem, isAsked }: Matches): string {
  const total = matches.length;
  if (total === 0) return `Nothing matches “${text}”.`;
  const count = `${total >= SEARCH_LIMIT ? 'At least ' : ''}${total}`;
  const closest = total > shown ? ` Showing the closest ${shown}.` : '';
  if (!isAsked || isUpToThem) return `${count} ${total === 1 ? 'match' : 'matches'}.${closest}`;
  if (available === 0) return `Nothing that matches “${text}” can be chosen here.${closest}`;
  if (total === 1) return `Only one thing matches “${text}”. Choose it if it is the right one.`;
  const named = namedInFull(text, matches, location.host).length;
  return named > 1
    ? `${named} things have the code “${text}”. Choose one.${closest}`
    : `${count} things match “${text}”. Choose one.${closest}`;
}

function describeIdentifier(thing: Thing, text: string): string | undefined {
  const wanted = text.toLowerCase();
  const identifiers = [
    ['Serial', thing.serialNumber],
    ...thing.identifiers.map((value) => ['Number', value] as const),
    ['Asset tag', thing.assetTag],
    ['Barcode', thing.barcode],
    ['Old code', thing.oldCode ?? ''],
  ] as const;
  const same = isUnitNumberOf(text, thing) && identifiers.find(([, value]) => isSameUnitNumber(text, value));
  return (same || identifiers.find(([, value]) => `${value} ${plainNumber(value)}`.toLowerCase().includes(wanted)))?.join(' ');
}

function isWithin(place: Thing, text: string): boolean {
  const names = [place, ...place.path].map((node) => `${node.name} ${node.elevation}`);
  const all = names.join(' ').toLowerCase();
  return text.toLowerCase().split(/\s+/).every((word) => all.includes(word));
}

export const isTouch = () => matchMedia('(pointer: coarse)').matches;

export interface Addition {
  label: string;
  run: () => unknown;
}

const levelsOf = async (shelf: Thing) => (await api.detail(shelf.id)).contents.filter(isTier);

/** Nothing stands on a shelf itself, so this offers its levels, with the highest on top. */
function LevelChoice({ shelf, onLevel }: { shelf: Thing; onLevel: (level: Thing) => unknown }) {
  const { data, error } = useLive(() => levelsOf(shelf), [shelf.id]);
  return (
    <Section title="Which level?">
      <Problem text={error} />
      <ThingList things={data ?? []} showPath={false} onChoose={(level) => void onLevel(level)} />
    </Section>
  );
}

const allowThingsIn = (asset: Thing) => api.update(asset.id, { holdsThings: true });

interface HolderProps {
  holder: Thing;
  /** For a page that does not load again by itself. */
  onAllowed?: (holder: Thing) => unknown;
  /** What happens with the level that is chosen when the holder is a shelf. */
  onLevel: (level: Thing) => unknown;
}

/** Says why nothing can go in here, and allows it on the spot where that is only a setting. */
export function HolderNotice({ holder, onAllowed, onLevel }: HolderProps) {
  const { busy, error, run } = useAction();
  const problem = holderProblem(holder);
  if (!problem) return null;
  if (problem.tiers) return <LevelChoice shelf={holder} onLevel={onLevel} />;
  const allow = () =>
    run(async () => {
      const allowed = await allowThingsIn(holder);
      await onAllowed?.(allowed);
    });
  return (
    <Notice tone="warn">
      <p>
        <Names text={problem.text} />
      </p>
      {problem.allow && (
        <button type="button" disabled={busy} onClick={allow}>
          Allow it
        </button>
      )}
      <Problem text={error} />
    </Notice>
  );
}

interface PickerProps {
  label: string;
  camera?: boolean;
  places?: boolean;
  /** Turns the camera off for as long as something else is in front. */
  paused?: boolean;
  /** Turns the camera off when this changes, such as to what was just saved. */
  closeCameraAfter?: unknown;
  check?: (thing: Thing) => Refusal | null;
  prefer?: (thing: Thing) => boolean;
  onPick: (thing: Thing, how: 'code' | 'list') => unknown;
  onUnknownScan?: (code: string) => unknown;
  additions?: (text: string, hasMatches: boolean) => Addition[];
}

export function ThingPicker({
  label,
  camera = false,
  places = false,
  paused = false,
  closeCameraAfter,
  check,
  prefer,
  onPick,
  onUnknownScan,
  additions,
}: PickerProps) {
  const [text, setText] = useState('');
  const [answer, setAnswer] = useState<{ text: string; things: Thing[]; scanned: boolean; shelf?: Thing }>();
  const [showAll, setShowAll] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const isPaused = useRef(paused);
  isPaused.current = paused;
  const wanted = answer?.scanned && answer.text === text ? text : cleanCode(text);
  const { results, error: searchError } = useSearch(wanted);
  const { data: known, error: placesError } = useLive(
    async () => (places ? (await api.overview()).places : []),
    [places],
  );
  const { error, run } = useAction();

  const isAsked = answer?.text === wanted;
  // Looked up as typed text, a scanned barcode could match a part of one of our codes.
  const found = isAsked && answer.scanned ? answer.things : (results ?? (isAsked ? answer.things : undefined));
  const problemOf = (thing: Thing) => check?.(thing) ?? null;
  const matches = [...(found ?? [])];
  const shelf = isAsked ? answer.shelf : undefined;
  if (wanted && found && known && !shelf) {
    const ids = new Set(found.map((thing) => thing.id));
    matches.push(...known.filter((place) => !ids.has(place.id) && isWithin(place, wanted)));
  }
  const canChoose = (thing: Thing) => {
    const problem = problemOf(thing);
    return !problem || problem.tiers !== undefined;
  };
  const available = matches.filter(canChoose).length;
  const shown = showAll || shelf ? matches : matches.slice(0, SHOWN);
  const browsed = wanted ? [] : (known ?? []).filter((place) => place.type !== 'asset' && !isTier(place) && canChoose(place));
  const added = wanted && found ? (additions?.(wanted, matches.length > 0) ?? []) : [];

  const change = (next: string) => {
    setText(next);
    setAnswer(undefined);
    setShowAll(false);
  };
  const refocus = () => {
    if (isTouch()) return root.current?.focus({ preventScroll: true });
    field.current?.focus();
    field.current?.select();
  };
  const clear = () => {
    change('');
    refocus();
  };
  const choose = (work: () => unknown) =>
    run(async () => {
      clear();
      await work();
    });
  const showLevels = (shelf: Thing) =>
    run(async () => {
      const things = await levelsOf(shelf);
      change(shelf.code);
      setAnswer({ text: shelf.code, things, scanned: true, shelf });
    });
  const allow = (asset: Thing) =>
    run(async () => {
      const allowed = await allowThingsIn(asset);
      clear();
      await onPick(allowed, 'list');
    });
  const lookUp = (code: string, scanned: boolean) =>
    run(async () => {
      const things = await api.search(code, scanned);
      if (!field.current || isPaused.current) return;
      const thing = settle(code, things, { scanned, prefer, host: location.host });
      const current = cleanCode(field.current.value);
      const levels = thing && problemOf(thing)?.tiers ? await levelsOf(thing) : undefined;
      const isDone = current === code || current === answer?.text;
      if (thing && !problemOf(thing)) {
        if (isDone) clear();
        return onPick(thing, 'code');
      }
      if (scanned && things.length === 0 && onUnknownScan) {
        if (isDone) clear();
        return onUnknownScan(code);
      }
      if (scanned) change(code);
      else if (current !== code) return;
      setAnswer(levels ? { text: code, things: levels, scanned: true, shelf: thing! } : { text: code, things, scanned });
      refocus();
    });
  const scan = (code: string) => lookUp(completeCode(code, location.host) ?? code, true);

  useEffect(() => {
    if (answer) root.current?.querySelector('.matches')?.scrollIntoView({ block: 'nearest' });
  }, [answer]);

  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      const rows = [...root.current!.querySelectorAll<HTMLElement>('.matches .row')];
      const next = rows.indexOf(document.activeElement as HTMLElement) + step;
      event.preventDefault();
      if (next < 0) field.current?.focus();
      else rows[next]?.focus();
    } else if (!camera && event.key.length === 1 && event.key !== ' ' && event.target !== field.current) {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      field.current?.focus();
      field.current?.select();
    }
  };

  return (
    <div class="picker" ref={root} tabIndex={-1} onKeyDown={onKeyDown}>
      <PickerEntry.Provider value={{ field, text, onText: change, onEnter: (typed) => lookUp(cleanCode(typed), false) }}>
        {camera ? <ScanPanel label={label} paused={paused} closeCameraAfter={closeCameraAfter} onCode={scan} /> : <CodeEntry label={label} onCode={scan} />}
      </PickerEntry.Provider>
      <Problem text={error ?? searchError ?? placesError} />
      <div class="matches">
        <p role="status" class={isAsked ? 'asked' : undefined}>
          {shelf && <Names text={`Choose a level of ${tagged(shelf)}.`} />}
          {wanted &&
            found &&
            !shelf &&
            describeMatches({
              text: wanted,
              matches,
              available,
              shown: shown.length,
              isUpToThem: available === 0 && matches.some((thing) => problemOf(thing)?.allow),
              isAsked,
            })}
        </p>
        {shown.length + browsed.length + added.length > 0 && (
          <ul class="rows" aria-label={wanted ? 'Matches' : 'Places'}>
            {[...shown, ...browsed].map((thing) => {
              const problem = problemOf(thing);
              return (
                <ThingRow
                  key={thing.id}
                  thing={thing}
                  note={problem?.tiers ? 'Choose a level next' : wanted ? describeIdentifier(thing, wanted) : undefined}
                  problem={problem?.tiers ? null : problem}
                  onChoose={() => (problem?.tiers ? showLevels(thing) : choose(() => onPick(thing, 'list')))}
                  onAllow={allow}
                />
              );
            })}
            {matches.length > shown.length && (
              <li>
                <button type="button" class="row" onClick={() => setShowAll(true)}>
                  Show {matches.length - shown.length} more
                </button>
              </li>
            )}
            {added.map((addition) => (
              <li key={addition.label}>
                <button type="button" class="row" onClick={() => choose(addition.run)}>
                  <Icon name="add" />
                  {addition.label}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
