import { useEffect } from 'preact/hooks';

const pageOf = () => document.querySelector('main');
/** The desktop scrolls the page itself, the other layouts scroll the window. */
export const scrollerOf = (page: Element) => (/auto|scroll/.test(getComputedStyle(page).overflowY) ? page : document.scrollingElement!);

function keepTabsInView(viewport: VisualViewport) {
  const root = document.documentElement;
  const inside = root.classList.contains('inner-scroll');
  const broken = viewport.height <= 0;
  if (inside === broken || !root.classList.contains('standalone')) return;
  if (inside && (viewport.height < innerHeight - 1 || viewport.scale !== 1)) return;
  const page = pageOf();
  if (!page) return;
  const top = scrollerOf(page).scrollTop;
  root.classList.toggle('inner-scroll', broken);
  if (broken) scrollTo(0, 0);
  scrollerOf(page).scrollTop = top;
}

/** Where the screen ends, or the tabs at the bottom of it begin. */
export function floorOfPage(): number {
  const tabs = document.querySelector('.tabs')?.getBoundingClientRect();
  return tabs && tabs.width > tabs.height ? tabs.top : innerHeight;
}

/** Scrolls to this part if it is cut off, or behind the tabs or the buttons that stay at the bottom. */
export function reveal(part: Element) {
  const { top, bottom, left, right } = part.getBoundingClientRect();
  const dialog = part.closest('dialog');
  const buttons = (dialog ?? part.closest('main'))?.querySelector('.sticky')?.getBoundingClientRect();
  const covered = buttons && left < buttons.right && right > buttons.left && top < buttons.bottom && bottom > buttons.top;
  const viewport = window.visualViewport && window.visualViewport.height > 0 ? window.visualViewport : null;
  const start = viewport?.offsetTop ?? 0;
  const end = Math.min(start + (viewport?.height ?? innerHeight), dialog ? innerHeight : floorOfPage());
  if (top >= start && bottom <= end && !covered) return;
  part.scrollIntoView({ block: 'center' });
  if (viewport?.scale === 1 && viewport.height < innerHeight) {
    const centered = part.getBoundingClientRect();
    const offset = (centered.top + centered.bottom) / 2 - viewport.offsetTop - viewport.height / 2;
    const page = part.closest('dialog, main');
    if (page) scrollerOf(page).scrollTop += offset;
  }
}

function revealFocus() {
  const active = document.activeElement;
  if (!active?.matches(':focus-visible, input[type=date]') || !active.closest('main, dialog') || active.closest('.sticky')) return;
  if (active.matches('main, dialog, [contenteditable]')) return;
  reveal(active.closest('.choice label, label.button') ?? active);
}

/** The first thing that begins on the screen. Looks inside what begins above it. */
function topmost(inside: Element): Element | undefined {
  for (const each of inside.children) {
    const { top, bottom, height } = each.getBoundingClientRect();
    if (height === 0 || bottom <= 0) continue;
    const found = top >= 0 ? each : topmost(each);
    if (found) return found;
  }
  return undefined;
}

/**
 * Call this just before new data is drawn, and what it returns just after. Every list stays where it is, also when
 * rows are added above. Some browsers do that themselves, and then there is nothing left to correct.
 */
export function holdPlaces(): () => void {
  const page = pageOf();
  const parts = [...document.querySelectorAll('.pane'), ...(page ? [page] : [])];
  const held = parts.flatMap((part) => {
    const scroller = part === page ? scrollerOf(part) : part;
    const { scrollTop } = scroller;
    const element = scrollTop > 0 ? topmost(part) : undefined;
    return element ? [{ scroller, scrollTop, element, top: element.getBoundingClientRect().top }] : [];
  });
  return () => {
    for (const { scroller, scrollTop, element, top } of held) {
      if (!element.isConnected || scroller.scrollTop !== scrollTop) continue;
      scroller.scrollTop += element.getBoundingClientRect().top - top;
    }
  };
}

/**
 * Keeps the same thing at the top when the width changes, as when a phone is opened, closed or turned. Every
 * line above it gets another height then, so the same scroll position would show something else.
 */
export function useKeptPlace() {
  useEffect(() => {
    let width = innerWidth;
    let kept: { element: Element; top: number } | undefined;
    let isDue = false;
    let restoredTo: number | undefined;

    const note = () => {
      if (isDue) return;
      isDue = true;
      requestAnimationFrame(() => {
        isDue = false;
        const page = pageOf();
        if (!page || innerWidth !== width) return;
        const { scrollTop } = scrollerOf(page);
        // Only a person who scrolls chooses another place. Otherwise it would move a little with every fold.
        if (scrollTop === restoredTo) return;
        restoredTo = undefined;
        const element = scrollTop > 0 ? topmost(page) : undefined;
        kept = element && { element, top: element.getBoundingClientRect().top };
      });
    };
    const restore = () => {
      const page = pageOf();
      if (!page) return;
      if (kept?.element.isConnected) {
        scrollerOf(page).scrollTop += kept.element.getBoundingClientRect().top - Math.min(kept.top, innerHeight / 2);
      }
      const inUse = page.querySelector('.scan-panel:has(.camera)') ?? document.activeElement;
      if (inUse && inUse !== page && page.contains(inUse) && !inUse.closest('.sticky')) reveal(inUse);
      restoredTo = scrollerOf(page).scrollTop;
    };
    const resize = () => {
      if (innerWidth === width) return;
      // The layout for the new width is drawn between the first frame and the second.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          restore();
          width = innerWidth;
        }),
      );
    };

    let frame: number;
    const cancelFocus = () => cancelAnimationFrame(frame);
    const focused = () => {
      cancelFocus();
      frame = requestAnimationFrame(revealFocus);
    };
    const tab = (event: KeyboardEvent) => {
      if (event.key === 'Tab') focused();
    };
    const entered = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.matches('input, select, textarea')) focused();
    };
    const keyboard = () => {
      const viewport = window.visualViewport;
      const root = document.documentElement;
      if (viewport) keepTabsInView(viewport);
      const editing = document.activeElement?.matches('input, select, textarea, [contenteditable]');
      const canCover = !root.hasAttribute('data-inset-tabs') || editing;
      const hidden = canCover && viewport?.scale === 1 && viewport.height > 0 ? Math.max(0, innerHeight - viewport.height) : 0;
      root.style.setProperty('--keyboard', `${hidden}px`);
      focused();
    };
    const turned = () => {
      if (document.documentElement.style.getPropertyValue('--cover-width')) return;
      if (document.documentElement.classList.contains('standalone')) keyboard();
      resize();
    };
    document.addEventListener('scroll', note, { capture: true, passive: true });
    document.addEventListener('focusin', entered);
    document.addEventListener('submit', cancelFocus, true);
    document.addEventListener('keydown', tab);
    window.visualViewport?.addEventListener('resize', keyboard);
    addEventListener('resize', turned);
    return () => {
      document.removeEventListener('scroll', note, { capture: true });
      cancelFocus();
      document.removeEventListener('focusin', entered);
      document.removeEventListener('submit', cancelFocus, true);
      document.removeEventListener('keydown', tab);
      window.visualViewport?.removeEventListener('resize', keyboard);
      document.documentElement.style.removeProperty('--keyboard');
      removeEventListener('resize', turned);
    };
  }, []);
}
