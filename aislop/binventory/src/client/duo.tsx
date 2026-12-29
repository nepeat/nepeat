import { useLayoutEffect, useState } from 'preact/hooks';

const root = document.documentElement;
const storage = 'bin-trial';
const variants = ['A', 'B', 'C'] as const;
const choices = ['In the page', 'In the camera zone', 'Original bar'];
const change = 'duo-rail';
const display = matchMedia('(display-mode: standalone)');
const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!;
const original = viewport.content;

function dimensions() {
  const small = Math.min(screen.width, screen.height);
  const large = Math.max(screen.width, screen.height);
  const side = innerWidth > innerHeight;
  const width = side ? large : small;
  const gap = width - innerWidth;
  const closed = Math.abs(small - 466) <= 1 && Math.abs(large - 678) <= 1;
  const open = Math.abs(small - 669) <= 1 && Math.abs(large - 951) <= 1;
  return { closed, open, side, gap };
}

export function openSide() {
  const { open, side } = dimensions();
  return open && side && innerWidth >= 848;
}

function measure() {
  const { closed, open, side, gap } = dimensions();
  const angle = screen.orientation?.angle ?? window.orientation;
  const type = screen.orientation?.type ?? 'unknown';
  const installed = display.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const edge = closed && side && (angle === 90 || (angle == null && type === 'landscape-primary')) ? 'left' : 'right';
  const zone = Math.abs(gap - 84) <= 1;
  const safari = !installed && !side && outerWidth === 466 && outerHeight === 678 && innerHeight >= 550
    && /Version\/\S+ Mobile\/\S+ Safari\//.test(navigator.userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(navigator.userAgent);
  const style = getComputedStyle(root);
  const safe = ['top', 'right', 'bottom', 'left'].map((key) => parseFloat(style.getPropertyValue(`--raw-${key}`))).join('/');
  const stats = `i${innerWidth}×${innerHeight} o${outerWidth}×${outerHeight} s${window.screen.width}×${window.screen.height} ${safe} ${installed ? 'app' : 'web'} ${type} ${angle}°`;
  return { closed, open, side, edge, zone, gap, installed, safari, stats };
}

export function useRail() {
  const read = () => root.dataset['rail'];
  const [rail, setRail] = useState(read);
  useLayoutEffect(() => {
    const update = () => setRail(read());
    window.addEventListener(change, update);
    return () => window.removeEventListener(change, update);
  }, []);
  return rail;
}

function routeTouches() {
  let press: { button: HTMLElement; x: number; y: number } | undefined;
  function start(event: TouchEvent) {
    press = undefined;
    if (event.target !== root || event.touches.length !== 1 || document.querySelector('dialog[open]')) return;
    const { clientX: x, clientY: y } = event.touches[0]!;
    if (x >= 0 && x < innerWidth) return;
    for (const button of document.querySelectorAll<HTMLElement>('.tabs > a, .tabs > .back, .tabs .more > button')) {
      const box = button.getBoundingClientRect();
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) press = { button, x, y };
    }
  }
  function move(event: TouchEvent) {
    const finger = event.touches[0] ?? event.changedTouches[0];
    if (!finger || !press || Math.hypot(finger.clientX - press.x, finger.clientY - press.y) > 10) press = undefined;
  }
  function end(event: TouchEvent) {
    move(event);
    if (!press) return;
    const { button } = press;
    press = undefined;
    event.preventDefault();
    setTimeout(() => button.click(), 0);
  }
  const cancel = () => { press = undefined; };
  window.addEventListener('touchstart', start, { capture: true, passive: true });
  window.addEventListener('touchmove', move, { capture: true, passive: true });
  window.addEventListener('touchcancel', cancel, true);
  window.addEventListener('touchend', end, { capture: true, passive: false });
  return () => {
    window.removeEventListener('touchstart', start, true);
    window.removeEventListener('touchmove', move, true);
    window.removeEventListener('touchcancel', cancel, true);
    window.removeEventListener('touchend', end, true);
  };
}

export function Trial() {
  const [variant, choose] = useState(() => localStorage.getItem(storage) ?? 'A');
  const [metrics, setMetrics] = useState(measure);
  const { closed, open, side, edge, zone, gap, installed, safari, stats } = metrics;
  const active = (closed || open) && (zone || Math.abs(gap) <= 1);
  const vertical = active && (side || (closed && variant !== 'C'));
  const outside = vertical && variant === 'B' && zone && (installed || safari);
  const rail = outside ? installed ? 'zone' : 'safari' : vertical && (side || variant === 'A') ? 'page' : '';

  useLayoutEffect(() => {
    const update = () => setMetrics(measure());
    const events = ['resize', 'pageshow', 'orientationchange'];
    for (const event of events) window.addEventListener(event, update);
    screen.orientation?.addEventListener('change', update);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      for (const event of events) window.removeEventListener(event, update);
      screen.orientation?.removeEventListener('change', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, []);

  useLayoutEffect(() => {
    if (active && side) root.dataset['turned'] = '';
    else delete root.dataset['turned'];
    if (rail) {
      root.dataset['rail'] = rail;
      root.dataset['edge'] = edge;
      root.dataset['pose'] = side ? closed ? 'short' : 'open' : 'cover';
    } else {
      delete root.dataset['rail'];
      delete root.dataset['edge'];
      delete root.dataset['pose'];
    }
    window.dispatchEvent(new Event(change));
    if (!outside) return;
    viewport.content = `${original}, minimum-scale=1`;
    root.style.setProperty('--zone', `${gap}px`);
    const pin = () => {
      const x = edge === 'left' ? gap : 0;
      if (scrollX !== x) scrollTo(x, scrollY);
      root.style.setProperty('--travel', `${scrollY}px`);
    };
    pin();
    window.addEventListener('scroll', pin, { passive: true });
    const stop = routeTouches();
    return () => {
      stop();
      window.removeEventListener('scroll', pin);
      viewport.content = original;
      root.style.removeProperty('--zone');
      root.style.removeProperty('--travel');
      if (scrollX) scrollTo(0, scrollY);
    };
  }, [active, side, rail, edge, closed, outside, gap]);

  if (!closed && !open) return null;
  const mode = outside ? 'In strip' : rail ? 'In page' : 'Bottom bar';
  return (
    <div class="trial-tools">
      <div role="group" aria-label="Navigation">
        {variants.map((letter, i) => (
          <button type="button" title={choices[i]} aria-pressed={variant === letter}
            onClick={() => { choose(letter); localStorage.setItem(storage, letter); }}>{letter}</button>
        ))}
      </div>
      <strong>{mode}{zone ? ` · ${gap}px ${edge}` : ''}</strong>
      <span>{stats}</span>
    </div>
  );
}
