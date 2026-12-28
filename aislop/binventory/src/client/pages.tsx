import { useLayoutEffect, useMemo, useState } from 'preact/hooks';
import { PAGE_SIZE, type Page } from '../shared/pages.js';
import { useAction, useLive } from './hooks.js';
import { LEAVING } from './router.js';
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
    <div class="list-more">
      <small role="status">{shown} of {total} shown</small>
      {shown < total && (
        <button type="button" disabled={busy} onClick={onMore}>
          Show {Math.min(PAGE_SIZE, total - shown)} more
        </button>
      )}
    </div>
  );
}

export function usePaged<T>(key: string, load: (pages: number) => Promise<Page<T>>, remember = true) {
  const pages = usePageCount(key, remember);
  const { data, error, reload } = useLive(async () => {
    const count = pages.current;
    return { key, count, ...await load(count) };
  }, [key]);
  const page = data?.key === key ? data : undefined;
  const { busy, run } = useAction();
  useListPosition(key, page?.count ?? 1, remember && !!page && page.total > PAGE_SIZE);
  const more = page && (
    <More shown={page.rows.length} total={page.total} busy={busy} onMore={() => run(async () => {
      pages.current = page.count + 1;
      await reload();
    })} />
  );
  return { rows: page?.rows, total: page?.total, error, more };
}

export function usePortion<T>(key: unknown, items: readonly T[], preview = PAGE_SIZE) {
  const [shown, setShown] = useState<{ key: unknown; count: number }>();
  const count = shown && shown.key === key ? shown.count : items.length > PAGE_SIZE ? PAGE_SIZE : preview;
  const rows = items.slice(0, count);
  const more = <More shown={rows.length} total={items.length} onMore={() => setShown({ key, count: count + PAGE_SIZE })} />;
  return { rows, more };
}
