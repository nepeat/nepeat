import { useEffect, useRef, useState } from 'preact/hooks';
import { Actions, Dialog, Facts, Panel } from '@aislop/frontend/parts';
import { fail, lab, useLab } from '../lab.js';
import { achievements, dayOf, emptyDex, parseDex, record, streaks, type Dex as Collection } from '../../extras/dex.js';
import { SPECIES, type Shape, type Species } from '../../extras/dex-types.js';
import { flash, Signal } from '../../extras/dex-signal.js';
import type { Scan } from '../../protocol/types.js';

const EDGES: Record<Species['rarity'], string> = { Common: 'border-line', Uncommon: 'border-good', Rare: 'border-name', Legendary: 'border-label' };

const KEY = 'stripes.dex';
/** Scans already in the collection; the shared list keeps them while other pages are open. */
const taken = new WeakSet<Scan>();

function load(): Collection {
  try {
    const stored = localStorage.getItem(KEY);
    return stored ? parseDex(stored) : emptyDex();
  } catch (error) {
    fail(error);
    return emptyDex();
  }
}

const bars = [3, 1, 2, 1, 1, 3, 2, 1, 3, 1, 1, 2, 1, 3, 2, 1, 2];

function Picture({ shape, type, seen }: { shape: Shape; type: number; seen: boolean }) {
  let path = '';
  const block = (x: number, y: number, width: number, height: number) => { path += `M${x} ${y}h${width}v${height}h-${width}z`; };
  const row = (y: number, height: number, shift: number) => {
    let x = 2;
    for (let i = 0; x < 45; i++) {
      const width = bars[(i + shift) % bars.length]!;
      if (i % 2 === 0) block(x, y, Math.min(width, 46 - x), height);
      x += width;
    }
  };
  if (shape === 'linear') row(6, 36, type);
  if (shape === 'stacked') for (let i = 0; i < 4; i++) row(8 + i * 8.5, 7, type + i * 3);
  if (shape === 'postal') for (let i = 0; i < 15; i++) block(3 + i * 2.9, (i * 7 + type) % 3 ? 20 : 8, 1.4, (i * 7 + type) % 3 ? 20 : 32);
  if (shape === 'matrix') {
    for (let x = 0; x < 12; x++) for (let y = 0; y < 12; y++) if (x === 0 || y === 11 || (x * 5 + y * 3 + x * y + type) % 3 === 0) block(6 + x * 3, 6 + y * 3, 3, 3);
  }
  return <svg class={`size-[3.5rem] ${seen ? 'fill-ink stroke-ink' : 'fill-line stroke-line'}`} viewBox="0 0 48 48" aria-hidden="true">
    <path d={path} stroke="none" />
    {shape === 'round' && [4, 9, 14, 19].map(radius => <circle key={radius} cx="24" cy="24" r={radius} fill="none" stroke-width="2.5" />)}
  </svg>;
}

const date = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' });

function Entry({ species, dex, close }: { species: Species; dex: Collection; close: () => void }) {
  const caught = dex.caught[species.type];
  return <Dialog label={caught ? species.name : '???'} class="justify-items-center" close={close}>
    <Picture shape={species.shape} type={species.type} seen={!!caught} />
    <h2>{caught ? species.name : '???'}</h2>
    <Facts class="w-full" facts={[
      ['Rarity', species.rarity], ['Found on', species.found],
      ...(caught ? [['First catch', date(caught.first)], ['Scans', caught.count]] as [string, string | number][] : []),
    ]} />
    <button class="w-full" onClick={close}>Close</button>
  </Dialog>;
}

export function Dex() {
  const { scans, scanner } = useLab();
  const [dex, setDex] = useState(load);
  const [open, setOpen] = useState<Species>();
  const [news, setNews] = useState<string>();
  const current = useRef(dex);
  const file = useRef<HTMLInputElement>(null);

  const keep = (next: Collection) => {
    current.current = next;
    setDex(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch (error) {
      fail(error);
    }
  };

  useEffect(() => {
    const waiting = scans.filter(scan => !taken.has(scan)).reverse();
    if (!waiting.length) return;
    let next = current.current;
    const fresh: string[] = [];
    for (const scan of waiting) {
      taken.add(scan);
      const result = record(next, scan);
      next = result.dex;
      if (result.fresh) fresh.push(SPECIES.find(one => one.type === scan.codeType)!.name);
    }
    keep(next);
    if (!fresh.length) return;
    setNews(fresh.join(', '));
    flash(scanner, fail, Signal.fanfare);
  }, [scans]);

  useEffect(() => {
    if (!news) return;
    const timer = setTimeout(() => setNews(undefined), 5000);
    return () => clearTimeout(timer);
  }, [news]);

  const skip = () => lab().scans.forEach(scan => taken.add(scan));
  const save = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(current.current)], { type: 'application/json' }));
    link.download = 'stripedex.json';
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const restore = async (input: HTMLInputElement) => {
    const chosen = input.files?.[0];
    input.value = '';
    if (!chosen) return;
    try {
      const next = parseDex(await chosen.text());
      if (current.current.scans && !confirm('Replace the collection?')) return;
      skip();
      keep(next);
    } catch (error) {
      fail(error);
    }
  };

  const streak = streaks(dex.days, dayOf(Date.now()));
  const caught = SPECIES.filter(one => dex.caught[one.type]).length;
  return <div class="grid grid-cols-1 gap-4">
    {news && <p class="animate-pop rounded-md bg-label p-4 text-center text-lg text-on-label" role="status"><b>New catch</b> {news}</p>}
    <Panel>
      <div class="flex items-center gap-4"><h2>{caught} / {SPECIES.length}</h2><progress class="h-3 min-w-0 flex-1 accent-ink" value={caught} max={SPECIES.length} /></div>
      <dl class="grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-3 [&_dd]:m-0 [&_dd]:font-condensed [&_dd]:text-2xl [&_dd]:font-bold [&_dt]:text-sm [&_dt]:text-quiet">
        <div><dt>Scans</dt><dd>{dex.scans}</dd></div>
        <div><dt>Longest code</dt><dd>{dex.longest}</dd></div>
        <div><dt>Best minute</dt><dd>{dex.bestMinute}</dd></div>
        <div><dt>Streak</dt><dd>{streak.current} d</dd></div>
        <div><dt>Best streak</dt><dd>{streak.best} d</dd></div>
      </dl>
    </Panel>
    <Panel>
      <h3>Achievements</h3>
      <ul class="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2">
        {achievements(dex).map(one => <li key={one.name} class={`grid rounded-md border-[1.5px] px-3 py-2 ${one.done ? 'border-label' : 'border-dashed border-line text-quiet'}`}><b>{one.name}</b><small>{one.goal}{one.done && ' ✓'}</small></li>)}
      </ul>
    </Panel>
    <ul class="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-2">
      {SPECIES.map(species => {
        const seen = dex.caught[species.type];
        return <li key={species.type} class="grid min-w-0">
          <button class={`grid w-full content-start justify-items-center gap-1 border-t-4 bg-surface px-2 py-3 text-base wrap-anywhere ${seen ? EDGES[species.rarity] : 'border-line'}`} onClick={() => setOpen(species)}>
            <Picture shape={species.shape} type={species.type} seen={!!seen} />
            <b class={seen ? '' : 'text-quiet'}>{seen ? species.name : '???'}</b>
            <small>{seen ? date(seen.first) : species.rarity}</small>
          </button>
        </li>;
      })}
    </ul>
    <Actions>
      <button onClick={save}>Export</button>
      <button onClick={() => file.current?.click()}>Import</button>
      <input ref={file} type="file" accept=".json,application/json" hidden onChange={event => void restore(event.currentTarget)} />
      <button class="danger" disabled={!dex.scans} onClick={() => { if (confirm('Erase the collection?')) { skip(); keep(emptyDex()); } }}>Reset</button>
    </Actions>
    {open && <Entry species={open} dex={dex} close={() => setOpen(undefined)} />}
  </div>;
}
