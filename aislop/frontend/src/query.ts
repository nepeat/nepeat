import { hashKey, MutationCache, notifyManager, QueryCache, QueryClient, useQuery, type DefaultError, type QueryFilters, type QueryKey, type UseQueryOptions } from '@tanstack/preact-query';
import { useState } from 'preact/hooks';

export { CancelledError, hashKey, queryOptions, useMutation, useQueries, useQuery, type QueryKey, type UseQueryOptions } from '@tanstack/preact-query';

// At once and not a moment later, or what follows a save is drawn with what was there before it.
notifyManager.setScheduler(queueMicrotask);

/**
 * What an app keeps of its server, only in memory and only until its page is left. `isGone` says that something is not
 * there any more, so what was loaded of it before is not shown.
 */
export function createServer({ isGone, onSuccess }: {
  isGone: (error: unknown) => boolean; onSuccess?: (data: unknown, key: QueryKey) => void;
}) {
  /** What was loaded before the last saved change, until it is loaded again. */
  const behind = new Set<string>();
  const cache = new QueryCache({
    onSuccess: (data, { queryHash, queryKey }) => {
      behind.delete(queryHash);
      onSuccess?.(data, queryKey);
    },
    onError: (error, query) => {
      if (!query.getObserversCount()) cache.remove(query);
      // Or it would be back after the next error, which can be a lost connection.
      else if (isGone(error)) query.setState({ data: undefined });
    },
  });
  const changes = new MutationCache();
  const client = new QueryClient({
    queryCache: cache,
    mutationCache: changes,
    defaultOptions: {
      // Without a connection it should say so at once and not wait for one. Each app says itself when to load again.
      queries: { networkMode: 'always', retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
      mutations: { networkMode: 'always', gcTime: 0 },
    },
  });
  cache.subscribe(({ type, query }) => {
    if (type === 'removed') behind.delete(query.queryHash);
    // What is out of date or could not be loaded is not shown again when somebody returns to it.
    if (type === 'observerRemoved' && !query.getObserversCount() && (behind.has(query.queryHash) || query.state.error)) cache.remove(query);
  });

  /** An answer that is still on its way can be from before. The library would wait for it when it is the first. */
  function again(which: QueryFilters) {
    void client.cancelQueries(which);
    return client.refetchQueries({ ...which, type: 'active' });
  }

  /** After every change, saved or not. Nothing from before it is shown again. */
  function refresh(which: QueryFilters, saved = false) {
    client.removeQueries({ ...which, type: 'inactive' });
    if (saved) for (const { queryHash } of cache.findAll(which)) behind.add(queryHash);
    return again(which);
  }

  /** Forgets what is not on the screen, or all but what `keeps` names. */
  function forget(keeps?: (key: QueryKey) => boolean) {
    changes.clear();
    client.removeQueries(keeps ? { predicate: ({ queryKey }) => !keeps(queryKey) } : { type: 'inactive' });
  }

  /** Keeps what it has when loading it again fails, unless that is gone. What is not asked for is not there, also when another place has loaded it. */
  function useServer<T, K extends QueryKey>(query: UseQueryOptions<T, DefaultError, T, K>) {
    const answer = useQuery(query, client);
    const { data, error, isFetching, refetch } = answer;
    if (query.enabled === false) return { data: undefined, error: null, gone: false, isFetching: false, loadedAt: 0, refetch, retry: () => {} };
    const gone = !!error && isGone(error);
    return { data: gone ? undefined : data, error, gone, isFetching, refetch, get loadedAt() { return answer.dataUpdatedAt; }, retry: () => void refetch() };
  }

  let places = 0;
  /** Each place loads its own, which goes with it: large pictures, and what must not be shown from an earlier time. */
  function useOwn<T, K extends QueryKey>(query: UseQueryOptions<T, DefaultError, T, K>) {
    const [place] = useState(() => ++places);
    return useServer({ ...query, queryKey: [...query.queryKey, place], gcTime: 1000 } as unknown as UseQueryOptions<T, DefaultError, T, QueryKey>);
  }

  /** Whether it was loaded after the last saved change. */
  const isCurrent = ({ queryKey }: { queryKey: QueryKey }) => !behind.has(hashKey(queryKey));
  return { client, again, refresh, forget, isCurrent, useServer, useOwn };
}
