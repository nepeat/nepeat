/**
 * A CR2278 cradle with a DS2278 behind it, as the recording in test/recorded.ts shows them, or a model that is known from
 * documents only. It gets output reports and answers with input reports and bulk transfers.
 */
import { be16, join, readBe16 } from '../protocol/bytes.js';
import { SIGNATURE } from '../protocol/code-types.js';
import { Emitter } from '../protocol/emitter.js';
import { IMAGE_ENDPOINT, VIDEO_ENDPOINT } from '../protocol/pictures.js';
import { Command, END, SIZES as BYTES } from '../protocol/rsm.js';
import { In, Out, SNAPI_PRODUCT, VENDOR } from '../protocol/snapi.js';
import type { BeepWay, BulkLink, HidLink, Led, Mode } from '../protocol/types.js';
import { BATTERY_FULL, BEEPER_AND_LIGHTS, CHARGING, CRADLE_IDS, CRADLE_MODEL, DOCUMENTS_MODEL, factory, FEATURES, IN_CRADLE, MODEL, RESTART, type Known } from './attributes.js';
import { DECODE, ERROR, POWER_UP, SOUNDS, type Tone } from './beeps.js';
import { photograph } from './pictures.js';

/** `cradle` is the recorded pair, where the cradle answers for itself. `documents` answers for the scanner and also films; no real one was tried. */
export type Personality = 'cradle' | 'documents';

export interface SimState {
  leds: Record<Led, boolean>;
  aim: boolean;
  light: boolean;
  asleep: boolean;
  outOfRange: boolean;
  inCradle: boolean;
  personality: Personality;
  mode: Mode;
}

/** What goes wrong on purpose. They happen once unless they say otherwise. */
export interface Faults {
  /** The next management answer takes this many milliseconds. Those behind it wait. */
  late?: number;
  /** The status of the last management report follows the answer. */
  statusLast?: boolean;
  /** Refuses the management report of this number, counted from 1. */
  refuse?: number;
  /** A code read between the first two reports of the next management answer. */
  scan?: string;
  /** Replaces the next management answer. */
  answer?: (answer: number[]) => number[];
  /** Ways to ask for a sound that are accepted without one. Stays. */
  quiet?: BeepWay[];
  /** Counters of a long scan with the high byte first. Stays. */
  highFirst?: boolean;
  /** The next picture goes out in transfers of this many bytes with a gap between them. */
  drip?: number;
  /** The next image mode ends by itself after this many milliseconds. */
  timeout?: number;
  /** Refuses image and video mode. Stays. */
  noPictures?: boolean;
}

export interface SimEvents {
  change: SimState;
  beep: Tone[];
}

/** What the scanner takes of a management message. Longer answers are cut and asked for again. */
const PACKET = 240;
const SIGNATURE_CAPTURE = 93;
const ACK_PATIENCE = 500;
// 32 bytes with the ID, as the open implementations show them. That the long report comes above 255 parts is a guess.
const SCAN_CHUNK = 26;
const LONG_CHUNK = 24;
const MANAGE_CHUNK = 28;
const TRANSFER = 16384;
const SIZES: Record<number, number> = { [Out.ack]: 3, [Out.aim]: 1, [Out.mode]: 1, [Out.beep]: 1, [Out.enable]: 1, [Out.trigger]: 1, [Out.manage]: 31 };
/** How long image mode waits for a pull. */
const IMAGE_LIMIT = 30_000;
/** From the cradle to the scanner and back. */
const RADIO = 40;
/** From the pull to the first byte of the picture, and from its last byte to the notices. */
const EXPOSURE = 670;
const AFTER = 45;
const MODE_NOTICES = [0x10, 0x11, 0x12];
const MODE_NAMES: Mode[] = ['barcode', 'image', 'video'];
/** The values of attribute 6000 that switch a light on and off again. */
const LEDS: [Led, number, number][] = [['green', 43, 42], ['yellow', 45, 46], ['red', 47, 48]];

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** What the bulk endpoints put ahead of a picture: length, width, height, two bytes that stay the same, a counter. */
function headerOf(picture: Uint8Array, width: number, height: number, count: number): Uint8Array {
  const header = new Uint8Array(32);
  const view = new DataView(header.buffer);
  view.setUint32(0, picture.length, true);
  view.setUint16(4, width, true);
  view.setUint16(6, height, true);
  header.set([0x31, 0x02], 8);
  view.setUint16(10, count, true);
  return header;
}

function parts(data: Uint8Array, size: number): Uint8Array[] {
  const list: Uint8Array[] = [];
  for (let at = 0; at < data.length; at += size) list.push(data.slice(at, at + size));
  return list;
}

interface Line {
  inputs: Set<(id: number, data: Uint8Array) => void>;
  packets?: boolean;
  message: number[];
  total: number;
  /** When the latest management answer is due. */
  due: number;
  closed: Set<() => void>;
  unacknowledged: { id: number; timer: ReturnType<typeof setTimeout> }[];
}

interface Pipe {
  waiting: Map<number, { give: (data: Uint8Array) => void; fail: (error: Error) => void }>;
  queued: Map<number, Uint8Array[]>;
  open: boolean;
}

export class Device {
  readonly events = new Emitter<SimEvents>();
  faults: Faults = {};
  private stored = factory();
  private live = factory();
  private readonly lines = new Set<Line>();
  private readonly pipes = new Set<Pipe>();
  private leds: SimState['leds'] = { green: false, yellow: false, red: false };
  private aiming = false;
  /** Who holds the trigger: the hand, or the host with its report. */
  private readonly held = { hand: false, host: false };
  private busy = false;
  private limit?: ReturnType<typeof setTimeout>;
  private flashing = false;
  private sleeping = false;
  private away = false;
  private cradled = true;
  private reading = true;
  private mode: Mode = 'barcode';
  /** The mode as the cradle has it. The scanner follows when it hears of it. */
  private cradleMode: Mode = 'barcode';
  /** Counts up when what is on its way to the scanner is lost. */
  private relays = 0;
  private taken = 1;
  private kind: Personality = 'cradle';
  private subject = '';
  private filming = 0;
  private flashTimer?: ReturnType<typeof setTimeout>;

  state(): SimState {
    const lit = this.pulled || this.flashing;
    return {
      leds: { ...this.leds, green: this.leds.green || this.flashing },
      aim: this.aiming || lit, light: lit,
      asleep: this.sleeping, outOfRange: this.away, inCradle: this.cradled, personality: this.kind, mode: this.mode,
    };
  }

  private changed(): void { this.events.emit('change', this.state()); }
  private beep(tones: Tone[]): void { this.events.emit('beep', tones); }
  private get pulled() { return this.held.hand || this.held.host; }
  private get reachable() { return !this.sleeping && !this.away; }

  hid(): HidLink {
    const line: Line = { inputs: new Set(), message: [], total: 0, due: 0, closed: new Set(), unacknowledged: [] };
    this.lines.add(line);
    return {
      name: 'Simulated CR2278',
      vendorId: VENDOR,
      productId: SNAPI_PRODUCT,
      simulated: true,
      outputSize: id => SIZES[id],
      send: async (id, data) => {
        if (!this.lines.has(line)) throw new DOMException('Failed to write the report.', 'NotAllowedError');
        if (data.length !== SIZES[id]) throw new DOMException('Invalid report.', 'NotAllowedError');
        this.output(line, id, data.slice());
      },
      feature: async id => new TextEncoder().encode(FEATURES[id] ?? ''),
      onReport: listener => {
        line.inputs.add(listener);
        return () => void line.inputs.delete(listener);
      },
      onClose: listener => {
        line.closed.add(listener);
        return () => void line.closed.delete(listener);
      },
      close: async () => {
        for (const { timer } of line.unacknowledged) clearTimeout(timer);
        this.lines.delete(line);
        if (!this.lines.size) this.hostGone();
      },
    };
  }

  bulk(): BulkLink {
    const pipe: Pipe = { waiting: new Map(), queued: new Map(), open: true };
    this.pipes.add(pipe);
    return {
      read: endpoint => {
        if (!pipe.open) return Promise.reject(new Error('The connection is closed'));
        const next = pipe.queued.get(endpoint)?.shift();
        if (next) return Promise.resolve(next);
        return new Promise((give, fail) => pipe.waiting.set(endpoint, { give, fail }));
      },
      close: async () => {
        pipe.open = false;
        this.pipes.delete(pipe);
        for (const { fail } of pipe.waiting.values()) fail(new Error('The connection is closed'));
      },
    };
  }

  private input(line: Line, id: number, data: ArrayLike<number>): void {
    const report = Uint8Array.from(data);
    queueMicrotask(() => {
      if (!this.lines.has(line)) return;
      if (id !== In.status) {
        const timer = setTimeout(() => {
          line.unacknowledged = line.unacknowledged.filter(one => one.timer !== timer);
          this.beep(ERROR);
        }, ACK_PATIENCE);
        line.unacknowledged.push({ id, timer });
      }
      for (const listener of line.inputs) listener(id, report);
    });
  }

  private output(line: Line, id: number, data: Uint8Array): void {
    if (id === Out.ack) {
      const at = data[1] === 1 ? line.unacknowledged.findIndex(one => one.id === data[0]) : -1;
      if (at >= 0) clearTimeout(line.unacknowledged.splice(at, 1)[0]!.timer);
      return;
    }
    const relayed = this.kind === 'cradle';
    if (!this.reachable && !relayed) return;
    const status = (code: number) => this.input(line, In.status, [id, code, 0]);
    const on = data[0] === 1;
    if ((id === Out.aim || id === Out.enable || id === Out.trigger) && data[0]! > 1) return status(2);
    // The cradle says yes before it has heard from the scanner, and also when it never will.
    if (!this.reachable && id !== Out.mode && id !== Out.manage) return status(1);
    switch (id) {
      case Out.aim:
        this.aiming = on;
        break;
      case Out.enable:
        this.reading = on;
        break;
      case Out.trigger:
        status(1);
        this.pull('host', on);
        return;
      case Out.mode: {
        const mode = MODE_NAMES[data[0]!];
        if (!mode || mode !== 'barcode' && this.faults.noPictures) return status(3);
        status(1);
        if (relayed) return this.relay(mode);
        this.setMode(mode);
        this.notice(data[0]!);
        return;
      }
      case Out.beep:
        if (!SOUNDS[data[0]!]) return status(2);
        status(1);
        if (!this.faults.quiet?.includes('report')) this.beep(SOUNDS[data[0]!]!);
        return;
      case Out.manage:
        return this.manage(line, data, status);
      default:
        return status(3);
    }
    status(1);
    this.changed();
  }

  private notice(index: number): void {
    for (const line of this.lines) this.input(line, In.notice, [MODE_NOTICES[index]!]);
  }

  private manage(line: Line, data: Uint8Array, status: (code: number) => void): void {
    const total = readBe16(data, 1);
    if (data[0]! & 0x40) {
      line.message = [];
      line.total = total;
    }
    const refused = this.faults.refuse !== undefined && --this.faults.refuse === 0;
    if (refused || total !== line.total || !(data[0]! & 0x40) && !line.message.length) {
      line.message = [];
      return status(2);
    }
    line.message.push(...data.subarray(3, 3 + Math.min(MANAGE_CHUNK, total - line.message.length)));
    if (data[0]! & 0x80) return status(1);
    const message = Uint8Array.from(line.message);
    line.message = [];
    if (message.length !== total || total < 4 || readBe16(message, 0) !== total || message[3] !== 0) return status(2);
    const command = message[2]!;
    const { late = 0, statusLast, scan, answer } = this.faults;
    if (!statusLast) status(1);
    if (command === Command.packetSize) line.packets = true;
    if (!line.packets) return;
    delete this.faults.late;
    delete this.faults.scan;
    delete this.faults.answer;
    const result = this.answer(command, message.subarray(4));
    let whole = [...be16(result.payload.length + 4), command, result.status, ...result.payload];
    if (answer) whole = answer(whole);
    line.due = Math.max(line.due, Date.now() + late);
    setTimeout(() => {
      if (!this.reachable && this.kind !== 'cradle') return;
      for (let at = 0; at < whole.length; at += MANAGE_CHUNK) {
        const part = whole.slice(at, at + MANAGE_CHUNK);
        const report = new Uint8Array(MANAGE_CHUNK + 2);
        report.set([at + MANAGE_CHUNK < whole.length ? 0x10 : 0, part.length, ...part]);
        this.input(line, In.manage, report);
        if (!at && scan !== undefined) this.scan(scan, 28);
      }
      if (statusLast) status(1);
      result.then?.();
    }, Math.max(0, line.due - Date.now()));
  }

  private answer(command: number, payload: Uint8Array): { status: number; payload: number[]; then?: () => void } {
    const length = command === Command.packetSize || command === Command.list ? 2 : command === Command.getOffset ? 4 : undefined;
    if (length !== undefined && payload.length !== length || command === Command.get && (!payload.length || payload.length % 2)) return { status: 1, payload: [] };
    switch (command) {
      case Command.packetSize: return { status: 0, payload: [...be16(PACKET), ...be16(PACKET)] };
      case Command.list: {
        const from = readBe16(payload, 0);
        const rest = [...this.live.keys()].filter(id => id >= from && this.has(id));
        const page = rest.slice(0, (PACKET - 6) / 2);
        return { status: 0, payload: [...page, ...(page.length === rest.length ? [END] : [])].flatMap(be16) };
      }
      case Command.get: {
        const out: number[] = [];
        for (let at = 0; at + 1 < payload.length; at += 2) {
          const attribute = this.read(readBe16(payload, at));
          if (attribute && !this.entry(out, attribute, 0)) return { status: 0, payload: out };
        }
        return { status: 0, payload: [...out, ...be16(END)] };
      }
      case Command.getOffset: {
        const attribute = this.read(readBe16(payload, 0));
        if (!attribute) return { status: 1, payload: [] };
        const out: number[] = [];
        return { status: 0, payload: this.entry(out, attribute, readBe16(payload, 2)) ? [...out, ...be16(END)] : out };
      }
      case Command.set:
      case Command.store: return this.write(payload, command === Command.store);
      default: return { status: 1, payload: [] };
    }
  }

  private has(id: number) { return this.kind !== 'cradle' || CRADLE_IDS.has(id); }

  private read(id: number): Known | undefined {
    const attribute = this.has(id) ? this.live.get(id) : undefined;
    if (!attribute) return undefined;
    if (id === IN_CRADLE || id === CHARGING) return { ...attribute, value: Number(this.cradled) };
    if (id === BATTERY_FULL) return { ...attribute, value: 0 };
    return attribute;
  }

  /** Appends one entry of a get response. False when the value did not fit, which ends the response. */
  private entry(out: number[], { id, type, value, element, writable }: Known, offset: number): boolean {
    out.push(...be16(id), type.charCodeAt(0), writable ? 7 : 1);
    if (type !== 'S' && type !== 'A') {
      const size = BYTES[type]!;
      for (let i = size - 1; i >= 0; i--) out.push(Math.floor(Number(value) / 256 ** i) & 0xff);
      return true;
    }
    const bytes = typeof value === 'string' ? [...value].map(char => char.charCodeAt(0) & 0xff) : value as number[];
    if (type === 'A') out.push((element ?? 'B').charCodeAt(0));
    const part = bytes.slice(offset, offset + PACKET - out.length - 10);
    out.push(...be16(bytes.length), ...be16(offset), ...part);
    return offset + part.length === bytes.length;
  }

  private write(payload: Uint8Array, store: boolean): { status: number; payload: number[]; then?: () => void } {
    const changes: Known[] = [];
    const actions: [number, number, BeepWay][] = [];
    const refused = { status: 1, payload: [] };
    for (let at = 0; at < payload.length;) {
      const known = this.read(readBe16(payload, at));
      const type = String.fromCharCode(payload[at + 2]!);
      if (!known?.writable || known.type !== type) return refused;
      at += 3;
      if (type !== 'X' && !'WIDL'.includes(type) && payload[at] !== 0) return refused;
      let value: Known['value'];
      let way: BeepWay = 'action';
      if (type === 'S' || type === 'A') {
        if (type === 'A' && String.fromCharCode(payload[at + 1]!) !== (known.element ?? 'B')) return refused;
        at += type === 'A' ? 2 : 1;
        const length = readBe16(payload, at);
        if (readBe16(payload, at + 2) !== 0) return refused;
        const bytes = [...payload.subarray(at + 4, at + 4 + length)];
        if (bytes.length !== length) return refused;
        at += 4 + length;
        value = type === 'S' ? String.fromCharCode(...bytes) : bytes;
      } else {
        if ('FBC'.includes(type)) at += 1;
        // An action is taken with one byte or two, as the open implementations differ.
        const size = type === 'X' ? Math.min(2, payload.length - at) : BYTES[type]!;
        if (size < 1 || at + size > payload.length) return refused;
        if (size === 2) way = 'wide';
        const bytes = [...payload.subarray(at, at + size)];
        value = (type === 'X' ? bytes.reverse() : bytes).reduce((sum, byte) => sum * 256 + byte, 0);
        if ('CIL'.includes(type) && value >= 2 ** (8 * size - 1)) value -= 2 ** (8 * size);
        if (type === 'F' && value > 1) return refused;
        at += size;
      }
      if (type === 'X') actions.push([known.id, value as number, way]);
      else changes.push({ ...known, value });
    }
    if (actions.some(([id, value]) => id === BEEPER_AND_LIGHTS && !this.known6000(value))) return refused;
    for (const change of changes) {
      this.live.set(change.id, change);
      if (store) this.stored.set(change.id, change);
    }
    return { status: 0, payload: [], then: () => actions.forEach(([id, value, way]) => { if (!this.faults.quiet?.includes(way) && this.kind !== 'cradle') this.act(id, value); }) };
  }

  private known6000(value: number): boolean {
    return value < SOUNDS.length || LEDS.some(([, on, off]) => value === on || value === off);
  }

  private act(id: number, value: number): void {
    if (id === RESTART) return this.restart();
    const tones = SOUNDS[value];
    if (tones) return this.beep(tones);
    const [led, on] = LEDS.find(([, on, off]) => value === on || value === off)!;
    this.leds[led] = value === on;
    this.changed();
  }

  private flash(): void {
    this.flashing = true;
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => {
      this.flashing = false;
      this.changed();
    }, 350);
    this.changed();
  }

  /** In video mode it films until the release, which ends the mode. In image mode the pull takes one picture, which ends the mode. */
  private pull(by: 'hand' | 'host', on: boolean): void {
    if (this.held[by] === on) return;
    const was = this.pulled;
    this.held[by] = on;
    this.changed();
    if (this.mode === 'image' && on && this.reading && !this.busy) void this.still();
    if (this.mode !== 'video' || this.pulled === was) return;
    if (!on) this.leaveMode();
    else if (this.reading && this.kind !== 'cradle') void this.film(++this.filming);
  }

  private leaveMode(): void {
    this.setMode('barcode');
    this.notice(0);
    if (this.kind !== 'cradle') return;
    this.cradleMode = 'barcode';
    this.notice(0);
  }

  private hostGone(): void {
    this.held.host = false;
  }

  scan(text: string, codeType: number): void {
    this.subject = text;
    this.sleeping = false;
    if (this.away) {
      this.beep(ERROR);
      return this.changed();
    }
    if (!this.reading || this.mode !== 'barcode') return this.press();
    this.flash();
    this.beep(DECODE);
    this.deliverScan(new TextEncoder().encode(text), codeType);
  }

  /** Reads a capture box, when signature capture is on: format, type, length, then the picture. */
  async signature(): Promise<void> {
    this.sleeping = false;
    if (this.away || !this.reading || this.mode !== 'barcode' || this.kind !== 'cradle' && this.live.get(SIGNATURE_CAPTURE)?.value !== 1) return this.press();
    const picture = await photograph({ width: 400, height: 100, subject: 'SIGNED', light: true, aim: false });
    this.flash();
    this.beep(DECODE);
    this.deliverBox(picture);
  }

  private deliverBox(picture: Uint8Array): void {
    this.deliverScan(Uint8Array.from([1, 8, 0, 0, ...be16(picture.length), ...picture]), SIGNATURE);
  }

  private deliverScan(data: Uint8Array, codeType: number): void {
    const long = data.length > 255 * SCAN_CHUNK;
    const chunk = long ? LONG_CHUNK : SCAN_CHUNK;
    const count = Math.max(1, Math.ceil(data.length / chunk));
    for (let index = 0; index < count; index++) {
      const part = data.subarray(index * chunk, (index + 1) * chunk);
      const head = long ? [count, index].flatMap(value => this.faults.highFirst ? be16(value) : be16(value).reverse()) : [count, index];
      for (const line of this.lines) this.input(line, long ? In.longScan : In.scan, [...head, part.length, codeType & 0xff, codeType >> 8, ...part]);
    }
  }

  /** A short pull of the trigger by hand. */
  press(): void {
    this.hold(true);
    setTimeout(() => this.hold(false), 150);
  }

  /** The trigger pulled or let go by hand. */
  hold(on: boolean): void {
    if (this.held.hand === on) return;
    if (on) {
      this.sleeping = false;
      this.flash();
    }
    if (!this.away) this.pull('hand', on);
  }

  private async still(): Promise<void> {
    this.busy = true;
    clearTimeout(this.limit);
    const { drip } = this.faults;
    delete this.faults.drip;
    const relayed = this.kind === 'cradle';
    const [width, height] = relayed ? [640, 480] : [1280, 960];
    try {
      const [picture] = await Promise.all([
        photograph({ width, height, subject: this.subject, light: true, aim: false, grey: relayed }),
        sleep(EXPOSURE),
      ]);
      if (!this.reachable || this.mode !== 'image') return;
      this.transfer(IMAGE_ENDPOINT, headerOf(picture, width, height, ++this.taken));
      for (const part of parts(picture, drip ?? Infinity)) {
        this.transfer(IMAGE_ENDPOINT, part);
        if (drip) await sleep(5);
      }
      await sleep(AFTER);
      if (this.mode === 'image') this.leaveMode();
    } finally {
      this.busy = false;
    }
  }

  /** The cradle tells of a change at once, and the scanner when it has followed. */
  private relay(mode: Mode): void {
    if (mode === this.cradleMode) return;
    this.cradleMode = mode;
    this.notice(MODE_NAMES.indexOf(mode));
    const run = this.relays;
    setTimeout(() => {
      if (!this.reachable || run !== this.relays) return;
      this.setMode(mode);
      this.notice(MODE_NAMES.indexOf(mode));
    }, RADIO);
  }

  private async film(run: number): Promise<void> {
    while (run === this.filming) {
      const { light, aim } = this.state();
      const picture = await photograph({ width: 320, height: 240, subject: this.subject, light, aim });
      if (run !== this.filming) return;
      this.transfer(VIDEO_ENDPOINT, join([headerOf(picture, 320, 240, ++this.taken), picture]));
      await sleep(100);
    }
  }

  /** The cable is pulled: every link ends. New links work again. */
  unplug(): void {
    for (const line of this.lines) {
      for (const { timer } of line.unacknowledged) clearTimeout(timer);
      this.lines.delete(line);
      for (const listener of line.closed) listener();
    }
    for (const pipe of this.pipes) {
      pipe.open = false;
      this.pipes.delete(pipe);
      for (const { fail } of pipe.waiting.values()) fail(new DOMException('The device was disconnected.', 'NetworkError'));
    }
    this.hostGone();
    this.setMode('barcode');
    this.cradleMode = 'barcode';
    this.relays++;
  }

  /** An input report as it is given, whole or broken. */
  report(id: number, data: ArrayLike<number>): void {
    for (const line of this.lines) this.input(line, id, data);
  }

  /** Bytes on a bulk endpoint, in transfers of the usual size. */
  transfer(endpoint: number, data: Uint8Array): void {
    for (const pipe of this.pipes) {
      const queue = pipe.queued.get(endpoint) ?? [];
      pipe.queued.set(endpoint, queue);
      if (queue.length > 64) continue;
      queue.push(...parts(data, TRANSFER));
      const reader = pipe.waiting.get(endpoint);
      pipe.waiting.delete(endpoint);
      reader?.give(queue.shift()!);
    }
  }

  /** Adds or replaces an attribute until the next restart. */
  attribute(one: Known): void {
    this.live = new Map([...this.live, [one.id, one] as const].sort(([a], [b]) => a - b));
  }

  private setMode(mode: Mode): void {
    clearTimeout(this.limit);
    if (mode === 'image') {
      this.limit = setTimeout(() => this.leaveMode(), this.faults.timeout ?? IMAGE_LIMIT);
      delete this.faults.timeout;
    }
    if (mode === this.mode) return;
    this.mode = mode;
    const run = ++this.filming;
    if (mode === 'video' && this.pulled && this.reading && this.kind !== 'cradle') void this.film(run);
    this.changed();
  }

  private dark(): void {
    this.aiming = false;
    this.held.hand = this.held.host = false;
    this.flashing = false;
    clearTimeout(this.flashTimer);
    this.leds = { green: false, yellow: false, red: false };
    this.setMode('barcode');
  }

  get personality() { return this.kind; }

  set personality(kind: Personality) {
    this.kind = kind;
    const model = kind === 'cradle' ? CRADLE_MODEL : DOCUMENTS_MODEL;
    for (const table of [this.live, this.stored]) table.set(MODEL, { ...table.get(MODEL)!, value: model });
    this.setMode('barcode');
    this.cradleMode = 'barcode';
    this.relays++;
    this.changed();
  }

  asleep(on: boolean): void {
    this.sleeping = on;
    if (on) this.dark();
    this.changed();
  }

  outOfRange(on: boolean): void {
    this.away = on;
    if (on) {
      this.cradled = false;
      this.dark();
    }
    this.changed();
  }

  inCradle(on: boolean): void {
    this.cradled = on;
    if (on) {
      this.away = false;
      this.sleeping = false;
      this.beep(DECODE);
    }
    this.changed();
  }

  restart(): void {
    this.dark();
    this.live = new Map(this.stored);
    this.sleeping = false;
    this.reading = true;
    this.beep(POWER_UP);
    for (const line of this.lines) this.input(line, In.notice, [0x03]);
    this.changed();
  }
}
