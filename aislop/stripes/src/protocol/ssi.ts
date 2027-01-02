/**
 * Simple Serial Interface, from Zebra's SSI Programmer's Guide.
 *
 * Packet: length (of everything but the checksum), opcode, source (0 scanner, 4 host), status, data,
 * checksum (2, two's complement of the sum of the bytes ahead of it).
 */
import { join, readBe16, text } from './bytes.js';
import { codeName } from './code-types.js';
import { Emitter } from './emitter.js';
import { answers, Command, Management, packetSizeRequest, response } from './rsm.js';
import type { SerialLink } from './serial.js';
import { Refused, Silent, type Attribute, type BeepWay, type BulkLink, type Mode, type Notice, type Picture, type Scanner, type ScannerEvents } from './types.js';

export const Op = {
  manage: 0x80, revision: 0xa3, revisionReply: 0xa4, aimOff: 0xc4, aimOn: 0xc5, ack: 0xd0, nak: 0xd1, capabilities: 0xd3,
  capabilitiesReply: 0xd4, start: 0xe4, stop: 0xe5, beep: 0xe6, ledOn: 0xe7, ledOff: 0xe8, enable: 0xe9, disable: 0xea,
  decode: 0xf3, event: 0xf6, imageMode: 0xf7, imageData: 0xb1,
} as const;

const FROM_SCANNER = new Set<number>([Op.manage, Op.revisionReply, Op.ack, Op.nak, Op.capabilitiesReply, Op.decode, Op.event, Op.imageData]);
const HOST = 0x04;
const RETRANSMIT = 0x01;
const CONTINUED = 0x02;
const Cause = { resend: 1, badContext: 2, denied: 6 } as const;
/** The length is one byte and counts the four bytes of the header. */
const MOST_DATA = 251;
const TRIES = 3;
/** Parameter "Decode Data Packet Format". Off, a scanner sends the bare text of a code. */
const PACKETED_DECODE = 238;
const MULTIPACKET_FORMAT = 0x99;
const GREEN_LED = 0x01;
const MODES: Mode[] = ['barcode', 'image', 'video'];
const IMAGE_HEADER = 10;
const IMAGE_LIMIT = 16 * 1024 * 1024;
const IMAGE_FORMATS: Record<number, Picture['format']> = { 0x31: 'jpeg', 0x33: 'bmp', 0x34: 'tiff' };

const NOTICES: Record<number, Notice> = {
  0x01: 'decode', 0x03: 'power-up', 0x07: 'parameter-error', 0x08: 'parameter-stored', 0x0a: 'defaults', 0x0f: 'number-expected',
};

/** SSI code types are SNAPI's numbers, except for these. */
const SNAPI_TYPE: Record<number, number> = { 0x39: 113, 0xb4: 50 };
const SSI_NAMES: Record<number, string> = {
  0x29: 'Macro QR Code', 0x2c: 'Micro QR Code', 0x2d: 'Aztec', 0x2e: 'Aztec Rune', 0x2f: 'French Lottery', 0x34: 'US4State', 0x35: 'US4State FICS',
  0x36: 'ISSN', 0x38: 'Cue CAT', 0x73: 'Korean 3 of 5', 0xa0: 'OCR-B', 0xb7: 'Han Xin', 0xc1: 'GS1 Data Matrix', 0xc2: 'GS1 QR Code',
  0xc3: 'Mailmark', 0xc4: 'DotCode', 0xc6: 'Multicode', 0xc7: 'UK Plessey', 0xc8: 'Grid Matrix', 0xca: 'Telepen',
};

export function checksum(bytes: ArrayLike<number>): number {
  return -Array.from(bytes).reduce((sum, byte) => sum + byte, 0) & 0xffff;
}

export function packet(opcode: number, data: ArrayLike<number> = [], status = 0, source = HOST): Uint8Array {
  const body = [data.length + 4, opcode, source, status, ...Array.from(data)];
  const sum = checksum(body);
  return Uint8Array.from([...body, sum >> 8, sum & 0xff]);
}

export interface Packet {
  opcode: number;
  status: number;
  data: Uint8Array;
}

/** What is on the line: a packet from the scanner, a packet with a wrong checksum, or bytes that are neither. */
export type Item = { packet: Packet } | { bad: true } | { junk: Uint8Array };

export class SsiParser {
  private buffer: number[] = [];
  private junk: number[] = [];

  push(bytes: Uint8Array): Item[] {
    for (const byte of bytes) this.buffer.push(byte);
    return this.scan([]);
  }

  /** The line has been quiet: what is left is not the start of a packet, though one may hide behind it. */
  flush(): Item[] {
    const items: Item[] = [];
    while (this.buffer.length) {
      this.junk.push(this.buffer.shift()!);
      this.scan(items);
    }
    this.spill(items);
    return items;
  }

  private spill(items: Item[]): void {
    if (this.junk.length) items.push({ junk: Uint8Array.from(this.junk) });
    this.junk = [];
  }

  private scan(items: Item[]): Item[] {
    const buffer = this.buffer;
    while (buffer.length) {
      const [length, opcode, source, status] = buffer as [number, number?, number?, number?];
      if (length < 4 || (opcode !== undefined && !FROM_SCANNER.has(opcode)) || (source ?? 0) !== 0 || (status ?? 0) & 0xf4) {
        this.junk.push(buffer.shift()!);
        continue;
      }
      if (buffer.length < length + 2) break;
      if (checksum(buffer.slice(0, length)) !== (buffer[length]! << 8 | buffer[length + 1]!)) {
        items.push({ bad: true });
        this.junk.push(buffer.shift()!);
        continue;
      }
      this.spill(items);
      items.push({ packet: { opcode: opcode!, status: status!, data: Uint8Array.from(buffer.slice(4, length)) } });
      buffer.splice(0, length + 2);
    }
    return items;
  }
}

/** The lines of a run of bytes, when it can be the text of codes: no control bytes beyond those that codes hold. */
export function textLines(bytes: Uint8Array): Uint8Array[] {
  const control = [0x04, 0x09, 0x0a, 0x0d, 0x1c, 0x1d, 0x1e];
  if (bytes.some(byte => byte < 0x20 && !control.includes(byte)) || !bytes.some(byte => byte > 0x20 && byte < 0x7f)) return [];
  const lines: Uint8Array[] = [];
  let from = 0;
  for (let at = 0; at <= bytes.length; at++) {
    if (at < bytes.length && bytes[at] !== 0x0a && bytes[at] !== 0x0d) continue;
    if (at > from) lines.push(bytes.slice(from, at));
    from = at + 1;
  }
  return lines;
}

/** Decode data of type 0x99: the code type, the number of parts, then each part behind a spare byte and its length. */
function unpack(data: Uint8Array): { type: number; data: Uint8Array } {
  const parts: Uint8Array[] = [];
  let at = 2;
  for (let part = 0; part < data[1]!; part++) {
    const length = readBe16(data, at + 1);
    if (!(at + 3 + length <= data.length)) throw new Error('Broken scan packet');
    parts.push(data.subarray(at + 3, at + 3 + length));
    at += 3 + length;
  }
  return { type: data[0]!, data: join(parts) };
}

interface Pending {
  expect: number;
  /** What was sent, to tell its answer from another. */
  request: Uint8Array;
  parts: Packet[];
  done(reply: Reply | undefined): void;
  wait(): void;
  fail(error: Error): void;
}

type Reply = { data: Uint8Array } | { nak: number };

export class SsiScanner implements Scanner {
  readonly protocol = 'ssi';
  readonly can = { manage: false, control: true, pictures: false };
  private readonly events = new Emitter<ScannerEvents>();
  private readonly management = new Management(message => this.exchange(message));
  private readonly parser = new SsiParser();
  private queue: Promise<unknown> = Promise.resolve();
  private pending?: Pending;
  private decoded: Uint8Array[] = [];
  private lastDecode = '';
  /** The packets of a picture so far. */
  private image: Uint8Array[] = [];
  private lastImage = '';
  private size = MOST_DATA;
  private spoken = false;
  private lastHeard = -Infinity;
  private quiet?: ReturnType<typeof setTimeout>;
  private closed = false;
  /** A management answer may still be on its way. */
  private stale = false;
  private readonly stop: (() => void)[];

  /** `patience` is the wait for an answer, `gap` the silence that ends a packet or a line of text. */
  constructor(private readonly link: SerialLink, private readonly patience = 2000, private readonly gap = 200) {
    this.stop = [
      link.onData(bytes => this.receive(bytes)),
      link.onClose(() => this.gone()),
    ];
  }

  get name() { return this.link.name; }
  get simulated() { return this.link.simulated; }

  /** Throws Silent when no packet comes back: asleep, out of reach, or a port that only sends text. */
  async begin(): Promise<void> {
    try {
      await this.management.begin();
    } catch (error) {
      if (error instanceof Refused) return;
      throw error;
    }
    this.can.manage = true;
    // Not stored. A scanner that does not take it keeps sending text, which is read as well.
    await this.management.set([{ id: PACKETED_DECODE, type: 'F', value: 1 }], false).catch(() => {});
  }

  on: Scanner['on'] = (event, listener) => this.events.on(event, listener);

  private receive(bytes: Uint8Array): void {
    clearTimeout(this.quiet);
    this.handle(this.parser.push(bytes));
    this.quiet = setTimeout(() => this.handle(this.parser.flush()), this.gap);
  }

  private handle(items: Item[]): void {
    for (const item of items) {
      try {
        if ('packet' in item) this.heard(item.packet);
        else if ('junk' in item) this.plain(item.junk);
        else this.send(packet(Op.nak, [Cause.resend]));
      } catch (error) {
        this.events.emit('fault', error as Error);
      }
    }
  }

  private plain(bytes: Uint8Array): void {
    for (const line of textLines(bytes)) {
      if (!this.spoken) this.can.manage = this.can.control = false;
      this.events.emit('scan', { at: Date.now(), codeType: 0, codeName: 'Unknown', data: line, text: text(line) });
    }
  }

  private heard(received: Packet): void {
    const { opcode, status, data } = received;
    this.spoken = true;
    this.can.control = true;
    this.lastHeard = performance.now();
    const pending = this.pending;
    switch (opcode) {
      case Op.decode: {
        this.send(packet(Op.ack));
        const key = data.join();
        if (status & RETRANSMIT && key === this.lastDecode) break;
        this.lastDecode = key;
        this.scanned(data, Boolean(status & CONTINUED));
        break;
      }
      case Op.event:
        this.send(packet(Op.ack));
        this.events.emit('notice', { notice: NOTICES[data[0]!] ?? 'unknown', code: data[0]! });
        break;
      case Op.imageData: {
        this.send(packet(Op.ack));
        const key = data.join();
        if (status & RETRANSMIT && key === this.lastImage) break;
        this.lastImage = key;
        this.pictured(data, Boolean(status & CONTINUED));
        break;
      }
      case Op.nak:
        pending?.done({ nak: data[0]! });
        break;
      case Op.manage: {
        // An answer in one packet needs no acknowledgement; between the packets of a longer one the scanner may wait for it.
        if (status & CONTINUED) this.send(packet(Op.ack));
        if (pending?.expect !== opcode) break;
        const last = pending.parts.at(-1);
        if (!(status & RETRANSMIT && last?.data.join() === data.join())) pending.parts.push(received);
        if (status & CONTINUED) pending.wait();
        else {
          const whole = join(pending.parts.map(part => part.data));
          pending.parts = [];
          if (answers(pending.request, whole)) pending.done({ data: whole });
        }
        break;
      }
      default:
        if (pending?.expect === opcode) pending.done({ data });
    }
  }

  /** Ahead of a picture come its size (4), width (2), height (2), format and bits per pixel. Its last packet is the one that no other follows. */
  private pictured(data: Uint8Array, more: boolean): void {
    this.image.push(data);
    const got = this.image.reduce((sum, part) => sum + part.length, 0) - IMAGE_HEADER;
    const head = new DataView(join(this.image.slice(0, IMAGE_HEADER)).buffer);
    // The guide does not show the order of the bytes.
    const sizes = got < 0 ? [] : [head.getUint32(0), head.getUint32(0, true)];
    if (more && got <= IMAGE_LIMIT) {
      if (got > 0) this.events.emit('receiving', { mode: 'image', got, of: Math.max(got, Math.min(...sizes)) });
      return;
    }
    const whole = join(this.image);
    this.forgetImage();
    if (!sizes.includes(got)) throw new Error(`A picture came with ${Math.max(0, got)} bytes, which is not the size it states`);
    this.events.emit('picture', {
      at: Date.now(), mode: 'image', format: IMAGE_FORMATS[whole[8]!] ?? 'unknown', header: whole.slice(0, IMAGE_HEADER), data: whole.slice(IMAGE_HEADER),
    });
  }

  private forgetImage(): void {
    this.image = [];
    this.lastImage = '';
  }

  private scanned(data: Uint8Array, more: boolean): void {
    this.decoded.push(data.subarray(1));
    if (more) return;
    let type = data[0]!;
    let bytes = join(this.decoded);
    this.decoded = [];
    if (type === MULTIPACKET_FORMAT) ({ type, data: bytes } = unpack(bytes));
    const codeType = SNAPI_TYPE[type] ?? type;
    this.events.emit('scan', { at: Date.now(), codeType, codeName: SSI_NAMES[type] ?? codeName(codeType), data: bytes, text: text(bytes) });
  }

  private send(bytes: Uint8Array): void {
    this.link.write(bytes).catch(error => {
      if (!this.closed) this.events.emit('fault', error as Error);
    });
  }

  private attempt(bytes: Uint8Array, expect: number, request: Uint8Array): Promise<Reply | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return new Promise<Reply | undefined>((resolve, reject) => {
      const wait = () => {
        clearTimeout(timer);
        timer = setTimeout(() => resolve(undefined), this.patience);
      };
      this.pending = { expect, request, parts: [], done: resolve, wait, fail: reject };
      wait();
      this.link.write(bytes).catch(reject);
    }).finally(() => {
      clearTimeout(timer);
      this.pending = undefined;
    });
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  private command(opcode: number, data: ArrayLike<number> = [], expect: number = Op.ack): Promise<Uint8Array> {
    return this.exclusive(() => this.deliver(opcode, data, expect));
  }

  /** Sends one packet until it is answered. */
  private async deliver(opcode: number, data: ArrayLike<number>, expect: number): Promise<Uint8Array> {
    let answered = false;
    for (let attempt = 0; attempt < TRIES; attempt++) {
      if (this.closed) throw new Error('The connection is closed');
      // A cordless scanner sleeps and loses the first byte that wakes it.
      if (attempt || performance.now() - this.lastHeard > 1000) {
        // Not awaited: a port that takes nothing must not hold up the wait for the answer.
        this.link.write(new Uint8Array(1)).catch(() => {});
        await new Promise(resolve => setTimeout(resolve, 20));
        if (this.closed) throw new Error('The connection is closed');
      }
      const reply = await this.attempt(packet(opcode, data, attempt ? RETRANSMIT : 0), expect, Uint8Array.from(data));
      if (!reply) {
        if (expect === Op.manage) this.stale = true;
        continue;
      }
      if (!('nak' in reply)) return reply.data;
      answered = true;
      if (reply.nak !== Cause.resend) throw new Refused(opcode, reply.nak === Cause.denied ? 4 : reply.nak === Cause.badContext ? 3 : 2);
    }
    if (answered) throw new Error('The scanner could not read what was sent');
    throw new Silent('serial port');
  }

  private async exchange(message: Uint8Array): Promise<Uint8Array> {
    if (message.length > this.size) throw new Error('The value is too long for the scanner');
    const answer = await this.exclusive(async () => {
      const first = message[2] === Command.packetSize;
      // Late answers come ahead of the answer to a new packet size request.
      if (this.stale && !first) await this.deliver(Op.manage, packetSizeRequest(), Op.manage);
      this.stale = false;
      return this.deliver(Op.manage, message, Op.manage);
    });
    if (message[2] === Command.packetSize) {
      const { payload } = response(answer);
      if (payload.length >= 4) this.size = Math.min(MOST_DATA, readBe16(payload, 0) || MOST_DATA, readBe16(payload, 2) || MOST_DATA);
    }
    return answer;
  }

  /** The revision text of the decoder. */
  async revision(): Promise<string> {
    return text(await this.command(Op.revision, [], Op.revisionReply)).trim();
  }

  capabilities(): Promise<Uint8Array> {
    return this.command(Op.capabilities, [], Op.capabilitiesReply);
  }

  listAttributes() { return this.management.list(); }

  async getAttributes(ids: number[], progress?: (done: number, all: number) => void): Promise<Map<number, Attribute>> {
    const found = new Map<number, Attribute>();
    for (const [index, id] of ids.entries()) {
      const attribute = await this.management.get(id);
      if (attribute) found.set(id, attribute);
      progress?.(index + 1, ids.length);
    }
    return found;
  }

  setAttribute(attribute: Attribute, store: boolean) { return this.management.set([attribute], store); }

  readonly beepWays: readonly BeepWay[] = [];
  beepWay: BeepWay = 'action';
  beep(_way: BeepWay, value: number) { return this.action(6000, value); }

  /** Without management, the beeper and the green light of attribute 6000 have opcodes of their own. */
  async action(id: number, value: number): Promise<void> {
    if (this.can.manage) return this.management.set([{ id, type: 'X', value }], false);
    if (id === 6000 && value >= 0 && value <= 26) await this.command(Op.beep, [value]);
    else if (id === 6000 && (value === 42 || value === 43)) await this.command(value === 43 ? Op.ledOn : Op.ledOff, [GREEN_LED]);
    else throw new Refused(Op.manage, 3);
  }

  async aim(on: boolean) { await this.command(on ? Op.aimOn : Op.aimOff); }
  async trigger(on: boolean) { await this.command(on ? Op.start : Op.stop); }
  async enable(on: boolean) { await this.command(on ? Op.enable : Op.disable); }

  async mode(mode: Mode): Promise<void> {
    this.forgetImage();
    try {
      await this.command(Op.imageMode, [MODES.indexOf(mode)]);
    } catch (error) {
      // A scanner that does not know the command has no other mode than this.
      if (!(mode === 'barcode' && error instanceof Refused)) throw error;
    }
  }

  attachPictures(link: BulkLink): void {
    void link.close().catch(() => {});
    throw new Error('No pictures over a serial port');
  }

  private gone(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.quiet);
    for (const stop of this.stop) stop();
    this.pending?.fail(new Error('The connection is closed'));
    this.events.emit('close', undefined);
  }

  async close(): Promise<void> {
    this.gone();
    await this.link.close();
  }
}
