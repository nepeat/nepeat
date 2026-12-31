import { expect, test, vi } from 'vitest';
import { api, transport } from '../src/client/api.js';
import { browserTests, failure, type Home } from './browser.js';

const open = browserTests();
const SIGNED_OUT = /\/auth\/signed-out\?to=%2F(\w|%|$)/;
const ended = () => failure(401, 'Sign in to see papers');

/** The server's own page. It has to be all that is left. */
async function signedOut({ page }: Pick<Home, 'page'>) {
  await page.waitForURL(SIGNED_OUT);
  expect(await page.locator('body').textContent()).toBe('Signed out');
}
async function prepare(options: Parameters<typeof open>[0] = {}) {
  const home = await open(options);
  await home.page.context().route(SIGNED_OUT, route => route.fulfill({ contentType: 'text/html', body: 'Signed out' }));
  return home;
}

test('Sign out is at the end of More on a phone, also on its side, and leaves nothing behind', async () => {
  for (const [width, height] of [[382, 580], [594, 368], [844, 390]] as const) {
    const home = await prepare({ width, height });
    const { page, button } = home;
    let asked = 0;
    await page.context().route('**/auth/sign-out', route => {
      asked++;
      expect(route.request().method()).toBe('POST');
      return route.fulfill({ status: 204 });
    });
    expect(await page.locator('.tabs button').count()).toBe(5);
    expect(await button('Sign out').count()).toBe(0);
    await home.visit('More');
    await button('Sign out').click();
    await signedOut(home);
    expect(asked).toBe(1);
  }
});

test('Sign out is at the end of the sidebar on a desktop, and says when it did not work', async () => {
  const home = await prepare({ width: 1280, height: 800 });
  const { page, button } = home;
  await page.context().route('**/auth/sign-out', route => route.fulfill({ status: 503, json: { error: 'papers is not available right now' } }));
  await button('Sign out').click();
  await page.getByRole('alert').getByText('Could not sign out').waitFor();
  expect(await page.locator('.today').count()).toBe(1);
  await page.context().route('**/auth/sign-out', route => route.fulfill({ status: 204 }));
  await button('Sign out').click();
  await signedOut(home);
});

test('a session that has ended takes the papers off the screen, in every tab', async () => {
  const home = await prepare();
  const { page } = home;
  const other = await page.context().newPage();
  await other.route('**/api/v1/**', route => route.abort());
  await other.goto(page.url());
  await other.getByRole('button', { name: 'Try again' }).waitFor();
  home.between = ended;
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  await signedOut(home);
  await signedOut({ page: other });
});

test('the address is kept for after signing in again', async () => {
  const home = await prepare();
  const { page } = home;
  await page.evaluate(() => history.replaceState(history.state, '', '/papers/12?page=43'));
  home.between = ended;
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  await signedOut(home);
  expect(new URL(page.url()).searchParams.get('to')).toBe('/papers/12?page=43');
});

test('a picture that fails because the session has ended is enough, and any other failure is not', async () => {
  const home = await prepare();
  const { page } = home;
  const pictures = (answer: () => Response) => (_: string, path: string) => path.includes('/pages/') ? answer() : undefined;
  home.between = pictures(() => failure(503));
  await home.visit('Library');
  await expect.poll(() => home.log.filter(line => line.startsWith('HEAD ')).length).toBeGreaterThan(0);
  expect(await page.locator('.library').count()).toBe(1);
  home.between = pictures(ended);
  await page.evaluate(() => document.querySelector('.shelves')?.lastElementChild?.scrollIntoView())
    .catch(error => {
      if (!/navigation|execution context was destroyed/i.test(String(error))) throw error;
    });
  await signedOut(home);
});

test('after reconnecting, a failed page can be seen without closing the paper', async () => {
  const home = await prepare({ between: (_, path) => path.startsWith('/papers/vet/pages/') ? failure(503) : undefined });
  const { page } = home;
  await home.open('vet');
  const first = page.locator('.paper .leaves button').first();
  await first.getByText('Page unavailable').waitFor();
  home.between = undefined;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const image = first.locator('img');
  await image.waitFor();
  await page.waitForFunction(() => document.querySelector('.paper .leaves button')?.querySelector('img')?.naturalWidth);
  expect(await image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0);
});

test('an expired session is noticed while an earlier picture check is still waiting', async () => {
  const home = await prepare();
  const { page } = home;
  let release!: (response: Response) => void;
  const first = new Promise<Response>(resolve => { release = resolve; });
  let checks = 0;
  home.between = (method, path) => {
    if (!path.startsWith('/papers/test/pages/')) return;
    if (method === 'HEAD' && ++checks === 1) return first;
    return ended();
  };
  const picture = (n: number) => page.evaluate(number => new Promise<void>(resolve => {
    const img = document.createElement('img');
    img.onerror = () => resolve();
    document.body.append(img);
    img.src = `/api/v1/papers/test/pages/${number}?size=thumb`;
  }), n);
  await picture(1);
  await expect.poll(() => checks).toBe(1);
  await picture(2);
  release(failure(503));
  await signedOut(home);
});

test('what somebody searches for is not in an address', async () => {
  const request = transport.request;
  const asked = vi.fn(async () => Response.json({ understood: '', words: [], found: [], almost: [] }));
  transport.request = asked;
  try {
    await api.search('biopsy results');
    expect(asked).toHaveBeenCalledWith('/api/v1/search', expect.objectContaining({ method: 'POST', body: '{"q":"biopsy results"}' }));
  } finally {
    transport.request = request;
  }
});
