import { useEffect } from 'preact/hooks';
import { navigate } from '../router.js';

const ROWS = '.row, .branch a:not(.date-hint), .history a, .ticks input';
const LAYOUTS_WITH_A_LIST = '.desk-split, .desk-place, .desk-queue';
const FOLLOW_AFTER = 90;
/** A scanner that types presses Enter sooner than this after the last character. */
export const SCANNER_GAP = 100;
const NOT_TYPED_INTO = ['button', 'checkbox', 'file', 'radio', 'reset', 'submit'];

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);
const currentRow = () => find('.pane-list .row[aria-current], .pane-list .history a[aria-current]');

const isTypedInto = (target: HTMLElement) =>
  target.isContentEditable ||
  target instanceof HTMLTextAreaElement ||
  target instanceof HTMLSelectElement ||
  (target instanceof HTMLInputElement && !NOT_TYPED_INTO.includes(target.type));

function focusRow(row: HTMLElement) {
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'nearest' });
}

let claimed: { code?: string | undefined } | undefined;

/** Asks the next list that loads to take the focus, on the row of this code if it has one. */
export function claimFocus(code?: string) {
  claimed = { code };
}

/** Called by a list when its rows are there. */
export function takeFocus(pane: HTMLElement | null) {
  const rows = pane && [...pane.querySelectorAll<HTMLElement>('.row')];
  if (!claimed || !rows?.length) return;
  const { code } = claimed;
  claimed = undefined;
  const wanted = rows.find((row) => code && row.getAttribute('href')?.startsWith(`/${code}?`));
  focusRow(wanted ?? rows.find((row) => row.ariaCurrent) ?? rows[0]!);
}

/** Leaves the opened thing and shows only its list again. */
export function closeOpened() {
  const row = currentRow();
  find('.pane-list .pane-title a')?.click();
  row?.focus({ preventScroll: true });
}

function enterPage() {
  const main = find('main');
  if (!main) return;
  main.tabIndex = -1;
  main.focus();
}

function turnTree(row: HTMLElement, key: string): HTMLElement | null | undefined {
  const branch = row.closest('li')!;
  const fold = branch.querySelector<HTMLButtonElement>(':scope > .branch button');
  const isOpen = fold?.ariaExpanded === 'true';
  if (key === 'ArrowRight' && isOpen) return branch.querySelector<HTMLElement>('ul a');
  if (key === 'ArrowLeft' && !isOpen) return branch.parentElement?.closest('li')?.querySelector<HTMLElement>('a');
  fold?.click();
  return null;
}

function lookInOrOut(row: HTMLElement, key: string) {
  const link =
    key === 'ArrowRight'
      ? row.parentElement?.querySelector<HTMLElement>('.row-inside')
      : row.closest('.pane-list')?.querySelector<HTMLElement>('.pane-head .path li:last-child a');
  if (!link) return;
  const left = find<HTMLAnchorElement>('.pane-list .pane-title a');
  claimFocus(key === 'ArrowLeft' ? left?.pathname.slice(1) : undefined);
  link.click();
}

function neighbour(row: HTMLElement | null, key: string): HTMLElement | undefined {
  const group = row
    ? (row.closest<HTMLElement>('.pane') ?? row.closest<HTMLElement>('.rows, .ticks, .history'))
    : (find('.pane-list') ?? find('.pane'));
  const rows = [...(group?.querySelectorAll<HTMLElement>(ROWS) ?? [])];
  if (key === 'Home') return rows[0];
  if (key === 'End') return rows.at(-1);
  if (!row) return rows.find((each) => each.ariaCurrent) ?? rows[0];
  return rows[rows.indexOf(row) + (key === 'ArrowDown' ? 1 : -1)];
}

export function useKeys(search: { current: HTMLInputElement | null }) {
  useEffect(() => {
    let lastTyped = -Infinity;
    let following: ReturnType<typeof setTimeout> | undefined;

    const follow = (row: HTMLElement) => {
      clearTimeout(following);
      const pane = row.closest('.pane');
      if (!(row instanceof HTMLAnchorElement) || !pane) return;
      const isNextInList = pane.querySelector('[aria-current]') !== null;
      if (!isNextInList && !find(LAYOUTS_WITH_A_LIST)) return;
      const leftFrom = location.href;
      following = setTimeout(() => {
        if (location.href !== leftFrom || document.activeElement !== row) return;
        navigate(row.pathname + row.search, { replace: isNextInList, check: true });
      }, FOLLOW_AFTER);
    };

    // Where nothing listens for scans, as on a form, neither the "/" in a label's address nor the Enter
    // after it may do anything.
    const type = (event: KeyboardEvent, isTyping: boolean) => {
      const isScan = event.timeStamp - lastTyped < SCANNER_GAP;
      lastTyped = event.timeStamp;
      if (event.key !== '/' || isTyping || isScan) return;
      event.preventDefault();
      search.current?.focus();
      search.current?.select();
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement;
      const isTyping = isTypedInto(target);
      const isBehind = find('dialog[open]') !== null;
      if (event.key.length === 1) return type(event, isTyping || isBehind);
      if (target === search.current && event.key === 'ArrowDown') {
        const row = neighbour(null, event.key);
        if (!row) return;
        event.preventDefault();
        return focusRow(row);
      }
      if (isTyping) return;
      if (isBehind) {
        if (event.key === 'Enter' && event.timeStamp - lastTyped < SCANNER_GAP) event.preventDefault();
        return;
      }

      const row = target.closest<HTMLElement>(ROWS);
      switch (event.key) {
        case 'Enter':
          clearTimeout(following);
          if (event.timeStamp - lastTyped < SCANNER_GAP) return event.preventDefault();
          if (!row?.ariaCurrent || !find('main')) return;
          event.preventDefault();
          return enterPage();
        case 'Escape': {
          clearTimeout(following);
          const current = currentRow();
          if (current && target.closest('main')) return focusRow(current);
          if (!find('main .form')) find('button.close')?.click();
          return;
        }
        case 'ArrowLeft':
        case 'ArrowRight': {
          if (!row || target instanceof HTMLInputElement) return;
          event.preventDefault();
          if (!row.closest('.branch')) return lookInOrOut(row, event.key);
          const next = turnTree(row, event.key);
          if (!next) return;
          focusRow(next);
          return follow(next);
        }
        case 'ArrowDown':
        case 'ArrowUp':
        case 'Home':
        case 'End': {
          if (!row && target !== document.body) return;
          const next = neighbour(row, event.key);
          if (!next) return;
          event.preventDefault();
          focusRow(next);
          return follow(next);
        }
      }
    };

    document.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(following);
      document.removeEventListener('keydown', onKey);
    };
  }, [search]);
}
