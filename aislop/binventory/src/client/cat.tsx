import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { looks, type Cat, type CatChange, type Mood, type Seat } from '../shared/cat.js';
import { api, LABEL_SENT, SAVED } from './api.js';
import { accountId } from './account-storage.js';
import { messageOf } from './hooks.js';
import { RETURNED } from './returns.js';
import './cat.css';

const SOUND = 'binventory:cat-sound';
let audio: AudioContext | undefined;
const soundsOn = () => localStorage.getItem(SOUND) === 'on';
const wake = (isAsked = false) => {
  if (!(isAsked || soundsOn()) || !window.AudioContext) return;
  try {
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (session && session.type !== 'ambient') session.type = 'ambient';
    audio ??= new AudioContext();
    if (audio.state !== 'running') void audio.resume().catch(() => undefined);
  } catch {
    return;
  }
};
type Sound = Parameters<typeof import('./cat-sounds.js').play>[1];
function play(sound: Sound) {
  if (!audio || !soundsOn()) return;
  void import('./cat-sounds.js').then(({ play }) => {
    if (audio && soundsOn() && audio.state === 'running') play(audio, sound);
  }).catch(() => undefined);
}

/** For a tap that asks for this sound, also while the switch is off. */
export async function playNow(sound: Sound) {
  wake(true);
  const asked = audio;
  if (!asked) return;
  try {
    const [{ play }] = await Promise.all([import('./cat-sounds.js'), asked.resume()]);
    play(asked, sound);
  } catch {
    return;
  }
}

export function CatSound() {
  const [on, setOn] = useState(soundsOn);
  return <label class="cat-check"><input type="checkbox" role="switch" checked={on} onChange={(e) => {
    const value = e.currentTarget.checked;
    setOn(value);
    localStorage.setItem(SOUND, value ? 'on' : 'off');
    if (value) {
      wake();
      play('meow');
    } else stop();
  }} />Sound on this device</label>;
}

function stop() {
  void audio?.close().catch(() => undefined);
  audio = undefined;
}

export const moods: Record<Mood, string> = {
  full: 'Full', content: 'Content', peckish: 'Peckish', hungry: 'Famished!', asleep: 'Asleep',
};
export const reward = (level: number) => [...looks].reverse().find(([at]) => level >= at);

interface State {
  cat?: Cat | null;
  error?: string;
  eating?: boolean;
  up?: boolean;
  change?: (input: CatChange) => Promise<void>;
}
export const Pet = createContext<State>({});

/** What it does about each new answer. `place` puts another cat there without a word. */
export function useReactions() {
  const [state, setState] = useState<State>({});
  const last = useRef<Cat | null>(null);
  const timer = useRef<number>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const place = (cat: Cat | null) => {
    last.current = cat;
    clearTimeout(timer.current);
    if (!cat) stop();
    setState({ cat });
  };
  const show = (cat: Cat | null, news: { up?: boolean; snack?: boolean } = {}) => {
    if (!cat) return place(cat);
    const old = last.current;
    last.current = cat;
    const up = !!news.up || (!!old && old.level < cat.level);
    const eating = !!news.snack || (!!old && cat.points > old.points);
    const done = old?.day === cat.day && old.done < cat.goal && cat.done === cat.goal;
    if (up || done || eating) {
      play(up || done ? 'win' : 'munch');
      setState((state) => ({ cat, eating: true, up: up || state.up }));
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setState({ cat: last.current }), up ? 4200 : 1150);
    } else setState((state) => ({ ...state, cat, error: undefined }));
  };
  const fail = (error: string) => setState((state) => ({ ...state, error }));
  return { state, place, show, fail, hasCat: () => !!last.current };
}

export function useCat() {
  const { state, show, fail, hasCat } = useReactions();
  useEffect(() => {
    if (!accountId) return;
    let request = 0;
    let pending = false;
    let again = false;
    let visited = false;
    const load = async (open = false) => {
      if (document.visibilityState !== 'visible') return;
      if (pending && !open) {
        again = true;
        return;
      }
      const id = ++request;
      pending = true;
      try {
        const result: { cat: Cat | null; up?: boolean; snack?: boolean } = open ? await api.visitCat() : await api.cat();
        if (id !== request) return;
        if (open) visited = true;
        show(result.cat, result);
      } catch (error) {
        if (id === request) fail(messageOf(error));
      } finally {
        if (id === request) {
          pending = false;
          if (again) {
            again = false;
            void load();
          }
        }
      }
    };
    const open = () => void load(true);
    const update = () => void load(!visited && !pending);
    const hear = () => { if (hasCat()) wake(); };
    open();
    const interval = setInterval(update, 10 * 60_000);
    document.addEventListener('visibilitychange', open);
    document.addEventListener('click', hear, true);
    for (const event of [SAVED, RETURNED, LABEL_SENT]) addEventListener(event, update);
    return () => {
      request++;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', open);
      document.removeEventListener('click', hear, true);
      for (const event of [SAVED, RETURNED, LABEL_SENT]) removeEventListener(event, update);
    };
  }, []);
  return state;
}

const ink = '#14181a';
const white = '#fffaf3';
const gold = '#ffd21f';

export function Emma({ mood, seat, eating }: { mood: Mood; seat: Seat; eating?: boolean }) {
  const asleep = mood === 'asleep';
  const hungry = mood === 'hungry';
  const full = mood === 'full';
  const want = mood === 'peckish';
  return (
    <svg class={`emma${eating ? ' munch' : ''}`} viewBox="0 0 112 100" aria-hidden="true" fill={ink} stroke={ink} strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round">
      <ellipse cx="56" cy="92" rx="42" ry="4" opacity=".16" stroke="none" />
      <g class="cat-head">
        <g transform={asleep ? 'translate(0 10)' : hungry ? 'translate(0 3)' : want ? 'rotate(-7 56 46)' : undefined}>
          <path fill={white} d="M20 56 13 46 19 45 15 39 20 37 23 12Q23 9 27 11L43 20Q56 17 69 20L86 11Q89 10 89 14L92 37 97 40 93 45 99 46 92 56Q54 73 20 56Z" />
          <path fill="#efa85f" stroke="none" d="M22 38 25 13 43 22 54 20 47 31Q36 28 22 38M59 20 69 22 87 13 90 38Q80 29 65 31Z" />
          <path fill="#695548" stroke="none" d="M32 17 41 21 45 28 35 26ZM49 21 54 20 50 27ZM60 20 68 22 70 28 63 26ZM77 18 83 15 80 26 75 28Z" />
          <path fill="#f49795" stroke="none" d="M26 21 34 27 25 30ZM86 21 78 27 87 30Z" />
          {seat === 'crown' && <path fill={gold} d="M44 21 40 6 50 12 56 3 62 12 72 6 68 21Z" />}
          {asleep || full ? <path fill="none" d={asleep ? 'M32 39q7 6 14 0m20 0q7 6 14 0' : 'M32 41q7-10 14 0m20 0q7-10 14 0'} />
            : [39, 73].map((x) => (
              <g key={x}>
                <circle cx={x} cy="39" r={hungry ? 10 : 8} fill="#efaf37" strokeWidth="2.5" />
                <circle cx={x} cy={want ? 41 : 38} r={hungry ? 8 : 5} stroke="none" />
                <circle cx={x + 2} cy="36" r={hungry ? 3 : 2} stroke="none" fill="white" />
                {hungry && <circle cx={x - 3} cy="42" r="1.7" fill="white" stroke="none" />}
              </g>
            ))}
          <path fill="#f78e8c" strokeWidth="1.6" d="M52 43Q56 41 60 43L56 47Z" />
          {hungry ? <ellipse cx="56" cy="52" rx="4" ry="4.5" fill="#f49795" strokeWidth="2.5" />
            : full ? <path fill="#ff9294" strokeWidth="2" d="M52 49h8q-1 10-8 0Z" />
              : <path fill="none" strokeWidth="2" d={want ? 'M52 51q4-4 8 0' : 'M49 48q3 5 7 0 4 5 7 0'} />}
          {full && <path stroke="#f49f97" strokeWidth="4" d="M31 47h6m38 0h6" />}
        </g>
      </g>
      {seat === 'melon' ? <g>
        <path fill="#85cd78" d="M9 55H103Q97 93 56 93T9 55Z" />
        <path fill="#ff8881" d="M17 55H95Q90 85 56 85T17 55Z" />
        <path d="M40 66l2 3m28-3-2 3m-12 5v2" />
      </g> : seat === 'moon' ? <g>
        <path fill="#a59aff" d="M10 52H102Q91 92 56 92T10 52Z" />
        <path fill="#eee5ff" d="M8 47Q51 87 104 47Q95 94 56 94T8 47Z" />
        <path fill={gold} d="M56 65 59 73 67 76 59 79 56 87 53 79 45 76 53 73Z" strokeWidth="2" />
      </g> : seat === 'carton' ? <g>
        <path fill="#dda568" d="M16 54H96V91H16Z" />
        <path fill="#ffdc98" d="M16 54H96L106 68H66L56 54 46 68H6Z" />
        <path stroke="#ffe5be" strokeWidth="10" d="M56 69V85" />
      </g> : <g>
        <path fill={ink} d="M12 55H100L94 86Q93 92 87 92H25Q19 92 18 86Z" />
        <rect x="7" y="54" width="98" height="9" rx="3" />
        <rect x="30" y="65" width="52" height="22" rx="3" fill={gold} stroke="none" />
        <path d="M43 76 49 72V80ZM49 76Q61 65 69 76 61 87 49 76Z" strokeWidth="2" />
        <circle cx="62" cy="75" r="1.5" fill={gold} stroke="none" />
      </g>}
      {[26, 86].map((x) => <rect key={x} x={x - 8} y="50" width="16" height="13" rx="6" fill={white} />)}
      {asleep && <path d="M68 15h7l-7 7h7m3-18h9l-9 9h9" stroke="currentColor" strokeWidth="2.5" fill="none" />}
      {hungry && <path fill="none" stroke="currentColor" strokeWidth="3" d="M6 25v8m0 6v.1m99-14v8m0 6v.1" />}
      {eating && <path class="crumb" fill="#e28a42" strokeWidth="2" d="M44 44 50 48Q60 39 69 48 60 57 50 48L44 52Z" />}
    </svg>
  );
}

export function CatLink() {
  const { cat, eating } = useContext(Pet);
  return cat && <a class="cat-link" href="/cat" onClick={() => play(cat.mood === 'hungry' ? 'sulk' : 'meow')}
    aria-label={`${cat.name}, ${moods[cat.mood]}, level ${cat.level}`}>
    <Emma {...cat} eating={eating} />
    <span>{moods[cat.mood]}<small>Level {cat.level}</small></span>
  </a>;
}

export function CatNews() {
  const { cat, up } = useContext(Pet);
  if (!cat || !up) return null;
  const look = reward(cat.level);
  return <div class="cat-news" role="status">
    <div>
      <Emma {...cat} eating />
      <b>Level {cat.level}!</b>
      {look && look[0] === cat.level && look[1]}
    </div>
  </div>;
}

export function Snack({ children }: { children: ComponentChildren }) {
  const { cat, eating } = useContext(Pet);
  return cat && eating ? <Emma {...cat} eating /> : <>{children}</>;
}
