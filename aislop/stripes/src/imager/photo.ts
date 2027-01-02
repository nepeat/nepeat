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
  note?: (line: string) => void;
  changed?: () => void;
}

const AIM_IN_IMAGE_MODE = 300;
/** Wait for a picture, from the last bytes seen. */
const PATIENCE = 8000;
/** Without a frame for this long a hold has ended. A scanner that gives notices can leave out frames for longer. */
const SILENCE = 600;
const STALLED = 2000;
/** The notice of a release can overtake the frames of a short pull by this much. */
const GRACE = 400;
/** A picture that the scanner takes at the pull can follow its notice by this much. */
const REARM = 2500;
/** After a cancelled hold, frames of it may still come. */
const LATE_FRAMES = 300;
/** Image mode ends after 30 seconds unless set otherwise. Without notices the page cannot tell. */
const REFRESH = 25_000;
/** A scanner that leaves the mode this soon after it was set does not stay in it. */
const AT_ONCE = 500;
const TRIES = 3;
const MARK = 'stripes.photo';

interface Mark {
  /** The setting as it was. */
  aim?: number;
  /** Connections on which the scanner did not answer when it was to be put right. */
  silent?: number;
}

const markOf = (scanner: Scanner) => scanner.simulated ? `${MARK}.simulated` : MARK;

/** Kept while photo mode is on, for a page that is closed without leaving it. */
function mark(scanner: Scanner, old?: Mark): void {
  try {
    if (old) localStorage.setItem(markOf(scanner), JSON.stringify(old));
    else localStorage.removeItem(markOf(scanner));
  } catch { /* Without storage, the time limit of the scanner has to do. */ }
}

function marked(scanner: Scanner): Mark | undefined {
  try {
    return JSON.parse(localStorage.getItem(markOf(scanner)) ?? 'null') as Mark | null ?? undefined;
  } catch {
    return {};
  }
}

/** Puts a scanner right that a page left in photo mode. Does nothing when none did. One that stays silent is given up after a few connections. */
export async function settlePhoto(scanner: Scanner): Promise<void> {
  const old = marked(scanner);
  if (!old) return;
  const aim = async () => {
    if (old.aim === undefined || !scanner.can.manage) return;
    const now = (await scanner.getAttributes([AIM_IN_IMAGE_MODE])).get(AIM_IN_IMAGE_MODE);
    if (now && now.value !== old.aim) await write(scanner, { ...now, value: old.aim }, false);
  };
  await inTurn(scanner, async () => {
    for (const step of [() => scanner.mode('barcode'), () => scanner.trigger(false), () => scanner.aim(false), aim]) {
      try {
        await step();
      } catch (error) {
        if (error instanceof Refused) continue;
        const silent = (old.silent ?? 0) + 1;
        if (error instanceof Silent) mark(scanner, silent < TRIES ? { ...old, silent } : undefined);
        throw error;
      }
    }
    mark(scanner);
  });
}

type Timer = 'silence' | 'left' | 'stalled' | 'late' | 'refresh';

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
  /** In image mode: the scanner has said that the mode is over. */
  private over = false;
  /** In image mode: a picture has come, and the scanner has not said yet that the mode is over with it. */
  private ending = false;
  /** When the mode was last set, and how often in a row the scanner has left it at once. */
  private armed = 0;
  private bounces = 0;
  /** The hold by the page, until its commands are through. */
  private pressed: Promise<void> = Promise.resolve();
  private message?: string;
  private receiving?: PhotoState['receiving'];
  private waiting?: { done: (what: string) => void; fail: (error: Error) => void; timer?: ReturnType<typeof setTimeout> };
  private stop: (() => void)[] = [];
  private entering?: Promise<PhotoWay | undefined>;
  /** Counts up whenever photo mode begins or ends, so that what was under way can tell. */
  private entry = 0;
  private readonly timers = new Map<Timer, ReturnType<typeof setTimeout>>();

  constructor(private readonly scanner: Scanner, private readonly options: PhotoOptions = {}) {}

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
    this.bounces = 0;
    this.listen();
    try {
      const way = await inTurn(this.scanner, () => this.begin());
      if (entry !== this.entry) return undefined;
      this.way = way;
      this.armed = Date.now();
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
    mark(scanner, {});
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
        mark(scanner, { aim: old });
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
        else if (this.way === 'image') {
          this.cancel('left');
          this.after('stalled', PATIENCE, () => this.rearm());
        }
        this.changed();
      }),
      this.scanner.on('notice', ({ notice }) => {
        if (notice !== 'barcode-mode' && notice !== 'image-mode' && notice !== 'video-mode') return;
        this.noticed = true;
        if (notice === 'barcode-mode') this.left();
        else if (notice === `${this.way}-mode`) this.cancel('left');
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
    this.bounces = 0;
    if (this.byPage) return;
    if (this.cancel('left')) return void this.take('notice 10, ahead of the first frame');
    if (this.step === 'ready') void this.guard(() => this.press('hand'));
    this.after('silence', this.noticed ? STALLED : SILENCE, () => void this.take('the end of the frames'));
  }

  /** The scanner says that it reads barcodes again: the trigger was let go, a picture was taken, or a time limit has passed. */
  private left(): void {
    if (!this.way) return;
    this.over = true;
    if (this.step === 'taking' || this.byPage) return;
    if (this.step === 'aiming') return void this.take('notice 10');
    if (this.ending) {
      // The mode set after the picture came too early to last.
      this.ending = false;
      return void this.guard(() => this.arm());
    }
    const soon = Date.now() - this.armed < AT_ONCE;
    this.after('left', this.way === 'video' ? GRACE : REARM, () => this.bounce(soon));
  }

  private bounce(soon: boolean): void {
    this.bounces = soon ? this.bounces + 1 : 0;
    if (this.bounces < TRIES) this.rearm();
    else this.fail('The scanner keeps leaving photo mode');
  }

  private rearm(): void {
    this.receiving = undefined;
    this.note('Photo mode: the scanner left it without a picture');
    this.changed();
    void this.guard(() => this.arm());
  }

  /** Puts the scanner back into the mode that it waits in. */
  private async arm(): Promise<void> {
    const set = () => this.send(() => this.scanner.mode(this.way!));
    try {
      await set();
    } catch (error) {
      if (!(error instanceof Refused && error.status === 4)) throw error;
      await new Promise(resolve => setTimeout(resolve, LATE_FRAMES));
      await set();
    }
    // What the scanner said ahead of its answer was about the mode before.
    this.cancel('left');
    this.over = false;
    this.armed = Date.now();
    this.refresh();
  }

  private refresh(): void {
    this.after('refresh', REFRESH, () => {
      if (this.noticed) return;
      if (this.step === 'ready' && !this.timers.has('left') && !this.timers.has('stalled')) void this.guard(() => this.arm());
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
    this.cancel('left');
    this.step = 'taking';
    this.byPage = false;
    this.ending = false;
    this.changed();
    return this.guard(async () => {
      await this.pressed;
      if (pulled) await this.send(() => this.scanner.trigger(false));
      // Also where it waits in image mode, which may have passed its time limit unseen.
      await this.send(() => this.scanner.mode('image'));
      this.over = false;
      const picture = this.next();
      // It is awaited below; a command that fails first must not leave it unhandled.
      picture.catch(() => {});
      if (!await this.shoot()) return;
      this.note(`Photo pull ${this.pulls}: ${await picture}, ${Date.now() - from} ms after the release`);
      await this.release(true);
      this.ready();
      await this.arm();
    });
  }

  /** False when the scanner leaves the trigger to the hand. Over a serial port it does, unless its trigger mode is "host". */
  private async shoot(): Promise<boolean> {
    try {
      await this.send(() => this.scanner.trigger(true));
      return true;
    } catch (error) {
      if (!(this.way === 'image' && error instanceof Refused)) throw error;
      this.note(`Trigger 1: ${error.message}`);
    }
    clearTimeout(this.waiting?.timer);
    this.waiting = undefined;
    this.message = 'This scanner takes pictures only with its own trigger';
    this.ready();
    return false;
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
    waiting.timer = setTimeout(() => waiting.fail(new Error('No picture arrived')), PATIENCE);
  }

  private arrived({ format, data }: Pick<Picture, 'format' | 'data'>, by: string): void {
    const what = `${format}, ${data.length} bytes, ${by}`;
    this.receiving = undefined;
    this.message = undefined;
    this.bounces = 0;
    this.cancel('left');
    this.cancel('stalled');
    this.ending = this.way === 'image' && !this.over;
    const { waiting } = this;
    if (waiting) {
      this.waiting = undefined;
      clearTimeout(waiting.timer);
      waiting.done(what);
    } else if (this.way) {
      this.note(`Photo pull ${++this.pulls}: ${what}, sent by the scanner itself`);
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
    this.pressed = this.guard(async () => {
      await this.press('page');
      if (this.way === 'video') await this.send(() => this.scanner.trigger(true));
    });
    return this.pressed;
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
      await this.pressed;
      await this.release(true);
      await this.arm();
      this.after('late', LATE_FRAMES, () => { this.late = false; });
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
    this.late = this.over = this.ending = this.aimed = false;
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
      try {
        await backToBarcodes(this.scanner, [AIM_IN_IMAGE_MODE]);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        this.note(`Photo mode: ${error.message}`);
      }
      mark(this.scanner);
    });
  }
}
