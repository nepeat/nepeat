import { householdId } from '../account-storage.js';
import { drawLabel } from '../printing/picture.js';
import { labelOf } from '../../shared/picture.js';
import { answer } from './answers.js';
import { cables } from './data.js';

/** What may still ask the real server: parts of the app, which build is live, and how a label is drawn. None of it is about the inventory. */
const REAL = /^\/assets\/|^\/api\/(admin\/build|print\/f(ont|old))$/;

/** Keeps for as long as the page is open what a browser would keep for longer. */
function inMemory(): Storage {
  const kept = new Map<string, string>();
  return {
    get length() { return kept.size; },
    clear: () => kept.clear(),
    getItem: (key) => kept.get(key) ?? null,
    key: (index) => [...kept.keys()][index] ?? null,
    removeItem: (key) => void kept.delete(key),
    setItem: (key, value) => void kept.set(key, String(value)),
  };
}

const replace = (target: object, name: string, value: unknown) => Object.defineProperty(target, name, { value, configurable: true, writable: true });

/** What a camera of the page sees. Each one that starts takes the next, and after them all of them see a label. */
export type Scene = 'label' | 'covered' | 'refused';
export const scenes: Scene[] = [];

const [WIDTH, HEIGHT] = [1280, 720];
const COVERED_EVERY = 160;

function film(scene: Scene): MediaStream {
  const canvas = document.createElement('canvas');
  const label = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const pen = canvas.getContext('2d')!;
  const draw = () => {
    pen.fillStyle = '#6b7a75';
    pen.fillRect(0, 0, WIDTH, HEIGHT);
    pen.fillStyle = '#2b5f86';
    pen.fillRect(120, 110, WIDTH - 240, HEIGHT - 190);
    pen.drawImage(label, 240, 160);
    if (scene === 'covered') {
      pen.fillStyle = '#f4f7f6';
      pen.beginPath();
      pen.ellipse(445, 370, 95, 70, 0.4, 0, 2 * Math.PI);
      pen.fill();
    }
  };
  drawLabel(label, labelOf(cables), location.origin, 100);
  draw();
  const stream = canvas.captureStream();
  const [track] = stream.getVideoTracks();
  replace(track!, 'getCapabilities', () => ({ torch: true }));
  replace(track!, 'applyConstraints', () => Promise.resolve());
  // A picture that stands still is read once. The hint for one that cannot be read comes only while it goes on.
  if (scene === 'covered') {
    const timer = setInterval(() => (track!.readyState === 'ended' ? clearInterval(timer) : draw()), COVERED_EVERY);
  }
  return stream;
}

const getUserMedia = async () => {
  const scene = scenes.shift() ?? 'label';
  if (scene === 'refused') throw new DOMException('', 'NotAllowedError');
  return film(scene);
};

/** The links of the page itself. Every other one belongs to what is shown, and leads nowhere. */
const OWN = '.ux-jump, .ux-preview > .service-line, .service-phone > nav, .service-desk > .side';

function stay(event: Event) {
  const link = event.target instanceof Element && event.target.closest('a[href]');
  if (!link || link.closest(OWN)) return;
  event.preventDefault();
  if (!link.hasAttribute('aria-haspopup')) event.stopPropagation();
}

const { scrollIntoView } = Element.prototype;
/** What is marked in a drawing scrolls into view, as on its own page. Here it does only once everything is drawn. */
export const letScroll = () => replace(Element.prototype, 'scrollIntoView', scrollIntoView);

/**
 * Cuts this window off from everything that is real, before anything is shown: the server, what is kept on this device,
 * the camera and the other pages. The page is opened anew and left anew, so none of it reaches another page.
 */
export function quieten() {
  const ask = window.fetch.bind(window);
  replace(window, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (REAL.test(url.pathname) && (householdId || !url.pathname.startsWith('/api/print/'))) return ask(input, init);
    return answer(init?.method ?? 'GET', url, init?.body);
  });
  replace(window, 'localStorage', inMemory());
  replace(window, 'sessionStorage', inMemory());
  replace(window, 'indexedDB', undefined);
  replace(navigator, 'mediaDevices', { getUserMedia });
  replace(navigator, 'clipboard', { writeText: () => Promise.resolve() });
  for (const name of ['usb', 'locks', 'share']) replace(navigator, name, undefined);
  replace(Element.prototype, 'scrollIntoView', () => undefined);
  replace(document, 'title', document.title);
  for (const change of ['pushState', 'replaceState'] as const) {
    const real = history[change].bind(history);
    replace(history, change, (state: unknown, _: string, address?: string | URL | null) => address ? undefined : real(state, ''));
  }
  for (const type of ['click', 'auxclick']) document.addEventListener(type, stay, { capture: true });
}
