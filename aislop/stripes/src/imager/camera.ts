/** What the camera page does with the scanner. Every way out leaves it reading barcodes, aim and trigger off. */
import type { Mode, Scanner } from '../protocol/types.js';
import { backToBarcodes, borrowed, every, inTurn } from './borrow.js';
import { Photo, type PhotoOptions } from './photo.js';

const VIEWFINDER = 324;
export const LIGHTS = [298, 361];

export class Camera {
  private used = false;
  readonly photo: Photo;

  constructor(private readonly scanner: Scanner, photo?: PhotoOptions) {
    this.photo = new Photo(scanner, photo);
  }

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

  private putBack() { return backToBarcodes(this.scanner, [VIEWFINDER]); }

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

  /** For leaving the page. Does nothing to a scanner that was not used. */
  async release(): Promise<void> {
    await Promise.all([
      this.photo.leave(),
      this.run(() => every([
        () => this.used ? this.putBack() : Promise.resolve(),
        () => borrowed(this.scanner).restore(LIGHTS),
      ])),
    ]);
  }
}
