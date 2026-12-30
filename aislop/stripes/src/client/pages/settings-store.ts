import { useEffect, useState } from 'preact/hooks';
import { messageOf } from '@aislop/frontend/events';
import type { ComponentChildren } from 'preact';
import type { Setting } from '../../data/catalogue.js';
import type { Attribute, AttributeValue, Scanner } from '../../protocol/types.js';
import { loadProfiles, profileFrom, saveProfiles, type Profile } from '../../settings/profiles.js';
import { applyProfile, changeSetting, endsConnection, readAll, remaining, type Change, type Choice, type Result } from '../../settings/settings.js';
import { MODEL, SERIAL, settingFor } from '../../settings/values.js';
import { forgive, lab, remember } from '../lab.js';

export interface Question {
  title: string;
  body: ComponentChildren;
  ok: string;
  danger?: boolean;
  answer: (yes: boolean) => void;
}

export interface State {
  /** The scanner that `values` came from. */
  scanner?: Scanner;
  values?: ReadonlyMap<number, Attribute>;
  reading?: { done: number; all: number };
  writing: boolean;
  error?: string;
  /** The last change ended the connection. */
  left: boolean;
  /** What the last change wrote, for one scanner. */
  undo?: { owner: string; changes: Change[] };
  results?: Result[];
  /** What an interrupted run has still to write, for one scanner. */
  rest?: { owner: string; profile: Pick<Profile, 'values'>; choice: Choice };
  profiles: Profile[];
  question?: Question;
}

const stored = () => {
  try {
    return loadProfiles(localStorage);
  } catch {
    return [];
  }
};

let state: State = { writing: false, left: false, profiles: stored() };
const listeners = new Set<() => void>();
let reader: AbortController | undefined;
/** When a setting that can end the connection was last written. */
let risked = -Infinity;
/** Scanners that have their "Before changes" profile of this session. Outlives a reload, which could come in the middle of a change. */
const BACKED_UP = 'stripes.backed-up';
const backedUp = new Set((sessionStorage.getItem(BACKED_UP) ?? '').split('\n').filter(Boolean));

function update(change: Partial<State>): void {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}

export function useStore(): State {
  const [current, show] = useState(state);
  useEffect(() => {
    const changed = () => show(state);
    changed();
    listeners.add(changed);
    return () => void listeners.delete(changed);
  }, []);
  return current;
}

const owner = (scanner: Scanner) => String(state.values?.get(SERIAL)?.value ?? lab().attributes.get(SERIAL)?.value ?? scanner.name);

export const canUndo = () => state.undo !== undefined && state.scanner !== undefined && state.values !== undefined && state.undo.owner === owner(state.scanner);

export const canGoOn = () => state.rest !== undefined && state.scanner !== undefined && state.values !== undefined && state.rest.owner === owner(state.scanner);

export const dismiss = () => update({ error: undefined, results: undefined, rest: undefined, left: false });
export const report = (error: unknown) => update({ error: messageOf(error) });

export function ask(question: Omit<Question, 'answer'>): Promise<boolean> {
  state.question?.answer(false);
  return new Promise(resolve => update({ question: { ...question, answer: yes => { update({ question: undefined }); resolve(yes); } } }));
}

/** Follows the connection: forgets the values of another scanner and reads a new one. */
export function follow(scanner: Scanner | undefined): void {
  if (scanner === state.scanner) return;
  reader?.abort();
  const left = !scanner && (state.left || Date.now() - risked < 15_000);
  if (left) forgive();
  update({ scanner, values: undefined, reading: undefined, left, ...(scanner && { error: undefined, ...(!state.rest && { results: undefined }) }) });
  if (scanner?.can.manage) void readScanner();
}

export async function readScanner(): Promise<void> {
  const { scanner } = state;
  if (!scanner) return;
  reader?.abort();
  const own = reader = new AbortController();
  update({ reading: { done: 0, all: 0 }, error: undefined });
  try {
    const values = await readAll(scanner, (done, all) => {
      if ((done % 10 === 0 || done === all) && !own.signal.aborted) update({ reading: { done, all } });
    }, own.signal);
    if (own.signal.aborted) return;
    remember(values.values());
    update({ values, reading: undefined });
  } catch (error) {
    if (own.signal.aborted) return;
    update({ reading: undefined });
    report(error);
  }
}

export function keepProfiles(profiles: Profile[]): boolean {
  try {
    saveProfiles(localStorage, profiles);
  } catch {
    report('The browser did not store the profiles');
    return false;
  }
  update({ profiles });
  return true;
}

export const addProfile = (profile: Profile) => keepProfiles([profile, ...state.profiles]);

export function saveCurrent(options: { name: string; note: string; serial: boolean }): boolean {
  return state.values !== undefined && addProfile(profileFrom(state.values, lab().attributes, options));
}

/** Runs one change: makes the backup first, then keeps the new values and what can be undone. */
async function change(write: (scanner: Scanner) => Promise<Change[]>): Promise<void> {
  const { scanner, values } = state;
  if (!scanner || !values || state.writing || state.reading) return;
  const who = owner(scanner);
  if (!backedUp.has(who)) {
    const date = new Date();
    const name = `Before changes, ${date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`;
    if (!addProfile(profileFrom(values, lab().attributes, { name, date }))) return;
    backedUp.add(who);
    sessionStorage.setItem(BACKED_UP, [...backedUp].join('\n'));
  }
  update({ writing: true, error: undefined, results: undefined, left: false });
  try {
    const changes = await write(scanner);
    if (changes.length) update({ undo: { owner: who, changes } });
    if (changes.some(one => endsConnection(settingFor(one.id).risk))) risked = Date.now();
    const left = changes.some(one => one.disconnected);
    if (left) {
      update({ left });
      forgive();
    }
    if (state.scanner === scanner) {
      const next = new Map(state.values);
      for (const { after, disconnected } of changes) if (!disconnected) next.set(after.id, after);
      update({ values: next });
      remember(changes.filter(one => !one.disconnected).map(one => one.after));
    }
  } catch (error) {
    report(error);
  } finally {
    update({ writing: false });
  }
}

/** After a failed write the scanner may hold something else than what is shown. */
async function refresh(scanner: Scanner, ids: number[]): Promise<void> {
  const found = await scanner.getAttributes(ids).catch(() => undefined);
  if (!found || state.scanner !== scanner || !state.values) return;
  update({ values: new Map([...state.values, ...found]) });
}

export const set = (setting: Setting, value: AttributeValue) => change(async scanner => {
  try {
    const done = await changeSetting(scanner, setting, value);
    return done.before === done.after ? [] : [done];
  } catch (error) {
    await refresh(scanner, [setting.id]);
    throw error;
  }
});

export const apply = (profile: Pick<Profile, 'values'> & { model?: string }, choice: Choice) => change(async scanner => {
  const who = owner(scanner);
  const results = await applyProfile(scanner, profile, choice);
  const values = remaining(profile, results);
  update({ results, rest: Object.keys(values).length ? { owner: who, profile: { ...profile, values }, choice } : undefined });
  const failed = results.filter(one => one.status === 'failed').map(one => one.id);
  if (failed.length) await refresh(scanner, failed);
  return results.flatMap(one => one.change ?? []);
});

export const goOn = () => state.rest ? apply(state.rest.profile, state.rest.choice) : Promise.resolve();

export function undo(): Promise<void> {
  const changes = state.undo?.changes;
  if (!changes || !canUndo()) return Promise.resolve();
  const values = Object.fromEntries(changes.map(({ before }) => [before.id, before]));
  return apply({ values }, { unknown: true, own: true });
}

export const modelOf = (values: State['values']) => String(values?.get(MODEL)?.value ?? lab().attributes.get(MODEL)?.value ?? '');
