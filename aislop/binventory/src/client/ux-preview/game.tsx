import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { levelAt, looks, moodAt, pointsAt, seats, type Cat, type Mood, type Seat } from '../../shared/cat.js';
import { CatLink, CatNews, Emma, moods, Pet, playNow, useReactions } from '../cat.js';
import { CatPage, seatNames } from '../pages/cat.js';
import { Tabs } from '../tabs.js';
import { useWide } from '../wide/use-wide.js';
import { Block, Screen } from './block.js';
import { quieten } from './quiet.js';
import { Theme } from './theme.js';
import './ux-preview.css';
import './game.css';

quieten();

const GOAL = 5;
const MOST_HOURS = 48;
const SLIDER_END = 40;
const START = { name: 'Emma', seat: 'bin' as Seat, points: pointsAt(4) + 40, hours: 30, night: false, done: 3 };
type Play = typeof START;

/** When each mood is there. */
const TIMES: Record<Mood, Pick<Play, 'hours' | 'night'>> = {
  full: { hours: MOST_HOURS, night: false },
  content: { hours: 30, night: false },
  peckish: { hours: 14, night: false },
  hungry: { hours: 4, night: false },
  asleep: { hours: 30, night: true },
};
const MOODS = Object.keys(TIMES) as Mood[];
const SEATS = Object.keys(seats) as Seat[];
const SOUNDS = { meow: 'Meow', munch: 'Munch', sulk: 'Sulk', win: 'Win' } as const;

const catOf = ({ name, seat, points, hours, night, done }: Play): Cat => ({
  name, seat, points, level: levelAt(points), mood: moodAt(hours, night ? 0 : 12), day: '', task: 'Put 5 things away', goal: GOAL, done,
});
const fed = ({ points, hours }: Play, food = 9) => ({ points: points + 1, hours: Math.min(MOST_HOURS, hours + food) });
const broughtAt = (level: number) => [
  ...SEATS.filter((seat) => seats[seat] === level).map((seat) => seatNames[seat]),
  ...looks.filter(([at]) => at === level).map(([, look]) => `${look} for papers`),
].join(', ') || 'Nothing new';
const home = new URL('/', location.origin);

/** The cat as in the app, with all that makes it react within reach. It is another one, and is gone with the page. */
export function Game({ children }: { children: ComponentChildren }) {
  const wide = useWide();
  const { state, place, show } = useReactions();
  const [game, setGame] = useState(START);
  const [isOn, setOn] = useState(true);
  const [isStill, setStill] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [alwaysStill] = useState(isStill);
  useEffect(() => place(catOf(START)), []);

  const set = (next: Partial<Play>) => {
    const now = { ...game, ...next };
    setGame(now);
    place(isOn ? catOf(now) : null);
  };
  /** From a moment before it, so that every tap sets it off. */
  const happen = (before: Partial<Play>, after: (now: Play) => Partial<Play>, news?: { snack: boolean }) => {
    const old = { ...game, ...before };
    const now = { ...old, ...after(old) };
    setGame(now);
    place(isOn ? catOf(old) : null);
    show(isOn ? catOf(now) : null, news);
  };
  const reach = (level: number) => happen({ points: pointsAt(level) - 1 }, fed);

  const level = levelAt(game.points);
  const isLook = (at: number) => looks.some(([look]) => look === at);
  const setLevel = (value: number) => value >= 1 && set({ points: pointsAt(Math.min(999, Math.floor(value))) });
  const events: [string, () => void][] = [
    ['Save', () => happen({}, fed)],
    ['Daily snack', () => happen({}, (now) => fed(now, 6), { snack: true })],
    ['Mission done', () => happen({ done: GOAL - 1 }, (now) => ({ ...fed(now), done: GOAL }))],
    ['Next level', () => reach(isLook(level + 1) ? level + 2 : level + 1)],
    ['New look', () => reach(looks.find(([at]) => at > level)?.[0] ?? looks[0][0])],
    ['3 levels at once', () => happen({}, (now) => ({ ...fed(now), points: pointsAt(level + 3) }))],
  ];

  return (
    <Pet.Provider value={{ ...state, change: async (input) => { if (!('gamification' in input)) set(input); } }}>
      <main class={`ux-preview game${isStill ? ' game-still' : ''}`}>
        {children}
        <div class="game-bar"><CatLink /><Theme /></div>
        <CatNews />
        <div class="ux-blocks">
          <Block name="Set off">
            <div class="game-buttons">{events.map(([name, act]) => <button key={name} type="button" onClick={act}>{name}</button>)}</div>
            {!wide && <Screen class="ux-tabs"><Tabs url={home} update={false} /></Screen>}
            <label class="cat-check"><input type="checkbox" role="switch" checked={isOn} onChange={(e) => {
              setOn(e.currentTarget.checked);
              place(e.currentTarget.checked ? catOf(game) : null);
            }} />Gamification</label>
            <label class="cat-check"><input type="checkbox" role="switch" checked={isStill} disabled={alwaysStill} onChange={(e) => setStill(e.currentTarget.checked)} />Reduce motion</label>
          </Block>
          <Block name="Sounds">
            <div class="game-buttons">{(Object.keys(SOUNDS) as (keyof typeof SOUNDS)[]).map((sound) =>
              <button key={sound} type="button" onClick={() => void playNow(sound)}>{SOUNDS[sound]}</button>)}</div>
          </Block>
          <Block name="Hunger">
            <label class="game-slider"><span>Food for {game.hours} hours</span>
              <input type="range" min={0} max={MOST_HOURS} value={game.hours} onInput={(e) => set({ hours: Number(e.currentTarget.value) })} /></label>
            <label class="cat-check"><input type="checkbox" role="switch" checked={game.night} onChange={(e) => set({ night: e.currentTarget.checked })} />Night</label>
            <div class="game-buttons">{MOODS.map((mood) => <button key={mood} type="button" onClick={() => set(TIMES[mood])}>{moods[mood]}</button>)}</div>
          </Block>
          <Block name="Level">
            <div class="game-level">
              <label class="game-slider"><span>Level {level} · {broughtAt(level)}</span>
                <input type="range" min={1} max={SLIDER_END} value={Math.min(level, SLIDER_END)} onInput={(e) => setLevel(Number(e.currentTarget.value))} /></label>
              <input type="number" inputMode="numeric" aria-label="Level" min={1} max={999} value={level} onChange={(e) => setLevel(Number(e.currentTarget.value))} />
            </div>
          </Block>
          <Block name="Page of the cat"><CatPage /></Block>
          <Block name="Outfits">
            {SEATS.map((seat) => <div key={seat} class="game-outfits" role="group" aria-label={seatNames[seat]}>
              <b>{seatNames[seat]}</b>
              {MOODS.map((mood) => <button key={mood} type="button" aria-label={`${seatNames[seat]}, ${moods[mood]}`} onClick={() => set({ seat, ...TIMES[mood] })}>
                <Emma seat={seat} mood={mood} /><small>{moods[mood]}</small>
              </button>)}
            </div>)}
          </Block>
        </div>
      </main>
    </Pet.Provider>
  );
}
