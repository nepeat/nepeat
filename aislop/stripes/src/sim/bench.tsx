/** The simulated scanner on the desk: what it shows and sounds like, and what can be done to it. */
import { useEffect, useState } from 'preact/hooks';
import { Glyph, paths } from '@aislop/frontend/icons';
import { simulate } from '../client/lab.js';
import { simulator, type Personality, type SimState, type Tone } from './index.js';

const GS = '\x1d';
const EXAMPLES: [string, number, string][] = [
  ['EAN-13', 11, '4006381333931'],
  ['Code 128', 3, 'STRIPES-0042'],
  ['QR link', 28, 'https://example.com/stripes?from=sim'],
  ['Long QR', 28, Array.from({ length: 12 }, (_, line) => `Line ${line + 1}: black bars, white gaps, one beep.`).join('\n')],
  ['GS1 Data Matrix', 27, `01095060001343521727123110LOT42${GS}21SIM0001`],
  ['Wi-Fi QR', 28, 'WIFI:T:WPA;S:Example Net;P:not-a-real-password;;'],
];

function play(audio: AudioContext, tones: Tone[]): void {
  let at = audio.currentTime;
  for (const { hz, ms } of tones) {
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.type = 'square';
    tone.frequency.value = hz;
    volume.gain.value = 0.05;
    tone.connect(volume).connect(audio.destination);
    tone.start(at);
    tone.stop(at + ms / 1000);
    at += ms / 1000 + 0.04;
  }
}

function Drawing({ leds, aim, light, asleep, inCradle }: SimState) {
  const lamp = leds.red ? 'red' : leds.yellow ? 'yellow' : leds.green ? 'green' : 'off';
  return <svg viewBox="0 0 220 150" aria-hidden="true" data-led={lamp} data-aim={aim}>
    {light && <path class="light" d="M140 40 216 8v96L140 62z" />}
    {aim && <path class="aim" d="M142 51h72M214 40v22" />}
    <g transform={inCradle ? 'translate(0 0)' : 'translate(0 -8)'}>
      <path class="grip" d="M55 62h44l-14 70q-1 6-7 6H51q-7 0-6-7z" />
      <path class="trigger" d="M98 68q14 6 10 26l-9-2q3-12-5-18z" />
      <path class="body" d="M22 34q4-14 22-15l72-3q22 0 26 12l2 34q-2 10-16 9l-86-4Q18 64 22 34z" />
      <path class="window" d="M129 25q11 2 12 8l2 29q-1 5-12 5z" />
      <rect class={`led ${lamp}`} x="52" y="24" width="34" height="9" rx="4.5" />
    </g>
    {inCradle && <path class="cradle" d="M30 118h22l4 14h26l8-14h20l8 26q1 4-4 4H28q-5 0-4-4z" />}
    {asleep && <text x="160" y="30">z z z</text>}
  </svg>;
}

// Another model means another connection, which mounts the panel anew.
let wasOpen: boolean | undefined;
let audio: AudioContext | undefined;
let wasLoud = false;

export function Bench() {
  const [state, show] = useState(() => simulator().state.now());
  const [open, setOpen] = useState(() => wasOpen ?? matchMedia('(min-width: 60rem)').matches);
  const [sound, setSound] = useState(wasLoud);
  wasOpen = open;
  wasLoud = sound;

  useEffect(() => {
    show(simulator().state.now());
    return simulator().state.on('change', show);
  }, []);
  useEffect(() => sound ? simulator().state.on('beep', tones => play(audio!, tones)) : undefined, [sound]);

  const toggleSound = () => {
    audio ??= new AudioContext();
    void audio.resume();
    setSound(!sound);
  };
  const camera = state.personality === 'camera';
  const toggle = (kind: Personality) => {
    simulator().personality = state.personality === kind ? 'ds2278' : kind;
    // The page reads the model when it connects.
    void simulate();
  };

  if (!open) return <button class="bench-fold border-2 border-label bg-surface shadow-[0_2px_10px_rgb(0_0_0/0.3)]" onClick={() => setOpen(true)}>Simulated</button>;
  return <aside class="bench grid w-[min(17rem,100vw-1.5rem)] gap-2 overflow-x-hidden overflow-y-auto rounded-md border-2 border-label bg-surface p-3 shadow-[0_4px_20px_rgb(0_0_0/0.3)] [&_button]:min-w-0 [&_button]:px-2 [&_button]:py-1 [&_button]:text-base" aria-label="Simulated scanner">
    <div class="flex items-center gap-2">
      <b class="flex-1 font-condensed text-lg">Simulated</b>
      <button aria-pressed={sound} onClick={toggleSound}>{sound ? 'Sound on' : 'Muted'}</button>
      <button aria-label="Fold" onClick={() => setOpen(false)}><Glyph path={paths.close} /></button>
    </div>
    <button class="block touch-none bg-ground select-none [-webkit-touch-callout:none]" aria-label="Pull the trigger"
      onPointerDown={event => { if (event.button === 0) { event.currentTarget.setPointerCapture(event.pointerId); simulator().hold(true); } }}
      onLostPointerCapture={() => simulator().hold(false)}
      onKeyDown={event => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); simulator().hold(true); } }}
      onKeyUp={() => simulator().hold(false)} onBlur={() => simulator().hold(false)}
      onContextMenu={event => event.preventDefault()}><Drawing {...state} /></button>
    <div class="grid grid-cols-2 gap-2">
      {EXAMPLES.map(([name, type, text]) => <button key={name} onClick={() => simulator().scan(text, type)}>{name}</button>)}
      <button onClick={() => void simulator().signature()}>Capture box</button>
    </div>
    <div class="grid grid-cols-2 gap-2">
      <button aria-pressed={state.asleep} onClick={() => simulator().asleep(!state.asleep)}>Asleep</button>
      <button aria-pressed={state.outOfRange} onClick={() => simulator().outOfRange(!state.outOfRange)}>Out of range</button>
      <button aria-pressed={state.inCradle} onClick={() => simulator().inCradle(!state.inCradle)}>In cradle</button>
      <button aria-pressed={camera} onClick={() => toggle('camera')}>Camera model</button>
      <button aria-pressed={state.personality === 'cradle'} onClick={() => toggle('cradle')}>Cradle answers</button>
    </div>
  </aside>;
}
