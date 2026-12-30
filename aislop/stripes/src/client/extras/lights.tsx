import { useEffect, useRef, useState } from 'preact/hooks';
import { perform, run, sound, stop } from '../../extras/beeper.js';
import { ALL_OFF, LEDS, LED_VALUES, blink, countdown, heartbeat, lightSteps, lit, morse, police, toMorse, type Frame } from '../../extras/lights.js';
import type { Led, Scanner } from '../../protocol/types.js';
import { Actions, Check, Panel } from '@aislop/frontend/parts';
import { cradle, fail, useLab } from '../lab.js';

const SHOWS = { blink: 'Blink', police: 'Police', heartbeat: 'Heartbeat', morse: 'Morse', countdown: 'Countdown' };
const NAMES: Record<Led, string> = { green: 'Green', yellow: 'Yellow', red: 'Red' };

const GLOW: Record<Led, string> = { green: '[--led:#2fbf5b]', yellow: '[--led:#f5c518]', red: '[--led:#e5483d]' };
const field = 'flex min-h-touch items-center gap-2';

type Show = keyof typeof SHOWS;

export function Lights() {
  const { scanner } = useLab();
  const ready = scanner?.can.manage ? scanner : undefined;
  const [show, setShow] = useState<Show>('blink');
  const [led, setLed] = useState<Led>('green');
  const [unit, setUnit] = useState(250);
  const [text, setText] = useState('SOS');
  const [seconds, setSeconds] = useState(10);
  const [loop, setLoop] = useState(false);
  const looping = useRef(loop);
  looping.current = loop;
  const [on, setOn] = useState<ReadonlySet<Led>>(new Set());
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState<number>();
  const [trip, setTrip] = useState<number>();

  const frames: Frame[] = {
    blink: () => blink(led, unit),
    police: () => police(unit),
    heartbeat: () => heartbeat(unit),
    morse: () => morse(text, unit, led),
    countdown: () => countdown(seconds),
  }[show]();

  async function send(to: Scanner, value: number) {
    await sound(to, value);
    setOn(before => lit(before, value));
  }

  async function dark(to: Scanner) {
    for (const value of ALL_OFF) await send(to, value);
  }

  useEffect(() => {
    if (!ready) return;
    const leave = () => {
      stop();
      for (const value of ALL_OFF) void sound(ready, value).catch(() => {});
    };
    addEventListener('pagehide', leave);
    return () => {
      removeEventListener('pagehide', leave);
      leave();
      setOn(new Set());
    };
  }, [ready]);

  function start() {
    if (!ready) return;
    const steps = lightSteps(frames);
    setPlaying(true);
    void run(async signal => {
      try {
        await perform(steps, { signal, send: value => send(ready, value), loop: () => looping.current, step: step => setAt(step.mark), roundTrip: setTrip });
      } finally {
        await dark(ready);
      }
    }).catch(fail).finally(() => {
      setPlaying(false);
      setAt(undefined);
    });
  }

  function toggle(one: Led) {
    if (!ready) return;
    void send(ready, LED_VALUES[one][on.has(one) ? 'off' : 'on']).catch(fail);
  }

  const total = frames.reduce((sum, frame) => sum + frame.ms, 0);

  return <div class="grid grid-cols-1 gap-4">
    {ready && cradle() && <p class="font-semibold text-warn">The cradle answers for the scanner, whose lights may stay dark</p>}
    <Panel>
      <div class="grid grid-cols-3 justify-items-center gap-3">
        {LEDS.map(one => <button key={one} class={`${GLOW[one]} grid w-full justify-items-center gap-2 bg-transparent py-3 text-ink before:size-[4.5rem] before:rounded-full before:border-3 before:border-(--led) before:bg-(--led)/15 before:content-[''] aria-pressed:before:bg-(--led) aria-pressed:before:shadow-[0_0_1.5rem_var(--led)] ${playing ? 'disabled:opacity-100' : ''}`} aria-pressed={on.has(one)} disabled={!ready || playing} onClick={() => toggle(one)}>{NAMES[one]}</button>)}
      </div>
    </Panel>

    <Panel>
      <Actions>
        {Object.entries(SHOWS).map(([key, name]) => <button key={key} aria-pressed={show === key} onClick={() => { stop(); setShow(key as Show); }}>{name}</button>)}
      </Actions>
      {show === 'morse' && <>
        <input aria-label="Text" maxLength={40} value={text} onInput={event => { stop(); setText(event.currentTarget.value); }} />
        <p class="font-mono text-sm wrap-anywhere text-quiet empty:hidden">{toMorse(text)}</p>
      </>}
      <Actions>
        {(show === 'blink' || show === 'morse') && <label class={field}>Colour
          <select value={led} onChange={event => { stop(); setLed(event.currentTarget.value as Led); }}>
            {LEDS.map(one => <option key={one} value={one}>{NAMES[one]}</option>)}
          </select>
        </label>}
        {show === 'countdown'
          ? <label class={field}>Seconds
            <input class="w-[5rem]" type="number" min="3" max="60" value={seconds} onChange={event => {
              stop();
              const next = Math.min(60, Math.max(3, Math.round(Number(event.currentTarget.value)) || 10));
              event.currentTarget.value = String(next);
              setSeconds(next);
            }} />
          </label>
          : <label class={field}>Speed
            <select value={unit} onChange={event => { stop(); setUnit(Number(event.currentTarget.value)); }}>
              <option value="400">Slow</option>
              <option value="250">Medium</option>
              <option value="150">Fast</option>
            </select>
          </label>}
      </Actions>
      <div class="grid gap-1" role="img" aria-label="Timeline">
        {LEDS.map(one => <div key={one} class={`${GLOW[one]} flex h-3 overflow-hidden rounded-sm bg-fill`}>
          {frames.map((frame, index) => <i key={index} class={`flex-none ${frame.leds.includes(one) ? 'bg-(--led)' : ''} ${index === at ? 'shadow-[inset_0_0_0_99px_color-mix(in_srgb,var(--ink)_30%,transparent)]' : ''}`} style={{ width: `${frame.ms / total * 100}%` }} />)}
        </div>)}
      </div>
      <Actions>
        {playing
          ? <button class="main" onClick={stop}>Stop</button>
          : <button class="main" disabled={!ready || !frames.length} onClick={start}>Start</button>}
        <Check checked={loop} onChange={setLoop}>Loop</Check>
        {trip !== undefined && <span class="text-quiet tabular-nums">Round trip {trip} ms</span>}
      </Actions>
    </Panel>
  </div>;
}
