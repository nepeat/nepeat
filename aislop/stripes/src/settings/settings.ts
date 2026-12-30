import { settingById, type Risk, type Setting } from '../data/catalogue.js';
import { Silent, type Attribute, type AttributeValue, type Scanner } from '../protocol/types.js';
import type { Profile } from './profiles.js';
import { fits, IDENTITY_IDS, same, settingFor } from './values.js';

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

/** The layout of W and D that a scanner has taken before. */
const layouts = new WeakMap<Scanner, boolean>();

async function read(scanner: Scanner, id: number): Promise<Attribute> {
  const attribute = (await scanner.getAttributes([id])).get(id);
  if (!attribute) throw new Error(`The scanner does not have attribute ${id}`);
  return attribute;
}

/** Writes and reads back, with the other layout of W and D once if the value did not arrive. */
async function write(scanner: Scanner, wanted: Attribute): Promise<{ after?: Attribute; refusal?: unknown }> {
  const first = layouts.get(scanner) ?? true;
  const wide = wanted.type === 'W' || wanted.type === 'D';
  let refusal: unknown;
  for (const plain of wide ? [first, !first] : [true]) {
    try {
      await scanner.setAttribute(wanted, true, plain);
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
  let closed = false;
  const stop = scanner.on('close', () => { closed = true; });
  let before: Attribute | undefined;
  try {
    before = await read(scanner, setting.id);
    if (!fits(before.type, value)) throw new Error(`${setting.name}: the value does not fit type ${before.type}`);
    const wanted = { ...before, value };
    if (same(before.value, value)) return { id: setting.id, before, after: before };
    try {
      const { after, refusal } = await write(scanner, wanted);
      if (after) return { id: setting.id, before, after };
      const restored = same((await read(scanner, setting.id)).value, before.value) || (await write(scanner, before)).after !== undefined;
      const why = refusal instanceof Error ? ` (${refusal.message})` : '';
      throw new Error(`${setting.name}: the value did not arrive${why}${restored ? '' : '; the old value could not be restored'}`);
    } catch (error) {
      if (endsConnection(setting.risk) && (closed || lost(error))) return { id: setting.id, before, after: wanted, disconnected: true };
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
}

export interface Result {
  id: number;
  status: 'written' | 'same' | 'disconnected' | 'skipped' | 'failed' | 'not run';
  message?: string;
  change?: Change;
}

const ORDER: Record<Risk, number> = { none: 0, lockout: 1, link: 2, host: 3 };

/** Writes what differs, the settings with a risk last. Goes on after a failure and stops when the scanner is gone. */
export async function applyProfile(scanner: Scanner, profile: Pick<Profile, 'values'>, choice: Choice = {}, progress?: (done: number, all: number) => void): Promise<Result[]> {
  const entries = Object.entries(profile.values)
    .map(([key, value]) => ({ setting: settingFor(Number(key)), value }))
    .filter(({ setting }) => !IDENTITY_IDS.has(setting.id) && (choice.ids?.has(setting.id) ?? true))
    .sort((a, b) => ORDER[a.setting.risk] - ORDER[b.setting.risk] || a.setting.id - b.setting.id);
  const results: Result[] = [];
  let gone = false;
  for (const { setting, value: { value } } of entries) {
    const { id } = setting;
    if (gone) {
      results.push({ id, status: 'not run' });
    } else if (!settingById(id) && !choice.unknown) {
      results.push({ id, status: 'skipped', message: 'Unknown attribute' });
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
