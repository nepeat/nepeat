/**
 * Photo mode: holding the scanner's trigger aims, letting go takes one picture.
 *
 * No scanner does that by itself. In video mode it films while the trigger is held and is back in barcode mode at the
 * release, so the page sees the hold as frames and the release as a notice or as their end. Then it asks for one picture:
 * image mode, trigger pulled, trigger released, video mode again. A scanner without video waits in image mode and takes
 * the picture at the pull. PROTOCOL.md says where each of these facts comes from.
 */
import { messageOf } from '@aislop/frontend/events';
import { SIGNATURE } from '../protocol/code-types.js';
import { Refused, Silent, type Picture, type Scan, type Scanner } from '../protocol/types.js';
import { write } from '../settings/settings.js';
import { backToBarcodes, borrowed, inTurn } from './borrow.js';
import { signaturePicture } from './signature.js';

/** The mode that the scanner waits in. */
export type PhotoWay = 'video' | 'image';

export interface PhotoState {
  way?: PhotoWay;
  aiming: boolean;
  /** Frames of this hold have come. */
  seeing: boolean;
  taking: boolean;
  /** The scanner has told of a change of its mode. */
  noticed: boolean;
  receiving?: { got: number; of: number };
  /** Why photo mode ended by itself. */
  message?: string;
}

export interface PhotoOptions {
  /** Wait for a picture, from the last bytes seen. */
  patience?: number;
  /** Without a frame for this long a hold has ended, on a scanner that gives no notices. */
  silence?: number;
  /** A notice can overtake the frames of a short pull by this much. */
  grace?: number;
  /** A picture that the scanner takes by itself can follow the notice by this much. */
  rearm?: number;
  note?: (line: string) => void;
  changed?: () => void;
}

const AIM_IN_IMAGE_MODE = 300;
/** A scanner that gives notices can leave out frames for longer. */
const STALLED = 2000;
/** Frames from before a change of mode may still come. */
const LATE_FRAMES = 300;
/** Image mode ends after 30 seconds unless set otherwise. Without notices the page cannot tell. */
const REFRESH = 25_000;
const BOUNCES = 3;
const BOUNCE_WINDOW = 10_000;
const MARK = 'stripes.photo';

/** Kept while photo mode is on, with the setting that it changed, for a page that is closed without leaving. */
function mark(old?: { aim?: number }): void {
  try {
    if (old) localStorage.setItem(MARK, JSON.stringify(old));
    else localStorage.removeItem(MARK);
  } catch { /* Without storage, the time limit of the scanner has to do. */ }
}

function marked(): { aim?: number } | undefined {
  try {
    return JSON.parse(localStorage.getItem(MARK) ?? 'null') as { aim?: number } | null ?? undefined;
  } catch {
    return {};
  }
}

/** Puts a scanner right that a page left in photo mode. Does nothing when none did. */
export async function settlePhoto(scanner: Scanner): Promise<void> {
  const old = marked();
  if (!old) return;
  await inTurn(scanner, async () => {
    await backToBarcodes(scanner, []);
    if (old.aim !== undefined && scanner.can.manage) {
      const now = (await scanner.getAttributes([AIM_IN_IMAGE_MODE])).get(AIM_IN_IMAGE_MODE);
      if (now && now.value !== old.aim) await write(scanner, { ...now, value: old.aim }, false);
    }
    mark();
  });
}

type Timer = 'silence' | 'left' | 'late' | 'refresh';

export class Photo {
  private way?: PhotoWay;
  private step: 'ready' | 'aiming' | 'taking' = 'ready';
  /** The hold is that of the button on the page. */
  private byPage = false;
  private aimed = false;
  private frames = 0;
  private since = 0;
  private pulls = 0;
  private noticed = false;
  private late = false;
  /** The scanner took a picture at the pull and has not said yet that the mode ended with it. */
  private ending = false;
  private message?: string;
  private receiving?: PhotoState['receiving'];
  private waiting?: { done: (what: string) => void; fail: (error: Error) => void; timer?: ReturnType<typeof setTimeout> };
  private bounces: number[] = [];
  private stop: (() => void)[] = [];
  private entering?: Promise<PhotoWay | undefined>;
  /** Counts up whenever photo mode begins or ends, so that what was under way can tell. */
  private entry = 0;
  private readonly timers = new Map<Timer, ReturnType<typeof setTimeout>>();
  private readonly patience: number;
  private readonly silence: number;
  private readonly grace: number;
  private readonly rearm: number;

  constructor(private readonly scanner: Scanner, private readonly options: PhotoOptions = {}) {
    ({ patience: this.patience = 8000, silence: this.silence = 600, grace: this.grace = 400, rearm: this.rearm = 2500 } = options);
  }

  get active() { return this.way !== undefined; }
  get holding() { return this.step === 'aiming'; }
  get taking() { return this.step === 'taking'; }

  snapshot(): PhotoState {
    return {
      way: this.way, aiming: this.holding, seeing: this.frames > 0, taking: this.taking, noticed: this.noticed,
      receiving: this.receiving, message: this.message,
    };
  }

  private note(line: string): void { this.options.note?.(line); }
  private changed(): void { this.options.changed?.(); }

  private after(name: Timer, ms: number, run: () => void): void {
    this.cancel(name);
    this.timers.set(name, setTimeout(() => {
      this.timers.delete(name);
      run();
    }, ms));
  }

  /** Says whether it was running. */
  private cancel(name: Timer): boolean {
    clearTimeout(this.timers.get(name));
    return this.timers.delete(name);
  }

  /** One command in its turn, and none once photo mode has ended. */
  private send(run: () => Promise<void>): Promise<void> {
    const { entry } = this;
    return inTurn(this.scanner, () => entry === this.entry ? run() : Promise.reject(new Error('Photo mode has ended')));
  }

  /** A failure ends photo mode, unless it has ended already. */
  private async guard(run: () => Promise<void>): Promise<void> {
    const { entry } = this;
    try {
      await run();
    } catch (error) {
      if (entry === this.entry) this.fail(messageOf(error));
    }
  }

  /** Undefined when photo mode was left again meanwhile. Throws Refused when the scanner takes neither picture mode. */
  enter(): Promise<PhotoWay | undefined> {
    if (this.way) return Promise.resolve(this.way);
    return this.entering ??= this.start();
  }

  private async start(): Promise<PhotoWay | undefined> {
    const entry = ++this.entry;
    this.noticed = false;
    this.message = undefined;
    this.bounces = [];
    this.listen();
    try {
      const way = await inTurn(this.scanner, () => this.begin());
      if (entry !== this.entry) return undefined;
      this.way = way;
      this.entering = undefined;
    } catch (error) {
      if (entry !== this.entry) return undefined;
      this.note(`Photo mode: ${messageOf(error)}`);
      this.end();
      const back = this.putBack().catch(() => {});
      if (!(error instanceof Silent)) await back;
      throw error;
    }
    this.note(`Photo mode: on, ${this.way === 'video' ? 'picture at the release' : 'picture at the pull'}`);
    this.refresh();
    this.changed();
    return this.way;
  }

  private async begin(): Promise<PhotoWay> {
    const { scanner } = this;
    mark({});
    // What a scanner films over a serial port is not read.
    if (scanner.protocol !== 'ssi') {
      try {
        await scanner.mode('video');
        return 'video';
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        this.note(`Video mode: ${error.message}`);
      }
    }
    await scanner.mode('image');
    // Nothing tells of the press here, so the aim is on all the time.
    if (scanner.can.manage) {
      const old = (await scanner.getAttributes([AIM_IN_IMAGE_MODE])).get(AIM_IN_IMAGE_MODE)?.value;
      if (typeof old === 'number') {
        mark({ aim: old });
        await borrowed(scanner).set([[AIM_IN_IMAGE_MODE, 1]]);
      }
    }
    await this.aim(true);
    return 'image';
  }

  /** Not every scanner takes it in every mode, and a picture does not need it. */
  private async aim(on: boolean): Promise<void> {
    try {
      await this.scanner.aim(on);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      this.note(`Aim ${Number(on)}: ${error.message}`);
    }
  }

  private listen(): void {
    this.stop = [
      this.scanner.on('picture', picture => {
        if (picture.mode === 'video') this.frame();
        else this.arrived(picture, 'by the picture interface');
      }),
      this.scanner.on('scan', scan => this.scanned(scan)),
      this.scanner.on('receiving', ({ mode, got, of }) => {
        if (mode !== 'image' || !this.way) return;
        this.receiving = { got, of };
        if (this.waiting) this.wait();
        else if (this.way === 'image') this.after('left', this.patience, () => this.bounce());
        this.changed();
      }),
      this.scanner.on('notice', ({ notice }) => {
        if (notice !== 'barcode-mode' && notice !== 'image-mode' && notice !== 'video-mode') return;
        this.noticed = true;
        if (notice === 'barcode-mode') this.left();
        else if (notice === `${this.way}-mode`) {
          this.late = false;
          this.cancel('left');
        }
        this.changed();
      }),
      this.scanner.on('close', () => {
        this.note('Photo mode: the connection ended');
        this.end();
      }),
    ];
  }

  private frame(): void {
    if (this.way !== 'video' || this.step === 'taking' || this.late) return;
    this.frames++;
    this.bounces = [];
    if (this.byPage) return;
    if (this.cancel('left')) return void this.take('notice 10, ahead of the first frame');
    if (this.step === 'ready') void this.guard(() => this.press('hand'));
    this.after('silence', this.noticed ? STALLED : this.silence, () => void this.take('the end of the frames'));
  }

  /** The scanner says that it reads barcodes again: the trigger was let go, or a time limit has passed. */
  private left(): void {
    if (!this.way || this.step === 'taking' || this.byPage || this.late) return;
    if (this.step === 'aiming') return void this.take('notice 10');
    if (this.ending) {
      // The mode set after the picture may have come too early to last.
      this.ending = false;
      return void this.guard(() => this.arm());
    }
    this.after('left', this.way === 'video' ? this.grace : this.rearm, () => this.bounce());
  }

  private bounce(): void {
    const now = Date.now();
    this.bounces = [...this.bounces.filter(at => now - at < BOUNCE_WINDOW), now];
    this.receiving = undefined;
    this.note('Photo mode: the scanner left it without a picture');
    if (this.bounces.length >= BOUNCES) this.fail('The scanner keeps leaving photo mode');
    else void this.guard(() => this.arm());
  }

  /** Puts the scanner back into the mode that it waits in. */
  private async arm(): Promise<void> {
    const way = this.way!;
    this.late = way === 'video';
    const set = () => this.send(() => this.scanner.mode(way));
    try {
      await set();
    } catch (error) {
      if (!(error instanceof Refused && error.status === 4)) throw error;
      await new Promise(resolve => setTimeout(resolve, LATE_FRAMES));
      await set();
    }
    if (this.late) this.after('late', LATE_FRAMES, () => { this.late = false; });
    this.refresh();
  }

  private refresh(): void {
    this.after('refresh', REFRESH, () => {
      if (this.noticed) return;
      if (this.step === 'ready' && !this.timers.has('left')) void this.guard(() => this.arm());
      else this.refresh();
    });
  }

  private async press(by: 'hand' | 'page'): Promise<void> {
    this.step = 'aiming';
    this.byPage = by === 'page';
    this.since = Date.now();
    this.note(`Photo pull ${++this.pulls}: held by ${by}`);
    this.changed();
    if (this.way === 'image') return;
    this.aimed = true;
    await this.send(() => this.aim(true));
  }

  private async release(pulled: boolean): Promise<void> {
    if (pulled) await this.send(() => this.scanner.trigger(false));
    if (!this.aimed) return;
    this.aimed = false;
    await this.send(() => this.aim(false));
  }

  private ready(): void {
    this.step = 'ready';
    this.byPage = false;
    this.frames = 0;
    this.receiving = undefined;
    this.changed();
  }

  private take(by: string): Promise<void> {
    if (this.step === 'ready') this.pulls++;
    const pulled = this.byPage && this.way === 'video';
    const held = this.step === 'aiming' ? Date.now() - this.since : 0;
    const from = Date.now();
    this.note(`Photo pull ${this.pulls}: let go, seen by ${by}, after ${held} ms and ${this.frames} frames`);
    this.cancel('silence');
    this.step = 'taking';
    this.byPage = false;
    this.changed();
    return this.guard(async () => {
      if (pulled) await this.send(() => this.scanner.trigger(false));
      if (this.way === 'video') await this.send(() => this.scanner.mode('image'));
      const picture = this.next();
      // It is awaited below; a command that fails first must not leave it unhandled.
      picture.catch(() => {});
      await this.send(() => this.scanner.trigger(true));
      this.note(`Photo pull ${this.pulls}: ${await picture}, ${Date.now() - from} ms after the release`);
      await this.release(true);
      this.ready();
      await this.arm();
    });
  }

  private next(): Promise<string> {
    return new Promise<string>((done, fail) => {
      this.waiting = { done, fail };
      this.wait();
    });
  }

  private wait(): void {
    const waiting = this.waiting!;
    clearTimeout(waiting.timer);
    waiting.timer = setTimeout(() => waiting.fail(new Error('No picture arrived')), this.patience);
  }

  private arrived({ format, data }: Pick<Picture, 'format' | 'data'>, by: string): void {
    const what = `${format}, ${data.length} bytes, ${by}`;
    this.receiving = undefined;
    const { waiting } = this;
    if (waiting) {
      this.waiting = undefined;
      clearTimeout(waiting.timer);
      waiting.done(what);
    } else if (this.way) {
      this.note(`Photo pull ${++this.pulls}: ${what}, sent by the scanner itself`);
      this.bounces = [];
      this.cancel('left');
      this.ending = true;
      if (this.way === 'image') void this.guard(() => this.arm());
    }
    this.changed();
  }

  /** A captured box comes as a scan. Nothing says that a picture could not. */
  private scanned(scan: Scan): void {
    if (!this.way) return;
    this.note(`Scan in photo mode: code type ${scan.codeType}, ${scan.data.length} bytes`);
    if (scan.codeType !== SIGNATURE) return;
    try {
      const picture = signaturePicture(scan);
      if (picture) this.arrived(picture, 'by a scan');
    } catch { /* The page shows this fault for every scan. */ }
  }

  /** The button on the page goes down. */
  hold(): Promise<void> {
    if (!this.way || this.step !== 'ready') return Promise.resolve();
    return this.guard(async () => {
      await this.press('page');
      if (this.way === 'video') await this.send(() => this.scanner.trigger(true));
    });
  }

  /** The button on the page is let go. Without `take` the hold ends with no picture. */
  letGo(take: boolean): Promise<void> {
    const held = this.step === 'aiming' && this.byPage;
    if (!this.way || !held && (this.step !== 'ready' || !take)) return Promise.resolve();
    if (take) return this.take('the page');
    this.note(`Photo pull ${this.pulls}: cancelled`);
    this.ready();
    if (this.way === 'image') return Promise.resolve();
    this.late = true;
    return this.guard(async () => {
      await this.release(true);
      await this.arm();
    });
  }

  private fail(message: string): void {
    this.note(`Photo mode: ${message}`);
    void this.leave().catch(error => this.note(`Photo mode: ${messageOf(error)}`));
    this.message = message;
    this.changed();
  }

  private end(): void {
    this.entry++;
    this.entering = undefined;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    clearTimeout(this.waiting?.timer);
    this.waiting?.fail(new Error('Photo mode has ended'));
    this.waiting = undefined;
    for (const stop of this.stop) stop();
    this.stop = [];
    this.way = undefined;
    this.late = this.ending = this.aimed = false;
    this.ready();
  }

  /** Every way out: trigger released, aim off, barcodes, and the changed setting as it was. */
  async leave(): Promise<void> {
    this.message = undefined;
    if (!this.stop.length) return this.changed();
    this.end();
    this.note('Photo mode: off');
    await this.putBack();
  }

  private putBack(): Promise<void> {
    return inTurn(this.scanner, async () => {
      await backToBarcodes(this.scanner, [AIM_IN_IMAGE_MODE]);
      mark();
    });
  }
}
