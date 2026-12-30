/** What the camera page does with the scanner. Every way out leaves it reading barcodes, aim and trigger off. */
import type { Mode, Scanner } from '../protocol/types.js';
import { borrowed, inTurn } from './borrow.js';

const VIEWFINDER = 324;
export const LIGHTS = [298, 361];

async function every(steps: (() => Promise<unknown>)[]): Promise<void> {
  let failure: unknown;
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

export class Camera {
  private used = false;
  private left = false;
  private abandon?: () => void;

  constructor(private readonly scanner: Scanner, private readonly patience = 8000) {}

  private run<T>(step: () => Promise<T>): Promise<T> {
    return inTurn(this.scanner, step);
  }

  private use<T>(step: () => Promise<T>): Promise<T> {
    return this.run(async () => {
      this.used = true;
      try {
        return await step();
      } catch (error) {
        await this.putBack().catch(() => {});
        throw error;
      }
    });
  }

  private putBack(): Promise<void> {
    return every([
      () => this.scanner.trigger(false),
      () => this.scanner.aim(false),
      () => this.scanner.mode('barcode'),
      () => borrowed(this.scanner).restore([VIEWFINDER]),
    ]);
  }

  aim(on: boolean) { return this.use(() => this.scanner.aim(on)); }
  trigger(on: boolean) { return this.use(() => this.scanner.trigger(on)); }

  mode(mode: Mode) {
    return this.use(async () => {
      await this.scanner.mode(mode);
      if (!this.scanner.can.manage) return;
      if (mode === 'video') await borrowed(this.scanner).set([[VIEWFINDER, 1]]);
      else await borrowed(this.scanner).restore([VIEWFINDER]);
    });
  }

  light(on: boolean) {
    return this.run(() => borrowed(this.scanner).set(LIGHTS.map(id => [id, Number(on)])));
  }

  /** Image mode, trigger, wait for the picture, back to barcodes. */
  take() {
    return this.use(async () => {
      let stop = () => {};
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await this.scanner.mode('image');
        if (this.left) return;
        const arrived = new Promise<void>((resolve, reject) => {
          stop = this.scanner.on('picture', picture => { if (picture.mode === 'image') resolve(); });
          this.abandon = resolve;
          timer = setTimeout(() => reject(new Error('No picture arrived')), this.patience);
        });
        arrived.catch(() => {});
        await this.scanner.trigger(true);
        await arrived;
      } finally {
        clearTimeout(timer);
        stop();
        this.abandon = undefined;
      }
      await this.putBack();
    });
  }

  /** For leaving the page. Does nothing to a scanner that was not used. */
  release(): Promise<void> {
    this.left = true;
    this.abandon?.();
    return this.run(() => every([
      () => this.used ? this.putBack() : Promise.resolve(),
      () => borrowed(this.scanner).restore(LIGHTS),
    ]));
  }
}
