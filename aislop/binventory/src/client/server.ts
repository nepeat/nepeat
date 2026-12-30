import { createServer, type QueryKey, type UseQueryOptions } from '@aislop/frontend/query';
import { messageOf } from '@aislop/frontend/events';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Activity } from '../shared/activity.js';
import type { Page } from '../shared/pages.js';
import type { HintMatch } from '../shared/hints.js';
import type { HistoryEvent, List, Thing } from '../shared/types.js';
import { api, NotFound, Refused, SAVED } from './api.js';
import { RETURNED } from './returns.js';
import { holdPlaces } from './wide/kept-place.js';

const server = createServer({ isGone: (error) => error instanceof NotFound });
export const { client, forget } = server;

export type Query<T> = UseQueryOptions<T, Error, T, QueryKey>;

const ASK_AGAIN_AFTER = [500, 2000, 5000];
/** Just loaded, so it is not loaded once more when it is shown. */
const FRESH = 1000;

const LIVE = 'live';
const live = { queryKey: [LIVE] };
const askAgain = (count: number, error: Error) => count < ASK_AGAIN_AFTER.length && !(error instanceof Refused);

/** What is saved. It is loaded again after every change, here or elsewhere, when the person comes back, and with every visit. */
const saved = <T>(key: QueryKey, load: () => Promise<T>): Query<T> => {
  const queryKey = [LIVE, ...key];
  return {
    queryKey, queryFn: load, staleTime: FRESH,
    // Nothing else says that what is on the screen is old by now.
    retry: (count: number, error: Error) => askAgain(count, error) && client.getQueryData(queryKey) !== undefined,
    retryDelay: (count: number) => ASK_AGAIN_AFTER[count] ?? 0,
  };
};

const NOTHING: Page<never> = { rows: [], total: 0 };
export interface Search {
  text: string;
  scanned?: boolean | undefined;
  oneOffs?: boolean | undefined;
  places?: boolean | undefined;
  except?: string | undefined;
}

const EVENTS = 50;
/** Loading it again brings back as many pages as are open. */
async function historyOf(load: typeof api.history | typeof api.disposals, activity: Activity, pages: number) {
  const events: HistoryEvent[] = [];
  for (let page = 1; page <= pages; page++) {
    const next = await load(events.at(-1)?.id, activity);
    events.push(...next);
    if (next.length < EVENTS) return { events, hasMore: false };
  }
  return { events, hasMore: true };
}

export const queries = {
  /** The same as `overview` with only the next places to count. */
  home: saved(['home'], api.home),
  overview: saved(['overview'], api.overview),
  thing: (code: string) => saved(['thing', code], () => api.detail(code)),
  loans: saved(['loans'], api.loans),
  types: saved(['types'], api.products),
  type: (id: number) => saved(['type', id], () => api.product(id)),
  thingsOfType: (id: number) => (pages: number) => saved(['type', id, 'things', pages], () => api.productThings(id, pages)),
  list: (list: List) => (pages: number) => saved(['list', list, pages], () => api.list(list, pages)),
  orders: (pages: number) => saved(['orders', pages], () => api.orders(pages)),
  search: ({ text, scanned, oneOffs, places, except }: Search) => (pages: number) =>
    saved(['search', text, { scanned, oneOffs, places, except }, pages], async (): Promise<Page<Thing>> =>
      text ? api.matches(text, pages, scanned, oneOffs, places, except) : NOTHING),
  hints: (text: string) => (pages: number) => saved(['hints', text, pages], async (): Promise<Page<HintMatch>> => text ? api.hints(text, pages) : NOTHING),
  history: (activity: Activity) => (pages: number) => saved(['history', activity, pages], () => historyOf(api.history, activity, pages)),
  disposals: (pages: number) => saved(['disposals', pages], () => historyOf(api.disposals, 'all', pages)),
};

const loadAgain = () => void server.refresh(live, true);
if (typeof addEventListener !== 'undefined') {
  addEventListener(SAVED, loadAgain);
  addEventListener(RETURNED, loadAgain);
}

/** With every visit to a page, because lists stay open from one page to the next. What this visit loads already is not asked twice. */
export const loadVisited = () => void client.refetchQueries({ ...live, type: 'active' }, { cancelRefetch: false });

let holding: (() => void) | undefined;

/**
 * For everything that shows what is saved. A load that fails in the background says nothing, because it is tried again
 * and what is there stays. `reload` is for a button, and says when it failed. With `keepsLast`, another query shows what
 * the one before it had until its own answer is there.
 */
export function useServer<T>(query: Query<T>, keepsLast = false) {
  const last = useRef<T | undefined>(undefined);
  const answer = server.useServer(keepsLast && last.current !== undefined ? { ...query, retry: askAgain } : query);
  const { error } = answer;
  const data = answer.data === undefined && keepsLast && !answer.gone ? last.current : answer.data;
  last.current = data;
  const [failure, setFailure] = useState<string>();
  const shown = useRef<T | undefined>(undefined);
  if (data !== shown.current) {
    // The page still shows what was there before. Of several parts that change at once, the first measures it.
    if (data !== undefined && shown.current !== undefined) holding ??= holdPlaces();
    shown.current = data;
  }
  useLayoutEffect(() => {
    holding?.();
    holding = undefined;
    setFailure(undefined);
  }, [data]);
  const reload = async () => {
    try {
      await client.fetchQuery({ ...query, staleTime: 0, retry: false });
      setFailure(undefined);
    } catch (problem) {
      setFailure(messageOf(problem));
    }
  };
  return { data, error: data === undefined ? error ? messageOf(error) : undefined : failure, reload };
}
