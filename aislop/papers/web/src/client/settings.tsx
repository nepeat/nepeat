import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useMemo, useState } from 'preact/hooks';
import { api, Refused } from './api.js';
import { Dust, Redaction, Style } from './cover.js';
import { levels, looks, names, standard, type Appearance, type Look } from './looks.js';
import { compile, defaultAlone, examples, problem, type Rule } from './matches.js';
import { Dialog, ErrorMessage } from './ui.js';
import './settings.css';

type Entry = Rule & { enabled: boolean; label: string };
export type Settings = {
  profile: string; revision: number; rules: Entry[] | null; appearance?: Appearance | null; level?: number; gamification?: boolean;
};
const defaults: Entry[] = Object.entries(examples).map(([label, text]) => ({ label, text, kind: 'pattern', enabled: true }));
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

export function Personal({ profile, children, dashboard = false }: { profile: string; children: ComponentChildren; dashboard?: boolean }) {
  const key = `papers.redaction.${profile}`;
  const [active, setActive] = useState(() => stored(key) === 'on');
  const fetchSettings = !dashboard || active;
  const [settings, set] = useState<Settings>();
  const [open, show] = useState(false);
  const [busy, saving] = useState(false);
  const [error, fail] = useState('');
  const [attempt, retry] = useState(0);
  const [warning, warn] = useState(false);
  const [unlock, visit] = useState(() => Number(/^\/unlock\/(5|10|15|20|25)$/.exec(location.pathname)?.[1] ?? 0));
  const [before, previous] = useState<number>();
  const level = settings?.level ?? 0, games = settings?.gamification ?? true;
  const rules = settings?.rules ?? defaults;
  const match = useMemo(() => active && settings ? compile(rules.filter(r => r.enabled)) : undefined, [active, settings, rules]);
  function toggle(on: boolean) {
    try { localStorage.setItem(key, on ? 'on' : 'off'); }
    catch { warn(true); }
    setActive(on);
  }
  function receive(data: Settings) {
    checked(data, profile);
    set(prev => !prev || data.revision > prev.revision ||
      data.revision === prev.revision && (data.level ?? 0) > (prev.level ?? 0) ? data : prev);
    fail('');
  }
  useEffect(() => {
    if (!settings || api.leaving()) return;
    try { localStorage.setItem('papers.rules', JSON.stringify(settings)); }
    catch { warn(true); }
  }, [settings]);
  useEffect(() => {
    let mounted = true;
    async function load() {
      if (!fetchSettings) return;
      try {
        if (unlock && before === undefined) {
          const result = await api.unlock(unlock);
          if (mounted) previous(result.before);
          return;
        }
        const data = await api.redaction();
        if (mounted) receive(data);
      } catch (err) {
        if (!mounted) return;
        const copy = unlock || err instanceof Refused ? undefined : cached(profile);
        if (copy) receive(copy);
        fail(copy ? 'Using saved settings on this device.' : 'Could not load redaction settings.');
      }
    }
    function changed(event: StorageEvent) {
      if (event.key === key) setActive(stored(key) === 'on');
      if (event.key === 'papers.rules' && event.newValue) {
        const copy = cached(profile);
        if (copy) receive(copy);
      }
    }
    const refresh = () => void load();
    refresh();
    window.addEventListener('storage', changed);
    window.addEventListener('online', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      mounted = false;
      window.removeEventListener('storage', changed);
      window.removeEventListener('online', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [profile, attempt, unlock, before, fetchSettings]);
  const appearance = settings?.appearance ?? standard;
  async function save(next: Entry[], revision: number, options = appearance, gamification = games) {
    saving(true);
    try {
      receive(await api.saveRedaction({ profile, revision, rules: next, appearance: options, gamification }));
      return true;
    } catch (err) {
      fail(err instanceof Refused ? 'Could not save. Reload settings and try again.' : 'Could not save. Check your connection.');
      return false;
    } finally { saving(false); }
  }
  const again = () => { fail(''); retry(n => n + 1); };
  const status = error ? <ErrorMessage error={error} retry={again} /> : <p class="nothing" role="status">Loading settings…</p>;
  const master = <label class="switch"><input type="checkbox" checked={active}
    onChange={e => toggle(e.currentTarget.checked)} />Redaction</label>;
  if (unlock) {
    const leave = () => { history.replaceState(null, '', '/'); visit(0); };
    if (before === undefined || !settings || level < unlock) return <div class="gate">{status}</div>;
    const earned = names.filter(name => levels[name] <= unlock && levels[name] > before);
    const use = async (look: Look) => {
      if (await save(rules, settings.revision, { ...appearance, look, blur: looks[look] })) {
        toggle(true);
        leave();
      }
    };
    return <main class="unlock">
      <h1>{earned.length ? 'New redaction looks' : 'Already unlocked'}</h1>
      {error && <p role="alert">{error}</p>}
      {(earned.length ? earned : names.filter(name => levels[name] === unlock)).map(look =>
        <button class="appearance preference" disabled={busy} onClick={() => void use(look)}>
          Use {look}<Dust preview={{ ...appearance, look, blur: looks[look] }} />
        </button>)}
      <button disabled={busy} onClick={leave}>Back to papers</button>
    </main>;
  }
  if (active && !settings) return <div class="gate">{status}{error && master}</div>;
  const menu = <>{master}<button class="plain" onClick={() => show(true)}>Settings</button></>;
  return <Controls.Provider value={menu}><Redaction.Provider value={match}><Style.Provider value={appearance}>
    {children}
    {open && <Dialog title="Settings" look="settings" close={() => { if (!busy) show(false); }}>
      <div class="preferences">
        <div class="preference">{master}<small>On this device</small></div>
        {warning && <p role="alert">Device storage is unavailable. Changes here won’t survive a reload.</p>}
        {settings ? <>
          {error && <p role="alert">{error} <button onClick={again}>Reload</button></p>}
          <Rules rules={rules} revision={settings.revision} save={save} busy={busy} level={level} games={games} />
        </> : status}
      </div>
    </Dialog>}
  </Style.Provider></Redaction.Provider></Controls.Provider>;
}

const kinds = { name: 'Name', text: 'Text', pattern: 'Regular expression' };

function Rules({ rules, revision, save, busy, level, games }: {
  rules: Entry[]; revision: number; busy: boolean; level: number; games: boolean;
  save: (rules: Entry[], revision: number, appearance?: Appearance, games?: boolean) => Promise<boolean>;
}) {
  const appearance = useContext(Style);
  const [tuning, tune] = useState<number>();
  const [labels, reveal] = useState(false);
  const [draft, edit] = useState<{ index: number; rule: Entry; version: number }>();
  if (tuning !== undefined) return <Tune busy={busy} level={level} games={games} cancel={() => tune(undefined)}
    save={async (value, enabled) => { if (await save(rules, tuning, value, enabled)) tune(undefined); }} />;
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
    <button class="preference appearance" onClick={() => tune(revision)}>
      Appearance <Dust preview={appearance} /><span>{appearance.look}</span>
    </button>
    <div class="preference"><h3>My rules</h3>{!!rules.length &&
      <button class="plain" onClick={() => reveal(!labels)}>{labels ? 'Hide labels' : 'Show labels'}</button>}</div>
    {!!rules.length && <ul class="rows">{rules.map((rule, i) =>
      <li key={i} class="row">
        <label class="switch"><input type="checkbox" checked={rule.enabled} aria-label={`Use rule ${i + 1}`} disabled={busy}
          onChange={() => void save(rules.map((r, n) => i === n ? { ...r, enabled: !r.enabled } : r), revision)} /></label>
        <button class="plain" disabled={busy} onClick={() => edit({ index: i, rule, version: revision })}>
          <span>{labels ? rule.label || kinds[rule.kind] : `Rule ${i + 1}`}{problem(rule) && ' · Invalid'}</span> Edit
        </button>
      </li>)}</ul>}
    <button class="primary" disabled={busy || rules.length >= 32} onClick={() =>
      edit({ index: rules.length, version: revision, rule: { kind: 'name', label: '', enabled: true, text: '' } })}>Add rule</button>
    <small>Rules sync across your devices. Unreadable text in photos may still show.</small>
  </>;
}

function Tune({ busy, cancel, save, level, games }: {
  busy: boolean; cancel: () => void; save: (value: Appearance, enabled: boolean) => void; level: number; games: boolean;
}) {
  const [value, update] = useState(useContext(Style));
  const [enabled, enable] = useState(games);
  function range(key: 'amount' | 'speed' | 'blur', label: string, min: number, max: number) {
    return <label class="tune"><span>{label}</span>
      <input type="range" min={min} max={max} step={key === 'blur' ? 1 : 10} value={value[key]}
        onInput={e => update({ ...value, [key]: Number(e.currentTarget.value) })} />
      <output>{value[key]}{key === 'blur' ? ' px' : '%'}</output>
    </label>;
  }
  return <div class="tuning">
    <div class="preference"><h3>Appearance</h3><button class="plain" onClick={() => update(standard)}>Reset</button></div>
    <label class="switch"><input type="checkbox" checked={enabled} onChange={() => {
      if (!enabled && levels[value.look] > level) update({ ...value, look: 'Plain blur' });
      enable(!enabled);
    }} aria-label="Gamification" /><span>Gamification{enabled && <small>Levels come from binventory.</small>}</span></label>
    <ul class="rows">{names.map(look => {
      const selected = value.look === look;
      const locked = enabled && levels[look] > level;
      const options = selected ? value : { ...value, look, blur: looks[look] };
      return <li key={look}><button class="row" aria-pressed={selected} disabled={locked} onClick={() => update(options)}>
        <span>{look}</span>{locked && <small>Level {levels[look]}</small>}<Dust preview={options} still={!selected} />
      </button></li>;
    })}</ul>
    {value.look !== 'Plain blur' && range('amount', 'Amount', 20, 200)}
    {value.look !== 'Plain blur' && range('speed', 'Speed', 10, 250)}
    {range('blur', 'Blur', 3, 14)}
    <div class="preference"><span>Cover again</span>
      <div class="kinds">{[2, 4, 0].map(back => <button aria-pressed={back === value.back}
        onClick={() => update({ ...value, back })}>{back ? `${back} s` : 'Next tap'}</button>)}</div>
    </div>
    <div class="answers">
      <button disabled={busy} onClick={cancel}>Cancel</button>
      <button class="primary" disabled={busy} onClick={() => save(value, enabled)}>Save</button>
    </div>
  </div>;
}

function RuleEditor({ rule, update, submit, cancel, existing, busy }: {
  rule: Entry; update: (rule: Entry) => void; submit: (remove: boolean) => void; cancel: () => void; existing: boolean; busy: boolean;
}) {
  const [visible, show] = useState(false);
  const [sample, test] = useState('');
  const [remove, confirm] = useState(false);
  const error = problem(rule);
  const hits = useMemo(() => error || !sample ? [] : compile([rule])(sample), [rule, sample, error]);
  const all = hits.length && hits.reduce((count, hit) => count + hit.end - hit.start, 0) === sample.length;
  const input = { ...(visible ? { type: 'text' as const } : { type: 'password' as const }),
    autoComplete: 'one-time-code', spellcheck: false, autoCapitalize: 'off' } as const;
  return <>
    <div class="preference"><h3>{existing ? 'Edit rule' : 'New rule'}</h3>
      <button class="plain" onClick={() => show(!visible)}>{visible ? 'Hide fields' : 'Show fields'}</button></div>
    <div class="kinds">{(Object.keys(kinds) as Rule['kind'][]).map(kind =>
      <button aria-pressed={kind === rule.kind} onClick={() => update({ ...rule, kind })}>{kinds[kind]}</button>)}</div>
    <label>{kinds[rule.kind]}<input {...input} maxLength={256} value={rule.text}
      onInput={e => update({ ...rule, text: e.currentTarget.value })} /></label>
    {rule.kind === 'name' && <label class="switch"><input type="checkbox" checked={rule.alone ?? defaultAlone(rule.text)}
      onChange={e => update({ ...rule, alone: e.currentTarget.checked })} />Also hide the first name alone</label>}
    {rule.kind === 'pattern' && <small>RE2 · Ignores case, keeps accents. One field or page at a time, page lines joined with spaces.
      {rule.text === examples['Credit card'] && ' This pattern also checks the card’s last digit.'}</small>}
    {rule.text && error && <p role="alert">{error}</p>}
    <div class="optional">
      <label>Label (optional)<input {...input} maxLength={80} value={rule.label}
        onInput={e => update({ ...rule, label: e.currentTarget.value })} /></label>
      <label>Show instead (optional)<input {...input} maxLength={128} value={rule.replacement ?? ''}
        onInput={e => update({ ...rule, replacement: e.currentTarget.value })} /></label>
    </div>
    <label>Test line<input {...input} value={sample} maxLength={512} onInput={e => test(e.currentTarget.value)} /></label>
    {!error && sample && <div class="sample" role="status">
      {hits.length ? all ? 'Covers the whole line' : `${hits.length} ${hits.length === 1 ? 'match' : 'matches'}` : 'No matches'}
      <p>{Array.from(sample.matchAll(/./gu), ({ 0: char, index }) => {
        return hits.some(h => h.start <= index && index < h.end) ? <mark>•</mark> : visible ? char : '•';
      })}</p>
    </div>}
    <div class="answers">
      {existing && <button class="remove" disabled={busy} onClick={() => remove ? submit(true) : confirm(true)}>{remove ? 'Confirm delete' : 'Delete'}</button>}
      <button disabled={busy} onClick={cancel}>Cancel</button>
      <button class="primary" disabled={busy || !!error} onClick={() => submit(false)}>Save</button>
    </div>
  </>;
}
