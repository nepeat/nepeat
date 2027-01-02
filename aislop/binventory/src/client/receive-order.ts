import { createStore } from '@aislop/frontend/store';
import type { Lot } from '../shared/lots.js';
import type { OrderLine, ReceiveInput } from '../shared/orders.js';
import type { BinColor } from '../shared/types.js';
import { isUnitNumberOf, unitKey } from '../shared/units.js';
import { forAccount } from './account-storage.js';
import { api, Conflict, Refused } from './api.js';
import { messageOf } from './hooks.js';
import { keepPhotos, type TakenPhoto } from './label-photos.js';
import { startFlow, type Flow, type Update } from './receiving.js';

interface Unit {
  productId: number | null;
  typeName: string;
  vendor: string;
  model: string;
  partNumbers: string;
  identifiers: string;
  serialNumber: string;
  serialUnknown: boolean;
  assetTag: string;
}

type Booking = 'link' | 'asset' | number;

interface Delivery {
  bin?: { key: string; name: string; color: BinColor | null; parent?: string } | undefined;
  serial?: string;
  selected?: number;
  byQuantity?: boolean;
  entered?: { key: string; line: number; amount: string } | undefined;
  batch?: { line: number; lot: Lot } | undefined;
}

interface Draft {
  request: string;
  attempted?: Booking;
  chosen?: OrderLine['arrivals'][number]['type'];
  name?: string;
  place?: string;
  amount?: number;
  target?: string | null;
  checkedProduct?: string;
  unit: Unit;
  delivery?: Delivery;
}

export interface Receipt {
  step: 'editing' | 'checking' | 'duplicate' | 'saving' | 'refreshing' | 'failed' | 'summary';
  draft: Draft;
  choosing: boolean;
  taken?: string;
  error?: string;
  done: { id: string; booking: Booking }[];
}

const empty = (): Draft => ({
  request: crypto.randomUUID(),
  unit: {
    productId: null, typeName: '', vendor: '', model: '', partNumbers: '', identifiers: '',
    serialNumber: '', serialUnknown: false, assetTag: '',
  },
});

export function createReceipt(order: number, line?: number) {
  const key = forAccount(`receive:${order}:${line ?? 'delivery'}`);
  const kept = sessionStorage.getItem(key);
  const draft = kept ? JSON.parse(kept) as Draft : empty();
  if (kept && !draft.attempted) draft.request = crypto.randomUUID();
  const store = createStore<Receipt>()(() => ({ step: 'editing', draft, choosing: false, done: [] }));
  const { getState: now, setState: set } = store;
  let left = false;
  let pendingPhotos: TakenPhoto[] = [];

  function edit(change: Partial<Draft>) {
    if (left || busy(now())) return;
    const next = { ...now().draft, ...change };
    set({ step: 'editing', draft: next, taken: undefined, error: undefined });
    try {
      sessionStorage.setItem(key, JSON.stringify(next));
    } catch {
      set({ error: 'Cannot keep this form on this device. Check free storage before leaving.' });
    }
  }

  function delivery(change: Partial<Delivery>) {
    edit({ delivery: { ...now().draft.delivery, ...change } });
  }

  function closePicker() {
    delivery({ bin: undefined });
    set({ choosing: false });
  }

  function queued(flow: Flow) {
    const { entered, bin } = now().draft.delivery ?? {};
    if (bin && flow.jobs.some((job) => job.key === bin.key)) closePicker();
    if (entered && (flow.jobs.some((job) => job.key === entered.key) ||
      flow.checks.some((item) => item.key === entered.key) || flow.done.some((item) => item.key === entered.key))) {
      delivery({ entered: undefined, batch: undefined });
    }
  }

  function complete(id: string | null) {
    const { draft, done } = now();
    const next = empty();
    if (draft.name !== undefined) next.name = draft.name;
    if (draft.place) next.place = draft.place;
    sessionStorage.removeItem(key);
    pendingPhotos = [];
    set({
      draft: next, step: 'editing', taken: undefined, error: undefined,
      done: id ? [{ id, booking: draft.attempted! }, ...done.filter((one) => one.id !== id)] : done,
    });
  }

  async function save(
    { basis, reload, arrivals }: { basis: string; reload: () => Promise<void>; arrivals: OrderLine['arrivals'] },
    input: ReceiveInput | { link: string }, another = false, photos: TakenPhoto[] = [],
  ) {
    if (!line || left || busy(now())) return;
    const { draft } = now();
    set({ step: 'checking', error: undefined, taken: undefined });
    try {
      if (!basis) throw new Error('Refresh the order before receiving more.');
      if ('as' in input && input.as === 'asset' && !another) {
        for (const number of [input.serialNumber, ...input.identifiers ?? []]) {
          if (!number || !unitKey(number)) continue;
          const same = (await api.scan(number)).find((thing) => isUnitNumberOf(number, thing));
          if (left) return;
          if (same) {
            if (number === input.serialNumber && arrivals.some(({ id }) => id === same.id)) {
              sessionStorage.setItem(key, JSON.stringify({ ...draft, unit: { ...draft.unit, serialNumber: '' } }));
            }
            return set({ step: 'duplicate', taken: same.id });
          }
        }
      }
      const attempted: Booking = 'link' in input ? 'link' : input.as === 'asset' ? 'asset' : input.quantity;
      const pending = { ...draft, attempted };
      sessionStorage.setItem(key, JSON.stringify(pending));
      pendingPhotos = photos;
      set({ step: 'saving', draft: pending });
      if ('link' in input) {
        await api.link(order, line, input.link, draft.request, basis);
        if (!left) complete(input.link);
      } else {
        const received = await api.receive(order, line, input, draft.request, basis);
        await keepPhotos(received.id, photos);
        if (!left) complete(received.id);
      }
      if (left) return;
      set({ step: 'refreshing' });
      await reload();
      set({ step: 'editing' });
    } catch (error) {
      if (left) return;
      const check = now().step === 'saving' && (!(error instanceof Refused) || error instanceof Conflict);
      set({ step: 'failed', error: messageOf(error) });
      if (check) await reload();
    }
  }

  return {
    store, save, edit,
    visit: crypto.randomUUID(),
    pending: () => {
      const { draft } = now();
      return draft.attempted ? draft.request : undefined;
    },
    reconcile(request?: string, receipt?: string | null) {
      if (request !== now().draft.request || receipt === undefined || busy(now())) return;
      if (receipt && pendingPhotos.length) void keepPhotos(receipt, pendingPhotos);
      complete(receipt);
    },
    unit: (change: Partial<Unit>) => edit({ unit: { ...now().draft.unit, ...change } }),
    delivery, queued, closePicker,
    amount: (line: number, amount: string) => delivery({ entered: { key: crypto.randomUUID(), line, amount } }),
    finish: () => set({ step: 'summary' }),
    resume: () => set({ step: 'editing' }),
    end(update: Update, back: () => void) {
      let ended = false;
      return update((state) => {
        if (state.jobs.length || state.checks.length) return;
        Object.assign(state, startFlow());
        ended = true;
      }, () => {
        if (left) return;
        if (!ended) return set({ step: 'editing' });
        sessionStorage.removeItem(key);
        back();
      });
    },
    choose: (choosing: boolean) => set({ choosing }),
    fail: (error: string) => set({ step: 'failed', error }),
    leave: () => { left = true; },
  };
}

export const busy = ({ step }: Receipt) => step === 'checking' || step === 'saving' || step === 'refreshing';
