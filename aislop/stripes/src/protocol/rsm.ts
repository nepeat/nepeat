/**
 * Remote management messages. SNAPI carries them in report 0x0d and 0x27, SSI in opcode 0x80.
 *
 * Request:  length (2, whole message), command, 0, payload
 * Response: length (2), command, status, payload
 * Numbers are big-endian.
 */
import { be16, join, readBe16 } from './bytes.js';
import type { Attribute, AttributeType, AttributeValue } from './types.js';

export const Command = { list: 0x01, get: 0x02, getOffset: 0x04, set: 0x05, store: 0x06, packetSize: 0x20 } as const;

export const END = 0xffff;

export function request(command: number, payload: ArrayLike<number>): Uint8Array {
  return Uint8Array.from([...be16(payload.length + 4), command, 0, ...Array.from(payload)]);
}

export interface Response {
  command: number;
  status: number;
  payload: Uint8Array;
}

export function response(message: Uint8Array): Response {
  if (message.length < 4) throw new Error('Management response is too short');
  const length = readBe16(message, 0);
  if (length < 4 || length > message.length) throw new Error(`Management response says ${length} bytes, got ${message.length}`);
  return { command: message[2]!, status: message[3]!, payload: message.slice(4, length) };
}

export const packetSizeRequest = (host = 1200) => request(Command.packetSize, be16(host));
export const listRequest = (from: number) => request(Command.list, be16(from));
export const getRequest = (ids: number[]) => request(Command.get, ids.flatMap(be16));
export const getOffsetRequest = (id: number, offset: number) => request(Command.getOffset, [...be16(id), ...be16(offset)]);

/** The IDs in a list response, and where the next request starts, or undefined at the end. */
export function readList(payload: Uint8Array): { ids: number[]; next?: number } {
  const ids: number[] = [];
  for (let at = 0; at + 1 < payload.length; at += 2) {
    const id = readBe16(payload, at);
    if (id === END) return { ids };
    ids.push(id);
  }
  const last = ids.at(-1);
  return last === undefined || last === END - 1 ? { ids } : { ids, next: last + 1 };
}

const SIZES: Record<string, number> = { F: 1, B: 1, X: 1, W: 2, D: 4 };

export interface Entry extends Attribute {
  /** Bytes of the whole value. More than `got` means the rest has to be asked for with getOffset. */
  size: number;
  got: number;
}

const bytesValue = (bytes: Uint8Array) => {
  const end = bytes.indexOf(0);
  return new TextDecoder('latin1').decode(end < 0 ? bytes : bytes.subarray(0, end));
};

/** The entries of a get response: ID, type, property byte, value; closed by 0xffff. Unknown attributes come without a type. */
export function readEntries(payload: Uint8Array): Entry[] {
  const entries: Entry[] = [];
  let at = 0;
  while (at + 2 < payload.length) {
    const id = readBe16(payload, at);
    if (id === END) break;
    const type = String.fromCharCode(payload[at + 2]!);
    at += 4;
    const size = SIZES[type];
    if (size !== undefined) {
      if (at + size > payload.length) throw new Error(`Attribute ${id} is cut off`);
      let value = 0;
      for (let i = 0; i < size; i++) value = value * 256 + payload[at + i]!;
      entries.push({ id, type: type as AttributeType, value, size, got: size });
      at += size;
    } else if (type === 'S' || type === 'A') {
      const element = type === 'A' ? String.fromCharCode(payload[at++]!) : undefined;
      if (at + 4 > payload.length) throw new Error(`Attribute ${id} is cut off`);
      const whole = readBe16(payload, at);
      const offset = readBe16(payload, at + 2);
      at += 4;
      const bytes = payload.slice(at, Math.min(payload.length, at + whole - offset));
      at += bytes.length;
      entries.push({ id, type, value: type === 'S' ? bytesValue(bytes) : [...bytes], size: whole, got: offset + bytes.length, ...(element && { element }) });
    } else {
      break;
    }
  }
  return entries;
}

/**
 * One attribute for a set request.
 * F and B have a zero byte ahead of the value, X has none (both seen on real scanners by open source projects).
 * For W and D no source is certain: `plain` leaves the zero byte out, which is what scanners-and-such does.
 */
export function writeAttribute({ id, type, value, element }: Attribute, plain = true): Uint8Array {
  const head = [...be16(id), type.charCodeAt(0)];
  const number = () => {
    if (typeof value !== 'number') throw new Error(`Attribute ${id} needs a number`);
    return value;
  };
  switch (type) {
    case 'F':
    case 'B': return Uint8Array.from([...head, 0, number() & 0xff]);
    case 'X': return Uint8Array.from([...head, number() & 0xff, number() >> 8 & 0xff]);
    case 'W': return Uint8Array.from([...head, ...(plain ? [] : [0]), ...be16(number())]);
    case 'D': return Uint8Array.from([...head, ...(plain ? [] : [0]), ...be16(number() >>> 16), ...be16(number() & 0xffff)]);
    case 'S': {
      const bytes = [...String(value)].map(char => char.charCodeAt(0) & 0xff);
      return Uint8Array.from([...head, 0, ...be16(bytes.length), 0, 0, ...bytes]);
    }
    case 'A': {
      if (!Array.isArray(value)) throw new Error(`Attribute ${id} needs a list`);
      return Uint8Array.from([...head, 0, (element ?? 'B').charCodeAt(0), ...be16(value.length), 0, 0, ...value]);
    }
  }
}

export const setRequest = (attributes: Attribute[], store: boolean, plain = true) =>
  request(store ? Command.store : Command.set, join(attributes.map(attribute => writeAttribute(attribute, plain))));

/** Sends one management message and resolves with the whole answer. */
export type Exchange = (message: Uint8Array) => Promise<Uint8Array>;

/** What both SNAPI and SSI can do once they carry management messages. */
export class Management {
  constructor(private readonly exchange: Exchange) {}

  private async ask(message: Uint8Array): Promise<Response> {
    const answer = response(await this.exchange(message));
    if (answer.command !== message[2]) throw new Error(`Asked for command ${message[2]}, got an answer to ${answer.command}`);
    return answer;
  }

  /** Has to come first: the scanner answers nothing else before it knows how much the host takes. */
  async begin(): Promise<void> {
    await this.ask(packetSizeRequest());
  }

  /** Several attributes with one request. */
  async together(ids: number[]): Promise<Entry[]> {
    return readEntries((await this.ask(getRequest(ids))).payload);
  }

  async list(): Promise<number[]> {
    const all: number[] = [];
    let from: number | undefined = 0;
    while (from !== undefined) {
      const { ids, next } = readList((await this.ask(listRequest(from))).payload);
      all.push(...ids);
      if (next !== undefined && next <= from) break;
      from = next;
    }
    return all;
  }

  async get(id: number): Promise<Attribute | undefined> {
    const [entry] = readEntries((await this.ask(getRequest([id]))).payload);
    if (!entry || entry.id !== id) return undefined;
    const { size, got, ...attribute } = entry;
    if (got >= size) return attribute;
    let have = got;
    let value: AttributeValue = attribute.value;
    while (have < size) {
      const [more] = readEntries((await this.ask(getOffsetRequest(id, have))).payload);
      if (!more || more.got <= have) break;
      value = typeof value === 'string' ? value + String(more.value) : [...value as number[], ...more.value as number[]];
      have = more.got;
    }
    return { ...attribute, value };
  }

  async set(attributes: Attribute[], store: boolean, plain = true): Promise<void> {
    const { status } = await this.ask(setRequest(attributes, store, plain));
    if (status) throw new Error(`The scanner did not take the value (status ${status})`);
  }
}
