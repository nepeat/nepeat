import { useLayoutEffect, useState } from 'preact/hooks';
import type { StoreApi } from 'zustand/vanilla';

export { createStore } from 'zustand/vanilla';

/** The library brings a hook for React only. */
export function useStore<T>(store: Pick<StoreApi<T>, 'getState' | 'subscribe'>): T {
  const [state, show] = useState(() => store.getState());
  useLayoutEffect(() => {
    const update = () => show(() => store.getState());
    update();
    return store.subscribe(update);
  }, [store]);
  return state;
}
