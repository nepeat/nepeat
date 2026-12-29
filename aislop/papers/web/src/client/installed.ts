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

function resetCover() {
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!;
  const original = viewport.content;
  if (!original.includes('viewport-fit=cover')) return;
  const plain = 'width=900, initial-scale=1.01';
  const address = location.href;
  const focused = document.activeElement;
  const positions = [document.scrollingElement!, ...document.querySelectorAll('.desk, .paper, .check, .leaves, dialog[open], dialog .scroll, .preview')]
    .map(el => ({ el, top: el.scrollTop, left: el.scrollLeft }));
  root.style.setProperty('--cover-width', `${innerWidth}px`);
  viewport.content = plain;
  window.setTimeout(() => {
    root.style.removeProperty('--cover-width');
    if (viewport.content !== plain) return;
    viewport.content = original;
    requestAnimationFrame(() => {
      if (location.href !== address) return;
      if (focused instanceof HTMLElement && focused.isConnected && document.activeElement === document.body) {
        focused.focus({ preventScroll: true });
      }
      for (const { el, top, left } of positions) if (el.isConnected) el.scrollTo(left, top);
    });
  }, 60);
}

export function watchInsets() {
  if (!matchMedia('(display-mode: standalone)').matches && !(navigator as Navigator & { standalone?: boolean }).standalone) return;
  const probe = document.createElement('div');
  probe.className = 'inset-probe';
  document.body.append(probe);
  let settle: number;
  const measure = () => {
    clearTimeout(settle);
    const style = getComputedStyle(probe);
    const left = parseFloat(style.width);
    const right = parseFloat(style.height);
    const top = parseFloat(style.paddingTop);
    const size = Math.max(left, right);
    if (size >= 78 && size <= 90 && Math.min(left, right) === 0) {
      root.dataset.duo = left ? 'left' : 'right';
      root.style.setProperty('--rail', `${size}px`);
    } else if (top >= 78 && top <= 90) {
      root.dataset.duo = 'top';
      root.style.removeProperty('--rail');
    } else {
      settle = window.setTimeout(() => {
        delete root.dataset.duo;
        root.classList.remove('keyboard');
        root.style.removeProperty('--rail');
        keyboard();
      }, 180);
    }
    keyboard();
  };
  new ResizeObserver(measure).observe(probe, { box: 'border-box' });
  const pose = () => `${outerWidth}x${outerHeight}`;
  let previous = pose();
  let timer: number;
  const turned = (delay: number) => {
    measure();
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (pose() === previous) return;
      if (screen.orientation && screen.orientation.type.startsWith('landscape') !== (outerWidth > outerHeight)) return;
      previous = pose();
      const missing = outerHeight - innerHeight;
      if (root.dataset.duo === 'right' && outerWidth >= 896 && outerWidth < 1104 && outerHeight < 744 &&
        missing >= 80 && missing <= 84 && outerWidth === innerWidth && Math.abs((visualViewport?.scale ?? 1) - 1) <= 0.01) resetCover();
    }, delay);
  };
  window.addEventListener('resize', () => turned(650));
  screen.orientation?.addEventListener('change', () => turned(180));
  window.addEventListener('pageshow', measure);
  window.visualViewport?.addEventListener('resize', keyboard);
  window.visualViewport?.addEventListener('scroll', keyboard);
  document.addEventListener('focusin', keyboard);
  document.addEventListener('focusout', () => requestAnimationFrame(keyboard));
  measure();
}
