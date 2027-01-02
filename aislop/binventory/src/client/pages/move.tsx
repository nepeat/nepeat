import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { settle } from '../../shared/match.js';
import { loanProblem } from '../../shared/loans.js';
import { chooseThing, confirmedMove, destinationProblem, movedSince, moveQuestion, reportProblem, startMove, unknownCode, type MoveFlow } from '../../shared/move.js';
import { isBin, type Thing } from '../../shared/types.js';
import { api, Refused } from '../api.js';
import { ThingPicker } from '../finder.js';
import { CompartmentDestination } from '../compartments.js';
import { DrawerDestination } from '../drawers.js';
import { isFrame } from '../../shared/drawers.js';
import { labelNumbers } from '../format.js';
import { messageOf, useAction } from '../hooks.js';
import { useReloadLoss } from '../reload.js';
import { MoveQuestion } from '../move-question.js';
import { isPlace, Name, NameLink, Names, Notice, Path, ThingRow, useTitle } from '../ui.js';
import { reveal } from '../wide/kept-place.js';
import { previousPlace } from '../used-up.js';
import { moveRefusal } from '../rights.js';

/** Whether a place asks where in it something goes: a drawer, a slot for a case or a compartment. */
const step = "border-t-4 border-line pt-2 text-quiet [counter-increment:step] before:content-[counter(step)_'._'] aria-[current]:border-label aria-[current]:font-semibold aria-[current]:text-ink";

const asksWhere = (source: Thing, to: Thing | null): to is Thing =>
  !!to && (!!to.grid || (isFrame(to) && isBin(source) && (!to.toolbox || !!source.grid)));

export function MovePage({ from }: { from: string | null }) {
  return <Move key={from ?? ''} from={from} />;
}

function Move({ from }: { from: string | null }) {
  useTitle('Move');
  const [flow, setFlow] = useState<MoveFlow>(startMove);
  const [move, setMove] = useState<{ moved: Thing; source: Thing }>();
  const moved = move?.moved;
  const [restored, setRestored] = useState<Thing>();
  const receipt = moved ?? restored;
  const revision = useRef(0);
  const picker = revision.current;
  const result = useRef<HTMLDivElement>(null);
  const { busy, run } = useAction();
  const problem = flow.step === 'ready' ? null : flow.problem;
  const bin = problem?.moveBin;
  const destination = moved?.path.at(-1);
  useReloadLoss(!from && flow.step !== 'source' && 'your choice of what to move');
  useReloadLoss(!!moved && 'the option to undo the move');

  const reset = () => {
    revision.current++;
    setFlow(startMove);
  };
  const save = async (ready: MoveFlow & { step: 'ready' }, spot: { drawer?: string | null; swap?: string | undefined; compartment?: string | null } = {}) => {
    const { source, destination } = ready;
    try {
      setMove({ source, moved: await api.move(source.id, { ...confirmedMove(source, destination), ...spot }) });
      setFlow(startMove);
    } catch (failure) {
      setFlow(reportProblem(ready, { text: messageOf(failure) }));
    }
  };
  const undo = (thing: Thing) => run(async () => {
    let back: Thing | undefined;
    let problem = startMove;
    try {
      back = await api.undoMove(thing.id, { movedAt: thing.lastSeenAt });
    } catch (failure) {
      problem = reportProblem(startMove, { text: messageOf(failure) });
      // Without an answer it may be back already, so this can be tried again.
      if (!(failure instanceof Refused)) return setFlow(problem);
      const now = await api.detail(thing.id).catch(() => undefined);
      // Only taking the move back makes this earlier.
      if (now && now.thing.lastSeenAt < thing.lastSeenAt) back = now.thing;
    }
    setMove(undefined);
    setRestored(back);
    setFlow(back ? startMove : problem);
  });
  const problemAt = (thing: Thing) => {
    if (flow.step === 'source') return loanProblem(thing) ?? moveRefusal(thing);
    const problem = destinationProblem(flow.source, thing);
    return problem?.alreadyThere && asksWhere(flow.source, thing) ? null : problem;
  };
  const choose = async (thing: Thing | null) => {
    // The question is still open, and a scan is no answer to it.
    if (flow.step === 'ready' || picker !== revision.current) return;
    if (flow.step === 'destination' && asksWhere(flow.source, thing) && !problemAt(thing)) {
      return setFlow({ step: 'ready', source: flow.source, destination: thing });
    }
    const refusal = flow.step === 'source' && thing && !thing.slot && moveRefusal(thing);
    if (refusal) return setFlow(reportProblem(startMove, refusal));
    const next = chooseThing(flow, thing);
    if (next.step === 'ready' && !moveQuestion(next.source, next.destination)) return save(next);
    if (next.step === 'destination' && flow.step === 'source') {
      setMove(undefined);
      setRestored(undefined);
    }
    setFlow(next);
  };
  const chooseBin = () => run(async () => {
    if (!bin) return;
    try {
      await choose((await api.detail(bin.id)).thing);
    } catch (failure) {
      setFlow(reportProblem(startMove, { text: messageOf(failure) }));
    }
  });

  const recheck = async (place: Thing) => {
    if (flow.step !== 'destination') return;
    const { thing: source } = await api.detail(flow.source.id);
    if (picker !== revision.current || destinationProblem(source, place)?.alreadyThere) return;
    setFlow({ step: 'destination', source, problem: null });
    throw new Error(movedSince(source));
  };

  useLayoutEffect(() => {
    if (!from) return;
    void run(async () => {
      try {
        const matches = await api.scan(from);
        const thing = settle(from, matches, { host: location.host });
        const refusal = thing && !thing.slot && moveRefusal(thing);
        if (refusal) setFlow(reportProblem(startMove, refusal));
        else if (thing) setFlow(chooseThing(startMove, thing));
        else setFlow(reportProblem(startMove, matches.length ? { text: 'Choose what to move by its full code.' } : unknownCode(from)));
      } catch (failure) {
        setFlow(reportProblem(flow, { text: messageOf(failure) }));
      }
    });
  }, [from]);
  useEffect(() => {
    if (receipt && result.current) reveal(result.current);
  }, [receipt]);

  return (
    <main>
      <h1>Move</h1>
      <ol class="my-3 grid grid-cols-2 gap-2 [counter-reset:step]">
        <li class={step} aria-current={flow.step === 'source' ? 'step' : undefined}>What is moving?</li>
        <li class={step} aria-current={flow.step !== 'source' ? 'step' : undefined}>Where to?</li>
      </ol>
      {receipt && flow.step === 'source' && (
        <div ref={result}>
          <Notice tone="good">
            <p>
              <b>
                <NameLink of={receipt} />
              </b>{' '}
              {restored ? 'is back here:' : 'is now here:'}
            </p>
            {receipt.path.length > 0 ? <Path path={receipt.path} compartment={receipt.compartment} links /> : <p>{isPlace(receipt) ? 'On its own' : previousPlace(receipt)}</p>}
            {move && (
              <>
                {!isPlace(move.source) && <p>Before: <Names text={previousPlace(move.source)} /></p>}
                <button type="button" disabled={busy} onClick={() => undo(move.moved)}>Undo move</button>
              </>
            )}
          </Notice>
        </div>
      )}
      {destination && flow.step === 'source' && (
        <div class="buttons">
          <a class="button" href={`/stow/${destination.code}`}>Stow more here</a>
        </div>
      )}
      {flow.step !== 'source' && (
        <div class="moving">
          <ul class="rows">
            <ThingRow thing={flow.source} numbers={labelNumbers(flow.source)} />
          </ul>
          <button type="button" class="link" disabled={busy} onClick={reset}>
            Move something else
          </button>
        </div>
      )}
      {problem && (
        <Notice tone={bin ? 'warn' : 'bad'}>
          <Names text={problem.text} />
          {problem.open && <a class="button" href={`/${problem.open}`}>Open it</a>}
          {bin && (
            <div class="buttons">
              <button type="button" class="primary" disabled={busy} onClick={chooseBin}>
                Move <Name of={bin} />
              </button>
              <button type="button" disabled={busy} onClick={reset}>Cancel</button>
            </div>
          )}
        </Notice>
      )}
      {flow.step === 'ready' && (asksWhere(flow.source, flow.destination) ? flow.destination.grid ? (
        <CompartmentDestination owner={flow.destination} thing={flow.source} busy={busy}
          move={(compartment) => run(() => save(flow, { compartment }))}
          cancel={() => setFlow({ step: 'destination', source: flow.source, problem: null })} />
      ) : (
        <DrawerDestination owner={flow.destination} bin={flow.source} busy={busy}
          move={(drawer, swap) => run(() => save(flow, { drawer, swap }))}
          cancel={() => setFlow({ step: 'destination', source: flow.source, problem: null })} />
      ) : (
        <MoveQuestion
          thing={flow.source}
          to={flow.destination}
          onAnswer={(isYes) =>
            isYes ? run(() => save(flow)) : setFlow({ step: 'destination', source: flow.source, problem: null })
          }
        />
      ))}
      <div hidden={Boolean(bin)}>
        <ThingPicker
          key={picker}
          camera
          clearable
          paused={Boolean(bin) || flow.step === 'ready'}
          scanFlow={{ busy, stop: flow.step === 'ready' ? flow : problem, stopAtChoice: true }}
          closeCameraAfter={moved}
          chooseAnother="Choose another place"
          label={flow.step === 'source' ? 'Code or name to move' : 'Code or name of the new place'}
          check={problemAt}
          recheck={recheck}
          onPick={(thing) => run(() => choose(thing))}
        />
      </div>
      {flow.step === 'destination' && isPlace(flow.source) && flow.source.parent !== null && (
        <button type="button" class="wide" disabled={busy} onClick={() => run(() => choose(null))}>
          Let it stand on its own
        </button>
      )}
    </main>
  );
}
