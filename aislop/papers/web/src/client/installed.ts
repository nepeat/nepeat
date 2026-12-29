import { standalone, watchCover, watchRail } from '@aislop/frontend/installed';

const root = document.documentElement;

export function phoneScroller() {
  return root.classList.contains('inner-scroll') ? document.querySelector('.desk')! : document.scrollingElement!;
}

function keepTabsInView(viewport: VisualViewport) {
  const inside = root.classList.contains('inner-scroll');
  const broken = !!root.dataset.duo && viewport.height <= 0;
  if (inside === broken || !document.querySelector('.desk')) return;
  if (inside && root.dataset.duo && (viewport.height < innerHeight - 1 || viewport.scale !== 1)) return;
  const top = phoneScroller().scrollTop;
  root.classList.toggle('inner-scroll', broken);
  if (broken) scrollTo(0, 0);
  phoneScroller().scrollTop = top;
}

function keyboard() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  keepTabsInView(viewport);
  if (!root.dataset.duo) return;
  const field = document.activeElement;
  const editing = field?.matches('input:not([type=range]), select, textarea, [contenteditable=true]');
  const hidden = editing && viewport.scale === 1 && viewport.height > 0 ? innerHeight - viewport.height : 0;
  root.classList.toggle('keyboard', hidden > 1);
  if (hidden <= 1) return;
  const top = Math.max(0, viewport.offsetTop);
  root.style.setProperty('--pan', `${top}px`);
  root.style.setProperty('--covered', `${Math.max(0, hidden - top)}px`);
  const target = field?.closest('.writing') ?? field;
  const rect = target?.getBoundingClientRect();
  if (rect && (rect.top < top + 12 || rect.bottom > top + viewport.height - 12)) {
    target?.scrollIntoView({ block: 'nearest' });
  }
}

export function watchInsets() {
  if (!standalone()) return;
  watchRail(edge => {
    if (edge) root.dataset.duo = edge;
    else {
      delete root.dataset.duo;
      root.classList.remove('keyboard');
    }
    keyboard();
  });
  watchCover('.desk, .paper, .check, .leaves, dialog[open], dialog .scroll, .preview', () => root.dataset.duo === 'right');
  window.visualViewport?.addEventListener('resize', keyboard);
  window.visualViewport?.addEventListener('scroll', keyboard);
  document.addEventListener('focusin', keyboard);
  document.addEventListener('focusout', () => requestAnimationFrame(keyboard));
}
