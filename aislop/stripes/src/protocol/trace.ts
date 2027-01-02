/** Records what goes over the links, and hands it out without serial numbers. */
import { hex, join } from './bytes.js';
import { Command, END, readEntries, response, SIZES } from './rsm.js';
import { In, Out } from './snapi.js';
import type { Attribute, HidLink } from './types.js';

const ADDRESS_ID = 541;
/** Attributes that name one device: the serial number 534, 20013 which may be one, and the Bluetooth address. */
export const SECRET_IDS = new Set([534, 20013, ADDRESS_ID]);
const X = 0x78;
const FIRST = 0x40;
const MORE_BACK = 0x10;
const ADDRESS = /(?<![0-9a-f])[0-9a-f]{2}([:-]?)(?:[0-9a-f]{2}\1){4}[0-9a-f]{2}(?![0-9a-f])/gi;

const latin = (bytes: ArrayLike<number>) => Array.from(bytes, byte => String.fromCharCode(byte)).join('');
const fold = (text: string) => text.replace(/[A-Z]/g, char => char.toLowerCase());

/** Every serial number and address met so far, in each form it could take. Strings here hold one byte per character. */
export class Secrets {
  private readonly forms = new Set<string>();

  /** A serial number as text. */
  add(secret: string): void {
    const clean = secret.replaceAll('\0', '').trim();
    if (clean.length < 4 || /^(.)\1*$/.test(clean)) return;
    const utf8 = new TextEncoder().encode(clean);
    for (const form of [clean, latin(utf8)]) {
      this.forms.add(fold(form));
      this.forms.add(fold(form.split('').join('\0')));
    }
    for (const gap of ['', ' ', ':']) this.forms.add(hex(utf8, gap));
    const digits = clean.replace(/[:\- ]/g, '');
    if (/^[0-9a-f]{12}$/i.test(digits)) this.address(digits.match(/../g)!.map(pair => parseInt(pair, 16)));
  }

  /** A Bluetooth address as six bytes, in both orders, raw and written out. */
  address(bytes: number[]): void {
    if (bytes.every(byte => byte === bytes[0])) return;
    for (const order of [bytes, [...bytes].reverse()]) {
      this.forms.add(fold(latin(order)));
      for (const gap of ['', ':', '-', ' ']) this.forms.add(hex(Uint8Array.from(order), gap));
    }
  }

  /** Takes in whatever an attribute gives away. */
  learn({ id, type, value }: Attribute): void {
    if (id === ADDRESS_ID && value !== null && typeof value !== 'number' && value.length === 6) {
      this.address(typeof value === 'string' ? [...value].map(char => char.charCodeAt(0)) : value);
    }
    if (SECRET_IDS.has(id)) {
      if (typeof value === 'string') this.add(value);
      else if (Array.isArray(value)) this.add(latin(value));
      else if (value > 0xffff) {
        this.add(String(value));
        this.forms.add(latin([value >>> 24, value >>> 16 & 0xff, value >>> 8 & 0xff, value & 0xff]));
      }
    }
    if (typeof value === 'string') {
      for (const [found] of value.matchAll(ADDRESS)) this.add(found);
      if (value.length === 6 && /[^ -~]/.test(value)) this.address([...value].map(char => char.charCodeAt(0)));
    } else if (type === 'A' && Array.isArray(value) && value.length === 6) {
      this.address(value);
    }
  }

  private covered(text: string): boolean[] {
    const folded = fold(text);
    const hit = new Array<boolean>(text.length).fill(false);
    for (const form of this.forms) {
      for (let at = folded.indexOf(form); at >= 0; at = folded.indexOf(form, at + 1)) hit.fill(true, at, at + form.length);
    }
    return hit;
  }

  text(text: string): string {
    const hit = this.covered(text);
    return text.split('').map((char, at) => hit[at] ? 'x' : char).join('');
  }

  bytes(bytes: Uint8Array): Uint8Array {
    const hit = this.covered(latin(bytes));
    return bytes.map((byte, at) => hit[at] ? X : byte);
  }

  /** A copy of anything that goes into JSON, with secrets replaced by x. */
  clean(value: unknown): unknown {
    if (typeof value === 'string') return this.text(value);
    if (value instanceof Uint8Array) return hex(this.bytes(value));
    if (Array.isArray(value)) {
      const bytes = value.length > 0 && value.every(one => Number.isInteger(one) && (one as number) >= 0 && (one as number) < 256);
      return bytes ? [...this.bytes(Uint8Array.from(value as number[]))] : value.map(one => this.clean(one));
    }
    if (!value || typeof value !== 'object') return value;
    const secret = SECRET_IDS.has((value as { id?: number }).id!);
    return Object.fromEntries(Object.entries(value).map(([key, one]) => {
      if (!secret || key !== 'value') return [key, this.clean(one)];
      return [key, 'x'.repeat(typeof one === 'string' || Array.isArray(one) ? one.length : 1)];
    }));
  }
}

export interface Line {
  /** Milliseconds since the start. */
  t: number;
  way: 'out' | 'in' | 'feature' | 'note' | 'bulk';
  id?: number;
  data?: Uint8Array;
  note?: string;
}

/** A byte of a line, so that what is spread over several reports can be read and masked in one piece. */
interface Spot { data: Uint8Array; at: number }

const spots = (data: Uint8Array, from: number, to = data.length): Spot[] =>
  Array.from({ length: Math.max(0, Math.min(to, data.length) - from) }, (_, i) => ({ data, at: from + i }));

/** Hides the values of secret attributes in a get answer, also one that is cut off. */
function hideSecrets(message: Spot[]): void {
  const byte = (at: number) => message[at] ? message[at].data[message[at].at]! : 0;
  const word = (at: number) => byte(at) << 8 | byte(at + 1);
  if (byte(2) !== Command.get && byte(2) !== Command.getOffset) return;
  const found: [number, number][] = [];
  let at = 4;
  while (at + 2 < message.length && word(at) !== END) {
    const id = word(at);
    const type = String.fromCharCode(byte(at + 2));
    at += 4;
    let size = SIZES[type];
    if (type === 'S' || type === 'A') {
      if (type === 'A') at++;
      size = Math.max(0, word(at) - word(at + 2));
      at += 4;
    }
    if (size === undefined) size = message.length;
    if (SECRET_IDS.has(id)) found.push([at, size]);
    at += size;
  }
  for (const [from, size] of found) for (const spot of message.slice(from, from + size)) spot.data[spot.at] = X;
}

export class Trace {
  readonly lines: Line[] = [];
  private readonly start = performance.now();

  constructor(private readonly limit = 200000) {}

  add(line: Omit<Line, 't'>): void {
    this.lines.push({ t: Math.round(performance.now() - this.start), ...line });
    if (this.lines.length > this.limit) this.lines.shift();
  }

  note(note: string): void { this.add({ way: 'note', note }); }

  wrap(link: HidLink): HidLink {
    return {
      ...link,
      send: (id, data) => {
        this.add({ way: 'out', id, data: data.slice() });
        return link.send(id, data);
      },
      feature: async id => {
        const data = await link.feature(id);
        this.add({ way: 'feature', id, data: data.slice() });
        return data;
      },
      onReport: listener => link.onReport((id, data) => {
        this.add({ way: 'in', id, data: data.slice() });
        listener(id, data);
      }),
    };
  }

  /** The management messages that came in, whole. */
  messages(): Uint8Array[] {
    return this.answers(this.lines.map(line => [line, line.data] as const)).map(message => Uint8Array.from(message, ({ data, at }) => data[at]!));
  }

  private answers(lines: (readonly [Line, Uint8Array | undefined])[]): Spot[][] {
    const messages: Spot[][] = [];
    let open: Spot[] = [];
    const end = () => {
      if (open.length) messages.push(open);
      open = [];
    };
    for (const [line, data] of lines) {
      if (!data) continue;
      if (line.way === 'out' && line.id === Out.manage && data[0]! & FIRST) end();
      if (line.way !== 'in' || line.id !== In.manage) continue;
      open.push(...spots(data, 2, 2 + data[1]!));
      if (!(data[0]! & MORE_BACK)) end();
    }
    end();
    return messages;
  }

  /** Takes in the secrets of every attribute that was read. */
  learn(secrets: Secrets): void {
    for (const message of this.messages()) {
      try {
        const { command, payload } = response(message);
        if (command === Command.get || command === Command.getOffset) for (const entry of readEntries(payload)) secrets.learn(entry);
      } catch { /* A broken answer gives nothing away that hideSecrets does not hide. */ }
    }
  }

  /** The lines as they were. The content of scans only when asked for. With secrets, each is replaced by x, also where it is spread over several reports. */
  export(secrets?: Secrets, scans = false): { t: number; way: string; id?: string; data?: string; note?: string }[] {
    const lines = this.lines.map(line => [line, line.data?.slice()] as const);
    const streams = new Map<string, Spot[]>();
    for (const [{ way, id }, data] of lines) {
      if (!data) continue;
      const scan = way === 'in' && (id === In.scan || id === In.longScan);
      if (scan && !scans) {
        data.fill(X, id === In.scan ? 5 : 7);
        continue;
      }
      if (!secrets) continue;
      const from = scan ? id === In.scan ? 5 : 7 : way === 'in' && id === In.manage ? 2 : way === 'out' && id === Out.manage ? 3 : 0;
      const to = way === 'in' && id === In.manage ? 2 + data[1]! : data.length;
      const key = way === 'feature' ? way : `${way} ${id}`;
      let stream = streams.get(key);
      if (!stream) streams.set(key, stream = []);
      for (const spot of spots(data, from, to)) stream.push(spot);
    }
    const hidden = [...streams.values()].map(stream => [stream, secrets!.bytes(join([Uint8Array.from(stream, ({ data, at }) => data[at]!)]))] as const);
    if (secrets) for (const message of this.answers(lines)) hideSecrets(message);
    for (const [stream, masked] of hidden) stream.forEach(({ data, at }, i) => { if (masked[i] === X) data[at] = X; });
    return lines.map(([line], i) => {
      const data = lines[i]![1];
      return {
        t: line.t, way: line.way,
        ...(line.id !== undefined && { id: `0x${line.id.toString(16).padStart(2, '0')}` }),
        ...(data && { data: hex(data) }),
        ...(line.note && { note: secrets?.text(line.note) ?? line.note }),
      };
    });
  }
}
