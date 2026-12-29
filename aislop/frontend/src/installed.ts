export const standalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export function watchRail(measured: (edge: 'left' | 'right' | 'top' | undefined) => void) {
  const root = document.documentElement;
  const probe = document.createElement('div');
  probe.className = 'rail-probe';
  document.body.append(probe);
  let timer: number;
  const measure = (settled: boolean) => {
    const style = getComputedStyle(probe);
    const left = parseFloat(style.width);
    const right = parseFloat(style.height);
    const top = parseFloat(style.paddingTop);
    const width = Math.max(left, right);
    if (width >= 78 && width <= 90 && Math.min(left, right) === 0) {
      root.style.setProperty('--rail', `${width}px`);
      measured(left ? 'left' : 'right');
    } else if (top >= 78 && top <= 90) {
      root.style.removeProperty('--rail');
      measured('top');
    } else if (settled) {
      root.style.removeProperty('--rail');
      measured(undefined);
    } else timer = window.setTimeout(() => measure(true), 180);
  };
  const update = () => {
    clearTimeout(timer);
    measure(false);
  };
  const observer = new ResizeObserver(update);
  observer.observe(probe, { box: 'border-box' });
  window.addEventListener('resize', update);
  window.addEventListener('pageshow', update);
  screen.orientation?.addEventListener('change', update);
  update();
  return () => {
    clearTimeout(timer);
    observer.disconnect();
    probe.remove();
    window.removeEventListener('resize', update);
    window.removeEventListener('pageshow', update);
    screen.orientation?.removeEventListener('change', update);
    root.style.removeProperty('--rail');
  };
}

export function watchCover(scrollers: string, enabled = () => true) {
  const pose = () => `${outerWidth}x${outerHeight}`;
  let previous = pose();
  let timer: number;
  const turned = (delay: number) => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (pose() === previous) return;
      if (screen.orientation && screen.orientation.type.startsWith('landscape') !== (outerWidth > outerHeight)) return;
      previous = pose();
      const missing = outerHeight - innerHeight;
      if (enabled() && outerHeight < 744 && outerWidth >= 896 && outerWidth < 1104 && missing >= 80 && missing <= 84 &&
        outerWidth === innerWidth && Math.abs((visualViewport?.scale ?? 1) - 1) <= 0.01) resetCover(scrollers);
    }, delay);
  };
  window.addEventListener('resize', () => turned(650));
  screen.orientation?.addEventListener('change', () => turned(180));
}

function resetCover(scrollers: string) {
  const root = document.documentElement;
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!;
  const original = viewport.content;
  if (!original.includes('viewport-fit=cover')) return;
  const plain = 'width=900, initial-scale=1.01';
  const address = location.href;
  const focused = document.activeElement;
  const positions = [document.scrollingElement!, ...document.querySelectorAll(scrollers)]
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
      for (const { el, top, left } of positions) if (el.isConnected && el.matches(scrollers + ', html')) el.scrollTo(left, top);
    });
  }, 60);
}
