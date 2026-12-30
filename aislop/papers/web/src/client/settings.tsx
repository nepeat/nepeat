import { queryOptions, useMutation, useQuery } from '@aislop/frontend/query';
import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useMemo, useState } from 'preact/hooks';
import { api, Refused } from './api.js';
import { Dust, Redaction, Style } from './cover.js';
import { Icon } from './icons.js';
import { looks, names, standard, type Appearance } from './looks.js';
import { compile, defaultAlone, examples, problem, type Rule } from './matches.js';
import { client } from './server.js';
import { Dialog, ErrorMessage, answers, blank } from './ui.js';

type Entry = Rule & { enabled: boolean; label: string };
export type Settings = {
  profile: string; revision: number; rules: Entry[] | null; appearance?: Appearance | null;
};
const defaults: Entry[] = Object.entries(examples).map(([label, text]) => ({ label, text, kind: 'pattern', enabled: true }));
const field = 'grid gap-1 text-sm font-semibold [&>input]:text-base [&>input]:font-normal [&_small]:font-normal [&_small]:text-quiet low:[&>input]:min-h-[2.65rem]';
const toggle = 'inline-flex min-h-(--control) cursor-pointer items-center gap-2 [&>input]:m-0 [&>input]:size-[1.15rem] [&>input]:min-h-0 [&>input]:flex-none [&>input]:p-0 [&>input]:accent-ink';
const line = 'preference flex items-center justify-between gap-3';
const buttons = `${answers} justify-end`;
const Controls = createContext<ComponentChildren>(null);
export const SettingsMenu = () => <>{useContext(Controls)}</>;

function checked(settings: Settings, profile: string) {
  if (settings.profile !== profile || !Number.isInteger(settings.revision) ||
    !(settings.revision === 0 && settings.rules === null || Array.isArray(settings.rules) &&
      settings.rules.every(rule => typeof rule.enabled === 'boolean' && typeof rule.text === 'string'))) throw new Error('Settings unavailable');
  return settings;
}

function stored(key: string) {
  try { return localStorage.getItem(key); }
  catch { return null; }
}

function cached(profile: string) {
  try { return checked(JSON.parse(stored('papers.rules') ?? ''), profile); }
  catch { return; }
}

const settingsOf = (profile: string, enabled: boolean) => {
  const queryKey = ['settings', profile];
  return queryOptions<Settings>({
    queryKey, enabled, gcTime: 1000,
    async queryFn() {
      try {
        return checked(await api.redaction(), profile);
      } catch (err) {
        const copy = err instanceof Refused ? undefined : cached(profile);
        // It is not there any more when somebody else has signed in meanwhile.
        if (copy && client.getQueryState(queryKey)) client.setQueryData(queryKey, copy);
        throw err;
      }
    },
    // They also come from another tab and from saving, so an older answer can arrive last.
    structuralSharing: (before, next) => {
      const [now, data] = [before as Settings | undefined, next as Settings];
      return now && now.revision >= data.revision ? now : data;
    },
  });
};

export function Personal({ profile, children, dashboard = false }: { profile: string; children: ComponentChildren; dashboard?: boolean }) {
  const key = `papers.redaction.${profile}`;
  const [active, setActive] = useState(() => stored(key) === 'on');
  const query = settingsOf(profile, !dashboard || active);
  const { data: settings, error: failed, dataUpdatedAt, refetch } = useQuery(query, client);
  const [unsaved, setUnsaved] = useState<{ error: Error; loadedAt?: number }>();
  const saving = useMutation({
    mutationFn: async (next: Omit<Settings, 'profile'>) => checked(await api.saveRedaction({ profile, ...next }), profile),
    onMutate: () => setUnsaved(undefined),
    // Until the settings are loaded after that.
    onError: error => setUnsaved({ error, loadedAt: client.getQueryState(query.queryKey)?.dataUpdatedAt }),
    onSuccess: saved => { if (client.getQueryState(query.queryKey)) client.setQueryData(query.queryKey, saved); },
  }, client);
  const busy = saving.isPending;
  const [open, show] = useState(false);
  const [warning, warn] = useState(false);
  const rules = settings?.rules ?? defaults;
  const match = useMemo(() => active && settings ? compile(rules.filter(r => r.enabled)) : undefined, [active, settings, rules]);
  function turn(on: boolean) {
    try { localStorage.setItem(key, on ? 'on' : 'off'); }
    catch { warn(true); }
    setActive(on);
  }
  useEffect(() => {
    if (!settings || api.leaving()) return;
    try { localStorage.setItem('papers.rules', JSON.stringify(settings)); }
    catch { warn(true); }
  }, [settings]);
  useEffect(() => {
    function changed(event: StorageEvent) {
      if (event.key === key) setActive(stored(key) === 'on');
      if (event.key === 'papers.rules' && event.newValue) {
        const copy = cached(profile);
        if (copy) client.setQueryData(query.queryKey, copy);
      }
    }
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [profile]);
  const appearance = settings?.appearance ?? standard;
  function save(next: Entry[], revision: number, options = appearance) {
    return saving.mutateAsync({ revision, rules: next, appearance: options }).then(() => true, () => false);
  }
  const error = unsaved?.loadedAt === dataUpdatedAt && unsaved ? unsaved.error instanceof Refused ? 'Could not save. Reload settings and try again.' : 'Could not save. Check your connection.' :
    failed && (settings && !(failed instanceof Refused) ? 'Using saved settings on this device.' : 'Could not load redaction settings.');
  const again = () => { setUnsaved(undefined); void refetch(); };
  const status = error ? <ErrorMessage error={error} retry={again} /> : <p class={`py-12 ${blank}`} role="status">Loading settings…</p>;
  const master = <label class={`${toggle} font-condensed text-xl font-bold`}><input type="checkbox" checked={active}
    onChange={e => turn(e.currentTarget.checked)} />Redaction</label>;
  if (active && !settings) return <div class="grid justify-items-center">{status}{error && master}</div>;
  const menu = <button class="plain" onClick={() => show(true)}><Icon name="settings" />Settings</button>;
  return <Controls.Provider value={menu}><Redaction.Provider value={match}><Style.Provider value={appearance}>
    {children}
    {open && <Dialog title="Settings" look="settings [&>.dialog-head]:mb-2 low:has-[.editing]:[&>.dialog-head]:hidden" close={() => { if (!busy) show(false); }}>
      <div class="preferences grid grid-cols-1 gap-3 low:gap-2 [&_[role=alert]]:text-bad">
        <div class={`${line} items-baseline! border-b border-line pb-3 in-[.preferences:has(.editing)]:hidden`}>{master}<small>On this device</small></div>
        {warning && <p role="alert">Device storage is unavailable. Changes here won’t survive a reload.</p>}
        {settings ? <>
          {error && <p role="alert">{error} <button onClick={again}>Reload</button></p>}
          <Rules rules={rules} revision={settings.revision} save={save} busy={busy} />
        </> : status}
      </div>
    </Dialog>}
  </Style.Provider></Redaction.Provider></Controls.Provider>;
}

const kinds = { name: 'Name', text: 'Text', pattern: 'Regular expression' };

function Rules({ rules, revision, save, busy }: {
  rules: Entry[]; revision: number; busy: boolean;
  save: (rules: Entry[], revision: number, appearance?: Appearance) => Promise<boolean>;
}) {
  const appearance = useContext(Style);
  const [tuning, tune] = useState<number>();
  const [draft, edit] = useState<{ index: number; rule: Entry; version: number }>();
  if (tuning !== undefined) return <Tune busy={busy} cancel={() => tune(undefined)}
    save={async value => { if (await save(rules, tuning, value)) tune(undefined); }} />;
  if (draft) {
    const { index, rule, version } = draft;
    const next = rules.slice();
    next[index] = rule;
    return <RuleEditor rule={rule} update={rule => edit({ index, rule, version })} cancel={() => edit(undefined)}
      existing={index < rules.length} busy={busy} submit={async remove => {
        if (remove) next.splice(index, 1);
        if (await save(next, version)) edit(undefined);
      }} />;
  }
  return <>
    <button class={`${line} appearance bg-surface px-4 py-3`} onClick={() => tune(revision)}>
      Appearance <Dust preview={appearance} /><span>{appearance.look}</span>
    </button>
    <h3>My rules</h3>
    {!!rules.length && <ul class="rows">{rules.map((rule, i) =>
      <li key={i} class="row py-1">
        <label class={toggle}><input type="checkbox" checked={rule.enabled} aria-label={`Use rule ${i + 1}`} disabled={busy}
          onChange={() => void save(rules.map((r, n) => i === n ? { ...r, enabled: !r.enabled } : r), revision)} /></label>
        <button class="plain min-w-0 flex-1 justify-between gap-3 text-quiet" disabled={busy} onClick={() => edit({ index: i, rule, version: revision })}>
          <span class="line-clamp-2 flex-1 text-left wrap-anywhere text-ink">{rule.label.trim() || (rule.kind === 'pattern' && rule.text.trim() || kinds[rule.kind])}</span>
          {problem(rule) && <small class="text-bad">Invalid</small>} Edit
        </button>
      </li>)}</ul>}
    <button class="primary" disabled={busy || rules.length >= 32} onClick={() =>
      edit({ index: rules.length, version: revision, rule: { kind: 'name', label: '', enabled: true, text: '' } })}>Add rule</button>
    <small>Unreadable text in photos may still show.</small>
  </>;
}

function Tune({ busy, cancel, save }: {
  busy: boolean; cancel: () => void; save: (value: Appearance) => void;
}) {
  const [value, update] = useState(useContext(Style));
  function range(key: 'amount' | 'speed' | 'blur', label: string, min: number, max: number) {
    return <label class="tune grid grid-cols-[4rem_1fr_3rem] items-center gap-1 text-sm font-semibold"><span>{label}</span>
      <input class="min-h-8 p-0 accent-ink low:min-h-6" type="range" min={min} max={max} step={key === 'blur' ? 1 : 10} value={value[key]}
        onInput={e => update({ ...value, [key]: Number(e.currentTarget.value) })} />
      <output class="text-right tabular-nums">{value[key]}{key === 'blur' ? ' px' : '%'}</output>
    </label>;
  }
  return <div class="tuning editing grid gap-3 low:gap-1">
    <div class={line}><h3>Appearance</h3><button class="plain" onClick={() => update(standard)}>Reset</button></div>
    <ul class="rows">{names.map(look => {
      const selected = value.look === look;
      const options = selected ? value : { ...value, look, blur: looks[look] };
      return <li key={look}><button class="row min-h-[2.9rem] justify-between font-condensed text-lg font-semibold aria-pressed:bg-fill aria-pressed:text-ink aria-pressed:shadow-[inset_0.3rem_0_var(--label)] low:min-h-[2.6rem] low:py-1" aria-pressed={selected} onClick={() => update(options)}>
        <span>{look}</span><Dust preview={options} still={!selected} />
      </button></li>;
    })}</ul>
    {value.look !== 'Plain blur' && range('amount', 'Amount', 20, 200)}
    {value.look !== 'Plain blur' && range('speed', 'Speed', 10, 250)}
    {range('blur', 'Blur', 3, 14)}
    <div class={line}><span>Cover again</span>
      <div class="flex rounded-md bg-fill *:flex-auto *:px-2 *:text-base">{[2, 4, 0].map(back => <button aria-pressed={back === value.back}
        onClick={() => update({ ...value, back })}>{back ? `${back} s` : 'Next tap'}</button>)}</div>
    </div>
    <div class={buttons}>
      <button disabled={busy} onClick={cancel}>Cancel</button>
      <button class="primary" disabled={busy} onClick={() => save(value)}>Save</button>
    </div>
  </div>;
}

function RuleEditor({ rule, update, submit, cancel, existing, busy }: {
  rule: Entry; update: (rule: Entry) => void; submit: (remove: boolean) => void; cancel: () => void; existing: boolean; busy: boolean;
}) {
  const [sample, test] = useState('');
  const [remove, confirm] = useState(false);
  const error = problem(rule);
  const hits = useMemo(() => error || !sample ? [] : compile([rule])(sample), [rule, sample, error]);
  const all = hits.length && hits.reduce((count, hit) => count + hit.end - hit.start, 0) === sample.length;
  const input = { type: 'text', autoComplete: 'off', autoCorrect: 'off', autoCapitalize: 'off', spellcheck: false } as const;
  return <>
    <h3>{existing ? 'Edit rule' : 'New rule'}</h3>
    <div class="flex rounded-md bg-fill *:flex-auto *:px-2 *:text-base">{(Object.keys(kinds) as Rule['kind'][]).map(kind =>
      <button aria-pressed={kind === rule.kind} onClick={() => update({ ...rule, kind })}>{kinds[kind]}</button>)}</div>
    <label class={field}><span>{kinds[rule.kind]}{rule.kind === 'pattern' && <small> RE2</small>}</span><input {...input} maxLength={256} value={rule.text}
      onInput={e => update({ ...rule, text: e.currentTarget.value })} /></label>
    {rule.kind === 'name' && <label class={toggle}><input type="checkbox" checked={rule.alone ?? defaultAlone(rule.text)}
      onChange={e => update({ ...rule, alone: e.currentTarget.checked })} />First name too</label>}
    {rule.text && error && <p role="alert">{error}</p>}
    <div class="editing grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3">
      <label class={`${field} content-end`}>Label<input {...input} maxLength={80} value={rule.label}
        onInput={e => update({ ...rule, label: e.currentTarget.value })} /></label>
      <label class={`${field} content-end`}>Show instead<input {...input} maxLength={128} value={rule.replacement ?? ''}
        onInput={e => update({ ...rule, replacement: e.currentTarget.value })} /></label>
    </div>
    <label class={field}>Test line<input {...input} value={sample} maxLength={512} onInput={e => test(e.currentTarget.value)} /></label>
    {!error && sample && <div class="sample rounded-md bg-surface p-3 wrap-anywhere low:flex low:items-center low:gap-3 low:py-1" role="status">
      {hits.length ? all ? 'Covers the whole line' : `${hits.length} ${hits.length === 1 ? 'match' : 'matches'}` : 'No matches'}
      <p class="mt-1 whitespace-pre-wrap low:m-0">{Array.from(sample.matchAll(/./gu), ({ 0: char, index }) => {
        return hits.some(h => h.start <= index && index < h.end) ? <mark class="rounded-none p-0">{char}</mark> : char;
      })}</p>
    </div>}
    <div class={buttons}>
      {existing && <button class="mr-auto text-bad" disabled={busy} onClick={() => remove ? submit(true) : confirm(true)}>{remove ? 'Confirm delete' : 'Delete'}</button>}
      <button disabled={busy} onClick={cancel}>Cancel</button>
      <button class="primary" disabled={busy || !!error} onClick={() => submit(false)}>Save</button>
    </div>
  </>;
}
