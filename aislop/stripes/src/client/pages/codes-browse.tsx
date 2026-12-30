import { useMemo, useState } from 'preact/hooks';
import { Actions, Dialog, panel } from '@aislop/frontend/parts';
import { Glyph, paths } from '@aislop/frontend/icons';
import { svg128, bars128 } from '../../barcode/svg.js';
import { COMMANDS, SETTINGS, defaultOf } from '../../data/catalogue.js';
import { Barcode } from '../barcode.js';
import { useLab } from '../lab.js';
import { filters } from '../parts.js';
import { fits, resolve, type Entry } from './codes-model.js';
import { add } from './codes-store.js';

const arrow = 'w-touch shrink-0 p-0';
const choice = 'min-w-touch max-w-full text-base wrap-anywhere';
const Risk = () => <span class="ml-1 text-warn" title="Risky">⚠</span>;

const MODELS = ['DS2278', 'DS2208'];

/** One thing to show: a value that the catalogue lists, or one that is typed. */
interface Item {
  id: string;
  entry: Exclude<Entry, null>;
  /** The value is typed here. */
  typed?: 'value' | 'digits';
  label: string;
  /** For its button, under the setting's name. */
  short?: string;
  usual?: boolean;
}

interface Row {
  id: string;
  name: string;
  group: string;
  words: string;
  risk: boolean;
  items: Item[];
}

const plain = (text: string) => text.toLowerCase().replace(/bar code/g, 'barcode').replace(/[^a-z0-9]+/g, '');

/** Option labels without what the setting's name says already, or unchanged where that would not be clear. */
export function shorten(name: string, labels: string[]): string[] {
  const state = (label: string) => /^Disable\b|^Do Not\b|[ (]Disable\)?$/i.test(label) ? 'Off' : 'On';
  const bare = (label: string) => plain(label.replace(/^(Enable|Disable|Do Not) |[ (](Enable|Disable)\)?$/gi, ''));
  const [first = '', second = ''] = labels;
  if (labels.length === 2 && bare(first) === bare(second) && state(first) !== state(second)) return labels.map(state);
  const one = (text: string) => plain(text).replace(/s$/, '');
  const own = one(name);
  const cut = labels.map(label => {
    const words = label.split(' ');
    for (let at = 1; at < words.length; at++) {
      if (one(words.slice(0, at).join(' ')) === own) return words.slice(at).join(' ').replace(/^Level (?=\d)/, '').replace(/^./, first => first.toUpperCase());
      if (one(words.slice(at).join(' ')) === own) return words.slice(0, at).join(' ');
    }
    return label;
  });
  return new Set(cut).size === cut.length ? cut : labels;
}

function rows(model: string): Row[] {
  const has = (models: string[]) => !model || models.includes(model);
  const settings = SETTINGS.filter(setting => has(setting.models)).flatMap((setting): Row[] => {
    const usual = defaultOf(setting, model);
    const options = setting.options ?? [];
    const short = shorten(setting.name, options.map(option => option.label));
    const items: Item[] = options.map((option, index) => ({ id: `${setting.id}=${option.value}`, entry: [setting.id, option.value], label: option.label, short: short[index], usual: option.value === usual }));
    const range = setting.range;
    if (range && (setting.entry ? setting.code : setting.type !== 'flag')) {
      const start = typeof usual === 'number' && fits(usual, setting) ? usual : range.min;
      if (resolve([setting.id, start])) items.push({ id: `${setting.id}=?`, entry: [setting.id, start], typed: 'value', label: 'Other value' });
    }
    if (!items.length) return [];
    return [{ id: String(setting.id), name: setting.name, group: setting.group, words: [setting.name, setting.family, setting.id, ...items.map(item => item.label)].join(' '), risk: setting.risk !== 'none', items }];
  });
  const commands = COMMANDS.filter(one => has(one.models)).map((one): Row => ({
    id: one.key, name: one.name, group: one.group, words: [one.name, one.family, one.code].join(' '), risk: one.risk !== 'none',
    items: [{ id: one.key, entry: [one.key], typed: one.digits ? 'digits' : undefined, label: one.name }],
  }));
  return [...settings, ...commands].sort((a, b) => a.group.localeCompare(b.group));
}

function save(name: string, blob: Blob): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function png(name: string, text: string): void {
  const module = 6;
  const { width, bars } = bars128(text, true);
  const canvas = Object.assign(document.createElement('canvas'), { width: width * module, height: 48 * module });
  const draw = canvas.getContext('2d')!;
  draw.fillStyle = '#fff';
  draw.fillRect(0, 0, canvas.width, canvas.height);
  draw.fillStyle = '#000';
  for (const [at, one] of bars) draw.fillRect(at * module, 4 * module, one * module, 40 * module);
  canvas.toBlob(blob => blob && save(name, blob));
}

function Viewer({ row, item, move, close }: { row: Row; item: Item; move: (by: number) => void; close: () => void }) {
  const fresh: { id: string; typed: string; step: number; done?: 'copied' | 'added' } = { id: item.id, typed: item.typed === 'value' ? String(item.entry[1]) : '', step: 0 };
  const [kept, keepState] = useState(fresh);
  const state = kept.id === item.id ? kept : fresh;
  const { typed, step, done } = state;
  const change = (part: Partial<typeof fresh>) => keepState({ ...state, ...part });

  const [key] = item.entry;
  const entry: Exclude<Entry, null> = item.typed === 'value' ? [key as number, typed === '' ? NaN : Number(typed)]
    : item.typed === 'digits' && typed ? [key as string, typed] : item.entry;
  const code = resolve(entry);
  const complete = code && (item.typed !== 'digits' || typed);
  const at = Math.min(step, (code?.codes.length ?? 1) - 1);
  const text = code?.codes[at];
  const file = `${item.id.replace('=?', `=${typed}`)}${code && code.codes.length > 1 ? `-${at + 1}` : ''}`;

  const go = (by: number) => {
    if (code && at + by >= 0 && at + by < code.codes.length) change({ step: at + by });
    else move(by);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement) return;
    const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    go(by);
  };

  return <Dialog label={row.name} width="w-[min(46rem,100vw-1rem)]" close={close} onKeyDown={onKeyDown}>
    <header class="flex items-start justify-between gap-3">
      <div class="min-w-0 wrap-anywhere">
        <h2>{row.name}</h2>
        {item.label !== row.name && <p>{item.typed === 'value' ? code?.value : item.label}{item.usual && <small> Default</small>}</p>}
      </div>
      <button class={arrow} aria-label="Close" onClick={close}><Glyph path={paths.close} /></button>
    </header>
    {item.typed && <label class="flex items-center gap-3">{item.typed === 'digits' ? 'Digits' : 'Value'}
      <input class="w-[8rem]" type="text" inputMode="numeric" value={typed} onInput={event => change({ typed: event.currentTarget.value.replace(/\D/g, ''), step: 0, done: undefined })} />
    </label>}
    {code?.why && <p class="text-warn">⚠ {code.why}</p>}
    <div class="grid min-h-[9rem] grid-cols-1 place-items-center rounded-sm bg-white">
      {text ? <Barcode class="w-full" text={text} setting label={`${row.name}: ${item.label}`} /> : <p class="text-[#b3261e]">Out of range</p>}
    </div>
    <div class="flex items-center justify-between gap-2">
      <button class={arrow} aria-label="Previous" onClick={() => go(-1)}><Glyph path="M15 5l-7 7 7 7" /></button>
      <code class="min-w-0 text-center wrap-anywhere">{text}{code && code.codes.length > 1 && <b> {at + 1}/{code.codes.length}</b>}</code>
      <button class={arrow} aria-label="Next" onClick={() => go(1)}><Glyph path={paths.chevron} /></button>
    </div>
    <Actions>
      <button disabled={!text} onClick={() => void navigator.clipboard.writeText(svg128(text!)).then(() => change({ done: 'copied' }))}>{done === 'copied' ? 'Copied' : 'Copy SVG'}</button>
      <button disabled={!text} onClick={() => save(`${file}.svg`, new Blob([svg128(text!)], { type: 'image/svg+xml' }))}>SVG</button>
      <button disabled={!text} onClick={() => png(`${file}.png`, text!)}>PNG</button>
      <button class="main" disabled={!complete} onClick={() => { add(entry); change({ done: 'added' }); }}>{done === 'added' ? 'Added' : 'Add to sheet'}</button>
    </Actions>
  </Dialog>;
}

export function Browse() {
  const model = String(useLab().attributes.get(533)?.value ?? '').slice(0, 6);
  const [chosen, choose] = useState<string>();
  const [search, type] = useState('');
  const [group, pick] = useState('');
  const [open, show] = useState<string>();
  const shownModel = chosen ?? (MODELS.includes(model) ? model : '');
  const all = useMemo(() => rows(shownModel), [shownModel]);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = all.filter(row => (!group || row.group === group) && words.every(word => row.words.toLowerCase().includes(word)));
  const items = found.flatMap(row => row.items.map(item => ({ row, item })));
  const current = items.findIndex(one => one.item.id === open);
  const groups = [...new Set(found.map(row => row.group))];

  return <>
    <div class={filters}>
      <input type="search" aria-label="Search" placeholder="Search" value={search} onInput={event => type(event.currentTarget.value)} />
      <select aria-label="Group" value={group} onChange={event => pick(event.currentTarget.value)}>
        <option value="">All groups</option>
        {[...new Set(all.map(row => row.group))].map(one => <option key={one}>{one}</option>)}
      </select>
      <select aria-label="Model" value={shownModel} onChange={event => choose(event.currentTarget.value)}>
        <option value="">All models</option>
        {MODELS.map(one => <option key={one}>{one}</option>)}
      </select>
    </div>
    {!found.length && <p>Nothing found</p>}
    {groups.map(name => <section key={name} class={panel}>
      <h3>{name}</h3>
      <ul class="divide-y divide-line">
        {found.filter(row => row.group === name).map(row => <li key={row.id} class="grid min-w-0 gap-2 py-3 first:pt-0 last:pb-0">
          {row.items[0]!.id === row.id
            ? <button class={`${choice} justify-self-start text-left`} onClick={() => show(row.id)}>{row.name}{row.risk && <Risk />}</button>
            : <>
              <span>{row.name}{row.risk && <Risk />}</span>
              <span class="flex flex-wrap gap-2">{row.items.map(item => <button key={item.id} class={`${choice} ${item.usual ? 'ring-2 ring-quiet ring-inset' : ''}`} title={item.usual ? 'Default' : undefined} aria-label={item.label} onClick={() => show(item.id)}>{item.short ?? item.label}</button>)}</span>
            </>}
        </li>)}
      </ul>
    </section>)}
    {current >= 0 && <Viewer row={items[current]!.row} item={items[current]!.item} close={() => show(undefined)}
      move={by => show(items[(current + by + items.length) % items.length]!.item.id)} />}
  </>;
}
