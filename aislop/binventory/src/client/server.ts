import { createServer, hashKey, type QueryKey, type UseQueryOptions } from '@aislop/frontend/query';
import { messageOf } from '@aislop/frontend/events';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Activity } from '../shared/activity.js';
import type { Page } from '../shared/pages.js';
import type { HintMatch } from '../shared/hints.js';
import type { ActivityEvent, List, Thing } from '../shared/types.js';
import { api, NoConnection, NotFound, Refused, SAVED } from './api.js';
import { RETURNED } from './returns.js';
import { currentVisit } from './router.js';
import { holdPlaces } from './wide/kept-place.js';

const server = createServer({ isGone: (error) => error instanceof NotFound });
export const { client, forget } = server;

export type Query<T> = UseQueryOptions<T, Error, T, QueryKey>;

const ASK_AGAIN_AFTER = [500, 2000, 5000];
/** Just loaded, so it is not loaded once more when it is shown. */
const FRESH = 1000;

const LIVE = 'live';
const live = { queryKey: [LIVE] };
const askedOn = new WeakMap<QueryKey, number>();
/** For a form that saves and then loads by itself, together with its empty fields. */
const ON_RETURN = 'on return';
const askAgain = (count: number, error: Error) => count < ASK_AGAIN_AFTER.length && !(error instanceof Refused);

/** What is saved. It is loaded again after every change, here or elsewhere, when the person comes back, and with every visit. */
export const saved = <T>(key: QueryKey, load: () => Promise<T>, when = LIVE): Query<T> => {
  const queryKey = [when, ...key];
  return {
    queryKey, staleTime: FRESH,
    queryFn: ({ queryKey: cachedKey }) => {
      askedOn.set(cachedKey, currentVisit());
      return load();
    },
    // Nothing else says that what is on the screen is old by now.
    retry: (count: number, error: Error) => askAgain(count, error) && client.getQueryData(queryKey) !== undefined,
    retryDelay: (count: number) => ASK_AGAIN_AFTER[count] ?? 0,
  };
};

/** What is private, or must not be from before. Each place loads its own, so that it is never shown from an earlier visit, and it goes with the place. */
export const own = <T>(key: QueryKey, load: () => Promise<T>) => (place: number): Query<T> => ({ ...saved([...key, { place }], load), gcTime: 0 });

const ANSWER_WITHIN = 8000;
const late = (after: number) => new Promise<never>((_, reject) => setTimeout(() => reject(new NoConnection('No answer.')), after));

const NOTHING: Page<never> = { rows: [], total: 0 };
export interface Search {
  text: string;
  tag?: string | undefined;
  scanned?: boolean | undefined;
  oneOffs?: boolean | undefined;
  places?: boolean | undefined;
  except?: string | undefined;
}

const EVENTS = 50;
/** Loading it again brings back as many pages as are open. */
async function historyOf(load: typeof api.history | typeof api.disposals, activity: Activity, pages: number) {
  const events: ActivityEvent[] = [];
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
  /** With its history in pages. */
  thingPages: (code: string) => (pages: number) => saved(['thing', code, pages], () => api.detail(code, pages)),
  loans: saved(['loans'], api.loans),
  dates: saved(['dates'], api.dates),
  pace: saved(['pace'], api.pace),
  suggestions: saved(['suggestions'], api.suggestions),
  tags: saved(['tags'], api.tags),
  attributes: saved(['attributes'], api.attributes),
  scripts: saved(['scripts'], api.scripts),
  session: saved(['session'], api.session),
  account: own(['account'], api.account),
  assistants: own(['assistants'], api.assistants),
  household: own(['household'], api.household),
  removedPeople: own(['household', 'removed'], api.removedPeople),
  ownSignIn: own(['household', 'sign-in'], api.ownSignIn),
  invites: (limit: number, onlyOpen: boolean) => own(['invites', limit, onlyOpen], () => api.invites(limit, onlyOpen)),
  labelPairs: own(['label pairs'], api.labelPairs),
  recentLabels: (printed: string) => own(['recent labels', printed], api.recentLabels),
  /** Printers say more about themselves without anything being saved. One slow answer must not hold up the next for long. */
  zebras: { ...saved(['zebras'], () => Promise.race([api.zebras(), late(ANSWER_WITHIN)])), refetchInterval: 4000 },
  types: saved(['types'], api.products),
  type: (id: number) => saved(['type', id], () => api.product(id)),
  manualsOfType: (id: number) => saved(['type', id, 'manuals'], () => api.productManuals(id)),
  thingsOfType: (id: number) => (pages: number) => saved(['type', id, 'things', pages], () => api.productThings(id, pages)),
  list: (list: List) => (pages: number) => saved(['list', list, pages], () => api.list(list, pages)),
  order: (id: number) => saved(['order', id], () => api.order(id)),
  /** Each visit has its own, so that none starts with what an earlier one saw. */
  orderToReceive: (id: number, visit: string, pending: () => string | undefined) => ({
    ...saved(['order', id, visit], async () => {
      const request = pending();
      return { ...await api.order(id, request), request };
    }, ON_RETURN),
    gcTime: 0,
  }),
  openReturns: saved(['open returns'], api.openReturns),
  pickLists: saved(['pick lists'], api.pickLists),
  pickList: (id: number) => saved(['pick list', id], () => api.pickList(id)),
  orders: (pages: number) => saved(['orders', pages], () => api.orders(pages)),
  ordersWith: (words: string) => (pages: number) => saved(['orders', pages, words], () => api.orders(pages, words)),
  invoices: saved(['invoices'], api.invoices),
  invoice: (paper: string) => saved(['invoice', paper], () => api.invoice(paper)),
  search: ({ text, scanned, oneOffs, places, except, tag }: Search) => (pages: number) =>
    saved(['search', text, { scanned, oneOffs, places, except, tag }, pages], async (): Promise<Page<Thing>> =>
      text || tag ? api.matches(text, pages, scanned, oneOffs, places, except, tag) : NOTHING),
  hints: (text: string) => (pages: number) => saved(['hints', text, pages], async (): Promise<Page<HintMatch>> => text ? api.hints(text, pages) : NOTHING),
  history: (activity: Activity) => (pages: number) => saved(['history', activity, pages], () => historyOf(api.history, activity, pages)),
  subjectHistory: (path: string) => (pages: number) => saved(['history', path, pages], () => api.subjectHistory(path, pages)),
  disposals: (pages: number) => saved(['disposals', pages], () => historyOf(api.disposals, 'all', pages)),
};

const loadAgain = () => void server.refresh(live, true);
if (typeof addEventListener !== 'undefined') {
  addEventListener(SAVED, () => {
    loadAgain();
    // What is on its way is from before, and must not be taken for the answer to a `reload` after the save.
    void client.cancelQueries({ queryKey: [ON_RETURN], predicate: ({ state }) => state.data !== undefined });
  });
  addEventListener(RETURNED, () => {
    loadAgain();
    void server.refresh({ queryKey: [ON_RETURN] }, true);
  });
}

/**
 * With every visit to a page, because lists stay open from one page to the next. What this visit loads already is not
 * asked twice, and the households of the person, which are on every page, do not change with a visit.
 */
export const loadVisited = () => void server.again({
  ...live, type: 'active',
  predicate: ({ queryKey }) => queryKey[1] !== queries.session.queryKey[1] && askedOn.get(queryKey) !== currentVisit(),
});

let holding: (() => void) | undefined;

/**
 * For everything that shows what is saved. A load that fails in the background says nothing, because it is tried again
 * and what is there stays. `reload` is for a button, and says when it failed. With `keepsLast`, another query shows what
 * the one before it had until its own answer is there. When the person `asked` for the other one, its first failure is said.
 */
export function useServer<T>(query: Query<T>, keepsLast: boolean | 'asked' = false) {
  const last = useRef<T | undefined>(undefined);
  const answer = server.useServer(keepsLast === true && last.current !== undefined ? { ...query, retry: askAgain } : query);
  const { error, loadedAt } = answer;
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
  }, [data]);
  useLayoutEffect(() => setFailure(undefined), [loadedAt]);
  const now = useRef<Query<T> | undefined>(undefined);
  useLayoutEffect(() => { now.current = query; });
  useLayoutEffect(() => () => { now.current = undefined; }, []);
  /** Waits for the next answer or the first failure. A save has asked already, and then it is the answer to that. */
  const reload = () => new Promise<void>((done) => {
    // An action can end after more was opened, or after its page was left.
    if (!now.current) return done();
    const { queryKey } = now.current;
    const hash = hashKey(queryKey);
    const cache = client.getQueryCache();
    let isWaiting = true;
    const end = (problem?: Error) => {
      isWaiting = false;
      stop();
      setFailure(problem && messageOf(problem));
      done();
    };
    const ask = () => void client.refetchQueries({ queryKey, exact: true });
    const stop = cache.subscribe((event) => {
      if (event.query.queryHash !== hash) return;
      if (event.type === 'removed' || (event.type === 'observerRemoved' && !event.query.getObserversCount())) end();
      if (event.type !== 'updated') return;
      const { action } = event;
      if (action.type === 'success') end();
      if (action.type === 'failed' || action.type === 'error') end(action.error);
      // It was called off, because something was saved. Most are asked for again right after that.
      if (action.type === 'setState') setTimeout(() => { if (isWaiting && client.getQueryState(queryKey)?.fetchStatus === 'idle') ask(); });
    });
    const state = client.getQueryState(queryKey);
    // One that failed waits before it tries again, and nobody should wait for that.
    if (state?.fetchStatus !== 'fetching' || state.fetchFailureCount) ask();
  });
  /** Does not take an answer that is on its way, for what changes without a save being announced. */
  const loadAnew = async () => {
    if (now.current) await client.cancelQueries({ queryKey: now.current.queryKey, exact: true });
    await reload();
  };
  return { data, error: answer.data === undefined && error ? messageOf(error) : failure, gone: answer.gone, reload, loadAnew };
}

let places = 0;
/** With every change of what is `wanted` it is asked anew, and never answered by what was asked before. */
export function useOwn<T>(query: (place: number) => Query<T>, keepsLast?: 'asked', wanted: string | boolean = true) {
  const asked = useRef<{ place: number; wanted: string | boolean }>({ place: 0, wanted: false }).current;
  if (wanted && wanted !== asked.wanted) asked.place = ++places;
  asked.wanted = wanted;
  return useServer({ ...query(asked.place), enabled: !!wanted }, keepsLast);
}

/**
 * For a form, and for what is private: loaded when it opens, never again while it is open, so that nothing changes under
 * the person, and gone when it closes. Nothing is asked for without a `load`, and with one again it is asked anew.
 * `reload` is for when the form itself asks.
 */
export function useOnce<T>(key: QueryKey, load: (() => Promise<T>) | false | undefined) {
  const asked = useRef({ times: 0, isWanted: false }).current;
  if (load && !asked.isWanted) asked.times++;
  asked.isWanted = !!load;
  const { data, error, refetch } = server.useOwn<T, QueryKey>({
    queryKey: ['once', ...key, asked.times], queryFn: load || (() => Promise.reject(new Error())), enabled: !!load, staleTime: Infinity,
  });
  return { data, error: error ? messageOf(error) : undefined, reload: async () => void await refetch() };
}
