import type { Page } from 'playwright-core';

/** Sends keys with exact times, so that a slow test machine cannot make a scanner look like a person. */
export async function typeLikeScanner(page: Page, text: string, gap = 5) {
  const keyboard = await page.context().newCDPSession(page);
  const startedAt = Date.now() - text.length * gap;
  const sent = [...text].flatMap((character, at) => {
    const enter = { key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 };
    const key = character === '\n' ? enter : { key: character, text: character };
    const timestamp = (startedAt + at * gap) / 1000;
    return [
      keyboard.send('Input.dispatchKeyEvent', { type: 'keyDown', timestamp, ...key }),
      keyboard.send('Input.dispatchKeyEvent', { type: 'keyUp', timestamp, ...key }),
    ];
  });
  await Promise.all(sent);
  await keyboard.detach();
}
