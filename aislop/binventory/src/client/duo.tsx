import { useLayoutEffect, useState } from 'preact/hooks';

const root = document.documentElement;
const probe = document.getElementById('safe-area')!;
const storage = 'bin-trial';
const variants = ['A', 'B', 'C'] as const;
const choices = ['In the page', 'In the camera inset', 'Original bar'];
const change = 'duo-rail';
const display = matchMedia('(display-mode: standalone)');

function measure() {
  const style = getComputedStyle(probe);
  const [top, right, bottom, left] = [style.marginTop, style.height, style.marginBottom, style.width].map(parseFloat);
  const zone = Math.max(left!, right!);
  const edge = zone >= 78 && zone <= 90 ? left! > right! ? 'left' : 'right' : '';
  const type = screen.orientation?.type ?? 'unknown';
  const angle = screen.orientation?.angle ?? window.orientation;
  const installed = display.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const stats = `i${innerWidth}×${innerHeight} o${outerWidth}×${outerHeight} s${screen.width}×${screen.height} ${top}/${right}/${bottom}/${left} ${installed ? 'app' : 'web'} ${type} ${angle}°`;
  return { edge, zone, stats };
}

export function useTrial() {
  const read = () => root.dataset['trial'];
  const [rail, setRail] = useState(read);
  useLayoutEffect(() => {
    const update = () => setRail(read());
    window.addEventListener(change, update);
    return () => window.removeEventListener(change, update);
  }, []);
  return rail;
}

export function Trial() {
  const [variant, choose] = useState(() => localStorage.getItem(storage) ?? 'B');
  const [{ edge, zone, stats }, setMetrics] = useState(measure);
  const cover = innerWidth < 560;
  const duo = !!edge || (screen.width === 466 && screen.height === 678) || (screen.width === 669 && screen.height === 951);
  const page = variant === 'A' && cover && duo || !!edge && !cover;
  const rail = variant === 'B' && edge ? 'zone' : page ? 'page' : '';

  useLayoutEffect(() => {
    let timer: number;
    const update = () => {
      const next = measure();
      setMetrics((previous) => previous.edge && !next.edge ? previous : next);
      clearTimeout(timer);
      timer = window.setTimeout(() => setMetrics(measure()), 180);
    };
    const observer = new ResizeObserver(update);
    observer.observe(probe);
    const events = ['resize', 'pageshow', 'orientationchange'];
    for (const event of events) window.addEventListener(event, update);
    screen.orientation?.addEventListener('change', update);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, update);
      screen.orientation?.removeEventListener('change', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, []);

  useLayoutEffect(() => {
    root.dataset['trial'] = variant;
    if (rail === 'page') {
      root.dataset['rail'] = rail;
      root.dataset['edge'] = edge || 'right';
      root.style.setProperty('--zone', `${zone}px`);
    } else {
      delete root.dataset['rail'];
      delete root.dataset['edge'];
      root.style.removeProperty('--zone');
    }
    window.dispatchEvent(new Event(change));
  }, [rail, edge, zone, variant]);

  if (!duo) return null;
  const mode = rail === 'zone' ? 'In inset' : rail ? 'In page' : 'Original';
  return (
    <div class="trial-tools">
      <div role="group" aria-label="Navigation">
        {variants.map((letter, i) => (
          <button type="button" title={choices[i]} aria-pressed={variant === letter}
            onClick={() => { choose(letter); localStorage.setItem(storage, letter); }}>{letter}</button>
        ))}
      </div>
      <strong>{mode}{edge ? ` · ${zone}px ${edge}` : ''}</strong>
      <span>{stats}</span>
    </div>
  );
}
