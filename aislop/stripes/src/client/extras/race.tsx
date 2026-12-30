import { useEffect, useRef, useState } from 'preact/hooks';
import { Actions, Panel } from '@aislop/frontend/parts';
import { fail, useLab } from '../lab.js';
import { Barcode } from '../barcode.js';
import { widths128, encode128 } from '../../barcode/code128.js';
import { addBest, KINDS, LIMIT, ROUNDS, scaleOf, seconds, total, words, type Kind, type Result } from '../../extras/race.js';
import { flash, signal, Signal } from '../../extras/dex-signal.js';

const KEY = 'stripes.race';
type Best = Partial<Record<Kind, Result[]>>;

function load(): Best {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Best;
  } catch {
    return {};
  }
}

interface Round {
  word: string;
  codes: string[];
  x: number;
  y: number;
  shown: number;
}

interface Run extends Result {
  round: Round;
  wrong?: string;
}

function deal(kind: Kind, last = ''): Round {
  const codes = words(kind === 'pick' ? 4 : 1, last);
  return { word: codes[Math.floor(Math.random() * codes.length)]!, codes, x: Math.random(), y: Math.random(), shown: Date.now() };
}

function Code({ word, scale, class: more = '' }: { word: string; scale: number; class?: string }) {
  const modules = widths128(encode128(word)).reduce((sum, one) => sum + one, 20);
  return <div class={`max-w-full ${more}`} style={{ width: `${modules * scale}px` }}><Barcode class="w-full" text={word} label="Barcode" height={20 + 12 * scale} /></div>;
}

export function Race() {
  const { scanner } = useLab();
  const [kind, setKind] = useState<Kind>('sprint');
  const [players, setPlayers] = useState(1);
  const [done, setDone] = useState<Result[]>([]);
  const [run, setRun] = useState<Run>();
  const [best, setBest] = useState(load);
  const live = useRef<Run>(undefined);
  const previous = useRef('');

  const show = (next?: Run) => {
    live.current = next;
    setRun(next);
  };
  const stop = () => { show(); setDone([]); };

  const finish = (last: Run) => {
    const result: Result = { at: Date.now(), player: last.player, times: last.times, misses: last.misses };
    show();
    setDone(results => [...results, result]);
    if (!result.times.length) return;
    setBest(old => {
      const next = { ...old, [kind]: addBest(kind, old[kind] ?? [], result) };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch (error) {
        fail(error);
      }
      return next;
    });
  };

  const start = () => {
    const results = done.length >= players ? [] : done;
    setDone(results);
    previous.current = '';
    show({ at: Date.now(), player: results.length + 1, times: [], misses: 0, round: deal(kind) });
  };

  useEffect(() => scanner?.on('scan', scan => {
    const now = live.current;
    if (!now) return;
    const read = scan.text.trim();
    // A second read of the code just hit is not a mistake.
    if (read === previous.current && !now.round.codes.includes(read)) return;
    if (read !== now.round.word) {
      void signal(scanner, fail, Signal.lowOne);
      show({ ...now, misses: now.misses + 1, wrong: read });
      return;
    }
    flash(scanner, fail);
    previous.current = read;
    const next = { ...now, times: [...now.times, Math.max(0, scan.at - now.round.shown)], wrong: undefined };
    if (kind !== 'endurance' && next.times.length >= ROUNDS) finish(next);
    else show({ ...next, round: deal(kind, read) });
  }), [scanner, kind]);

  useEffect(() => {
    if (!run || kind !== 'endurance') return;
    const timer = setTimeout(() => live.current && finish(live.current), run.round.shown + LIMIT - Date.now());
    return () => clearTimeout(timer);
  }, [run?.round, kind]);

  useEffect(() => { if (!scanner) stop(); }, [scanner]);

  const score = (result: Result) => kind === 'endurance' ? `${result.times.length} hits` : seconds(total(result));
  const last = done.at(-1);
  const winner = players > 1 && done.length === players ? addBest(kind, [done[0]!], done[1]!)[0] : undefined;

  return <div class="grid grid-cols-1 gap-4">
    <Panel>
      <Actions role="group" aria-label="Mode">
        {(Object.keys(KINDS) as Kind[]).map(key => <button key={key} aria-pressed={kind === key} disabled={Boolean(run)} onClick={() => { setKind(key); setDone([]); }}>{KINDS[key]}</button>)}
      </Actions>
      <Actions role="group" aria-label="Players">
        {[1, 2].map(count => <button key={count} aria-pressed={players === count} disabled={Boolean(run)} onClick={() => { setPlayers(count); setDone([]); }}>{count} {count === 1 ? 'player' : 'players'}</button>)}
      </Actions>
    </Panel>

    {run ? <Panel>
      <div class="flex flex-wrap items-center gap-3">
        <h2>{players > 1 && `P${run.player} · `}{kind === 'endurance' ? `${run.times.length} hits` : `${run.times.length + 1} / ${ROUNDS}`}</h2>
        {run.times.length > 0 && <span class="font-mono text-sm">{seconds(run.times.at(-1)!)}</span>}
        {run.misses > 0 && <span class="font-semibold text-bad">{run.misses} wrong</span>}
        <button class="ml-auto" onClick={stop}>Stop</button>
      </div>
      {kind === 'endurance' && <div key={run.round.shown} class="h-2 origin-left animate-clock rounded-full bg-ink motion-reduce:hidden" style={{ animationDuration: `${LIMIT}ms` }} />}
      {kind === 'pick' && <p class="text-center font-condensed text-4xl leading-tight font-bold">{run.round.word}</p>}
      {kind === 'pick'
        ? <div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] justify-items-center gap-x-8 gap-y-12 rounded-md bg-white p-4">{run.round.codes.map(word => <Code key={word} word={word} scale={scaleOf(kind, 0)} />)}</div>
        : <div class="relative h-[max(20rem,55vh)] overflow-hidden rounded-md bg-white" style={{ '--x': run.round.x, '--y': run.round.y }}><Code word={run.round.word} scale={scaleOf(kind, run.times.length)} class="absolute top-[calc(var(--y)*100%)] left-[calc(var(--x)*100%)] -translate-x-[calc(var(--x)*100%)] -translate-y-[calc(var(--y)*100%)]" /></div>}
    </Panel> : <Panel>
      {last && <div role="status"><h2>{players > 1 && `P${last.player} · `}{score(last)}</h2></div>}
      {last && last.times.length > 0 && <p class="font-mono text-sm">{last.times.map(seconds).join(' · ')}</p>}
      {winner && <p><b>{total(done[0]!) === total(done[1]!) && done[0]!.times.length === done[1]!.times.length ? 'Draw' : `Player ${winner.player} wins`}</b></p>}
      <button class="main" disabled={!scanner} onClick={start}>{players > 1 && done.length === 1 ? 'Start player 2' : 'Start'}</button>
    </Panel>}

    {!run && <Panel>
      <h3>Best · {KINDS[kind]}</h3>
      {best[kind]?.length ? <ol class="divide-y divide-line">
        {best[kind].map((result, index) => <li key={result.at} class="grid grid-cols-[1.5rem_1fr_auto] gap-3 py-2"><b>{index + 1}</b><span>{score(result)}</span><small>{new Date(result.at).toLocaleDateString()}</small></li>)}
      </ol> : <p><small>No runs yet</small></p>}
      {Boolean(best[kind]?.length) && <button onClick={() => {
        if (!confirm('Erase these results?')) return;
        const next = { ...best, [kind]: [] };
        setBest(next);
        localStorage.setItem(KEY, JSON.stringify(next));
      }}>Clear</button>}
    </Panel>}
  </div>;
}
