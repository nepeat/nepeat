import { createServer, queryOptions, type QueryKey, type UseQueryOptions } from '@aislop/frontend/query';
import type { AdminJob, Catalog } from '../shared/types.js';
import { api, Gone, memory } from './api.js';
import { messageOf } from './hooks.js';

const server = createServer({
  isGone: error => error instanceof Gone,
  onSuccess: (data, key) => { if (key[1] === 'catalog') meet((data as Catalog).profile); },
});
export const { client, isCurrent } = server;
export const descriptionDrafts = new Map<string, { base: { revision: string; value: string }; text: string }>();
memory.clear = () => {
  descriptionDrafts.clear();
  server.forget();
};
// Until nobody shows it any more. There is nothing to come back to.
client.setQueryDefaults(['upload'], { gcTime: 1000 });

let person: string | undefined;
/** Nothing of one person is there for the next. */
function meet(profile = 'local') {
  if (person !== undefined && person !== profile) {
    descriptionDrafts.clear();
    server.forget(key => key[1] === 'catalog');
  }
  person = profile;
}

function comeBack() {
  if (document.visibilityState !== 'visible') return;
  const isOpen = document.querySelector('dialog[open]');
  void server.again({ predicate: ({ queryKey: [of] }) => of === 'papers' || of === 'settings' || of === 'connections' || of === 'admin' && !isOpen });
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
  /** With the papers, because an order can be paired or deleted while this is open. */
  inventory: (id: string) => queryOptions({ queryKey: ['papers', 'inventory', id], queryFn: () => api.inventory(id) }),
  search: (words: string) => queryOptions({ queryKey: ['papers', 'search', words], queryFn: () => api.search(words), enabled: !!words }),
  deleted: queryOptions({ queryKey: ['papers', 'deleted'], queryFn: api.deleted }),
  removals: queryOptions({
    queryKey: ['papers', 'removals'], queryFn: api.removals,
    refetchInterval: ({ state: { data } }) => data?.pending || data?.files ? 1500 : false,
  }),
  /** `ready`: how many pages are read, because the others have no size and no text yet. */
  sizes: (id: string, ready: number, enabled = true) => queryOptions({
    queryKey: ['pages', id, 'sizes', ready], queryFn: () => api.sizes(id), placeholderData: own(id), enabled, ...page,
  }),
  text: (id: string, ready: number, enabled: boolean) => queryOptions({
    queryKey: ['pages', id, 'text', ready], queryFn: () => api.text(id), placeholderData: own(id), enabled, ...page,
  }),
  lines: (id: string, n: number) => queryOptions({ queryKey: ['pages', id, 'lines', n], queryFn: () => api.lines(id, n), ...page }),
  /** For `useOwn`. It stops loading when its page goes. Without lines the page is not read, so it is asked for again. `unread` is what the paper says about that. */
  layout: (path: string, unread: boolean, enabled: boolean) => queryOptions({
    queryKey: ['pages', path, 'layout', unread], queryFn: ({ signal }) => api.layout(path, signal), enabled,
    staleTime: ({ state }) => state.data?.lines ? Infinity : 0,
    placeholderData: own(path),
  }),
  /** How far the reading of an upload is. Only `adding.ts` asks. */
  upload: (job: string) => queryOptions({ queryKey: ['upload', job], queryFn: () => api.progress(job), enabled: false }),
  connections: queryOptions({ queryKey: ['connections'], queryFn: api.connections }),
  admin: queryOptions({ queryKey: ['admin'], queryFn: api.admin }),
  /** For `useOwn`. */
  estimate: (job?: AdminJob) => queryOptions({ queryKey: ['estimate', job], queryFn: () => api.adminJob(job!), enabled: !!job }),
};

/** After every decision, saved or not. */
export const refresh = (saved = false) => void server.refresh(papers, saved);

const worded = <T extends { error: Error | null }>(loaded: T) => ({ ...loaded, error: loaded.error ? messageOf(loaded.error) : undefined });
export const useServer = <T, K extends QueryKey>(query: UseQueryOptions<T, Error, T, K>) => worded(server.useServer(query));
export const useOwn = <T, K extends QueryKey>(query: UseQueryOptions<T, Error, T, K>) => worded(server.useOwn(query));
