import { useState } from 'preact/hooks';
import { isSame } from '../shared/codes.js';
import { compartmentAt, DEFAULT_GRID } from '../shared/cases.js';
import { drawerPlaces, fitsFrame, framePlaces, isFrame, looseIn, MAX_COLUMNS, MAX_ROWS, rowName, type DrawerRow } from '../shared/drawers.js';
import { confirmedMove, destinationProblem } from '../shared/move.js';
import { MAX_NAME, placedName } from '../shared/names.js';
import { isBin, type Standing, type Thing, type ThingDetail } from '../shared/types.js';
import { api } from './api.js';
import { Dialog, useContent } from './dialog.js';
import { ThingPicker } from './finder.js';
import { useAction, useLoad, useRepeatedSave } from './hooks.js';
import { CaseSketch } from './case.js';
import { SpotDialog } from './compartments.js';
import { LayoutPicker, layoutOf, type BinLayout } from './layouts.js';
import { useLabelOption } from './printing/label-option.js';
import { ToolboxFront, ToolboxSketch } from './toolbox.js';
import { Field, Name, NameLink, Notice, Problem, ThingList, Whereabouts } from './ui.js';
import './drawers.css';

const repeat = (count: number, columns: number, height = 1) => Array.from({ length: count }, () => ({ columns, height }));
export const DEFAULT_ROWS = [...repeat(4, 8), ...repeat(2, 2, 2)];
const presets = [DEFAULT_ROWS, repeat(10, 6)];
const total = (rows: DrawerRow[]) => rows.reduce((sum, row) => sum + row.columns, 0);

interface FrontProps {
  rows: DrawerRow[];
  drawers?: (Standing & { firstInside?: string })[] | undefined;
  marked?: string | undefined;
  selected?: string | undefined;
  moving?: Thing | undefined;
  choose?: (place: string) => void;
}

function Front({ rows, drawers, marked, selected, moving, choose }: FrontProps) {
  const bins = new Map(drawers?.map((thing) => [thing.drawer, thing]));
  const canTrade = moving?.drawer && bins.get(moving.drawer)?.id === moving.id;
  return (
    <span class={`drawer-front${choose ? '' : ' drawer-sketch'}`} aria-hidden={!choose || undefined}>
      {drawerPlaces(rows).map((places, i) => (
        <span class="drawer-row" key={i} style={{ '--height': rows[i]!.height }}>
          {places.map((place) => {
            const bin = bins.get(place);
            const here = bin && isSame(bin.id, marked);
            const name = bin?.firstInside || bin?.name;
            const title = bin ? `${place}: ${name}${bin.contentCount ? '' : ', empty drawer'}` : `${place}: no drawer`;
            const look = `drawer-face${!bin && drawers ? ' drawer-hole' : ''}${here ? ' drawer-mark' : ''}`;
            if (!choose) return <span class={look} key={place} />;
            return (
              <button
                key={place} type="button" class={look} title={title} aria-label={title}
                aria-current={here ? 'location' : undefined} aria-pressed={selected === place}
                disabled={!!moving && (moving.id === bin?.id || (!!bin && !canTrade) || !fitsFrame(moving, { organizer: rows }, place))}
                onClick={() => choose(place)}
              >
                <b>{place}</b>
                {bin && <span>{name}</span>}
              </button>
            );
          })}
        </span>
      ))}
    </span>
  );
}

export function DrawerSketch({ rows }: { rows: DrawerRow[] }) {
  return <Front rows={rows} />;
}

/** Where to reach: the drawer in its organizer, the case in its toolbox, and the compartment in its case. */
export function DrawerReach({ thing, nearbyDrawers }: ThingDetail) {
  const path = [...thing.path, thing];
  const at = path.map((node) => !!node.drawer).lastIndexOf(true);
  const owner = path[at - 1];
  const bin = path[at];
  const lies = path.map((node) => !!node.compartment).lastIndexOf(true);
  const holder = path[lies - 1];
  const box = bin && owner?.toolbox && nearbyDrawers && <ToolboxSketch toolbox={owner.toolbox} binColor={owner.binColor} cases={nearbyDrawers} marked={bin.id} />;
  return (
    <>
      {bin && owner?.organizer && nearbyDrawers && (
        <a class="reach drawer-reach" href={`/${owner.code}?at=${bin.code}`}>
          <Front rows={owner.organizer} drawers={nearbyDrawers} marked={bin.code} />
          <span><b>Drawer {bin.drawer}</b><small><Name of={owner} /></small></span>
        </a>
      )}
      {box && bin !== holder && (
        <a class="reach drawer-reach" href={`/${owner.code}?at=${bin.code}`}>
          {box}
          <span><b>{placedName(bin)}</b><small><Name of={owner} /></small></span>
        </a>
      )}
      {holder?.grid && (
        <a class="reach drawer-reach" href={`/${holder.code}?at=${path[lies]!.code}`}>
          {bin === holder && box}
          <CaseSketch grid={holder.grid} binColor={holder.binColor} marked={path[lies]!.compartment} />
          <span>
            <b>{path[lies]!.compartment}</b>
            <small>{placedName(holder)}</small>
            {bin === holder && box && <small>{owner.name}</small>}
          </span>
        </a>
      )}
    </>
  );
}

const numbers = (through: number) => Array.from({ length: through }, (_, i) => <option key={i}>{i + 1}</option>);

export function RowPicker({ rows, change }: { rows: DrawerRow[]; change: (rows: DrawerRow[]) => void }) {
  const groups: (DrawerRow & { count: number; start: number })[] = [];
  rows.forEach(({ columns, height }, start) => {
    const last = groups.at(-1);
    if (last && last.columns === columns && last.height === height) last.count++;
    else groups.push({ columns, height, start, count: 1 });
  });
  return (
    <div class="row-picker">
      <div class="row-presets">
        {presets.map((preset) => (
          <button type="button" key={preset.length} aria-pressed={JSON.stringify(rows) === JSON.stringify(preset)} onClick={() => change(preset)}>
            {total(preset)} drawers
          </button>
        ))}
      </div>
      <div class="row-preview"><DrawerSketch rows={rows} /></div>
      <div class="row-fields">
        <b>{total(rows)}</b><span>Rows</span><span>Across</span><span>Height</span><span />
        {groups.map(({ count, start, columns, height }) => {
          const end = start + count;
          const label = count === 1 ? rowName(start) : `${rowName(start)}–${rowName(end - 1)}`;
          const replace = (next: DrawerRow[]) => change([...rows.slice(0, start), ...next, ...rows.slice(end)]);
          return (
            <div key={start} class="row-group">
              <b>{label}</b>
              <select aria-label={`Rows ${label}`} value={count} onChange={(e) => replace(repeat(Number(e.currentTarget.value), columns, height))}>
                {numbers(MAX_ROWS - rows.length + count)}
              </select>
              <select aria-label={`Drawers across ${label}`} value={columns} onChange={(e) => replace(repeat(count, Number(e.currentTarget.value), height))}>
                {numbers(MAX_COLUMNS)}
              </select>
              <select aria-label={`Height ${label}`} value={height} onChange={(e) => replace(repeat(count, columns, Number(e.currentTarget.value)))}>
                {numbers(3)}
              </select>
              <button type="button" aria-label={`Remove ${label}`} disabled={groups.length === 1} onClick={() => replace([])}>−</button>
            </div>
          );
        })}
      </div>
      <button type="button" disabled={rows.length === MAX_ROWS} onClick={() => change([...rows, ...repeat(1, rows.at(-1)?.columns === 2 ? 4 : 2)])}>Add row</button>
    </div>
  );
}

interface PanelProps {
  data: ThingDetail;
  refresh: () => Promise<void>;
}

interface ChoosePositionProps {
  data: ThingDetail;
  bin: Thing;
  busy: boolean;
  move: (position: string | null, swap?: string) => void;
}

/** A case goes into an empty slot, and one that is in this toolbox already also trades places. */
function canTake({ thing, contents }: ThingDetail, bin: Thing, place: string) {
  const other = contents.find((item) => item.drawer === place);
  const isHere = bin.parent === thing.id && Boolean(bin.drawer);
  return other?.id !== bin.id && (!other || isHere) && fitsFrame(bin, thing, place);
}

function ChoosePosition({ data, bin, busy, move }: ChoosePositionProps) {
  const [target, setTarget] = useState<string>();
  const other = target ? data.contents.find((item) => item.drawer === target) : undefined;
  return (
    <>
      {data.thing.toolbox ? (
        <ToolboxFront
          box={{ ...data.thing, toolbox: data.thing.toolbox }} cases={data.contents} marked={bin.id}
          choose={{ selected: target, onSlot: setTarget, canTake: (place) => canTake(data, bin, place) }}
        />
      ) : <Front rows={data.thing.organizer!} drawers={data.contents} moving={bin} selected={target} marked={bin.code} choose={setTarget} />}
      {other && <p>Trade <Name of={bin} /> with <Name of={other} />?</p>}
      {target && <button type="button" class="primary" disabled={busy} onClick={() => move(target, other?.id)}>
        {other ? `Trade ${bin.drawer} and ${target}` : `Move to ${data.thing.toolbox ? 'slot ' : ''}${target}`}
      </button>}
      {!target && (bin.drawer || bin.parent !== data.thing.id) && (
        <button type="button" disabled={busy} onClick={() => move(null)}>Leave loose</button>
      )}
    </>
  );
}

export function DrawerDestination({ owner, bin, busy, move, cancel }: Omit<ChoosePositionProps, 'data'> & { owner: Thing; cancel: () => void }) {
  const { data, error } = useLoad(() => api.detail(owner.id), [owner.id]);
  return (
    <Dialog title={`Move to ${owner.name}`} onClose={cancel} focusNothing>
      {(close) => (
        <div class="form drawer-actions">
          <Name of={bin} />
          {data && isFrame(data.thing) && <ChoosePosition data={data} bin={bin} busy={busy} move={move} />}
          <Problem text={data && !isFrame(data.thing) ? 'The organizer changed.' : error} />
          <button type="button" class="link" disabled={busy} onClick={close}>Cancel</button>
        </div>
      )}
    </Dialog>
  );
}

export function OrganizerDialog({ data, refresh, onClose }: PanelProps & { onClose: () => void }) {
  return (
    <Dialog title={changeName(data.thing) ?? 'Make an organizer'} onClose={onClose} focusNothing>
      {(_, finish) => <LayoutForm data={data} refresh={refresh} finish={finish} />}
    </Dialog>
  );
}

/** What the button is called that changes the places in a bin, or undefined for one without any. */
export const changeName = ({ organizer, toolbox, grid }: Pick<Thing, 'organizer' | 'toolbox' | 'grid'>) =>
  organizer ? 'Change rows' : toolbox ? 'Change slots' : grid ? 'Change compartments' : undefined;

/** What the places are called, one bin in them, and what they are in. */
const PLACES = {
  organizer: { places: 'rows', inside: 'drawers', holder: 'bin' },
  toolbox: { places: 'slots', inside: 'cases', holder: 'toolbox' },
  grid: { places: 'compartments', inside: 'things', holder: 'case' },
};

function LayoutForm({ data, refresh, finish }: PanelProps & { finish: () => void }) {
  const previous = layoutOf(data.thing);
  const [layout, setLayout] = useState<BinLayout>(previous ?? { organizer: DEFAULT_ROWS });
  const [isKept, setKept] = useState(true);
  const { busy, error, run } = useAction();
  const save = useRepeatedSave('organizer');
  useContent({ isSending: busy, isUnsaved: false });
  const kind = Object.keys(layout)[0] as keyof typeof PLACES;
  const { places, inside, holder } = PLACES[kind];
  const { grid } = layout;
  const lost = grid
    ? data.contents.filter(({ compartment }) => compartment && (!isKept || !compartmentAt(grid, compartment)))
    : looseIn(data.contents, isKept ? layout : {});
  const submit = () => run(async () => {
    await save((key) => api.organize(data.thing.id, { ...(isKept ? layout : { [kind]: null }), version: data.splitVersion! }, key));
    await refresh();
    finish();
  });
  return (
    <div class="form">
      {isKept && <LayoutPicker layout={layout} binColor={data.thing.binColor} change={setLayout} canTurn={!previous} />}
      {data.thing.binLook && <Notice tone="warn">This layout replaces the ammo case drawing.</Notice>}
      {previous && !(grid && data.thing.drawer) && (
        <button type="button" class="link" onClick={() => setKept(!isKept)}>{isKept ? `Remove all ${places}` : `Keep ${places}`}</button>
      )}
      {lost.length > 0 && <Notice tone="warn">These {inside} will be loose in the {isKept || kind === 'organizer' ? holder : 'bin'}: {lost.map(placedName).join(', ')}.</Notice>}
      <Problem text={error} />
      <div class="sticky buttons">
        <button type="button" disabled={busy} onClick={finish}>Cancel</button>
        <button type="button" class="primary" disabled={busy || (isKept && JSON.stringify(previous) === JSON.stringify(layout))} onClick={submit}>
          {!isKept ? `Remove ${places}` : kind === 'grid' ? 'Save' : `Save ${places}`}
        </button>
      </div>
    </div>
  );
}

export function Drawers({ data, refresh, marked }: PanelProps & { marked?: string | undefined }) {
  const [place, setPlace] = useState<string>();
  const [list, setList] = useState(false);
  const [isTop, setTop] = useState(false);
  const [moved, setMoved] = useState<Thing>();
  const { busy, run, error } = useAction();
  const undo = useRepeatedSave('undo-drawer');
  const { organizer: rows, toolbox } = data.thing;
  const drawers = data.contents.filter((bin) => bin.drawer);
  const taken = new Set(drawers.map((bin) => bin.drawer));
  const places = framePlaces(data.thing);
  const next = places.slice(places.indexOf(place!) + 1).find((name) => !taken.has(name));
  return (
    <section class="drawer-panel">
      <div class="section-head">
        <h2>{toolbox ? 'Cases' : 'Drawers'} <small>{drawers.length} of {places.length}</small></h2>
        {rows && <button type="button" class="link" aria-expanded={list} onClick={() => setList(!list)}>{list ? 'Show front' : 'Show names'}</button>}
      </div>
      {toolbox && (
        <ToolboxFront
          box={{ ...data.thing, toolbox }} cases={drawers} marked={marked}
          actions={{ top: data.contents.filter((thing) => !thing.drawer), onTop: () => setTop(true), onSlot: setPlace }}
        />
      )}
      {isTop && <SpotDialog data={data} refresh={refresh} onClose={() => setTop(false)} />}
      {rows && (list ? <ThingList things={drawers} showPath={false} /> : (
        <Front rows={rows} drawers={drawers} marked={marked} choose={setPlace} />
      ))}
      {moved && (
        <Notice tone="good">
          <NameLink of={moved} /> {moved.drawer ? 'moved.' : toolbox ? 'is in the top compartment.' : 'is loose in the bin.'}{' '}
          <button type="button" disabled={busy} onClick={() => run(async () => {
            await undo((key) => api.undoMove(moved.id, { movedAt: moved.lastSeenAt }, key));
            setMoved(undefined);
            await refresh();
          })}>Undo</button>
        </Notice>
      )}
      <Problem text={error} />
      {place && (
        <Dialog key={place} title={!toolbox ? `Drawer ${place}` : taken.has(place) ? `Case ${place}` : `Slot ${place}`} onClose={() => setPlace(undefined)} focusNothing>
          {(close, finish) => (
            <DrawerForm
              data={data} place={place} next={next} close={close}
              done={async (bin, more) => {
                setMoved(bin);
                await refresh();
                finish();
                if (more) setPlace(next);
              }}
            />
          )}
        </Dialog>
      )}
    </section>
  );
}

interface DrawerProps {
  data: ThingDetail;
  place: string;
  next: string | undefined;
  close: () => void;
  done: (moved?: Thing, more?: boolean) => Promise<void>;
}

function fitting(bin: Thing, owner: Thing, place: string) {
  if (!isBin(bin)) return { text: owner.toolbox ? 'Choose a case.' : 'Choose a bin.' };
  const problem = destinationProblem(bin, owner);
  if (problem && !problem.alreadyThere) return problem;
  return fitsFrame(bin, owner, place) ? null : { text: owner.toolbox ? 'This bin is not a case.' : `This drawer does not fit at ${place}.` };
}

function DrawerForm({ data, place, next, close, done }: DrawerProps) {
  const { thing, contents } = data;
  const isCase = !!thing.toolbox;
  const [kind, empty] = isCase ? ['case', 'Case'] : ['drawer', 'Bin'];
  /** A new one is like the others in here. */
  const grid = contents.find((bin) => bin.drawer && bin.grid)?.grid ?? DEFAULT_GRID;
  const [original] = useState(() => contents.find((bin) => bin.drawer === place));
  const [picking, setPicking] = useState(false);
  const [chosen, setChosen] = useState<Thing>();
  const [moving, setMoving] = useState(false);
  const [name, setName] = useState('');
  const { busy, error, run } = useAction();
  const save = useRepeatedSave(`drawer:${thing.id}:${place}`);
  useContent({ isSending: busy, isUnsaved: !!name });
  const label = useLabelOption({ type: 'bin', tier: null, name: name.trim() || empty!, assetTag: '', drawer: place },
    undefined, false, !original && !picking, thing);
  const add = (more: boolean) => run(async () => {
    const added = await save((key) => api.create({ type: 'bin', parent: thing.id, drawer: place, name: name.trim(), ...(isCase && { grid: { rows: grid.rows, columns: grid.columns } }) }, key));
    label.print?.([added]);
    await done(undefined, more);
  });
  const move = (bin: Thing, drawer: string | null, swap?: string) => run(async () => {
    const updated = await save((key) => api.move(bin.id, {
      ...confirmedMove(bin, thing), drawer, ...(swap && { swap }),
    }, key));
    await done(updated);
  });
  const loose = contents.filter((bin) => !bin.drawer && !fitting(bin, thing, place));
  return (
    <div class="form drawer-actions">
      {original ? (
        <>
          {moving ? (
            <ChoosePosition data={data} bin={original} busy={busy} move={(position, swap) => move(original, position, swap)} />
          ) : (
            <>
              <div class="drawer-selected">
                <NameLink of={original} />
                <small>{original.contentCount ? `${original.contentCount} inside` : `Empty ${kind}`}</small>
              </div>
              <div class="buttons">
                <a class="button primary" href={`/${original.code}?in=${thing.code}`}>Open {kind}</a>
                <button type="button" onClick={() => setMoving(true)}>Move or trade</button>
                <a class="button" href={`/move?from=${original.code}`}>Move elsewhere</a>
                <a class="button" href={`/stow/${original.code}`}>Stow here</a>
                <a class="button" href={`/count/${original.code}`}>Count</a>
              </div>
            </>
          )}
        </>
      ) : picking ? (
        chosen ? (
          <>
            <Name of={chosen} />
            <Whereabouts thing={chosen} />
            <button type="button" class="primary" disabled={busy} onClick={() => move(chosen, place)}>{isCase ? `Put in slot ${place}` : `Put at ${place}`}</button>
          </>
        ) : (
          <>
            <ThingPicker label={`Code or name of the ${isCase ? kind : 'bin'}`} places check={(bin) => fitting(bin, thing, place)} onPick={setChosen} />
            {loose.length > 0 && <ThingList things={loose} showPath={false} onChoose={setChosen} />}
          </>
        )
      ) : (
        <>
          <Field label="Name">
            <input value={name} maxLength={MAX_NAME} placeholder={empty} onInput={(event) => setName(event.currentTarget.value)} />
          </Field>
          {label.panel}
          <div class="buttons">
            <button type="button" class="primary" disabled={busy || label.unavailable} onClick={() => add(false)}>New {kind}</button>
            {next && <button type="button" disabled={busy || label.unavailable} onClick={() => add(true)}>Add &amp; next · {next}</button>}
          </div>
          <button type="button" disabled={busy} onClick={() => setPicking(true)}>Put a {isCase ? kind : 'bin'} here</button>
        </>
      )}
      <Problem text={error} />
      <button type="button" class="link" disabled={busy} onClick={close}>Cancel</button>
    </div>
  );
}
