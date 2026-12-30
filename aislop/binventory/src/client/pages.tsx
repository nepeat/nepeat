import { CancelledError } from '@aislop/frontend/query';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { PAGE_SIZE, type Page } from '../shared/pages.js';
import { useAction } from './hooks.js';
import { LEAVING } from './router.js';
import { client, useServer, type Query } from './server.js';
import { scrollerOf } from './wide/kept-place.js';

interface Position {
  pages?: Record<string, number>;
  tops?: Record<string, number>;
}

const position = () => (history.state as Position | null);

export function usePageCount(key: string, remember: boolean) {
  return useMemo(() => ({ current: (remember && position()?.pages?.[key]) || 1 }), [key, remember]);
}

export function useListPosition(key: string, pages: number, ready: boolean) {
  const kept = useMemo(() => ({ top: position()?.tops?.[key] }), [key]);
  useLayoutEffect(() => {
    if (!ready) return;
    const main = document.querySelector('main');
    const pane = location.pathname === '/scan' ? null : document.querySelector('.pane-list');
    const scroller = pane && !key.startsWith('thing:') ? pane : main && scrollerOf(main);
    if (kept.top && scroller) {
      scroller.scrollTop = kept.top;
      kept.top = undefined;
    }
    const save = () => {
      const state = position();
      history.replaceState({
        ...state, pages: { ...state?.pages, [key]: pages }, tops: { ...state?.tops, [key]: scroller?.scrollTop },
      }, '');
    };
    addEventListener(LEAVING, save);
    return () => removeEventListener(LEAVING, save);
  }, [key, pages, ready]);
}

interface MoreProps {
  shown: number;
  total: number;
  busy?: boolean;
  onMore: () => void;
}

export function More({ shown, total, busy, onMore }: MoreProps) {
  if (total <= PAGE_SIZE && shown >= total) return null;
  return (
    <div class="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 p-4 tabular-nums">
      <small role="status">{shown} of {total} shown</small>
      {shown < total && (
        <button type="button" disabled={busy} onClick={onMore}>
          Show {Math.min(PAGE_SIZE, total - shown)} more
        </button>
      )}
    </div>
  );
}

type Pages<T> = (pages: number) => Query<T>;

/** What has more pages. The next one is loaded before it is shown, so the list never goes away for it. */
export function usePages<T>(key: string, query: Pages<T>, remember = false) {
  const start = usePageCount(key, remember).current;
  const [opened, setOpened] = useState<{ key: string; pages: number }>();
  const pages = opened?.key === key ? opened.pages : start;
  const { data, error, reload } = useServer(query(pages));
  const { busy, error: failure, run } = useAction();
  const [asked, setAsked] = useState<string>();
  const here = useRef<string>(undefined);
  useLayoutEffect(() => {
    here.current = key;
    return () => void (here.current = undefined);
  }, [key]);
  const next = () => {
    setAsked(key);
    void run(async () => {
      while (here.current === key) {
        try {
          await client.fetchQuery({ ...query(pages + 1), retry: false });
          return setOpened({ key, pages: pages + 1 });
        } catch (problem) {
          // Something was saved meanwhile, so this answer would have been from before it.
          if (!(problem instanceof CancelledError)) throw problem;
        }
      }
    });
  };
  // Each has all pages before it too, so only the longest is kept.
  useEffect(() => {
    if (pages > 1) client.removeQueries({ queryKey: query(pages - 1).queryKey, exact: true, type: 'inactive' });
  }, [key, pages]);
  return { data, error: (asked === key ? failure : undefined) ?? error, reload, pages, busy, next };
}

export function usePaged<T>(key: string, query: Pages<Page<T>>, remember = true) {
  const { data: page, error, pages, busy, next } = usePages(key, query, remember);
  useListPosition(key, pages, remember && !!page && page.total > PAGE_SIZE);
  const more = page && <More shown={page.rows.length} total={page.total} busy={busy} onMore={next} />;
  return { rows: page?.rows, total: page?.total, error, more };
}

export function usePortion<T>(key: unknown, items: readonly T[], preview = PAGE_SIZE) {
  const [shown, setShown] = useState<{ key: unknown; count: number }>();
  const count = shown && shown.key === key ? shown.count : items.length > PAGE_SIZE ? PAGE_SIZE : preview;
  const rows = items.slice(0, count);
  const more = <More shown={rows.length} total={items.length} onMore={() => setShown({ key, count: count + PAGE_SIZE })} />;
  return { rows, more };
}
