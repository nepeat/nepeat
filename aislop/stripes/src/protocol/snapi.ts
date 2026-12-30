/** SNAPI over HID reports. PROTOCOL.md describes the reports and where each fact comes from. */
import { join, readBe16, text } from './bytes.js';
import { codeName } from './code-types.js';
import { Emitter } from './emitter.js';
import { IMAGE_ENDPOINT, PictureStream, pictureFormat, VIDEO_ENDPOINT } from './pictures.js';
import { answers, Command, Management, packetSizeRequest } from './rsm.js';
import { Refused, Silent, type Attribute, type BulkLink, type HidLink, type Mode, type Notice, type Scanner, type ScannerEvents } from './types.js';

export const VENDOR = 0x05e0;
export const SNAPI_PRODUCT = 0x1900;

export const Out = { ack: 0x01, aim: 0x02, mode: 0x03, beep: 0x04, led: 0x05, enable: 0x06, trigger: 0x0a, manage: 0x0d } as const;
export const In = { status: 0x21, scan: 0x22, notice: 0x24, longScan: 0x26, manage: 0x27 } as const;

export const MANAGE_SIZE = 31;
const CHUNK = MANAGE_SIZE - 3;
const FIRST = 0x40;
const MORE = 0x80;
const MORE_BACK = 0x10;

const MODES: Record<Mode, number> = { barcode: 0, image: 1, video: 2 };
const NOTICES: Record<number, Notice> = {
  0x01: 'decode', 0x03: 'power-up', 0x07: 'parameter-error', 0x08: 'parameter-stored', 0x0a: 'defaults',
  0x0f: 'number-expected', 0x10: 'barcode-mode', 0x11: 'image-mode', 0x12: 'video-mode',
};

/** A management message as the data of reports 0x0d: flags, length of the whole message, up to 28 bytes. */
export function splitManagement(message: Uint8Array): Uint8Array[] {
  const reports: Uint8Array[] = [];
  for (let at = 0; at < message.length; at += CHUNK) {
    const report = new Uint8Array(MANAGE_SIZE);
    report[0] = (at === 0 ? FIRST : 0) | (at + CHUNK < message.length ? MORE : 0);
    report[1] = message.length >> 8;
    report[2] = message.length & 0xff;
    report.set(message.subarray(at, at + CHUNK), 3);
    reports.push(report);
  }
  return reports;
}

interface ScanPart {
  count: number;
  index: number;
  codeType: number;
  data: Uint8Array;
}

export function scanPart(reportId: number, data: Uint8Array): ScanPart {
  if (reportId === In.scan) {
    if (data.length < 5 || data.length < 5 + data[2]!) throw new Error('Broken scan report');
    return { count: data[0]!, index: data[1]!, codeType: data[3]! | data[4]! << 8, data: data.slice(5, 5 + data[2]!) };
  }
  if (data.length < 7 || data.length < 7 + data[4]!) throw new Error('Broken scan report');
  // The two open implementations disagree on the byte order of count and index. Fewer than 256 parts tell it apart.
  const little = data[1] === 0 && data[0] !== 0;
  const number = (at: number) => little ? data[at]! | data[at + 1]! << 8 : readBe16(data, at);
  return { count: number(0), index: number(2), codeType: data[5]! | data[6]! << 8, data: data.slice(7, 7 + data[4]!) };
}

export class SnapiScanner implements Scanner {
  readonly protocol = 'snapi';
  readonly can = { manage: false, control: true, pictures: false };
  private readonly events = new Emitter<ScannerEvents>();
  private readonly management = new Management(message => this.exchange(message));
  private queue: Promise<unknown> = Promise.resolve();
  private status?: { command: number; done: (status: number) => void };
  private answer?: { request: Uint8Array; parts: Uint8Array[]; done: (message: Uint8Array) => void };
  private abort?: (error: Error) => void;
  /** A management request went unanswered. */
  private stale = false;
  private parts: ScanPart[] = [];
  private bulk?: BulkLink;
  closed = false;
  private readonly stop: (() => void)[];

  constructor(private readonly link: HidLink, private readonly patience = 3000) {
    this.stop = [
      link.onReport((id, data) => this.receive(id, data)),
      link.onClose(() => this.gone()),
    ];
  }

  get name() { return this.link.name; }
  get simulated() { return this.link.simulated; }

  /** Opens management. Without an answer the scanner still scans, and `can.manage` stays false. */
  async begin(): Promise<void> {
    await this.management.begin();
    this.can.manage = true;
  }

  on: Scanner['on'] = (event, listener) => this.events.on(event, listener);

  private receive(id: number, data: Uint8Array): void {
    if (id !== In.status) void this.ack(id);
    if (!data.length) return;
    try {
      switch (id) {
        case In.status:
          if (this.status && data.length > 1 && this.status.command === data[0]) this.status.done(data[1]! & 0x0f);
          break;
        case In.scan:
        case In.longScan:
          this.scanned(scanPart(id, data));
          break;
        case In.notice:
          this.events.emit('notice', { notice: NOTICES[data[0]!] ?? 'unknown', code: data[0]! });
          break;
        case In.manage: {
          if (!this.answer) break;
          if (data.length < 2 || data[1]! > data.length - 2) {
            this.answer.parts = [];
            throw new Error('Broken management report');
          }
          this.answer.parts.push(data.slice(2, 2 + data[1]!));
          if (data[0]! & MORE_BACK) break;
          const message = join(this.answer.parts);
          this.answer.parts = [];
          if (answers(this.answer.request, message)) this.answer.done(message);
          break;
        }
      }
    } catch (error) {
      this.events.emit('fault', error as Error);
    }
  }

  /** A scanner whose report is not acknowledged reports a transmission error with its beeper. */
  private async ack(id: number): Promise<void> {
    try {
      await this.link.send(Out.ack, this.pad(Out.ack, [id, 1, 0]));
    } catch (error) {
      if (!this.closed) this.events.emit('fault', error as Error);
    }
  }

  private scanned(part: ScanPart): void {
    if (part.index === 0) this.parts = [];
    if (part.index !== this.parts.length || this.parts.some(({ codeType, count }) => codeType !== part.codeType || count !== part.count)) {
      this.parts = [];
      throw new Error('Part of a scan is missing');
    }
    this.parts.push(part);
    if (this.parts.length < part.count) return;
    const data = join(this.parts.map(one => one.data));
    this.parts = [];
    this.events.emit('scan', { at: Date.now(), codeType: part.codeType, codeName: codeName(part.codeType), data, text: text(data) });
  }

  private pad(reportId: number, data: ArrayLike<number>): Uint8Array {
    const padded = new Uint8Array(Math.max(this.link.outputSize(reportId) ?? 0, data.length));
    padded.set(data);
    return padded;
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  private async within<T>(what: string, start: (done: (value: T) => void) => void | Promise<void>): Promise<T> {
    if (this.closed) throw new Error('The connection is closed');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<T>((resolve, reject) => {
        this.abort = reject;
        timer = setTimeout(() => reject(new Silent(what)), this.patience);
        void Promise.resolve(start(resolve)).catch(reject);
      });
    } finally {
      clearTimeout(timer);
      this.abort = undefined;
    }
  }

  private async write(reportId: number, data: ArrayLike<number>): Promise<void> {
    try {
      const status = await this.within<number>(`report 0x${reportId.toString(16)}`, async done => {
        this.status = { command: reportId, done };
        await this.link.send(reportId, this.pad(reportId, data));
      });
      if (status !== 1) throw new Refused(reportId, status);
    } finally {
      this.status = undefined;
    }
  }

  private command(reportId: number, value: number): Promise<void> {
    return this.exclusive(() => this.write(reportId, [value]));
  }

  private exchange(message: Uint8Array): Promise<Uint8Array> {
    return this.exclusive(async () => {
      // Late answers come ahead of the answer to a new packet size request, and a scanner that restarted needs one.
      if (this.stale && message[2] !== Command.packetSize) await this.transfer(packetSizeRequest());
      return this.transfer(message);
    });
  }

  private async transfer(message: Uint8Array): Promise<Uint8Array> {
    const reports = splitManagement(message);
    let answer: Uint8Array | undefined;
    let arrived: ((message: Uint8Array) => void) | undefined;
    try {
      for (const [index, report] of reports.entries()) {
        // What comes ahead of the last report cannot be the answer.
        if (index === reports.length - 1) this.answer = { request: message, parts: [], done: got => { answer = got; arrived?.(got); } };
        try {
          await this.write(Out.manage, report);
        } catch (error) {
          if (!answer || !(error instanceof Silent)) throw error;
        }
      }
      const result = answer ?? await this.within<Uint8Array>('management', done => { arrived = done; });
      this.stale = false;
      return result;
    } catch (error) {
      if (error instanceof Silent) this.stale = true;
      throw error;
    } finally {
      this.answer = undefined;
    }
  }

  listAttributes() { return this.management.list(); }
  getTogether(ids: number[]) { return this.management.together(ids); }

  async getAttributes(ids: number[], progress?: (done: number, all: number) => void): Promise<Map<number, Attribute>> {
    const found = new Map<number, Attribute>();
    for (const [index, id] of ids.entries()) {
      const attribute = await this.management.get(id);
      if (attribute) found.set(id, attribute);
      progress?.(index + 1, ids.length);
    }
    return found;
  }

  setAttribute(attribute: Attribute, store: boolean, plain?: boolean) { return this.management.set([attribute], store, plain); }
  action(id: number, value: number) { return this.management.set([{ id, type: 'X', value }], false); }

  aim(on: boolean) { return this.command(Out.aim, Number(on)); }
  trigger(on: boolean) { return this.command(Out.trigger, Number(on)); }
  enable(on: boolean) { return this.command(Out.enable, Number(on)); }
  mode(mode: Mode) { return this.command(Out.mode, MODES[mode]); }

  attachPictures(link: BulkLink): void {
    if (this.closed) return void link.close().catch(() => {});
    this.bulk = link;
    this.can.pictures = true;
    for (const [endpoint, mode] of [[IMAGE_ENDPOINT, 'image'], [VIDEO_ENDPOINT, 'video']] as const) void this.watch(link, endpoint, mode);
  }

  private async watch(link: BulkLink, endpoint: number, mode: 'image' | 'video'): Promise<void> {
    const stream = new PictureStream(error => this.events.emit('fault', error));
    try {
      while (this.bulk === link) {
        for (const { header, data } of stream.push(await link.read(endpoint))) {
          this.events.emit('picture', { at: Date.now(), mode, format: pictureFormat(data), header, data });
        }
      }
    } catch (error) {
      if (!this.closed && this.bulk === link) {
        this.can.pictures = false;
        this.events.emit('fault', error as Error);
      }
    }
  }

  private gone(): void {
    if (this.closed) return;
    this.closed = true;
    for (const stop of this.stop) stop();
    this.abort?.(new Error('The connection is closed'));
    void this.bulk?.close().catch(() => {});
    this.bulk = undefined;
    this.events.emit('close', undefined);
  }

  async close(): Promise<void> {
    const bulk = this.bulk;
    this.bulk = undefined;
    this.gone();
    await bulk?.close().catch(() => {});
    await this.link.close();
  }
}
