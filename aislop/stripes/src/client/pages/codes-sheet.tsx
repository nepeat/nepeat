import { useEffect, useRef, useState } from 'preact/hooks';
import { Actions, Check, Panel } from '@aislop/frontend/parts';
import { messageOf } from '@aislop/frontend/events';
import { Glyph, paths } from '@aislop/frontend/icons';
import { bars128 } from '../../barcode/svg.js';
import { importProfile, loadProfiles, type Profile } from '../../settings/profiles.js';
import { Barcode } from '../barcode.js';
import { settingById } from '../../data/catalogue.js';
import { arrange, emptySheet, fromValues, layout, pack, rank, readSheet, unpack, type Cell, type Entry, type Sheet as Saved } from './codes-model.js';
import { draft, keep, keepSaved, saved, useStored } from './codes-store.js';

/** Module and widths in millimetres. The text is 186 wide, which both A4 and Letter hold with margins of 12. */
const SIZES = {
  large: { module: 0.45, column: 83, page: 186 },
  small: { module: 0.3, column: 55, page: 186 },
};

/** A module of a whole number of 0.05 mm, the nominal one if the code fits its column, else across the page. */
function place(codes: string[], { module, column, page }: typeof SIZES.large): { module: number; wide: boolean } {
  const modules = Math.max(...codes.map(code => bars128(code, true).width));
  if (modules * module <= column) return { module, wide: false };
  return { module: Math.max(0.25, Math.min(module, Math.floor(page / modules * 20) / 20)), wide: true };
}

/** On white in both looks. */
const tool = 'min-w-touch bg-[#dde2e2] px-2 py-1 text-base text-on-label aria-pressed:bg-on-label aria-pressed:text-white';

const same = (a: Saved, b: Saved) => JSON.stringify(a) === JSON.stringify(b);
/** Work that would be gone: codes that are in no saved sheet. */
const unsaved = () => draft().items.length > 0 && !saved().some(one => same(one, draft()));
const replace = (sheet: Saved) => {
  if (same(sheet, draft()) || !unsaved() || confirm('Discard the unsaved sheet?')) keep(sheet);
};

const profiles = () => {
  try {
    return loadProfiles(localStorage);
  } catch {
    return [];
  }
};

function CodeCell({ cell, sheet, small }: { cell: Cell; sheet: Saved; small: boolean }) {
  const { module, wide } = place(cell.codes, small ? SIZES.small : SIZES.large);
  const [first] = cell.from;
  const last = cell.from.at(-1);
  const set = (items: Entry[]) => keep({ ...sheet, items: arrange(items) });
  const swap = (at: number, other: number) => {
    const items = [...sheet.items];
    [items[at], items[other]] = [items[other]!, items[at]!];
    set(items);
  };
  const can = (at: number, other: number) => other >= 0 && other < sheet.items.length && rank(sheet.items[at]!) === rank(sheet.items[other]!);
  return <li class={wide ? 'cell wide' : 'cell'}>
    <p class="name"><span class="box" /><b>{cell.risk !== 'none' && '⚠ '}{cell.name}</b></p>
    {cell.value && <p>{cell.value}</p>}
    {cell.why && <p class="why">{cell.why}</p>}
    {cell.untested && <p class="why">Untested</p>}
    {cell.codes.map((code, index) => <div key={index} class="bars">
      {cell.codes.length > 1 && <b>{index + 1}</b>}
      <Barcode text={code} setting module={module} height={small ? 12 / module : 16 / module} label={cell.name} />
    </div>)}
    {first !== undefined && <div class="mt-2 flex flex-wrap gap-2 print:hidden">
      <button class={tool} aria-label="Earlier" disabled={!can(first, first - 1)} onClick={() => swap(first, first - 1)}><Glyph path="M12 19V5m-6 6 6-6 6 6" /></button>
      <button class={tool} aria-label="Later" disabled={!can(last!, last! + 1)} onClick={() => swap(last!, last! + 1)}><Glyph path="M12 5v14m-6-6 6 6 6-6" /></button>
      <button class={tool} aria-pressed={sheet.items[first - 1] === null} disabled={first === 0} onClick={() => set(sheet.items[first - 1] === null
        ? sheet.items.filter((_, index) => index !== first - 1) : [...sheet.items.slice(0, first), null, ...sheet.items.slice(first)])}>New page</button>
      <button class={tool} aria-label="Remove" onClick={() => set(sheet.items.filter((_, index) => !cell.from.includes(index)))}><Glyph path={paths.bin} /></button>
    </div>}
  </li>;
}

export function Sheet({ data }: { data?: string }) {
  const sheet = useStored(draft);
  const sheets = useStored(saved);
  const [message, say] = useState<{ text: string; bad?: boolean }>();
  const [stored] = useState(profiles);
  const picker = useRef<HTMLInputElement>(null);
  const pages = layout(sheet);
  const change = (part: Partial<Saved>) => { keep({ ...sheet, ...part }); say(undefined); };

  useEffect(() => {
    if (!data) return;
    try {
      replace(unpack(data));
    } catch {
      say({ text: 'Broken sheet link', bad: true });
    }
    history.replaceState(null, '', '#codes/sheet');
  }, [data]);

  const fromProfile = ({ name, note, model, values }: Profile) => {
    const { items, skipped } = fromValues(Object.entries(values).map(([id, { value }]) => ({ id: Number(id), value })), model);
    replace({ ...emptySheet(), title: name, note, reset: false, items });
    say(skipped.length ? { text: `No barcode for ${skipped.map(id => settingById(id)!.name).join(', ')}`, bad: true } : undefined);
  };

  /** A sheet or an exported profile. */
  const load = async (file: File) => {
    try {
      const text = await file.text();
      const json = JSON.parse(text) as { format?: unknown } | null;
      if (json?.format === 'stripes-profile') {
        fromProfile(importProfile(text));
      } else {
        replace(readSheet(json));
        say(undefined);
      }
    } catch (error) {
      say({ text: messageOf(error), bad: true });
    }
  };

  const store = () => {
    const title = sheet.title.trim() || 'Sheet';
    const named = { ...sheet, title };
    if (sheets.some(one => one.title === title && !same(one, named)) && !confirm(`Replace "${title}"?`)) return;
    keep(named);
    keepSaved([...sheets.filter(one => one.title !== title), named]);
    say({ text: 'Saved' });
  };

  const download = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(sheet, null, 1)], { type: 'application/json' }));
    link.download = `${sheet.title.trim() || 'sheet'}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  const share = () => navigator.clipboard.writeText(`${location.origin}${location.pathname}#codes/sheet/${pack(sheet)}`)
    .then(() => say({ text: 'Link copied' }), error => say({ text: messageOf(error), bad: true }));

  return <>
    <Panel class="print:hidden">
      <div class="grid gap-2">
        <input aria-label="Title" placeholder="Title" value={sheet.title} onInput={event => change({ title: event.currentTarget.value })} />
        <textarea class="resize-y" aria-label="Note" placeholder="Note" rows={2} value={sheet.note} onInput={event => change({ note: event.currentTarget.value })} />
      </div>
      <Actions>
        <select aria-label="Size" value={sheet.small ? 'small' : 'large'} onChange={event => change({ small: event.currentTarget.value === 'small' })}>
          <option value="large">Large</option>
          <option value="small">Small</option>
        </select>
        <select aria-label="Codes" value={sheet.combine ? 'combined' : 'single'} onChange={event => change({ combine: event.currentTarget.value === 'combined' })}>
          <option value="single">One code per setting</option>
          <option value="combined">Combined (untested)</option>
        </select>
        {stored.length > 0 && <select aria-label="From profile" value="" onChange={event => {
          const profile = stored.find(one => one.key === event.currentTarget.value);
          event.currentTarget.value = '';
          if (profile) fromProfile(profile);
        }}>
          <option value="">From profile</option>
          {stored.map(one => <option key={one.key} value={one.key}>{one.name}</option>)}
        </select>}
        <Check checked={sheet.reset} onChange={reset => change({ reset })}>Factory defaults first</Check>
      </Actions>
      <Actions>
        <button class="main" disabled={!pages.length} onClick={() => print()}>Print</button>
        <button disabled={!sheet.items.length} onClick={store}>Save</button>
        <button disabled={!pages.length} onClick={() => void share()}>Copy link</button>
        <button disabled={!pages.length} onClick={download}>Export</button>
        <button onClick={() => picker.current?.click()}>Import</button>
        <button disabled={!sheet.items.length && !sheet.title && !sheet.note} onClick={() => replace(emptySheet())}>Clear</button>
        <input ref={picker} type="file" accept=".json,application/json" hidden onChange={event => {
          const file = event.currentTarget.files?.[0];
          if (file) void load(file);
          event.currentTarget.value = '';
        }} />
      </Actions>
      {message && <p role="status" class={message.bad ? 'text-warn' : undefined}>{message.text}</p>}
      {sheets.length > 0 && <ul class="grid gap-2">
        {sheets.map(one => <li key={one.title} class="flex gap-2">
          <button class="min-w-0 flex-1 justify-start wrap-anywhere" onClick={() => { replace(one); say(undefined); }}>{one.title}</button>
          <button class="w-touch p-0" aria-label={`Delete ${one.title}`} onClick={() => { if (confirm(`Delete "${one.title}"?`)) keepSaved(sheets.filter(other => other !== one)); }}><Glyph path={paths.bin} /></button>
        </li>)}
      </ul>}
    </Panel>
    {pages.length === 0
      ? <p class="print:hidden">Empty sheet. <a href="#codes">Add codes</a></p>
      : <div class={sheet.small ? 'paper small' : 'paper'}>
        {pages.map((cells, index) => <section key={index} class="leaf">
          {index === 0 && (sheet.title || sheet.note) && <header>
            {sheet.title && <h1>{sheet.title}</h1>}
            {sheet.note && <p>{sheet.note}</p>}
          </header>}
          <ul>{cells.map((cell, at) => <CodeCell key={`${at}-${cell.codes.join()}`} cell={cell} sheet={sheet} small={sheet.small} />)}</ul>
        </section>)}
      </div>}
  </>;
}
