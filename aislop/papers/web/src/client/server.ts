import { hashKey, MutationCache, notifyManager, QueryCache, QueryClient, queryOptions, useQuery, type DefaultError, type QueryFilters, type QueryKey, type UseQueryOptions } from '@tanstack/preact-query';
import { useState } from 'preact/hooks';
import type { AdminJob, Catalog } from '../shared/types.js';
import { api, Gone, memory } from './api.js';
import { messageOf } from './hooks.js';

// At once and not a moment later, or what follows a save is drawn with what was there before it.
notifyManager.setScheduler(queueMicrotask);

/** What was loaded before the last saved decision, until it is loaded again. */
const behind = new Set<string>();
const cache = new QueryCache({
  onSuccess: (data, { queryHash, queryKey }) => {
    behind.delete(queryHash);
    if (queryKey[1] === 'catalog') meet((data as Catalog).profile);
  },
  onError: (_, query) => { if (!query.getObserversCount()) cache.remove(query); },
});
const decisions = new MutationCache();

/** Only in memory, and only until this page is left. */
export const client = new QueryClient({
  queryCache: cache,
  mutationCache: decisions,
  defaultOptions: {
    // Without a connection it should say so at once and not wait for one. `comeBack` loads again.
    queries: { networkMode: 'always', retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
    mutations: { networkMode: 'always', gcTime: 0 },
  },
});
cache.subscribe(({ type, query }) => {
  if (type === 'removed') behind.delete(query.queryHash);
  // What is out of date or could not be loaded is not shown again when somebody returns to it.
  if (type === 'observerRemoved' && !query.getObserversCount() && (behind.has(query.queryHash) || query.state.error)) cache.remove(query);
});
memory.clear = () => {
  decisions.clear();
  client.removeQueries({ type: 'inactive' });
};

let person: string | undefined;
/** Nothing of one person is there for the next. */
function meet(profile = 'local') {
  if (person !== undefined && person !== profile) {
    decisions.clear();
    client.removeQueries({ predicate: ({ queryKey }) => queryKey[1] !== 'catalog' });
  }
  person = profile;
}

/** An answer that is still on its way can be from before. The library would wait for it when it is the first. */
function again(which: QueryFilters) {
  void client.cancelQueries(which);
  void client.refetchQueries({ ...which, type: 'active' });
}

function comeBack() {
  if (document.visibilityState !== 'visible') return;
  const isOpen = document.querySelector('dialog[open]');
  again({ predicate: ({ queryKey: [of] }) => of === 'papers' || of === 'settings' || of === 'connections' || of === 'admin' && !isOpen });
  void client.refetchQueries({ queryKey: ['pages'], type: 'active', stale: true }, { cancelRefetch: false });
}
if (typeof document !== 'undefined') {
  let timer: ReturnType<typeof setTimeout>;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(comeBack, 100);
  };
  document.addEventListener('visibilitychange', soon);
  window.addEventListener('focus', soon);
  window.addEventListener('online', soon);
}

/** All that a decision can change. */
const papers = { queryKey: ['papers'] };
/** What is read on a page stays the same. */
const page = { staleTime: Infinity };
/** Keeps what there is of this one while more of it is loaded. */
const own = (id: string) => <T,>(before: T | undefined, query?: { queryKey: readonly unknown[] }) => query?.queryKey[1] === id ? before : undefined;

export const queries = {
  catalog: queryOptions({ queryKey: ['papers', 'catalog'], queryFn: api.catalog }),
  paper: (id?: string) => queryOptions({ queryKey: ['papers', 'paper', id], queryFn: () => api.detail(id!), enabled: !!id }),
  search: (words: string) => queryOptions({ queryKey: ['papers', 'search', words], queryFn: () => api.search(words), enabled: !!words }),
  deleted: queryOptions({ queryKey: ['papers', 'deleted'], queryFn: api.deleted }),
  /** `ready`: how many pages are read, because the others have no size and no text yet. */
  sizes: (id: string, ready: number, enabled = true) => queryOptions({
    queryKey: ['pages', id, 'sizes', ready], queryFn: () => api.sizes(id), placeholderData: own(id), enabled, ...page,
  }),
  text: (id: string, ready: number, enabled: boolean) => queryOptions({
    queryKey: ['pages', id, 'text', ready], queryFn: () => api.text(id), placeholderData: own(id), enabled, ...page,
  }),
  lines: (id: string, n: number) => queryOptions({ queryKey: ['pages', id, 'lines', n], queryFn: () => api.lines(id, n), ...page }),
  /** For `useOwn`. Without lines the page is not read, so it is asked for again. `unread` is what the paper says about that. */
  layout: (path: string, unread: boolean, enabled: boolean) => queryOptions({
    queryKey: ['pages', path, 'layout', unread], queryFn: () => api.layout(path), enabled,
    staleTime: ({ state }) => state.data?.lines ? Infinity : 0,
    placeholderData: own(path),
  }),
  connections: queryOptions({ queryKey: ['connections'], queryFn: api.connections }),
  admin: queryOptions({ queryKey: ['admin'], queryFn: api.admin }),
  /** For `useOwn`. */
  estimate: (job?: AdminJob) => queryOptions({ queryKey: ['estimate', job], queryFn: () => api.adminJob(job!), enabled: !!job }),
};

export const isCurrent = ({ queryKey }: { queryKey: QueryKey }) => !behind.has(hashKey(queryKey));

/** After every decision, saved or not. */
export function refresh(saved = false) {
  client.removeQueries({ ...papers, type: 'inactive' });
  if (saved) for (const { queryHash } of cache.findAll(papers)) behind.add(queryHash);
  again(papers);
}

/** Keeps what it has when loading it again fails, unless that is gone. */
export function useServer<T, K extends QueryKey>(query: UseQueryOptions<T, DefaultError, T, K>) {
  const { data, error, isFetching, refetch } = useQuery(query, client);
  const gone = error instanceof Gone;
  return { data: gone ? undefined : data, error: error ? messageOf(error) : undefined, gone, isFetching, retry: () => void refetch() };
}

let places = 0;
/** Each place loads its own, which goes with it: large pictures, and what must not be shown from an earlier time. */
export function useOwn<T, K extends QueryKey>(query: UseQueryOptions<T, DefaultError, T, K>) {
  const [place] = useState(() => ++places);
  return useServer({ ...query, queryKey: [...query.queryKey, place], gcTime: 1000 } as unknown as UseQueryOptions<T, DefaultError, T, QueryKey>);
}
