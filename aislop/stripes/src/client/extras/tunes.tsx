import { useEffect, useRef, useState } from 'preact/hooks';
import { BEEPER_TONE, BEEPER_VOLUME, LONGEST, SOUNDS, TEMPO, TONE_OFF, TUNES, backlog, borrow, decodeTune, encodeTune, perform, ruleFor, run, sound, stop, tuneSteps, type Rule, type Sound, type Tune } from '../../extras/beeper.js';
import { codeName } from '../../protocol/code-types.js';
import { Actions, Check, Panel } from '@aislop/frontend/parts';
import { fail, useLab } from '../lab.js';
import { useRoute } from '../route.js';

const SAVED = 'stripes.tune';
const RULES = 'stripes.sound-rules';
const TYPES = [8, 9, 11, 10, 3, 15, 1, 7, 6, 2, 28, 27, 17];
const ROWS: [string, number, number][] = [['High', 0, 5], ['Low', 5, 10], ['High long', 10, 15], ['Low long', 15, 20], ['Mixed', 20, 27]];

const key = 'grid w-full min-w-0 place-items-center px-1';

type OnScan = 'off' | 'note' | 'rule';

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

const savedTune = () => decodeTune(String(read(SAVED))) ?? TUNES[0]!;
const savedRules = (): Rule[] => {
  const rules = read(RULES);
  return Array.isArray(rules) ? rules as Rule[] : [];
};

function Shape({ value }: { value: number }) {
  return <span class="flex h-6 max-w-full items-stretch justify-center gap-px" aria-hidden="true">
    {SOUNDS[value]!.beeps.map((beep, index) => <i key={index} class={`h-2 rounded-[1px] bg-current ${beep.high ? 'self-start' : 'self-end'} ${beep.long ? 'w-3' : 'w-[0.35rem]'}`} />)}
  </span>;
}

const Options = () => <>{SOUNDS.map(one => <option key={one.value} value={one.value}>{one.name}</option>)}</>;

export function Tunes() {
  const { scanner } = useLab();
  const ready = scanner?.can.manage ? scanner : undefined;
  const [, , shared] = useRoute();
  const [tune, setTune] = useState<Tune>(() => decodeTune(shared ?? '') ?? savedTune());
  const [before, setBefore] = useState<Tune | undefined>(() => decodeTune(shared ?? '') && savedTune());
  const [selected, select] = useState<number>();
  const [writing, setWriting] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState<number>();
  const [loop, setLoop] = useState(false);
  const looping = useRef(loop);
  looping.current = loop;
  const [volume, setVolume] = useState('');
  const [trip, setTrip] = useState<number>();
  const [onScan, setOnScan] = useState<OnScan>('off');
  const [mute, setMute] = useState(true);
  const [rules, setRules] = useState(savedRules);
  const [note, setNote] = useState(0);
  const [hit, setHit] = useState<number>();
  const [copied, setCopied] = useState(false);
  const live = useRef({ tune, rules, note: 0 });
  live.current.tune = tune;
  live.current.rules = rules;

  function change(next: Tune, undoable = false) {
    setBefore(undoable ? tune : undefined);
    setTune(next);
    setCopied(false);
    localStorage.setItem(SAVED, JSON.stringify(encodeTune(next)));
    if (shared) history.replaceState(null, '', '#extras/tunes');
  }

  useEffect(() => {
    const given = decodeTune(shared ?? '');
    if (!given || encodeTune(given) === encodeTune(live.current.tune)) return;
    setBefore(live.current.tune);
    setTune(given);
  }, [shared]);

  useEffect(() => {
    addEventListener('pagehide', stop);
    return () => {
      removeEventListener('pagehide', stop);
      stop();
    };
  }, [ready]);

  function play() {
    if (!ready) return;
    const steps = tuneSteps(tune);
    setPlaying(true);
    void run(async signal => {
      const restore = volume ? await borrow(ready, BEEPER_VOLUME, Number(volume)) : undefined;
      try {
        await perform(steps, { signal, send: value => sound(ready, value), loop: () => looping.current, step: step => setAt(step.mark), roundTrip: setTrip });
      } finally {
        await restore?.();
      }
    }).catch(fail).finally(() => {
      setPlaying(false);
      setAt(undefined);
    });
  }

  useEffect(() => {
    if (!ready || onScan === 'off' || !mute) return;
    const lent = borrow(ready, BEEPER_TONE, TONE_OFF);
    lent.catch(fail);
    const back = () => void lent.then(release => release()).catch(fail);
    addEventListener('pagehide', back, { once: true });
    return () => {
      removeEventListener('pagehide', back);
      back();
    };
  }, [ready, onScan === 'off', mute]);

  useEffect(() => {
    if (!ready || onScan === 'off') return;
    return ready.on('scan', scan => {
      let value: number | undefined;
      if (onScan === 'rule') {
        const rule = ruleFor(live.current.rules, scan);
        setHit(rule && live.current.rules.indexOf(rule));
        value = rule?.sound;
      } else {
        const notes = live.current.tune.steps.filter(step => step !== null);
        if (!notes.length) return;
        value = notes[live.current.note % notes.length];
        setNote(live.current.note % notes.length + 1);
        live.current.note++;
      }
      if (value !== undefined && backlog(ready) < 4) void sound(ready, value).catch(fail);
    });
  }, [ready, onScan]);

  function pick({ value }: Sound) {
    if (ready) void sound(ready, value).catch(fail);
    if (!writing) return;
    const steps = [...tune.steps];
    if (selected !== undefined && selected < steps.length) steps[selected] = value;
    else if (steps.length < LONGEST) steps.push(value);
    change({ ...tune, steps });
    if (selected !== undefined) select(selected + 1 < steps.length ? selected + 1 : undefined);
  }

  function remove() {
    const index = selected ?? tune.steps.length - 1;
    change({ ...tune, steps: tune.steps.filter((_, one) => one !== index) });
    select(undefined);
  }

  function rest() {
    const steps = [...tune.steps];
    steps.splice(selected ?? steps.length, 0, null);
    change({ ...tune, steps: steps.slice(0, LONGEST) });
  }

  async function share() {
    history.replaceState(null, '', `#extras/tunes/${encodeTune(tune)}`);
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied(true);
    } catch (error) {
      fail(error);
    }
  }

  function keep(next: Rule[]) {
    setRules(next);
    setHit(undefined);
    localStorage.setItem(RULES, JSON.stringify(next));
  }

  const edit = (index: number, part: Partial<Rule>) => keep(rules.map((rule, one) => one === index ? { ...rule, ...part } : rule));
  const notes = tune.steps.filter(step => step !== null).length;

  return <div class="grid grid-cols-1 gap-4">
    <Panel>
      <h3>Tune</h3>
      <Actions>
        {TUNES.map(one => <button key={one.name} aria-pressed={encodeTune(one) === encodeTune(tune)} onClick={() => { change({ tempo: one.tempo, steps: one.steps }, true); select(undefined); }}>{one.name}</button>)}
      </Actions>
      <ol class="grid min-h-touch grid-cols-[repeat(auto-fill,minmax(3.25rem,1fr))] gap-1">
        {tune.steps.map((value, index) => <li key={index}>
          <button class={`${key} ${index === at ? 'bg-label text-on-label' : ''}`} aria-pressed={index === selected} aria-label={`Step ${index + 1}: ${value === null ? 'Rest' : SOUNDS[value]!.name}`} onClick={() => select(index === selected ? undefined : index)}>
            {value === null ? <span class="h-0.5 w-4 bg-quiet" /> : <Shape value={value} />}
          </button>
        </li>)}
      </ol>
      <Actions>
        <button aria-pressed={writing} onClick={() => { setWriting(!writing); select(undefined); }}>Write</button>
        <button disabled={tune.steps.length >= LONGEST} onClick={rest}>Rest</button>
        <button disabled={!tune.steps.length} onClick={remove}>Delete</button>
        <button disabled={!tune.steps.length} onClick={() => { change({ ...tune, steps: [] }, true); select(undefined); setWriting(true); }}>Clear</button>
        {before && <button onClick={() => change(before)}>Undo</button>}
        <button disabled={!tune.steps.length} onClick={() => void share()}>{copied ? 'Copied' : 'Copy link'}</button>
      </Actions>
      <label class="flex min-h-touch items-center gap-3">Tempo
        <input class="flex-1" type="range" min={TEMPO.min} max={TEMPO.max} step="10" value={tune.tempo} onInput={event => change({ ...tune, tempo: Number(event.currentTarget.value) })} />
        <output class="min-w-[3ch] text-right tabular-nums">{tune.tempo}</output>
      </label>
      <Actions>
        {playing
          ? <button class="main" onClick={stop}>Stop</button>
          : <button class="main" disabled={!ready || !tune.steps.length} onClick={play}>Play</button>}
        <Check checked={loop} onChange={setLoop}>Loop</Check>
        <label class="flex min-h-touch items-center gap-2">Volume
          <select value={volume} onChange={event => setVolume(event.currentTarget.value)}>
            <option value="">As set</option>
            <option value="2">Low</option>
            <option value="1">Medium</option>
            <option value="0">High</option>
          </select>
        </label>
        {trip !== undefined && <span class="text-quiet tabular-nums">Round trip {trip} ms</span>}
      </Actions>
    </Panel>

    <Panel>
      <h3>Sounds</h3>
      {ROWS.map(([name, from, to]) => <div key={name} class="grid gap-1">
        <span class="text-quiet">{name}</span>
        <div class="grid grid-cols-5 gap-1">
          {SOUNDS.slice(from, to).map(one => <button key={one.value} class={key} title={one.name} aria-label={one.name} disabled={!ready && !writing} onClick={() => pick(one)}><Shape value={one.value} /></button>)}
        </div>
      </div>)}
    </Panel>

    <Panel>
      <h3>On scan</h3>
      <Actions>
        {([['off', 'Off'], ['note', 'Next note'], ['rule', 'By code']] as const).map(([way, name]) =>
          <button key={way} aria-pressed={onScan === way} disabled={!ready && way !== 'off'} onClick={() => { setOnScan(way); live.current.note = 0; setNote(0); setHit(undefined); }}>{name}</button>)}
        <Check checked={mute} onChange={setMute}>Mute scan beep</Check>
      </Actions>
      {onScan === 'note' && <p class="text-quiet tabular-nums" aria-live="polite">Note {note} / {notes}</p>}
      <ul class="grid gap-3 empty:hidden">
        {rules.map((rule, index) => <li key={index} class={`grid grid-cols-2 gap-2 border-l-4 pl-2 ${index === hit ? 'border-label' : 'border-line'}`}>
          <select aria-label="Match" value={rule.by} onChange={event => {
            const by = event.currentTarget.value as Rule['by'];
            edit(index, { by, match: by === 'type' ? String(TYPES[0]) : rule.by === 'type' ? '' : rule.match });
          }}>
            <option value="starts">Starts with</option>
            <option value="contains">Contains</option>
            <option value="type">Code type</option>
          </select>
          {rule.by === 'type'
            ? <select aria-label="Code type" value={rule.match} onChange={event => edit(index, { match: event.currentTarget.value })}>
              {TYPES.map(type => <option key={type} value={type}>{codeName(type)}</option>)}
            </select>
            : <input aria-label="Text" value={rule.match} onInput={event => edit(index, { match: event.currentTarget.value })} />}
          <select aria-label="Sound" value={rule.sound} onChange={event => {
            const value = Number(event.currentTarget.value);
            edit(index, { sound: value });
            if (ready) void sound(ready, value).catch(fail);
          }}><Options /></select>
          <button onClick={() => keep(rules.filter((_, one) => one !== index))}>Remove</button>
        </li>)}
      </ul>
      <Actions>
        <button onClick={() => keep([...rules, { by: 'starts', match: '', sound: 22 }])}>Add rule</button>
      </Actions>
    </Panel>
  </div>;
}
