import { allowed, defaultOf, riskOf, settingById, type Risk, type Setting } from '../data/catalogue.js';
import { Silent, type Attribute, type AttributeValue, type Scanner } from '../protocol/types.js';
import type { Profile } from './profiles.js';
import { fits, MODEL, same, settingFor, writable } from './values.js';

/** The listed attributes that are in the catalogue, and the unknown ones below 10000. */
export async function readAll(scanner: Scanner, progress?: (done: number, all: number) => void, signal?: AbortSignal): Promise<Map<number, Attribute>> {
  signal?.throwIfAborted();
  const ids = (await scanner.listAttributes()).filter(id => id < 10000 || settingById(id));
  const found = new Map<number, Attribute>();
  for (const [index, id] of ids.entries()) {
    signal?.throwIfAborted();
    for (const [key, attribute] of await scanner.getAttributes([id])) found.set(key, attribute);
    progress?.(index + 1, ids.length);
  }
  signal?.throwIfAborted();
  return found;
}

/** The scanner is out of reach or the connection has ended. */
export class Gone extends Error {
  constructor(cause?: unknown) {
    super('The scanner is gone', { cause });
    this.name = 'Gone';
  }
}

const lost = (error: unknown) => error instanceof Silent || error instanceof DOMException
  || (error instanceof Error && error.message === 'The connection is closed');

/** These can take the USB connection with them. */
export const endsConnection = (risk: Risk) => risk === 'host' || risk === 'link';

export interface Change {
  id: number;
  before: Attribute;
  after: Attribute;
  /** The connection ended after the write, as such a change may. The value could not be read back. */
  disconnected?: boolean;
}

/** Writing these can cut the link or restart the scanner. They go last, the radio at the very end. */
const CUTS = [670, 1281, 1713, 1725, 1727, 1773, 383, 544, 1354];

/** Pairs that must not both be on: Code 39 Full ASCII and Trioptic; reconnect on data and out-of-range batch. */
const NEVER = [[17, 1, 13, 1], [604, 1, 544, 1]] as const;

async function exclude(scanner: Scanner, id: number, value: AttributeValue): Promise<void> {
  for (const [a, x, b, y] of NEVER) {
    const [other, on] = id === a && value === x ? [b, y] : id === b && value === y ? [a, x] : [];
    if (other === undefined) continue;
    if ((await scanner.getAttributes([other])).get(other)?.value === on) {
      throw new Error(`${settingFor(id).name}: not together with ${settingFor(other).name}`);
    }
  }
}

/** The layout of W, D, I and L that a scanner has taken before. */
const layouts = new WeakMap<Scanner, boolean>();

async function read(scanner: Scanner, id: number): Promise<Attribute> {
  const attribute = (await scanner.getAttributes([id])).get(id);
  if (!attribute) throw new Error(`The scanner does not have attribute ${id}`);
  return attribute;
}

/** Writes and reads back, with the other layout of the wide types once if the value did not arrive. */
export async function write(scanner: Scanner, wanted: Attribute, store = true): Promise<{ after?: Attribute; refusal?: unknown }> {
  const first = layouts.get(scanner) ?? true;
  const wide = 'WDIL'.includes(wanted.type);
  let refusal: unknown;
  for (const plain of wide ? [first, !first] : [true]) {
    try {
      await scanner.setAttribute(wanted, store, plain);
    } catch (error) {
      if (lost(error)) throw error;
      refusal = error;
    }
    const after = await read(scanner, wanted.id);
    if (same(after.value, wanted.value)) {
      if (wide) layouts.set(scanner, plain);
      return { after };
    }
  }
  return { refusal };
}

export async function changeSetting(scanner: Scanner, setting: Pick<Setting, 'id' | 'name' | 'risk'>, value: AttributeValue): Promise<Change> {
  if (!writable(setting.id)) throw new Error(`${setting.name}: not a setting`);
  let closed = false;
  const stop = scanner.on('close', () => { closed = true; });
  let before: Attribute | undefined;
  try {
    before = await read(scanner, setting.id);
    if (!fits(before.type, value)) throw new Error(`${setting.name}: the value does not fit type ${before.type}`);
    const wanted = { ...before, value };
    if (same(before.value, value)) return { id: setting.id, before, after: before };
    await exclude(scanner, setting.id, value);
    try {
      const { after, refusal } = await write(scanner, wanted);
      if (after) return { id: setting.id, before, after };
      const restored = same((await read(scanner, setting.id)).value, before.value) || (await write(scanner, before)).after !== undefined;
      const why = refusal instanceof Error ? ` (${refusal.message})` : '';
      throw new Error(`${setting.name}: the value did not arrive${why}${restored ? '' : '; the old value could not be restored'}`);
    } catch (error) {
      if ((endsConnection(setting.risk) || CUTS.includes(setting.id)) && (closed || lost(error))) return { id: setting.id, before, after: wanted, disconnected: true };
      throw error;
    }
  } catch (error) {
    if (closed || lost(error)) throw new Gone(error);
    throw error;
  } finally {
    stop();
  }
}

export interface Choice {
  /** Only these attributes. All of the profile without it. */
  ids?: ReadonlySet<number>;
  /** Also attributes that the catalogue does not know. */
  unknown?: boolean;
  /** The values are the scanner's own from before, listed or not. */
  own?: boolean;
}

export interface Result {
  id: number;
  status: 'written' | 'same' | 'disconnected' | 'skipped' | 'failed' | 'not run';
  message?: string;
  change?: Change;
}

const ORDER: Record<Risk, number> = { none: 0, lockout: 1, host: 2, link: 3 };

const rank = (setting: Setting, value: AttributeValue) => CUTS.includes(setting.id) && riskOf(setting, value) !== 'none'
  ? ORDER.link + 1 + CUTS.indexOf(setting.id) : ORDER[riskOf(setting, value)];

/**
 * Writes what differs, the settings with a risk last, switching off before switching on.
 * Goes on after a failure and stops when the scanner is gone.
 */
export async function applyProfile(scanner: Scanner, profile: Pick<Profile, 'values'> & { model?: string }, choice: Choice = {}, progress?: (done: number, all: number) => void): Promise<Result[]> {
  const entries = Object.entries(profile.values)
    .map(([key, value]) => ({ setting: settingFor(Number(key)), value }))
    .filter(({ setting }) => writable(setting.id) && (choice.ids?.has(setting.id) ?? true))
    .sort((a, b) => rank(a.setting, a.value.value) - rank(b.setting, b.value.value)
      || Number(a.value.value !== 0) - Number(b.value.value !== 0) || a.setting.id - b.setting.id);
  const model = String((await scanner.getAttributes([MODEL]).catch(() => undefined))?.get(MODEL)?.value ?? '').slice(0, 6);
  const from = profile.model?.slice(0, 6) ?? '';
  /** Left at the default of the other model, where this one starts differently. */
  const foreign = (setting: Setting, value: AttributeValue) => from !== '' && model !== '' && from !== model
    && value === defaultOf(setting, from) && value !== defaultOf(setting, model);
  const results: Result[] = [];
  let gone = false;
  for (const { setting, value: { value } } of entries) {
    const { id } = setting;
    const known = settingById(id) !== undefined;
    const skip = !known && !choice.unknown ? 'Unknown attribute'
      : known && !choice.own && typeof value === 'number' && !allowed(value, setting) ? 'Not a listed value'
      : known && !choice.own && foreign(setting, value) ? `Default of the ${from}`
      : undefined;
    if (gone) {
      results.push({ id, status: 'not run' });
    } else if (skip) {
      results.push({ id, status: 'skipped', message: skip });
    } else {
      try {
        const change = await changeSetting(scanner, setting, value);
        gone = change.disconnected === true;
        const status = gone ? 'disconnected' : change.before === change.after ? 'same' : 'written';
        results.push({ id, status, ...(status !== 'same' && { change }) });
      } catch (error) {
        gone = error instanceof Gone;
        results.push({ id, status: 'failed', message: (error as Error).message });
      }
    }
    progress?.(results.length, entries.length);
  }
  return results;
}

/** What a run has still to write after a lost link, a power cut or a refusal. */
export const remaining = (profile: Pick<Profile, 'values'>, results: readonly Result[]): Profile['values'] => Object.fromEntries(results
  .filter(one => one.status === 'failed' || one.status === 'not run')
  .map(one => [one.id, profile.values[one.id]!]));
