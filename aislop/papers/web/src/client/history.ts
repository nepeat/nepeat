import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Card, Hit } from '../shared/types.js';
import { fromAddress, spelled, toAddress, type Ask, type Shape } from './asking.js';
import type { Match } from './cover.js';
import { dismissDialog, syncDialogs } from './ui.js';

export type View = 'time' | 'library' | 'unsure';
export type Selection = { id: string; passage?: Hit['passages'][number]; digital?: string };
/**
 * Where the browser's Back returns to. It stays when the page is loaded again. `ask` is what the library shows, and
 * `from` the page on which somebody began to type.
 */
type Spot = { view: View; selected?: Selection; unavailable?: boolean; ask?: Ask; from?: 'time' };
const spot = () => (history.state as { papers?: Spot } | null)?.papers;
export const unavailable: Spot = { view: 'time', unavailable: true };

type Covered = (text: string) => boolean;
function address({ view, selected, ask }: Spot, covered: Covered) {
  if (location.protocol === 'file:') return;
  if (!selected) return view === 'time' ? '/' : view === 'library' && ask ? `/library#${toAddress(ask, covered)}` : `/${view}`;
  const page = selected.passage?.page;
  return `/papers/${encodeURIComponent(selected.id)}${page ? `?page=${page}` : ''}`;
}
const here = () => location.pathname + location.search + location.hash;

export function destination(papers: Card[], match: Match | undefined, shape: Shape): Spot {
  const covered: Covered = text => !!match?.(text).length;
  const saved = spot();
  if (saved && (location.protocol === 'file:' || address(saved, covered) === here() || address(saved, () => false) === here())) {
    const id = saved.selected?.id;
    return id && !papers.some(p => p.id === id) ? unavailable : saved;
  }
  const path = location.pathname;
  const asked = new URLSearchParams(location.search).has('q') ? location.search : location.hash.slice(1);
  if (path === '/library' || path === '/' && new URLSearchParams(asked).get('q')) {
    return { view: 'library', ask: fromAddress(asked, papers, shape) };
  }
  if (path === '/unsure') return { view: 'unsure' };
  if (!path.startsWith('/papers/') || location.protocol === 'file:') return { view: 'time' };
  let id: string;
  try { id = decodeURIComponent(path.slice('/papers/'.length)); }
  catch { return unavailable; }
  const doc = papers.find(p => p.id === id);
  if (!doc) return unavailable;
  const page = Number(new URLSearchParams(location.search).get('page'));
  const passage = Number.isInteger(page) && page > 0 && page <= (doc.digitalPages ?? doc.pages) ? { page, text: '', places: [] } : undefined;
  return { view: 'time', selected: { id: doc.id, passage, digital: doc.digital } };
}

export function useDeskHistory({ place, ask, papers, match, inSheet, onStep, close }: {
  place: Spot; ask?: Ask; papers: Card[]; match?: Match; inSheet: boolean; onStep: () => void; close: () => void;
}) {
  const { view, selected } = place;
  const latest = useRef(onStep);
  latest.current = onStep;
  /** The next step takes the place of this one in the history. */
  const refines = useRef(false);
  const [dialogStep, returned] = useState(0);

  useLayoutEffect(() => {
    if (inSheet) return;
    const before = spot();
    const now: Spot = place.unavailable ? { view, selected } : ask ? { ...place, ask } : place;
    const url = address(now, text => !!match?.(text).length);
    const sameList = before?.view === view && JSON.stringify(before.ask && spelled(before.ask, papers, match)) === JSON.stringify(now.ask);
    const same = sameList && before.selected?.id === selected?.id && before.selected?.passage?.page === selected?.passage?.page;
    if (history.state?.dialogs && !same) return;
    const replace = !before || place.unavailable || refines.current && !same;
    const previous = before?.selected ? history.state.toList : 0;
    const toList = selected && sameList && previous !== undefined ? previous + Number(!replace) : undefined;
    const state = { papers: now, toList };
    if (replace) history.replaceState(state, '', url);
    else if (!same) history.pushState(state, '', url);
    else if (url && url !== here()) history.replaceState({ ...history.state, papers: now }, '', url);
    refines.current = false;
  }, [place, match, inSheet, dialogStep]);
  useLayoutEffect(() => {
    history.scrollRestoration = 'manual';
    function step() {
      if (dismissDialog()) {
        returned(n => n + 1);
        return;
      }
      latest.current();
    }
    window.addEventListener('popstate', step);
    syncDialogs();
    return () => window.removeEventListener('popstate', step);
  }, []);

  function back() {
    if (!selected) return;
    if (history.state?.toList) return history.go(-history.state.toList);
    refines.current = true;
    close();
  }
  return { refines, back };
}
