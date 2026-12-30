import { useRedaction } from './cover.js';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Card, Catalog, Key } from '../shared/types.js';
import { useMedia } from './hooks.js';
import { Icon } from './icons.js';
import { Sheet } from './pages.js';
import { label } from './rules.js';
import { Dialog } from './ui.js';

interface Row {
  id: string;
  card: Card;
  key: Key;
  skipped: boolean;
}

function review({ papers, queue }: Catalog, current?: Row) {
  const cards = new Map(papers.map(card => [card.id, card]));
  const rows: Row[] = [];
  const byId = new Map<string, Row>();
  function add(card: Card, key: Key, skipped: boolean) {
    const asked = current?.id === card.id && card.unsure.includes(current.key) ? current.key : key;
    const row = { id: card.id, card, key: asked, skipped };
    rows.push(row);
    byId.set(card.id, row);
  }
  for (const { id, key } of queue) {
    const card = cards.get(id);
    if (card && !byId.has(id)) add(card, key, false);
  }
  const count = rows.length;
  for (const card of papers) {
    if (card.unsure[0] && !byId.has(card.id)) add(card, card.unsure[0], true);
  }
  return { rows, count, byId, first: count ? rows[0] : undefined };
}

type Review = ReturnType<typeof review>;

function following(previous: Review, row: Row, current: Review) {
  const end = row.skipped ? previous.rows.length : previous.count;
  for (let i = previous.rows.indexOf(row) + 1; i < end; i++) {
    const next = current.byId.get(previous.rows[i]!.id);
    if (next && next.skipped === row.skipped) return next;
  }
  return current.first;
}

export function useReview(catalog: Catalog, reviewing: boolean, isCurrent: boolean, saves: number) {
  const [selection, select] = useState<{ id?: string }>();
  const [open, show] = useState(false);
  const columns = useMedia('(min-width: 40rem) and (min-height: 31rem), (min-width: 56rem)');
  const cursor = useRef<{ list: Review; row?: Row; selection?: typeof selection; saves: number } | undefined>(undefined);
  const list = useMemo(() => review(catalog, cursor.current?.row), [catalog]);
  const before = cursor.current ?? { list, saves };
  const old = before.row;
  const pick = (id?: string) => {
    show(false);
    select({ id });
  };
  if (!reviewing) cursor.current = { list, saves, selection };
  else if (isCurrent) {
    let row = list.first;
    if (selection && selection !== before.selection) {
      row = selection.id ? list.byId.get(selection.id) ?? list.first : list.first;
    } else if (old) {
      const same = list.byId.get(old.id);
      if (same && same.skipped === old.skipped && same.key === old.key) row = same;
      else if (saves === before.saves && document.querySelector('.check [data-draft]') && catalog.papers.some(p => p.id === old.id)) row = old;
      else row = following(before.list, old, list);
    }
    cursor.current = { list: row && row === old ? before.list : list, row, selection, saves };
  }
  const question = cursor.current?.row;
  const next = question?.skipped ? () => pick(following(list, question, list)?.id) : undefined;
  const menu = !columns && !!list.rows.length && <button class="min-h-touch! w-touch p-0 in-[.check-done]:absolute in-[.check-done]:top-[max(var(--inset-top),0.75rem)] in-[.check-done]:left-(--start)" aria-label="Unsure papers" aria-haspopup="dialog"
    onClick={() => show(true)}><Icon name="menu" /></button>;
  const rows = <ReviewList list={list} current={question} pick={pick} beside={columns} />;
  const panel = columns ? !!list.rows.length && rows : open && <Dialog title="Unsure" look="w-[min(22rem,100%-2rem)] flex-col open:flex [&>header]:mb-3 [&>header]:flex-none" close={() => show(false)}>{rows}</Dialog>;
  return { count: list.count, question, menu, panel, next, pick };
}

const height = 80;
const heading = 36;

const besides = 'fixed top-[max(var(--inset-top),var(--page-top,0px))] bottom-[var(--page-bottom,var(--bar))] left-[var(--rail-left,var(--rail))] z-5 w-(--review) border-r border-line pb-(--foot) ' +
  'desk:relative desk:inset-auto desk:z-3 desk:col-[2/-1] desk:row-start-2';
const row = 'absolute w-full rounded-none px-3 py-2 text-base';

/** `beside`: it stands beside the question, and not in a dialog. */
function ReviewList({ list: { rows, count }, current, pick, beside }: { list: Review; current?: Row; pick: (id: string) => void; beside: boolean }) {
  const { hide } = useRedaction();
  const scroller = useRef<HTMLElement>(null);
  const [range, setRange] = useState<[number, number]>([0, 16]);
  const index = current ? rows.indexOf(current) : -1;
  const top = (i: number) => i * height + (i >= count && count < rows.length ? heading : 0);
  useLayoutEffect(() => {
    const el = scroller.current!;
    const update = () => {
      const start = Math.max(0, Math.floor(el.scrollTop / height) - 4);
      const end = Math.ceil((el.scrollTop + el.clientHeight) / height) + 4;
      setRange(old => old[0] === start && old[1] === end ? old : [start, end]);
    };
    const reveal = () => {
      if (!el.clientHeight) return;
      if (index >= 0) {
        const y = top(index);
        if (y < el.scrollTop) el.scrollTop = y;
        else if (y + height > el.scrollTop + el.clientHeight) el.scrollTop = y + height - el.clientHeight;
      }
      update();
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(el);
    el.addEventListener('scroll', update);
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', update);
    };
  }, [index, count, rows.length, current?.id]);
  return <aside class={`review-list overflow-y-auto overscroll-contain bg-surface [scrollbar-width:thin] ${beside ? besides : 'max-h-[min(76dvh,100dvh-8rem)] rounded-md'}`} ref={scroller} aria-label="Unsure papers">
    <div class="relative" style={{ height: `${top(rows.length)}px` }}>
      {count < rows.length && <h2 class={`${row} flex items-center bg-ground text-quiet`} style={{ top: `${count * height}px`, height: `${heading}px` }}>Skipped</h2>}
      {rows.slice(...range).map(({ id, card, key }, offset) =>
        <button key={id} class={`${row} justify-start gap-3 border-b border-line bg-surface text-left -outline-offset-[3px] hover:bg-fill aria-[current=true]:bg-fill aria-[current=true]:shadow-[inset_4px_0_var(--label)] [&>.sheet]:w-10 [&>.sheet]:flex-none`} style={{ top: `${top(range[0] + offset)}px`, height: `${height}px` }}
          aria-current={id === current?.id ? 'true' : undefined} aria-label={`${hide(card.title, true)}, ${label(key)}`}
          onClick={() => pick(id)}>
          <Sheet doc={card} cover={card} />
          <span class="min-w-0"><b class="line-clamp-2 font-semibold wrap-anywhere">{hide(card.title)}</b><small class="mt-0.5 block font-medium">{label(key)}</small></span>
        </button>)}
    </div>
  </aside>;
}
