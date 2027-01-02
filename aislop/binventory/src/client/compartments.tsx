import { useState } from 'preact/hooks';
import { amountError, parseAmount } from '../shared/amount.js';
import { AmountField } from './amount-field.js';
import { compartmentsOf } from '../shared/cases.js';
import { confirmedMove } from '../shared/move.js';
import { MAX_NAME } from '../shared/names.js';
import type { Thing, ThingDetail } from '../shared/types.js';
import { api } from './api.js';
import { CaseDrawing } from './case.js';
import { Dialog, useContent } from './dialog.js';
import { OrganizerDialog } from './drawers.js';
import { useAction, useRepeatedSave } from './hooks.js';
import { useOnce } from './server.js';
import { AddDialog } from './pages/edit.js';
import { stowAgain, usedUpTwin } from './stow-again.js';
import { Field, Name, Problem, ThingList } from './ui.js';
import { ForWriters, mayWrite } from './rights.js';

interface PanelProps {
  data: ThingDetail;
  refresh: () => Promise<void>;
}

/** A case from above, where a tap shows or adds what is in a compartment. */
export function Compartments({ data, refresh, marked }: PanelProps & { marked?: string | undefined }) {
  const [spot, setSpot] = useState<string>();
  const [isArranging, setArranging] = useState(false);
  const { contents, thing } = data;
  const grid = thing.grid!;
  const names = compartmentsOf(grid).map(({ name }) => name);
  const full = new Set(contents.flatMap(({ compartment }) => compartment ?? []));
  const next = names.slice(names.indexOf(spot!) + 1).find((name) => !full.has(name));
  return (
    <section class="drawer-panel mt-2">
      <div class="section-head min-h-touch">
        <h2>Compartments <small>{full.size} of {names.length}</small></h2>
        <ForWriters><button type="button" class="link" onClick={() => setArranging(true)}>Dividers</button></ForWriters>
      </div>
      <CaseDrawing grid={grid} binColor={thing.binColor} things={contents} marked={marked} choose={setSpot} />
      {spot && <SpotDialog key={spot} data={data} refresh={refresh} spot={spot} next={next} onNext={setSpot} onClose={() => setSpot(undefined)} />}
      {isArranging && <OrganizerDialog data={data} refresh={refresh} onClose={() => setArranging(false)} />}
    </section>
  );
}

interface SpotProps extends PanelProps {
  /** A compartment of a case. Without it, this is about what lies in the top compartment of a toolbox. */
  spot?: string | undefined;
  next?: string | undefined;
  onNext?: (spot: string) => void;
  onClose: () => void;
}

/** What is in a compartment, with everything to put into it. */
export function SpotDialog({ data, refresh, spot, next, onNext, onClose }: SpotProps) {
  const [isAdding, setAdding] = useState(false);
  const place = data.thing;
  if (isAdding) return <AddDialog into={place} compartment={spot} offer={spot ? 'consumable' : 'asset'} onAdded={() => void refresh()} onClose={onClose} />;
  return (
    <Dialog title={spot ? `Compartment ${spot}` : 'Top compartment'} onClose={onClose} focusNothing>
      {(close, finish) => (
        <SpotForm
          data={data} spot={spot} next={next} close={close} addOther={() => setAdding(true)}
          done={async (goOn) => {
            await refresh();
            finish();
            if (goOn && next) onNext?.(next);
          }}
        />
      )}
    </Dialog>
  );
}

interface SpotFormProps extends Pick<SpotProps, 'data' | 'spot' | 'next'> {
  close: () => void;
  addOther: () => void;
  done: (goOn?: boolean) => Promise<void>;
}

function SpotForm({ data, spot, next, close, addOther, done }: SpotFormProps) {
  const { thing: place, contents } = data;
  const inside = contents.filter((thing) => (spot ? thing.compartment === spot : !thing.drawer));
  // What is in use or was not seen keeps its place, because moving it would say that it is here.
  const present = inside.filter(({ state, sighting }) => state !== 'in_use' && sighting === 'seen');
  const loose = spot ? contents.filter((thing) => !thing.compartment) : [];
  const [isMoving, setMoving] = useState(false);
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('');
  const { busy, error, run } = useAction();
  const save = useRepeatedSave(`spot:${place.id}:${spot}`);
  useContent({ isSending: busy, isUnsaved: !!(name || quantity) });
  const put = (things: Thing[], compartment: string) => run(async () => {
    const placed = ({ id, path, state, sighting, lastSeenAt }: Thing) => ({ id, path: path.map((node) => node.id), state, sighting, lastSeenAt });
    const to = { id: place.id, path: place.path.map(({ id }) => id) };
    await save((key) => api.moveItems({ items: things.map(placed), to, compartment }, key));
    await done();
  });
  const add = (goOn: boolean) => run(async () => {
    const amount = parseAmount(quantity);
    if (!amount) throw new Error(amountError);
    const twin = await usedUpTwin(name);
    const answer = twin ? await stowAgain(twin, {
      into: place, canAdd: true, amount: amount.quantity ?? undefined, estimate: amount.estimate ?? undefined,
    }) : 'new';
    if (!answer) return;
    if (answer === 'new') {
      await save((key) => api.create({ type: 'consumable', name: name.trim(), parent: place.id, compartment: spot, ...amount }, key));
    } else if (spot) await api.move(answer.id, { ...confirmedMove(answer, place), compartment: spot });
    await done(goOn);
  });
  if (isMoving) {
    return (
      <div class="form drawer-actions">
        <ChooseCompartment
          data={data} from={spot} busy={busy} label={(to) => `Move to ${to}`}
          move={(to) => to && put(present, to)}
        />
        <Problem text={error} />
        <button type="button" disabled={busy} onClick={close}>Cancel</button>
      </div>
    );
  }
  const stow = `/stow/${place.code}${spot ? `?compartment=${spot}` : ''}`;
  const looseThings = spot && loose.length > 0 && (
    <>
      <h3 class="mt-2 mb-0 [font:600_1.05rem_var(--condensed)]">Loose in the case</h3>
      <ThingList things={loose} showPath={false} onChoose={(thing) => put([thing], spot)} />
    </>
  );
  return (
    <div class="form drawer-actions">
      {inside.length > 0 ? (
        <>
          <ThingList things={inside.map(withoutSpot)} showPath={false} canTake open={(thing) => `/${thing.code}?in=${place.code}`} />
          <div class="buttons">
            <a class="button primary" href={stow}>Stow here</a>
            <ForWriters><button type="button" onClick={addOther}>New item</button></ForWriters>
            {spot && present.length > 0 && <button type="button" onClick={() => setMoving(true)}>Move {present.length > 1 ? 'all' : 'it'}</button>}
          </div>
        </>
      ) : !spot ? (
        <div class="buttons">
          <a class="button primary" href={stow}>Stow here</a>
          <ForWriters><button type="button" onClick={addOther}>New item</button></ForWriters>
        </div>
      ) : !mayWrite() ? (
        <>
          <div class="buttons"><a class="button primary" href={stow}>Stow here</a></div>
          {looseThings}
        </>
      ) : (
        <form
          class="grid grid-cols-1 gap-3 [&_.field]:m-0 [&>.buttons]:m-0"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) void add(event.submitter?.getAttribute('value') === 'next');
          }}
        >
          <Field label="Name">
            <input type="text" value={name} maxLength={MAX_NAME} autocomplete="off" onInput={(event) => setName(event.currentTarget.value)} />
          </Field>
          <AmountField value={quantity} change={setQuantity} />
          <div class="buttons">
            <button type="submit" class="primary" disabled={busy || !name.trim()}>Add</button>
            {next && <button type="submit" value="next" disabled={busy || !name.trim()}>Add &amp; next · {next}</button>}
          </div>
          <div class="buttons">
            <a class="button" href={stow}>Stow here</a>
            <button type="button" disabled={busy} onClick={addOther}>Other item</button>
          </div>
          {looseThings}
        </form>
      )}
      <Problem text={error} />
      <button type="button" disabled={busy} onClick={close}>{inside.length > 0 ? 'Close' : 'Cancel'}</button>
    </div>
  );
}

/** In its own compartment, a row does not have to name that one again. */
const withoutSpot = ({ compartment: _, ...thing }: Thing): Thing => thing;

interface ChooseProps {
  data: ThingDetail;
  /** Where it is now, if it is in this case. */
  from?: string | undefined;
  busy: boolean;
  label: (compartment: string) => string;
  /** Null for the case itself, without a compartment. */
  move: (compartment: string | null) => void;
  canStayLoose?: boolean;
}

function ChooseCompartment({ data, from, busy, label, move, canStayLoose = false }: ChooseProps) {
  const [target, setTarget] = useState('');
  return (
    <>
      <CaseDrawing grid={data.thing.grid!} binColor={data.thing.binColor} things={data.contents} selected={target} except={from} choose={setTarget} />
      {target ? <button type="button" class="primary" disabled={busy} onClick={() => move(target)}>{label(target)}</button>
        : canStayLoose && <button type="button" disabled={busy} onClick={() => move(null)}>Leave loose</button>}
    </>
  );
}

interface DestinationProps {
  owner: Thing;
  thing: Thing;
  busy: boolean;
  move: (compartment: string | null) => void;
  cancel: () => void;
}

/** Asks for the compartment when something goes into a case. */
export function CompartmentDestination({ owner, thing, busy, move, cancel }: DestinationProps) {
  const { data, error } = useOnce([owner.id], () => api.detail(owner.id));
  const isHere = thing.parent === owner.id;
  return (
    <Dialog title={`Move to ${owner.name}`} onClose={cancel} focusNothing>
      {(close) => (
        <div class="form drawer-actions">
          <Name of={thing} />
          {data?.thing.grid && (
            <ChooseCompartment
              data={data} from={isHere ? thing.compartment : undefined} busy={busy} label={(to) => `Put in ${to}`} move={move}
              canStayLoose={!isHere || !!thing.compartment}
            />
          )}
          <Problem text={data && !data.thing.grid ? 'This is no longer a case.' : error} />
          <button type="button" disabled={busy} onClick={close}>Cancel</button>
        </div>
      )}
    </Dialog>
  );
}
