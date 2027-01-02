/**
 * Image mode: the scanner takes and sends one picture each time its trigger is pulled, and then reads barcodes again.
 * So the page sets the mode anew whenever the scanner has left it. PROTOCOL.md has the recording that this follows.
 */
import { messageOf } from '@aislop/frontend/events';
import { Refused, type Scanner } from '../protocol/types.js';
import { backToBarcodes, inTurn } from './borrow.js';

export interface PhotoState {
  on: boolean;
  /** The scanner itself is in image mode, and not only its cradle. */
  ready: boolean;
  /** The button on the page has pulled the trigger. */
  taking: boolean;
  receiving?: { got: number; of: number };
  message?: string;
}

export interface PhotoOptions {
  /** A cradle tells of every change of mode as well, ahead of the scanner behind it. */
  behindCradle?: () => boolean;
  note?: (line: string) => void;
  changed?: () => void;
}

/** The scanner follows its cradle within 160 ms. */
const FOLLOWS = 600;
/** Until the next try with a scanner that is asleep or out of range. */
const RETRY = 2000;
/** The scanner leaves image mode after 30 seconds. Without a word of it by now, it is out of reach. */
const LIMIT = 32_000;
/** A scanner that leaves the mode sooner, without a picture, does not stay in it. */
const AT_ONCE = 200;
/** Wait for a picture, from the last bytes seen. */
const PATIENCE = 8000;

export class Photo {
  private on = false;
  private ready = false;
  private taking = false;
  private arming = false;
  /** When the scanner was last known to be in image mode. Unset while it is being set again. */
  private since?: number;
  /** Notices of image mode since it was last set. */
  private heard = 0;
  /** Counts up whenever image mode begins or ends, so that what was under way can tell. */
  private entry = 0;
  private message?: string;
  private receiving?: PhotoState['receiving'];
  private timer?: ReturnType<typeof setTimeout>;
  private patience?: ReturnType<typeof setTimeout>;
  private waiting?: (came: boolean) => void;
  private stop: (() => void)[] = [];

  constructor(private readonly scanner: Scanner, private readonly options: PhotoOptions = {}) {}

  get active() { return this.on; }

  snapshot(): PhotoState {
    const { on, ready, taking, receiving, message } = this;
    return { on, ready, taking, receiving, message };
  }

  private note(line: string): void { this.options.note?.(line); }
  private changed(): void { this.options.changed?.(); }
  private get answers() { return this.options.behindCradle?.() ? 2 : 1; }

  /** One command in its turn, and none once image mode has ended. */
  private send(run: () => Promise<void>): Promise<void> {
    const { entry } = this;
    return inTurn(this.scanner, () => entry === this.entry ? run() : Promise.reject(new Error('Image mode has ended')));
  }

  async enter(): Promise<void> {
    if (this.on) return;
    this.on = true;
    this.message = undefined;
    const entry = ++this.entry;
    this.stop = [
      this.scanner.on('notice', ({ notice }) => {
        if (notice === 'image-mode') this.confirmed();
        if (notice === 'barcode-mode') this.left();
      }),
      this.scanner.on('receiving', ({ mode, ...receiving }) => {
        if (mode !== 'image') return;
        this.receiving = receiving;
        this.patient();
        this.changed();
      }),
      this.scanner.on('picture', ({ mode, data }) => { if (mode === 'image') this.arrived(data.length); }),
      // It reads barcodes, so it has not heard of image mode.
      this.scanner.on('scan', () => { if (!this.arming) void this.guard(() => this.arm(true)); }),
      this.scanner.on('close', () => this.end()),
    ];
    this.changed();
    try {
      await this.arm(true);
    } catch (error) {
      if (entry !== this.entry) return;
      await this.leave().catch(() => {});
      throw error;
    }
  }

  async leave(): Promise<void> {
    this.message = undefined;
    if (!this.on) return;
    this.end();
    this.note('Image mode: off');
    try {
      await inTurn(this.scanner, () => backToBarcodes(this.scanner, []));
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
    }
  }

  private end(): void {
    this.entry++;
    this.on = this.ready = this.taking = this.arming = false;
    this.receiving = this.since = undefined;
    clearTimeout(this.timer);
    clearTimeout(this.patience);
    this.waiting?.(false);
    for (const stop of this.stop.splice(0)) stop();
    this.changed();
  }

  /** A failure ends image mode, unless it has ended already. */
  private async guard(run: () => Promise<void>): Promise<void> {
    const { entry } = this;
    try {
      await run();
    } catch (error) {
      if (entry !== this.entry) return;
      await this.leave().catch(() => {});
      this.message = messageOf(error);
      this.changed();
    }
  }

  /**
   * Sets image mode. A cradle does not pass on a mode that it has been given already, so a scanner that did not hear it
   * needs `again`: barcode mode first.
   */
  private async arm(again: boolean): Promise<void> {
    const { entry } = this;
    clearTimeout(this.timer);
    this.arming = true;
    this.since = undefined;
    try {
      if (again) await this.send(() => this.scanner.mode('barcode'));
      this.heard = 0;
      await this.send(() => this.scanner.mode('image'));
    } finally {
      if (entry === this.entry) this.arming = false;
    }
    if (entry !== this.entry || this.heard >= this.answers) return;
    if (this.answers === 1) return this.follow();
    this.timer = setTimeout(() => {
      if (this.ready) this.note('Image mode: only the cradle has answered');
      this.ready = false;
      this.changed();
      this.again(RETRY);
    }, FOLLOWS);
  }

  private again(after: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.guard(() => this.arm(true)), after);
  }

  private follow(): void {
    this.since = Date.now();
    this.again(LIMIT);
    if (!this.ready) this.note('Image mode: on');
    this.ready = true;
    this.changed();
  }

  private confirmed(): void {
    if (++this.heard === this.answers) this.follow();
  }

  /** The scanner has taken a picture, or its time limit of 30 seconds has passed. The cradle says so too. */
  private left(): void {
    if (this.arming || this.since === undefined) return;
    if (Date.now() - this.since < AT_ONCE) {
      this.since = undefined;
      return this.again(RETRY);
    }
    void this.guard(() => this.arm(false));
  }

  private arrived(bytes: number): void {
    this.note(`Picture: ${bytes} bytes`);
    if (this.since !== undefined) this.since = 0;
    this.message = this.receiving = undefined;
    clearTimeout(this.patience);
    this.waiting?.(true);
    this.changed();
  }

  /** Pulls the trigger for one picture. */
  async take(): Promise<void> {
    if (this.since === undefined || this.taking) return;
    this.taking = true;
    this.message = undefined;
    this.changed();
    await this.guard(async () => {
      const { entry } = this;
      const came = new Promise<boolean>(done => { this.waiting = done; });
      this.patient();
      try {
        await this.send(() => this.scanner.trigger(true));
        if (!await came && entry === this.entry) this.message = 'No picture arrived';
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        this.message = 'This scanner takes pictures only with its own trigger';
      } finally {
        clearTimeout(this.patience);
        this.waiting = undefined;
      }
      if (entry !== this.entry) return;
      await this.send(() => this.scanner.trigger(false)).catch(error => { if (!(error instanceof Refused)) throw error; });
      this.taking = false;
      this.changed();
    });
  }

  private patient(): void {
    clearTimeout(this.patience);
    this.patience = setTimeout(() => {
      this.receiving = undefined;
      this.waiting?.(false);
      this.changed();
    }, PATIENCE);
  }
}
