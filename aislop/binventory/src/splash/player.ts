const PLAYER = 'https://www.youtube-nocookie.com/embed/';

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
  });
  frame.src = `${PLAYER}${video}?${options}`;
  return frame;
}
