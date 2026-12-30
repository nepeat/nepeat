import { useState } from 'preact/hooks';
import { defaultOf, settingById, SETTINGS, type Setting } from '../../data/catalogue.js';
import { Actions, Badge, Check, Switch } from '@aislop/frontend/parts';
import type { Attribute, AttributeValue } from '../../protocol/types.js';
import { changed, fits, IDENTITY_IDS, label, matches, same, settingFor, ssiNumber } from '../../settings/values.js';
import { filters } from '../parts.js';
import { confirmRisk, grave } from './settings-dialogs.js';
import { ask, modelOf, set, type State } from './settings-store.js';

async function write(setting: Setting, attribute: Attribute, value: AttributeValue): Promise<void> {
  if (same(attribute.value, value)) return;
  if (grave(setting, value) && !await confirmRisk(setting, attribute.value)) return;
  await set(setting, value);
}

/** A list is typed as numbers with spaces between them. */
function parse(type: Attribute['type'], text: string): AttributeValue | undefined {
  const value = type === 'S' ? text
    : type === 'A' ? text.split(/\s+/).filter(Boolean).map(Number)
    : text.trim() ? Number(text) : undefined;
  return fits(type, value) ? value : undefined;
}

function Editor({ setting, attribute, locked }: { setting: Setting; attribute: Attribute; locked: boolean }) {
  const { type, value } = attribute;
  const shown = Array.isArray(value) ? value.join(' ') : String(value);
  const [draft, setDraft] = useState<string>();
  const text = draft ?? shown;
  const next = parse(type, text);
  const options = typeof value === 'number' ? setting.options ?? [] : [];
  const { range } = setting;
  const inRange = !range || typeof next !== 'number' || (next >= range.min && next <= range.max);
  return <form class="flex flex-wrap items-center gap-2 [&>:is(input,select)]:max-w-[24rem] [&>:is(input,select)]:flex-[1_1_10rem]" onSubmit={event => {
    event.preventDefault();
    if (next !== undefined && inRange) void write(setting, attribute, next).then(() => setDraft(undefined));
  }}>
    {options.length > 0
      ? <select aria-label={setting.name} disabled={locked} value={text} onChange={event => setDraft(event.currentTarget.value)}>
          {!options.some(one => one.value === value) && <option value={shown}>{shown}</option>}
          {options.map(one => <option key={one.value} value={String(one.value)}>{one.label}</option>)}
        </select>
      : <input aria-label={setting.name} disabled={locked} value={text} onInput={event => setDraft(event.currentTarget.value)}
          {...(type === 'S' || type === 'A' ? { type: 'text' } : { type: 'number', min: range?.min ?? 0, max: range?.max, step: range?.step ?? 1 })} />}
    {range && options.length === 0 && <small>{range.min}–{range.max} {range.unit}</small>}
    <button class="primary" disabled={locked || next === undefined || !inRange || same(value, next)}>Write</button>
  </form>;
}

function Row({ id, attribute, model, locked }: { id: number; attribute?: Attribute; model: string; locked: boolean }) {
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState(false);
  const setting = settingFor(id);
  const known = settingById(id) !== undefined;
  const usual = defaultOf(setting, model);
  const value = attribute ? attribute.value : usual;
  const differs = attribute !== undefined && changed(setting, attribute.value, model);
  const toggle = attribute?.type === 'F' && (attribute.value === 0 || attribute.value === 1);
  const unlock = async () => {
    if (await ask({ title: setting.name, body: <p class="font-semibold text-warn">Unknown attribute. A wrong value can stop the scanner from working.</p>, ok: 'Edit', danger: true })) setRaw(true);
  };
  return <li class="border-t border-line [contain-intrinsic-size:auto_4rem] [content-visibility:auto]" data-id={id}>
    <div class="flex items-center gap-3 py-2">
      <button class="grid min-w-0 flex-[1_1_55%] justify-start justify-items-start gap-0 rounded-sm bg-transparent p-0 text-left font-[inherit] text-base font-normal wrap-anywhere" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{setting.name}</span>
        <small>{id} · {setting.ssi ?? ssiNumber(id)}</small>
      </button>
      <span class="flex min-w-0 flex-[0_1_45%] flex-col items-end text-right wrap-anywhere">
        {value !== null && <span class={attribute ? '' : 'text-quiet'}>{label(setting, value, attribute?.type)}</span>}
        {differs && <Badge>Changed</Badge>}
        {attribute && usual !== null && !differs && <span class="text-xs whitespace-nowrap text-quiet">Default</span>}
      </span>
      {toggle && known && <Switch aria-label={setting.name} checked={attribute.value === 1} disabled={locked}
        onClick={event => { event.preventDefault(); void write(setting, attribute, attribute.value === 1 ? 0 : 1); }} />}
    </div>
    {open && <div class="grid gap-2 pt-1 pb-3 wrap-anywhere">
      {setting.help && <p>{setting.help}</p>}
      {usual !== null && <small>Default: {label(setting, usual, attribute?.type)}</small>}
      {setting.risk !== 'none' && setting.why && <small class="font-semibold text-warn">{setting.why}</small>}
      {attribute && !(toggle && known) && attribute.type !== 'X' && (known || raw
        ? <Editor setting={setting} attribute={attribute} locked={locked} />
        : <Actions><button disabled={locked} onClick={() => void unlock()}>Edit raw value</button></Actions>)}
      {!known && attribute && <small>Type {attribute.type}</small>}
    </div>}
  </li>;
}

export function List({ state }: { state: State }) {
  const [query, setQuery] = useState('');
  const [only, setOnly] = useState(false);
  const [open, setOpen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const { values } = state;
  const model = modelOf(values);
  const locked = !state.scanner || state.writing || state.reading !== undefined;
  const ids = values ? [...values.keys()].filter(id => !IDENTITY_IDS.has(id) && values.get(id)!.type !== 'X') : SETTINGS.map(one => one.id);
  const groups = new Map<string, { id: number; differs: boolean }[]>();
  let count = 0;
  let different = 0;
  for (const id of ids) {
    const setting = settingFor(id);
    const attribute = values?.get(id);
    const differs = attribute !== undefined && changed(setting, attribute.value, model);
    if (differs) different++;
    if ((only && !differs) || !matches(query, setting, attribute)) continue;
    count++;
    const group = groups.get(setting.group);
    if (group) group.push({ id, differs });
    else groups.set(setting.group, [{ id, differs }]);
  }
  /** A long group opens by family. */
  const families = (rows: { id: number; differs: boolean }[]) => {
    const found = new Map<string, typeof rows>();
    for (const row of rows) {
      const name = settingFor(row.id).family ?? 'Other';
      const family = found.get(name);
      if (family) family.push(row);
      else found.set(name, [row]);
    }
    return rows.length > 30 && found.size > 1 ? [...found] : undefined;
  };
  const sorted = [...groups].sort(([a], [b]) => Number(a === 'Unknown') - Number(b === 'Unknown'));
  const narrowed = query.trim() !== '' || only;
  const list = (rows: { id: number }[]) => <ul class="px-4 pb-2">{rows.map(({ id }) => <Row key={id} id={id} attribute={values?.get(id)} model={model} locked={locked} />)}</ul>;
  const part = (key: string, name: string, rows: { id: number; differs: boolean }[], nested = false) => {
    const shown = open.get(key) ?? (narrowed || ids.length <= 30);
    const marked = rows.filter(one => one.differs).length;
    const inner = !nested && shown ? families(rows) : undefined;
    const Heading = nested ? 'h4' : 'h3';
    return <>
      <button class={`w-full justify-start gap-3 bg-transparent py-3 pr-4 text-left ${nested ? 'pl-6' : 'pl-4'}`} aria-expanded={shown} onClick={() => setOpen(new Map(open).set(key, !shown))}>
        <Heading class={nested ? 'm-0 flex-1 text-base font-semibold' : 'flex-1'}>{name}</Heading>
        {marked > 0 && <Badge>{marked} changed</Badge>}
        <small>{rows.length}</small>
      </button>
      {shown && (inner
        ? inner.map(([family, members]) => <div key={family} class="border-t border-line">{part(`${key}/${family}`, family, members, true)}</div>)
        : list(rows))}
    </>;
  };
  return <>
    <div class={filters}>
      <input type="search" aria-label="Search" placeholder="Name, number or value" value={query} onInput={event => setQuery(event.currentTarget.value)} />
      <Check checked={only && !!values} disabled={!values} onChange={setOnly}>Changed{values ? ` (${different})` : ''}</Check>
    </div>
    {count === 0 && <p>Nothing found</p>}
    {sorted.map(([name, rows]) => <section key={name} class="min-w-0 rounded-md bg-surface">{part(name, name, rows)}</section>)}
  </>;
}
