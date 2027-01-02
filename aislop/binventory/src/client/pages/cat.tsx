import { useContext, useState } from 'preact/hooks';
import { pointsAt, seats, type Seat } from '../../shared/cat.js';
import { api } from '../api.js';
import { CatSound, Emma, moods, Pet } from '../cat.js';
import { Dialog } from '../dialog.js';
import { useAction } from '../hooks.js';
import { Field, PendingPage, Problem, Section, useTitle } from '../ui.js';
import { ForWriters } from '../rights.js';

const titles = [
  'Apprentice loaf', 'Crumb detective', 'Junior box inspector', 'Keeper of the tape', 'Paw clerk',
  'Cardboard baron', 'Licensed noodle', 'Shelf sorcerer', 'Count of Counts', 'Deputy of dust',
  'Keeper of odd socks', 'Moon mover', 'Director of string', 'Professor of small parts', 'Mayor of the drawer',
  'Tin whisperer', 'Baron of barcodes', 'Royal can opener', 'Captain of crumbs', 'Duke of the fog',
  'Secret shelf', 'Earl of lint', 'Judge of jars', 'High priest of tape', 'Cosmic loaf',
];
export const seatNames: Record<Seat, string> = { bin: 'Bin', carton: 'Box', melon: 'Melon', moon: 'Moon', crown: 'Crown' };
const card = 'overflow-hidden rounded-md bg-surface';
const line = 'flex flex-wrap items-center justify-between gap-x-3 gap-y-1';
const noises = { full: 'prrrr', content: 'mrrp?', peckish: 'mew…', hungry: 'MROOOOW', asleep: 'zzz' };

export function CatPage() {
  const { cat, eating, error, change = api.changeCat } = useContext(Pet);
  const [name, rename] = useState<string>();
  const { busy, run, error: problem } = useAction();
  useTitle(cat?.name ?? 'Account');
  if (cat === null) return <main><a href="/account">Account</a></main>;
  if (!cat) return <PendingPage error={error} />;
  const { level, mood, points, done, goal } = cat;
  const title = titles[(level - 1) % titles.length]!;
  const next = pointsAt(level + 1);
  const start = pointsAt(level);
  return (
    <main class="tabular-nums low:[&_section]:mt-4">
      <div class="section-head">
        <h1 class="min-w-0">{cat.name}</h1>
        <ForWriters><button type="button" class="link" onClick={() => rename(cat.name)}>Rename</button></ForWriters>
      </div>
      {name !== undefined && <Dialog title="Rename the cat" onClose={() => rename(undefined)}>
        {(_, finish) => <form onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await change({ name: name.trim() });
            finish();
          });
        }}>
          <Field label="Name"><input required maxLength={24} value={name} onInput={(e) => rename(e.currentTarget.value)} /></Field>
          <Problem text={problem} />
          <div class="buttons"><button type="submit" class="primary" disabled={busy || !name.trim()}>Save</button></div>
        </form>}
      </Dialog>}
      <Problem text={error ?? (name === undefined ? problem : undefined)} />
      <div class={card}>
        <div class="cat-window flex items-center justify-center gap-6 bg-[#ffda56] bg-[radial-gradient(#6c4b182e_1px,transparent_1.5px)] bg-size-[8px_8px] px-4 py-3 font-condensed text-3xl leading-[1.1] font-bold text-on-label low:px-3 [&>.emma]:w-[min(46%,10rem)] low:[&>.emma]:w-[6rem]">
          <Emma {...cat} eating={eating} />
          <div><b>{moods[mood]}</b><span class="mt-1 block font-[family-name:monospace] text-base leading-[1.3] font-semibold">{eating ? 'nom nom' : noises[mood]}</span></div>
        </div>
        <div class="p-4 low:p-3">
          <div class={line}><h2>Level {level} · {title}</h2><small>{points} points</small></div>
          <progress class="mt-2 mb-1 block h-[0.65rem] w-full appearance-none overflow-hidden rounded-full border-0 bg-fill [&::-moz-progress-bar]:bg-good [&::-webkit-progress-bar]:bg-fill [&::-webkit-progress-value]:bg-good" aria-label={`Level ${level + 1}`} value={points - start} max={next - start} />
          <small>{next - points} to level {level + 1}</small>
        </div>
      </div>
      <div class={`mt-3 p-4 low:p-3 ${line} ${card}`}>
        <div><h2>Today’s mission</h2>{cat.task}</div>
        <b class="font-condensed text-xl leading-tight text-good">{done === goal ? '✓ Done' : `${done} / ${goal}`}</b>
      </div>
      <ForWriters><Section title="Cat things">
        <div class="cat-seats grid grid-cols-5 gap-2">
          {(Object.keys(seats) as Seat[]).map((key) => {
            const locked = level < seats[key];
            return <button key={key} type="button" class="grid min-w-0 justify-items-center gap-1 border-2 border-transparent bg-surface px-0.5 py-2 text-base disabled:text-quiet! disabled:opacity-100 aria-pressed:border-on-label aria-pressed:bg-label aria-pressed:text-on-label [&>.emma]:max-w-[90%] disabled:[&>.emma]:opacity-60 disabled:[&>.emma]:grayscale"
              aria-pressed={cat.seat === key} disabled={locked || busy} onClick={() => run(() => change({ seat: key }))}>
              <Emma seat={key} mood="content" />
              {locked ? `Level ${seats[key]}` : seatNames[key]}
            </button>;
          })}
        </div>
      </Section></ForWriters>
      <CatSound />
    </main>
  );
}
