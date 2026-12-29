if (matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true) {
  document.documentElement.classList.add('standalone');
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!;
  viewport.content += ', maximum-scale=1, user-scalable=no';
  const pose = () => `${outerWidth}x${outerHeight}`;
  let previous = pose();
  let timer: number;
  const turned = (delay: number) => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (pose() === previous) return;
      if (screen.orientation && screen.orientation.type.startsWith('landscape') !== (outerWidth > outerHeight)) return;
      const missing = outerHeight - innerHeight;
      const band = outerHeight < 744 && outerWidth >= 896 && outerWidth < 1104 && missing >= 80 && missing <= 84;
      const broken = visualViewport && visualViewport.height <= 0;
      previous = pose();
      if (outerWidth !== innerWidth || Math.abs((visualViewport?.scale ?? 1) - 1) > 0.01) return;
      if (band || broken) resetCover(viewport);
    }, delay);
  };
  window.addEventListener('resize', () => turned(650));
  screen.orientation?.addEventListener('change', () => turned(180));
}

function resetCover(viewport: HTMLMetaElement) {
  const original = viewport.content;
  const plain = `width=${Math.min(900, innerWidth)}, initial-scale=1.01`;
  if (!original.includes('viewport-fit=cover')) return;
  const top = Math.max(0, scrollY);
  const address = location.href;
  const focused = document.activeElement;
  const dialog = document.querySelector('dialog[open]');
  const inside = dialog?.scrollTop ?? 0;
  const root = document.documentElement;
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
      if (dialog?.matches('[open]')) dialog.scrollTop = inside;
      if (scrollY !== top) scrollTo(0, top);
    });
  }, 60);
}
