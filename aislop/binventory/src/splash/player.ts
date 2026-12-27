const HOST = 'https://www.youtube-nocookie.com';

/** What to play. Only the answer to the puzzle makes sense of it. */
const SEALED = [105, 237, 200, 111, 185, 62, 153, 17, 131, 173, 172];

function unseal(answer: string): string {
  let state = 0x6a09e667;
  const stir = (value: number) => {
    state = Math.imul(state ^ value, 0x5bd1e995);
    state ^= state >>> 15;
    return state & 255;
  };
  for (const glyph of answer) stir(glyph.charCodeAt(0));
  return String.fromCharCode(...SEALED.map((byte, index) => byte ^ stir(index)));
}

/**
 * Has to run in the event that carries the answer, because browsers allow sound only after a tap or a key.
 * Where one refuses anyway, and without `autoplay`, the player shows its own play button.
 */
export function createPlayer(answer: string, autoplay: boolean): HTMLIFrameElement {
  const video = unseal(answer);
  const frame = document.createElement('iframe');
  frame.className = 'player';
  frame.title = 'Video';
  frame.allow = 'autoplay';
  // The page sends no referrer to other sites, and the player does not play without one.
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  const options = new URLSearchParams({
    autoplay: String(Number(autoplay)), controls: '0', disablekb: '1', playsinline: '1', loop: '1', playlist: video,
    rel: '0', enablejsapi: '1', origin: location.origin,
  });
  frame.src = `${HOST}/embed/${video}?${options}`;
  return frame;
}

const PLAYING = 1;
const PAUSED_OR_WAITING = [-1, 0, 2, 5];

/**
 * Says when the video starts and stops playing, in the way of YouTube's own script, which this page may not load.
 * If the player does not answer, a tap on it counts as a start.
 */
export function watchPlayer(frame: HTMLIFrameElement, tell: (isPlaying: boolean) => void): void {
  let hasAnswered = false;
  const ask = setInterval(() => {
    if (hasAnswered) clearInterval(ask);
    else frame.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), HOST);
  }, 300);
  addEventListener('message', ({ origin, source, data }) => {
    if (origin !== HOST || source !== frame.contentWindow || typeof data !== 'string') return;
    hasAnswered = true;
    const state = /"playerState":(-?\d)/.exec(data)?.[1];
    if (state === undefined) return;
    if (Number(state) === PLAYING) tell(true);
    else if (PAUSED_OR_WAITING.includes(Number(state))) tell(false);
  });
  addEventListener('blur', () => {
    if (!hasAnswered && document.activeElement === frame) tell(true);
  });
}
