import { useContext, useState } from 'preact/hooks';
import { looks, pointsAt, seats, type Seat } from '../../shared/cat.js';
import { api } from '../api.js';
import { CatSound, Emma, moods, Pet, reward } from '../cat.js';
import { Dialog } from '../dialog.js';
import { useAction } from '../hooks.js';
import { Field, PendingPage, Problem, Section, useTitle } from '../ui.js';
import './cat.css';

const titles = [
  'Apprentice loaf', 'Crumb detective', 'Junior box inspector', 'Keeper of the tape', 'Paw clerk',
  'Cardboard baron', 'Licensed noodle', 'Shelf sorcerer', 'Count of Counts', 'Deputy of dust',
  'Keeper of odd socks', 'Moon mover', 'Director of string', 'Professor of small parts', 'Mayor of the drawer',
  'Tin whisperer', 'Baron of barcodes', 'Royal can opener', 'Captain of crumbs', 'Duke of the fog',
  'Secret shelf', 'Earl of lint', 'Judge of jars', 'High priest of tape', 'Cosmic loaf',
];
const names: Record<Seat, string> = { bin: 'Bin', carton: 'Box', melon: 'Melon', moon: 'Moon', crown: 'Crown' };
const noises = { full: 'prrrr', content: 'mrrp?', peckish: 'mew…', hungry: 'MROOOOW', asleep: 'zzz' };

export function CatPage() {
  const { cat, eating, error } = useContext(Pet);
  const [name, rename] = useState<string>();
  const { busy, run, error: problem } = useAction();
  useTitle(cat?.name ?? 'Account');
  if (cat === null) return <main><a href="/account">Account</a></main>;
  if (!cat) return <PendingPage error={error} />;
  const { level, mood, points, done, goal, papers } = cat;
  const title = titles[(level - 1) % titles.length]!;
  const earned = reward(level);
  const next = pointsAt(level + 1);
  const start = pointsAt(level);
  const change = (seat: Seat) => run(() => api.changeCat({ seat }));
  return (
    <main class="cat-page">
      <div class="section-head">
        <h1>{cat.name}</h1>
        <button type="button" class="link" onClick={() => rename(cat.name)}>Rename</button>
      </div>
      {name !== undefined && <Dialog title="Rename the cat" onClose={() => rename(undefined)}>
        {(_, finish) => <form onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await api.changeCat({ name: name.trim() });
            finish();
          });
        }}>
          <Field label="Name"><input required maxLength={24} value={name} onInput={(e) => rename(e.currentTarget.value)} /></Field>
          <Problem text={problem} />
          <div class="buttons"><button type="submit" class="primary" disabled={busy || !name.trim()}>Save</button></div>
        </form>}
      </Dialog>}
      <Problem text={error ?? (name === undefined ? problem : undefined)} />
      <div class="cat-card">
        <div class="cat-window">
          <Emma {...cat} eating={eating} />
          <div><b>{moods[mood]}</b><span>{eating ? 'nom nom' : noises[mood]}</span></div>
        </div>
        <div class="cat-stats">
          <div class="cat-line"><h2>Level {level} · {title}</h2><small>{points} points</small></div>
          <progress aria-label={`Level ${level + 1}`} value={points - start} max={next - start} />
          <small>{next - points} to level {level + 1}</small>
        </div>
      </div>
      <div class="cat-task">
        <div><h2>Today’s mission</h2>{cat.task}</div>
        <b>{done === goal ? '✓ Done' : `${done} / ${goal}`}</b>
      </div>
      <Section title="Cat things">
        <div class="cat-seats">
          {(Object.keys(seats) as Seat[]).map((key) => {
            const locked = level < seats[key];
            return <button key={key} type="button" aria-pressed={cat.seat === key} disabled={locked || busy} onClick={() => change(key)}>
              <Emma seat={key} mood="content" />
              {locked ? `Level ${seats[key]}` : names[key]}
            </button>;
          })}
        </div>
      </Section>
      {papers && <Section title="Looks for papers">
        <ul class="cat-looks">
          {looks.map(([at, look]) => <li key={at} class="cat-line">
            <b>{look}</b><small>Level {at} · {level >= at ? 'Earned' : 'Locked'}</small>
          </li>)}
        </ul>
        {earned && <a class="button wide" href={`${papers}/unlock/${earned[0]}`} target="_blank" rel="noreferrer">Unlock in papers ↗</a>}
      </Section>}
      <CatSound />
    </main>
  );
}
