import { useEffect, useState } from 'preact/hooks';
import { chooseThing, reportProblem, startMove, unknownCode, type MoveFlow } from '../../shared/move.js';
import type { Thing } from '../../shared/types.js';
import { api } from '../api.js';
import { messageOf, useAction } from '../hooks.js';
import { ScanPanel } from '../scanner.js';
import { isPlace, Notice, Path, ThingList, ThingRow, useTitle } from '../ui.js';

export function MovePage({ from }: { from: string | null }) {
  useTitle('Move');
  const [flow, setFlow] = useState<MoveFlow>(startMove);
  const [choices, setChoices] = useState<Thing[]>([]);
  const [moved, setMoved] = useState<Thing>();
  const { busy, run } = useAction();
  const problem = flow.step === 'ready' ? null : flow.problem;

  const choose = async (thing: Thing | null) => {
    setChoices([]);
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

  const scan = (code: string) =>
    run(async () => {
      try {
        const matches = await api.scan(code);
        if (matches.length === 0) setFlow(reportProblem(flow, unknownCode(code)));
        else if (matches.length === 1) await choose(matches[0]!);
        else setChoices(matches);
      } catch (failure) {
        setFlow(reportProblem(flow, { text: messageOf(failure) }));
      }
    });

  useEffect(() => {
    if (from) scan(from);
  }, [from]);

  const restart = () => {
    setFlow(startMove);
    setChoices([]);
  };

  return (
    <main>
      <h1>Move</h1>
      <ol class="steps">
        <li aria-current={flow.step === 'source' ? 'step' : undefined}>What is moving?</li>
        <li aria-current={flow.step !== 'source' ? 'step' : undefined}>Where is it going?</li>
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
          <button type="button" class="link" onClick={restart}>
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
      <ScanPanel
        label={flow.step === 'source' ? 'Or type the code to move' : 'Or type the destination code'}
        onCode={scan}
      />
      {choices.length > 0 && (
        <>
          <p>More than one thing has this code. Which one?</p>
          <ThingList things={choices} onChoose={(thing) => run(() => choose(thing))} />
        </>
      )}
      {flow.step === 'destination' && isPlace(flow.source) && flow.source.parent !== null && (
        <button type="button" class="wide" disabled={busy} onClick={() => run(() => choose(null))}>
          Move to the top level
        </button>
      )}
    </main>
  );
}
