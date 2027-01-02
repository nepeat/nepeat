import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { completeCode, isNamedBy, readTagId } from '../shared/codes.js';
import { tagged } from '../shared/names.js';
import { namedInFull, settle } from '../shared/match.js';
import { PAGE_SIZE } from '../shared/pages.js';
import { looksLikePairing } from '../shared/pairing.js';
import { holderProblem, type Problem as Refusal } from '../shared/move.js';
import { isBin, isTier, type Thing } from '../shared/types.js';
import { api } from './api.js';
import { numbersForSearch } from './format.js';
import { useAction } from './hooks.js';
import { queries, useServer } from './server.js';
import { useReloadLoss } from './reload.js';
import { Icon } from './icons.js';
import { usePaged, usePortion } from './pages.js';
import { ScanPanel, type CameraShortcut } from './scanner.js';
import { openLabel } from './scanning/open.js';
import { cleanCode } from './scanning/codes.js';
import type { ScanFlow } from './scanning/delivery.js';
import { CodeEntry, Names, Notice, PickerEntry, Problem, Section, ThingList, ThingRow } from './ui.js';
import { mayWrite } from './rights.js';

const SHOWN = 8;
export const SEARCH_AFTER = 100;

interface SearchOptions {
  tag?: string;
  scanned?: boolean;
  oneOffs?: boolean;
  places?: boolean;
  except?: string | undefined;
  remember?: boolean;
}

export const searchKey = (text: string, scanned = false) => `${scanned ? 'scan' : 'search'}:${text}`;

export function useSearch(query: string, { scanned = false, oneOffs, places, except, tag, remember = false }: SearchOptions = {}) {
  const [settled, setSettled] = useState(query);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query), SEARCH_AFTER);
    return () => clearTimeout(timer);
  }, [query]);
  const wanted = settled.trim();
  const key = remember && !scanned && !tag ? searchKey(wanted) : JSON.stringify([wanted, scanned, oneOffs, places, except, tag]);
  const page = usePaged(key, queries.search({ text: wanted, scanned, oneOffs, places, except, tag }), remember);
  const current = wanted === query.trim();
  return { results: current ? page.rows : undefined, total: current ? page.total : undefined, more: current && page.more, error: page.error };
}

interface Matches {
  text: string;
  matches: Thing[];
  total: number;
  available: number;
  shown: number;
  isAsked: boolean;
}

function describeMatches({ text, matches, total, available, shown, isAsked }: Matches): string {
  if (total === 0) return `Nothing matches “${text}”.`;
  const closest = total > shown ? ` Showing the closest ${shown}.` : '';
  if (!isAsked || available === 0) return `${total} ${total === 1 ? 'match' : 'matches'}.${closest}`;
  if (total === 1) return `Only one thing matches “${text}”. Choose it if it is the right one.`;
  const named = namedInFull(text, matches, location.host).length;
  return named > 1 && total === matches.length
    ? `${named} things have the code “${text}”. Choose one.${closest}`
    : `${total} things match “${text}”. Choose one.${closest}`;
}

export const isTouch = () => matchMedia('(pointer: coarse)').matches;

export interface Addition {
  label: string;
  run: () => unknown;
}

const levelsOf = async (shelf: Thing) => (await api.detail(shelf.id)).contents.filter(isTier);

/** Nothing stands on a shelf itself, so this offers its levels, with the highest on top. */
function LevelChoice({ shelf, onLevel }: { shelf: Thing; onLevel: (level: Thing) => unknown }) {
  const { data, error } = useServer(queries.thing(shelf.id));
  const levels = data?.contents.filter(isTier) ?? [];
  return (
    <Section title="Which level?">
      <Problem text={error} />
      <ThingList things={levels} showPath={false} onChoose={(level) => void onLevel(level)} />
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
      {holder.loan && <a class="button" href={`/${holder.loan.root.code}`}>It is back</a>}
      {problem.allow && mayWrite() && (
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
  canTake?: boolean;
  clearable?: boolean;
  camera?: boolean;
  typeToFocus?: boolean;
  shortcut?: CameraShortcut;
  places?: boolean;
  binsFirst?: boolean;
  lastStow?: string | null;
  /** Turns the camera off for as long as something else is in front. */
  paused?: boolean;
  /** Turns the camera off when this changes, such as to what was just saved. */
  closeCameraAfter?: unknown;
  scanFlow?: ScanFlow & { stopAtChoice?: boolean };
  check?: (thing: Thing) => Refusal | null;
  /** Throws if what is moving is somewhere else by now, before this says that it is there already. */
  recheck?: (place: Thing) => Promise<unknown>;
  chooseAnother?: string;
  prefer?: (thing: Thing) => boolean;
  onPick: (thing: Thing, how: 'code' | 'list') => unknown;
  confirmPick?: (thing: Thing) => string | undefined;
  onUnknownScan?: (code: string) => unknown;
  additions?: (text: string, hasMatches: boolean) => Addition[];
}

function binRank(thing: Thing) {
  if (thing.drawer || thing.grid || thing.slot) return 2;
  return isBin(thing) ? 0 : 1;
}

export function ThingPicker({
  label,
  canTake = false,
  clearable = false,
  camera = false,
  typeToFocus = !camera,
  shortcut,
  places = false,
  binsFirst,
  lastStow,
  paused = false,
  closeCameraAfter,
  scanFlow,
  check,
  recheck,
  chooseAnother,
  prefer,
  onPick,
  confirmPick,
  onUnknownScan,
  additions,
}: PickerProps) {
  const restored = canTake ? (history.state as { scan?: { text: string; scanned: boolean } } | null)?.scan : undefined;
  const [text, setText] = useState(restored?.text ?? '');
  useReloadLoss(!canTake && !!text && `your entry in “${label}”`);
  const [alreadyThere, setAlreadyThere] = useState<string>();
  const [answer, setAnswer] = useState<{ text: string; things: Thing[]; scanned: boolean; shelf?: Thing; confirming?: boolean } | undefined>(
    restored?.scanned ? { ...restored, things: [] } : undefined,
  );
  const [showAll, setShowAll] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const dropLookup = useRef<() => void>(undefined);
  const isPaused = useRef(paused);
  isPaused.current = paused;
  useLayoutEffect(() => {
    if (paused) dropLookup.current?.();
  }, [paused]);
  const wanted = answer?.scanned && answer.text === text ? text : cleanCode(text);
  const { results, total, more, error: searchError } = useSearch(wanted, {
    scanned: answer?.text === wanted && answer.scanned, places, remember: canTake,
  });
  const { data: overview, error: placesError } = useServer({ ...queries.overview, enabled: !!places });
  const known = overview?.places;
  const { busy, error, run } = useAction();

  const isAsked = answer?.text === wanted;
  const found = isAsked && (answer.shelf || answer.confirming) ? answer.things : (results ?? (isAsked ? answer.things : undefined));
  const problemOf = (thing: Thing) => check?.(thing) ?? null;
  const matches = found ?? [];
  const shelf = isAsked ? answer.shelf : undefined;
  const canChoose = (thing: Thing) => {
    const problem = problemOf(thing);
    return !problem || problem.tiers !== undefined;
  };
  const available = matches.filter(canChoose).length;
  const shown = showAll || shelf || (total ?? 0) > PAGE_SIZE ? matches : matches.slice(0, SHOWN);
  const recent = !wanted && lastStow ? known?.find((place) => place.id === lastStow && !problemOf(place)) : undefined;
  const browsed = wanted ? [] : (known ?? []).filter((place) => place !== recent && place.type !== 'asset' && !isTier(place) && canChoose(place));
  if (binsFirst) browsed.sort((a, b) => binRank(a) - binRank(b));
  if (recent) browsed.unshift(recent);
  const placesPage = usePortion(wanted, browsed);
  const added = wanted && found ? (additions?.(wanted, matches.length > 0) ?? []) : [];
  const numbers = wanted && shown.length && !shelf ? numbersForSearch(wanted) : undefined;

  const change = (next: string) => {
    setText(next);
    setAlreadyThere(undefined);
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
  /** Undefined as soon as the field is cleared, so that the next lookup does not wait for this one. */
  const unlessCleared = <T,>(answer: Promise<T>) =>
    Promise.race([answer, new Promise<undefined>((resolve) => (dropLookup.current = () => resolve(undefined)))]);
  const startOver = () => {
    dropLookup.current?.();
    change('');
    field.current?.focus();
  };
  const choose = (work: () => unknown) =>
    run(async () => {
      clear();
      await work();
    });
  const showLevels = (shelf: Thing) =>
    run(async () => {
      const things = await unlessCleared(levelsOf(shelf));
      if (!things) return;
      change(shelf.code);
      setAnswer({ text: shelf.code, things, scanned: true, shelf });
    });
  const allow = (asset: Thing) =>
    run(async () => {
      const allowed = await allowThingsIn(asset);
      clear();
      await onPick(allowed, 'list');
    });
  const lookUp = (code: string, scanned: boolean, raw = code) =>
    run(async () => {
      if (canTake && await unlessCleared(openLabel(raw)) !== false) return;
      setAlreadyThere(undefined);
      const pairing = looksLikePairing(code);
      const things = await unlessCleared(pairing ? api.scan(code) : api.search(code, scanned));
      if (!things || !field.current || isPaused.current) return;
      const tag = canTake && !scanned ? readTagId(raw) : null;
      const thing = pairing || tag ? (things.length === 1 && (!tag || isNamedBy(tag, things[0]!)) ? things[0]! : null)
        : settle(raw, things, { scanned, prefer, host: location.host });
      const current = cleanCode(field.current.value);
      const problem = thing && problemOf(thing);
      const isShelf = thing !== null && problem?.tiers !== undefined;
      const levels = isShelf ? await unlessCleared(levelsOf(thing)) : undefined;
      if (isShelf && !levels) return;
      const isDone = current === code || current === answer?.text;
      if (problem?.alreadyThere) {
        if (!scanned && !isDone) return;
        clear();
        await recheck?.(thing!);
        setAlreadyThere(problem.text);
        return;
      }
      if (thing && !problem) {
        if (confirmPick?.(thing)) {
          change(code);
          setAnswer({ text: code, things: [thing], scanned, confirming: true });
          return refocus();
        }
        if (isDone) clear();
        return onPick(thing, 'code');
      }
      if (scanned && things.length === 0 && onUnknownScan && completeCode(raw, location.host) === null) {
        if (isDone) clear();
        return onUnknownScan(code);
      }
      if (scanned) change(code);
      else if (current !== code) return;
      setAnswer(levels ? { text: code, things: levels, scanned: true, shelf: thing! } : { text: code, things, scanned });
      refocus();
    });
  const scan = (code: string) => lookUp(completeCode(code, location.host) ?? code, true, code);

  useEffect(() => {
    if (answer || alreadyThere) root.current?.querySelector('.matches')?.scrollIntoView({ block: 'nearest' });
  }, [answer, alreadyThere]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (clearable && text && event.key === 'Escape' && !event.isComposing) {
      event.preventDefault();
      return startOver();
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      const rows = [...root.current!.querySelectorAll<HTMLElement>('.matches button.row')];
      const next = rows.indexOf(document.activeElement as HTMLElement) + step;
      event.preventDefault();
      if (next < 0) field.current?.focus();
      else rows[next]?.focus();
    } else if (typeToFocus && event.key.length === 1 && event.key !== ' ' && event.target !== field.current) {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      field.current?.focus();
      field.current?.select();
    }
  };

  return (
    <div class="picker mt-3 focus:outline-none" data-scan-flow={scanFlow && ''} ref={root} tabIndex={-1} onKeyDown={onKeyDown}>
      <PickerEntry.Provider value={{ field, text, onText: change, onEnter: (typed) => lookUp(cleanCode(typed), false), onClear: clearable ? startOver : undefined }}>
        {camera ? (
          <ScanPanel
            label={label}
            shortcut={shortcut}
            paused={paused}
            closeCameraAfter={closeCameraAfter}
            onCode={scan}
            flow={scanFlow && {
              ...scanFlow,
              busy: paused || busy || !!answer?.confirming || Boolean(scanFlow.busy),
              stop: error || (scanFlow.stopAtChoice && (answer || alreadyThere)) || scanFlow.stop,
            }}
          />
        ) : (
          <CodeEntry label={label} onCode={scan} />
        )}
      </PickerEntry.Provider>
      <Problem text={error ?? searchError ?? placesError} reveal={Boolean(scanFlow && error)} />
      <div class="matches">
        {alreadyThere && (
          <Notice tone="good">
            <p><Names text={alreadyThere} /> No move needed.</p>
            {chooseAnother && (
              <button type="button" onClick={() => {
                change('');
                field.current?.focus();
              }}>
                {chooseAnother}
              </button>
            )}
          </Notice>
        )}
        <p role="status" class={`mb-0 empty:mt-0 ${isAsked ? 'asked font-semibold text-ink' : 'text-quiet'}`}>
          {shelf && <Names text={`Choose a level of ${tagged(shelf)}.`} />}
          {wanted &&
            found &&
            !shelf &&
            describeMatches({
              text: wanted,
              matches,
              total: total ?? matches.length,
              available,
              shown: shown.length,
              isAsked,
            })}
        </p>
        {shown.length + browsed.length + added.length > 0 && (
          <ul class={wanted ? 'rows rows-search' : 'rows'} aria-label={wanted ? 'Matches' : 'Places'}>
            {[...shown, ...placesPage.rows].map((thing, index) => {
              const problem = problemOf(thing);
              return (
                <ThingRow
                  key={thing.id}
                  thing={thing}
                  previous={shown[index - 1]}
                  searchResult={!!wanted || places}
                  numbers={numbers?.(thing)}
                  canTake={canTake}
                  note={thing === recent ? 'Last stow' : problem?.tiers ? 'Choose a level next' : undefined}
                  problem={problem?.tiers ? null : problem}
                  confirmChoice={!problem ? confirmPick?.(thing) : undefined}
                  onAbortChoice={answer?.confirming && answer.scanned ? clear : undefined}
                  onChoose={() => {
                    if (problem?.tiers) return showLevels(thing);
                    if (canTake) {
                      const scan = total && total > PAGE_SIZE ? { text, scanned: !!answer?.scanned } : undefined;
                      history.replaceState({ ...history.state, scan }, '');
                    }
                    return choose(() => onPick(thing, 'list'));
                  }}
                  onAllow={mayWrite() ? allow : undefined}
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
        {!shelf && (wanted ? more : placesPage.more)}
      </div>
    </div>
  );
}
