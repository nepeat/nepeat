import { useEffect, useState } from 'preact/hooks';
import {
  chooseThing,
  destinationProblem,
  reportProblem,
  sourceProblem,
  startMove,
  unknownCode,
  type MoveFlow,
} from '../../shared/move.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { ThingPicker } from '../finder.js';
import { messageOf, useAction } from '../hooks.js';
import { isPlace, Notice, Path, ThingRow, useTitle } from '../ui.js';

export function MovePage({ from }: { from: string | null }) {
  useTitle('Move');
  const [flow, setFlow] = useState<MoveFlow>(startMove);
  const [moved, setMoved] = useState<Thing>();
  const { busy, run } = useAction();
  const problem = flow.step === 'ready' ? null : flow.problem;

  const choose = async (thing: Thing | null) => {
    const next = chooseThing(flow, thing);
    if (next.step !== 'ready') {
      if (next.step === 'destination' && flow.step === 'source') setMoved(undefined);
      return setFlow(next);
    }
    try {
      setMoved(await api.move(next.source.code, { to: next.destination?.code ?? null }));
      setFlow(startMove);
    } catch (failure) {
      setFlow(reportProblem(next, { text: messageOf(failure) }));
    }
  };

  useEffect(() => {
    if (!from) return;
    void run(async () => {
      try {
        const [thing] = await api.scan(from);
        if (thing) await choose(thing);
        else setFlow(reportProblem(flow, unknownCode(from)));
      } catch (failure) {
        setFlow(reportProblem(flow, { text: messageOf(failure) }));
      }
    });
  }, [from]);

  return (
    <main>
      <h1>Move</h1>
      <ol class="steps">
        <li aria-current={flow.step === 'source' ? 'step' : undefined}>What is moving?</li>
        <li aria-current={flow.step !== 'source' ? 'step' : undefined}>Where to?</li>
      </ol>
      {moved && flow.step === 'source' && (
        <Notice tone="good">
          <b>{moved.name}</b> is now here:
          {moved.path.length > 0 ? <Path path={moved.path} links /> : <p>Top level</p>}
        </Notice>
      )}
      {flow.step !== 'source' && (
        <div class="moving">
          <ul class="rows">
            <ThingRow thing={flow.source} />
          </ul>
          <button type="button" class="link" onClick={() => setFlow(startMove)}>
            Move something else
          </button>
        </div>
      )}
      {problem && (
        <Notice tone="bad">
          {problem.text}
          {problem.open && (
            <p>
              <a href={`/${problem.open}/edit`}>Open {problem.open}</a>
            </p>
          )}
        </Notice>
      )}
      <ThingPicker
        camera
        label={flow.step === 'source' ? 'Code or name to move' : 'Code or name of the new place'}
        check={(thing) => (flow.step === 'source' ? sourceProblem(thing) : destinationProblem(flow.source, thing))}
        onPick={(thing) => run(() => choose(thing))}
      />
      {flow.step === 'destination' && isPlace(flow.source) && flow.source.parent !== null && (
        <button type="button" class="wide" disabled={busy} onClick={() => run(() => choose(null))}>
          Move to the top level
        </button>
      )}
    </main>
  );
}
