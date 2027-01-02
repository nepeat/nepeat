import { createTestIdp } from '../dev/idp.js';
import type { Provider, SignInSettings } from '../src/server/settings.js';
import { EMAIL, MAIN, SETTINGS, type TestApp } from './helpers.js';

export const SECOND = 'demo.second@example.com';
export const STRANGER = 'stranger@example.com';
export const PAGE = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };

export async function openBrowser(running: TestApp, providers: Provider[] = [MAIN], allowNewHouseholds = false, userinfo = false, more: Partial<SignInSettings> = {}, others: Provider[] = []) {
  const idps = await Promise.all(
    [...providers, ...others].map(async (provider) => ({
      provider,
      ...(await createTestIdp({
        issuer: provider.issuer,
        clientId: provider.clientId,
        clientSecret: provider.clientSecret,
        redirectUri: SETTINGS.publicUrl + provider.callback,
        accounts: [EMAIL, SECOND, STRANGER].map((email) => ({ email, verified: true })),
        userinfo,
      })),
    })),
  );
  const idpAt = (url: string) => idps.find(({ provider }) => new URL(url).host === new URL(provider.issuer).host)!;
  const app = running.open({
    signIn: { ...SETTINGS, providers, ...more },
    allowNewHouseholds,
    signInFetch: async (url, options) => idpAt(url).app.request(url, options as RequestInit),
  });

  const cookies = new Map<string, string>();
  const send = async (path: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    headers.set('cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    const response = await app.request(path, { ...init, headers });
    for (const header of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(header)!;
      if (value) cookies.set(name!, value);
      else cookies.delete(name!);
    }
    return response;
  };
  const visit = (path: string, headers: Record<string, string> = PAGE) => send(path, { headers });
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    send(path, {
      method,
      headers: { ...headers, 'x-requested-with': 'XMLHttpRequest', ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const begin = async (path = '/auth/sign-in') => new URL((await visit(path)).headers.get('location')!);
  const approve = async (authorize: URL, email = EMAIL) => {
    authorize.searchParams.set('account', email);
    const response = await idpAt(authorize.href).app.request(authorize.href);
    const callback = new URL(response.headers.get('location')!);
    return callback.pathname + callback.search;
  };
  const signIn = async (email = EMAIL, path?: string) => visit(await approve(await begin(path), email));
  const askToAdd = async (provider = 'main') => {
    const response = await call('POST', '/auth/add-login', { provider });
    if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
    const { location } = (await response.json()) as { location: string };
    return new URL(location, SETTINGS.publicUrl);
  };
  const add = async (email: string, provider?: string) => visit(await approve(await askToAdd(provider), email));

  return { idps, tampering: idps[0]!.tampering, cookies, visit, call, begin, approve, signIn, askToAdd, add };
}
