import { createStore } from '@aislop/frontend/store';
import type { RackView, Thing } from '../shared/types.js';
import { api } from './api.js';
import { messageOf } from './hooks.js';
import type { Proposal, Review, ScanResult } from './rack-review.js';

/** One photo of a rack, from the file to the saved places. What is in `review` was true when the photo was read, and the server refuses it when that has changed. */
export interface RackScan {
  step: 'reading' | 'level' | 'review' | 'failed';
  progress: number;
  /** The photo, and what was found on it so far. */
  picture?: { src: string; boxes: Proposal[] };
  /** What it can be the lowest level of. */
  levels: Thing[];
  review?: Review;
  /** The bins whose move waits for another day. */
  later: ReadonlySet<string>;
  selected?: string;
  isAdjusting: boolean;
  isBusy: boolean;
  error?: string;
}

/**
 * 1. `start` reads the labels. It returns what calls that off.
 * 2. `choose` says which level it is, when no label of a level was found.
 * 3. `correct` and `putOff` change what will be saved.
 * 4. `save` sends it. When that fails, the review stays, and the same request goes out again unless something was changed.
 */
export function createRackScan(start: RackView, file: File) {
  const store = createStore<RackScan>()(() => ({
    step: 'reading', progress: 0, levels: [], later: new Set<string>(), isAdjusting: false, isBusy: false,
  }));
  const { getState: now, setState: set } = store;
  let result: ScanResult;
  let request = crypto.randomUUID();

  async function run(work: () => Promise<Partial<RackScan>>) {
    if (now().isBusy) return false;
    set({ isBusy: true, error: undefined });
    try {
      set({ ...await work(), isBusy: false });
      return true;
    } catch (failure) {
      set({ isBusy: false, error: messageOf(failure) });
      return false;
    }
  }
  /** Something else is saved from here on. */
  function change(next: Partial<RackScan>) {
    request = crypto.randomUUID();
    set(next);
  }

  return {
    store,
    start() {
      const controller = new AbortController();
      const { signal } = controller;
      let src: string | undefined;
      const picture = (image: Blob, boxes: Proposal[]) => ({ src: src ??= URL.createObjectURL(image), boxes });
      void import('./rack-review.js')
        .then(({ reviewRack }) => reviewRack(start, file, signal, (progress, image, boxes) => {
          if (!signal.aborted) set({ progress, picture: picture(image, boxes) });
        }))
        .then((read) => {
          if (signal.aborted) return;
          result = read;
          const { image, levels, review } = read;
          set({ levels, picture: picture(image, []), ...(review ? { step: 'review', review } : { step: 'level' }) });
        })
        .catch((failure: unknown) => {
          if (!signal.aborted) set({ step: 'failed', error: messageOf(failure) });
        });
      return () => {
        controller.abort();
        if (src) URL.revokeObjectURL(src);
      };
    },
    choose: (level: Thing | null) => run(async () => ({ step: 'review', review: await result.choose(level) })),
    select: (selected?: string) => set({ selected }),
    adjust: () => set(({ isAdjusting, selected, review }) => {
      const isKnown = review?.proposals.some(({ id }) => id === selected);
      return { isAdjusting: !isAdjusting, selected: isKnown ? selected : review?.proposals[0]?.id };
    }),
    correct: (proposals: Proposal[]) => change({ review: { ...now().review!, proposals } }),
    putOff(id: string) {
      const later = new Set(now().later);
      if (!later.delete(id)) later.add(id);
      change({ later });
    },
    /** Whether it is saved. */
    save: () => run(async () => {
      const { review, later } = now();
      const { rack, anchors, proposals, evidence } = review!;
      const bins = proposals.map(({ bin, ...place }) => ({
        ...place, ...evidence({ ...place, bin }), from: bin.parent, lastSeenAt: bin.lastSeenAt,
        ...(bin.parent !== place.level && later.has(bin.id) && { later: true }),
      }));
      await api.saveRack(rack.shelf.id, { base: rack.photos?.[0]?.photo ?? null, anchors, bins }, result.image, request);
      return {};
    }),
  };
}
