import { useEffect, useRef, useState } from 'preact/hooks';
import { fail, useLab } from '../lab.js';
import { Barcode } from '../barcode.js';
import { widths128, encode128 } from '../../barcode/code128.js';
import { addBest, KINDS, LIMIT, ROUNDS, scaleOf, seconds, total, words, type Kind, type Result } from '../../extras/race.js';
import { flash, signal, Signal } from '../../extras/dex-signal.js';
import './race.css';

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

function Code({ word, scale }: { word: string; scale: number }) {
  const modules = widths128(encode128(word)).reduce((sum, one) => sum + one, 20);
  return <div class="race-code" style={{ width: `${modules * scale}px` }}><Barcode text={word} label="Barcode" height={20 + 12 * scale} /></div>;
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

  return <div class="view race-view">
    <section class="panel">
      <div class="actions" role="group" aria-label="Mode">
        {(Object.keys(KINDS) as Kind[]).map(key => <button key={key} aria-pressed={kind === key} disabled={Boolean(run)} onClick={() => { setKind(key); setDone([]); }}>{KINDS[key]}</button>)}
      </div>
      <div class="actions" role="group" aria-label="Players">
        {[1, 2].map(count => <button key={count} aria-pressed={players === count} disabled={Boolean(run)} onClick={() => { setPlayers(count); setDone([]); }}>{count} {count === 1 ? 'player' : 'players'}</button>)}
      </div>
    </section>

    {run ? <section class="panel">
      <div class="race-status">
        <h2>{players > 1 && `P${run.player} · `}{kind === 'endurance' ? `${run.times.length} hits` : `${run.times.length + 1} / ${ROUNDS}`}</h2>
        {run.times.length > 0 && <span class="mono">{seconds(run.times.at(-1)!)}</span>}
        {run.misses > 0 && <span class="race-miss">{run.misses} wrong</span>}
        <button onClick={stop}>Stop</button>
      </div>
      {kind === 'endurance' && <div key={run.round.shown} class="race-clock" style={{ animationDuration: `${LIMIT}ms` }} />}
      {kind === 'pick' && <p class="race-word">{run.round.word}</p>}
      {kind === 'pick'
        ? <div class="race-choices">{run.round.codes.map(word => <Code key={word} word={word} scale={scaleOf(kind, 0)} />)}</div>
        : <div class="race-arena" style={{ '--x': run.round.x, '--y': run.round.y }}><Code word={run.round.word} scale={scaleOf(kind, run.times.length)} /></div>}
    </section> : <section class="panel">
      {last && <div role="status"><h2>{players > 1 && `P${last.player} · `}{score(last)}</h2></div>}
      {last && last.times.length > 0 && <p class="mono">{last.times.map(seconds).join(' · ')}</p>}
      {winner && <p><b>{total(done[0]!) === total(done[1]!) && done[0]!.times.length === done[1]!.times.length ? 'Draw' : `Player ${winner.player} wins`}</b></p>}
      <button class="main" disabled={!scanner} onClick={start}>{players > 1 && done.length === 1 ? 'Start player 2' : 'Start'}</button>
    </section>}

    {!run && <section class="panel">
      <h3>Best · {KINDS[kind]}</h3>
      {best[kind]?.length ? <ol class="race-best">
        {best[kind].map((result, index) => <li key={result.at}><b>{index + 1}</b><span>{score(result)}</span><small>{new Date(result.at).toLocaleDateString()}</small></li>)}
      </ol> : <p><small>No runs yet</small></p>}
      {Boolean(best[kind]?.length) && <button onClick={() => {
        if (!confirm('Erase these results?')) return;
        const next = { ...best, [kind]: [] };
        setBest(next);
        localStorage.setItem(KEY, JSON.stringify(next));
      }}>Clear</button>}
    </section>}
  </div>;
}
