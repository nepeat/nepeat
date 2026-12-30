/** The checks that only read, and the pictures that come from trying. */
import { readBe16 } from '../protocol/bytes.js';
import { response, Command } from '../protocol/rsm.js';
import type { SnapiScanner } from '../protocol/snapi.js';
import type { Secrets, Trace } from '../protocol/trace.js';
import { Silent, type Attribute, type HidLink } from '../protocol/types.js';

export const FIRST_IDS = [533, 534, 535, 20004, 20013, 10061, 541, 542, 25000];
export const TOGETHER = [533, 534, 535, 20004];
export const NAMES: Record<number, string> = { 533: 'Model', 534: 'Serial number', 535: 'Made', 541: 'Bluetooth address', 20004: 'Firmware', 25000: 'In cradle' };

export type Mark = 'ok' | 'fail' | 'skip';
export interface Check {
  name: string;
  state: Mark;
  detail?: string;
  attribute?: Attribute;
}

export interface Reading {
  at: string;
  checks: Check[];
  ids?: number[];
  everything?: Attribute[];
}

export const message = (error: unknown) => error instanceof Error ? `${error.name}: ${error.message}` : String(error);

export async function inTime<T>(work: Promise<T>, what: string, patience = 3000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Silent(what)), patience); })]);
  } finally {
    clearTimeout(timer);
  }
}

export interface Context {
  scanner: SnapiScanner;
  link: HidLink;
  trace: Trace;
  secrets: Secrets;
  changed: () => void;
}

/** Fills the reading one check at a time. A check that fails does not stop the next. */
export async function read({ scanner, link, trace, secrets, changed }: Context, reading: Reading): Promise<void> {
  const check = async (name: string, run: () => Promise<Partial<Check>>) => {
    trace.note(name);
    let result: Check;
    try {
      result = { name, state: 'ok', ...await run() };
    } catch (error) {
      result = { name, state: 'fail', detail: message(error) };
    }
    reading.checks.push(result);
    changed();
  };

  const before = trace.messages().length;
  await check('Begin management', async () => {
    await scanner.begin();
    return {};
  });
  await check('Packet size', async () => {
    const answer = trace.messages().slice(before).map(one => response(one)).filter(one => one.command === Command.packetSize).at(-1);
    if (!answer || answer.payload.length < 2) throw new Error('No answer');
    return { detail: `${readBe16(answer.payload, 0)} bytes, status ${answer.status}` };
  });
  for (const id of [0x31, 0x32, 0x33, 0x34]) {
    await check(`Feature report 0x${id.toString(16)}`, async () => ({ detail: `${(await inTime(link.feature(id), 'feature report')).length} bytes` }));
  }
  await check('List attributes', async () => {
    reading.ids = await scanner.listAttributes();
    return { detail: `${reading.ids.length} attributes`, state: reading.ids.length ? 'ok' : 'fail' };
  });
  for (const id of FIRST_IDS) {
    await check(`Attribute ${id}${NAMES[id] ? ` ${NAMES[id]}` : ''}`, async () => {
      const attribute = (await scanner.getAttributes([id])).get(id);
      if (!attribute) return { state: 'skip', detail: 'Not there' };
      secrets.learn(attribute);
      return { attribute };
    });
  }
  await check('Several in one request', async () => {
    const entries = await scanner.getTogether(TOGETHER);
    for (const { size: _size, got: _got, ...attribute } of entries) secrets.learn(attribute);
    const got = entries.map(({ id }) => id).filter(id => TOGETHER.includes(id));
    return { detail: `${got.length} of ${TOGETHER.length}: ${got.join(', ')}`, state: got.length === TOGETHER.length ? 'ok' : 'fail' };
  });
}

export async function readEverything({ scanner, trace, secrets, changed }: Context, reading: Reading, progress: (done: number, all: number) => void): Promise<void> {
  const found: Attribute[] = [];
  reading.everything = found;
  const ids = reading.ids ?? [];
  let failed = 0;
  let silent = 0;
  let done = 0;
  trace.note('Read everything');
  for (const id of ids) {
    try {
      const attribute = (await scanner.getAttributes([id])).get(id);
      if (attribute) {
        secrets.learn(attribute);
        found.push(attribute);
      }
      silent = 0;
    } catch (error) {
      failed++;
      silent = error instanceof Silent ? silent + 1 : 0;
      trace.note(`Attribute ${id}: ${message(error)}`);
    }
    progress(++done, ids.length);
    if (silent >= 5) break;
  }
  const name = 'Read everything';
  reading.checks = [...reading.checks.filter(one => one.name !== name), {
    name, state: failed || done < ids.length ? 'fail' : 'ok',
    detail: `${found.length} of ${ids.length} read${failed ? `, ${failed} failed` : ''}${done < ids.length ? ', stopped: no answer' : ''}`,
  }];
  changed();
}

/** Bits of the first report byte, and values of the unexplained fourth byte of a message, that could name another device. */
const ELSEWHERE: { flags?: number; header?: number }[] = [...[1, 2, 3, 0x80].map(header => ({ header })), ...[1, 2, 4, 8, 0x10, 0x20].map(flags => ({ flags }))];

/** Asks for the model number in ways that might reach the scanner. A guess, and only reads. */
export async function lookBehind({ scanner, trace, changed }: Context, reading: Reading): Promise<void> {
  for (const way of ELSEWHERE) {
    const name = `Model by ${way.header ? `header ${way.header}` : `flag ${way.flags}`}`;
    trace.note(name);
    let check: Check;
    try {
      const model = await scanner.modelAt(way);
      check = { name, state: model && !model.startsWith('CR') ? 'ok' : 'skip', detail: model ?? 'Not there' };
    } catch (error) {
      check = { name, state: 'skip', detail: message(error) };
    }
    reading.checks = [...reading.checks.filter(one => one.name !== name), check];
    changed();
  }
}

/** Which of cradle and scanner the values speak of, by model numbers that start with CR or DS. */
export function devices(reading: Reading): { id: number; model: string; kind: 'Cradle' | 'Scanner' }[] {
  const all = [...reading.checks.flatMap(({ attribute }) => attribute ? [attribute] : []), ...reading.everything ?? []];
  const found = new Map<number, { id: number; model: string; kind: 'Cradle' | 'Scanner' }>();
  for (const { id, value } of all) {
    const model = typeof value === 'string' ? value.trim() : '';
    if (/^(CR|DS)\d{4}/.test(model)) found.set(id, { id, model, kind: model.startsWith('CR') ? 'Cradle' : 'Scanner' });
  }
  return [...found.values()];
}
