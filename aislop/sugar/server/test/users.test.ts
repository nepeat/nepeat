import { describe, expect, it } from 'vitest';
import { hashToken, type OidcSettings } from '../src/auth.js';
import { createMetricsApp } from '../src/metrics.js';
import { BOOTSTRAP_USER_ID, Store } from '../src/store.js';
import { createTestIdp } from './idp.js';
import { NOW, post, SENSOR, testApp } from './helpers.js';

const ISSUER = 'https://auth.example.org/application/o/sugar/';
const PUBLIC_URL = 'https://sugar.example.org';

async function oidcApp(emails: string[], options: { trustEmails?: boolean; deviceTokenDays?: number } = {}) {
  const idp = await createTestIdp({
    issuer: ISSUER,
    clientId: 'sugar',
    clientSecret: 'secret',
    redirectUri: `${PUBLIC_URL}/auth/callback`,
    accounts: [{ email: 'owner@example.org', verified: true }, { email: 'partner@example.org', verified: true }, { email: 'stranger@example.org', verified: true }],
    device: true,
  });
  const oidc: OidcSettings = {
    issuer: ISSUER,
    clientId: 'sugar',
    clientSecret: 'secret',
    publicUrl: PUBLIC_URL,
    trustEmails: options.trustEmails,
    allowedEmails: emails,
    ...(options.deviceTokenDays === undefined ? {} : { deviceTokenDays: options.deviceTokenDays }),
  };
  const t = testApp({
    oidc,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return idp.app.request(url, init);
    }) as typeof fetch,
  });
  return { t, idp };
}

/** Drives the browser sign-in flow and returns the session cookie. */
async function signIn(t: ReturnType<typeof testApp>, email: string, idp: Awaited<ReturnType<typeof createTestIdp>>, next?: string) {
  const login = await t.request(next === undefined ? '/auth/login' : `/auth/login?next=${encodeURIComponent(next)}`, { auth: null, redirect: 'manual' });
  expect(login.status).toBe(302);
  const attemptCookie = login.headers.getSetCookie().find((cookie) => cookie.startsWith('sugar_oidc_attempt='));
  expect(attemptCookie).toBeTruthy();
  const authorize = new URL(login.headers.get('location')!);
  authorize.searchParams.set('account', email);
  const approved = await idp.app.request(authorize.href);
  expect(approved.status).toBe(302);
  const callback = new URL(approved.headers.get('location')!);
  const finished = await t.request(`${callback.pathname}${callback.search}`, {
    auth: null,
    redirect: 'manual',
    headers: { cookie: attemptCookie!.split(';')[0]! },
  });
  expect(finished.status).toBe(302);
  const session = finished.headers.getSetCookie().find((cookie) => cookie.startsWith('sugar_session='));
  expect(session).toBeTruthy();
  return session!.split(';')[0]!;
}

/** Runs the device sign-in flow end to end (browser confirmation included) and returns the issued device credential. */
async function signInDevice(
  t: ReturnType<typeof testApp>,
  idp: Awaited<ReturnType<typeof createTestIdp>>,
  email: string,
  deviceName: string,
  client?: string,
) {
  const started = await t.json<{ deviceCode: string }>('/auth/device/start', {
    ...(post({ deviceName, ...(client === undefined ? {} : { client }) })),
    auth: null,
  });
  idp.approveDevice(started.deviceCode, email);
  const pending = await t.json<{ status: string; confirmId: string }>('/auth/device/token', {
    ...(post({ deviceCode: started.deviceCode })),
    auth: null,
  });
  expect(pending.status).toBe('pending_confirmation');
  const cookie = await signIn(t, email, idp);
  const csrf = await csrfFromPage(t, cookie);
  const approved = await t.request('/auth/device/confirm', {
    method: 'POST',
    auth: null,
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id: pending.confirmId, decision: 'approve', csrf }).toString(),
  });
  expect(approved.status).toBe(200);
  const done = await t.json<{ status: string; token: string; tokenId: string; expiresAt: number; user: { id: string; role: string } }>(
    '/auth/device/token',
    { ...(post({ deviceCode: started.deviceCode })), auth: null },
  );
  expect(done.status).toBe('ok');
  return { ...done, confirmId: pending.confirmId, cookie, csrf };
}

describe('users and per-user isolation', () => {
  it('keeps the legacy token working under the bootstrap household user', async () => {
    const t = testApp();
    const me = await t.json<{ user: { id: string; bootstrap: boolean; role: string } }>('/me');
    expect(me.user).toMatchObject({ id: BOOTSTRAP_USER_ID, bootstrap: true, role: 'admin' });
    const created = await t.request('/sensors', post(SENSOR));
    expect(created.status).toBe(201);
  });

  it('scopes sensors, leases, readings and data strictly to the owning user', async () => {
    const t = testApp();
    const created = await t.json<{ serial: string }>('/sensors', post(SENSOR));
    expect(created.serial).toBe(SENSOR.serial);
    await t.request('/readings', post({ readings: [{ sensorSerial: SENSOR.serial, lifeCount: 1, valueMgdl: 100, kind: 'realtime' }] }));
    await t.json('/me/data/prefs/theme', { method: 'PUT', body: JSON.stringify({ value: { dark: true } }) });
    const legacyMe = await t.json<{ user: { id: string } }>('/me');
    expect(legacyMe.user.id).toBe(BOOTSTRAP_USER_ID);
    expect(await t.json<{ sensors: unknown[] }>('/sensors')).toMatchObject({ sensors: [{ serial: SENSOR.serial }] });
    expect(await t.json<{ value: unknown }>('/me/data/prefs/theme')).toMatchObject({ value: { dark: true } });
  });

  it('has no personal access token endpoints: device sign-in is the only way to get a credential', async () => {
    const t = testApp();
    expect((await t.request('/me/tokens')).status).toBe(404);
    expect((await t.request('/me/tokens', post({ name: 'phone' }))).status).toBe(404);
    expect((await t.request('/me/tokens/tok_x', { method: 'DELETE' })).status).toBe(404);
    expect((await t.request('/me/tokens/revoke-all', post({}))).status).toBe(404);
    expect((await t.request('/sensors', { auth: 'sgr_nope' })).status).toBe(401);
  });

  it('rejects a device credential after the device is signed out from the account page', async () => {
    const { t, idp } = await oidcApp(['owner@example.org']);
    const device = await signInDevice(t, idp, 'owner@example.org', 'iPhone', 'Sugar iOS');
    expect(device.token.startsWith('sgr_')).toBe(true);
    expect((await t.request('/sensors', { auth: device.token })).status).toBe(200);

    const page = await (await t.request('/', { auth: null, headers: { cookie: device.cookie } })).text();
    expect(page).toContain('iPhone');
    expect(page).toContain('Sugar iOS');
    expect(page).toContain(`action="/account/devices/${device.tokenId}/revoke"`);

    const revoked = await t.request(`/account/devices/${device.tokenId}/revoke`, {
      method: 'POST',
      auth: null,
      headers: { cookie: device.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrf: device.csrf }).toString(),
    });
    expect(revoked.status).toBe(302);
    expect(revoked.headers.get('location')).toBe('/');
    expect((await t.request('/sensors', { auth: device.token })).status).toBe(401);
    expect((await t.request('/sensors', { auth: 'sgr_nope' })).status).toBe(401);
    // A second revoke of the same device finds nothing left to sign out.
    const again = await t.request(`/account/devices/${device.tokenId}/revoke`, {
      method: 'POST',
      auth: null,
      headers: { cookie: device.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrf: device.csrf }).toString(),
    });
    expect(again.status).toBe(404);
  });

  it('stores per-user data documents with versioning, limits and listing', async () => {
    const t = testApp();
    const first = await t.json<{ version: number; value: unknown; updatedAt: number }>('/me/data/app/theme', {
      method: 'PUT',
      body: JSON.stringify({ value: { dark: true } }),
    });
    expect(first).toEqual({ namespace: 'app', key: 'theme', value: { dark: true }, version: 1, updatedAt: NOW });

    const second = await t.json<{ version: number; value: unknown }>('/me/data/app/theme', {
      method: 'PUT',
      body: JSON.stringify({ value: { dark: false }, ifVersion: 1 }),
    });
    expect(second.version).toBe(2);
    expect(second.value).toEqual({ dark: false });

    const conflict = await t.request('/me/data/app/theme', { method: 'PUT', body: JSON.stringify({ value: 1, ifVersion: 1 }) });
    expect(conflict.status).toBe(412);
    const conflictBody = (await conflict.json()) as { error: { code: string; current: { version: number } } };
    expect(conflictBody.error.code).toBe('conflict');
    expect(conflictBody.error.current.version).toBe(2);

    await t.json('/me/data/anchors/SERIAL-001', { method: 'PUT', body: JSON.stringify({ value: { lifeCount: 42 } }) });
    const list = await t.json<{ documents: Array<{ namespace: string; key: string; value: unknown; version: number }> }>('/me/data');
    expect(list.documents).toEqual([
      { namespace: 'anchors', key: 'SERIAL-001', value: { lifeCount: 42 }, version: 1, updatedAt: NOW },
      { namespace: 'app', key: 'theme', value: { dark: false }, version: 2, updatedAt: NOW },
    ]);
    const scoped = await t.json<{ documents: unknown[] }>('/me/data?namespace=app');
    expect(scoped.documents).toHaveLength(1);

    // Any JSON value works, including arrays, null, strings and numbers.
    for (const value of [[1, 2, 3], null, 'text', 42, true]) {
      const stored = await t.json<{ value: unknown }>('/me/data/values/k', { method: 'PUT', body: JSON.stringify({ value }) });
      expect(stored.value).toEqual(value);
    }

    expect((await t.request('/me/data/app/theme')).status).toBe(200);
    expect((await t.request('/me/data/app/theme', { method: 'DELETE' })).status).toBe(204);
    expect((await t.request('/me/data/app/theme')).status).toBe(404);
    expect((await t.request('/me/data/app/theme', { method: 'DELETE' })).status).toBe(404);
  });

  it('rejects invalid data bodies, namespaces, keys and oversized values', async () => {
    const t = testApp();
    for (const body of [{}, { value: undefined }, { notValue: 1 }]) {
      const response = await t.request('/me/data/app/k', { method: 'PUT', body: JSON.stringify(body) });
      expect(response.status).toBe(400);
    }
    expect((await t.request('/me/data/app/k', { method: 'PUT', body: '{' })).status).toBe(400);
    for (const path of ['/me/data/bad%20ns/k', '/me/data/app/bad%20key', '/me/data/app/' + 'k'.repeat(129)]) {
      expect((await t.request(path, { method: 'PUT', body: JSON.stringify({ value: 1 }) })).status, path).toBe(400);
    }
    const huge = await t.request('/me/data/app/huge', { method: 'PUT', body: JSON.stringify({ value: 'x'.repeat(70 * 1024) }) });
    expect(huge.status).toBe(413);
    expect(((await huge.json()) as { error: { code: string } }).error.code).toBe('payload_too_large');
  });

  it('keeps one user out of another user\'s sensors, readings and data', async () => {
    const { t, idp } = await oidcApp(['owner@example.org', 'partner@example.org']);
    const ownerSession = await signIn(t, 'owner@example.org', idp);
    const partnerSession = await signIn(t, 'partner@example.org', idp);

    const ownerMe = await t.json<{ user: { id: string; role: string } }>('/me', { auth: null, headers: { cookie: ownerSession } });
    const partnerMe = await t.json<{ user: { id: string; role: string } }>('/me', { auth: null, headers: { cookie: partnerSession } });
    expect(ownerMe.user.id).toBe(BOOTSTRAP_USER_ID);
    expect(ownerMe.user.role).toBe('admin');
    expect(partnerMe.user.role).toBe('member');

    const ownerDevice = await signInDevice(t, idp, 'owner@example.org', 'owner-phone');
    const partnerDevice = await signInDevice(t, idp, 'partner@example.org', 'partner-phone');

    expect((await t.request('/sensors', { ...(post(SENSOR)), auth: ownerDevice.token })).status).toBe(201);
    expect((await t.request('/readings', { ...(post({ readings: [{ sensorSerial: SENSOR.serial, lifeCount: 1, valueMgdl: 100, kind: 'realtime' }] })), auth: ownerDevice.token })).status).toBe(200);
    await t.json('/me/data/prefs/k', { method: 'PUT', body: JSON.stringify({ value: 'owner' }), auth: ownerDevice.token });

    // The partner sees none of it, nor the owner's device.
    expect(await t.json<{ sensors: unknown[] }>('/sensors', { auth: partnerDevice.token })).toEqual({ sensors: [] });
    expect((await t.request(`/sensors/${SENSOR.serial}`, { auth: partnerDevice.token })).status).toBe(404);
    expect((await t.request(`/sensors/${SENSOR.serial}`, { method: 'PATCH', body: JSON.stringify({ label: 'mine' }), auth: partnerDevice.token })).status).toBe(404);
    expect((await t.request(`/sensors/${SENSOR.serial}`, { method: 'DELETE', auth: partnerDevice.token })).status).toBe(404);
    expect((await t.request(`/sensors/${SENSOR.serial}/lease`, { ...(post({ deviceId: 'x' })), auth: partnerDevice.token })).status).toBe(404);
    expect((await t.request(`/sensors/${SENSOR.serial}/lease`, { auth: partnerDevice.token })).status).toBe(404);
    expect((await t.request('/readings', { ...(post({ readings: [{ sensorSerial: SENSOR.serial, lifeCount: 2, valueMgdl: 101, kind: 'realtime' }] })), auth: partnerDevice.token })).status).toBe(400);
    expect(await t.json<{ readings: unknown[] }>('/readings', { auth: partnerDevice.token })).toEqual({ readings: [] });
    expect(await t.json('/readings/latest?sensor=' + SENSOR.serial, { auth: partnerDevice.token })).toEqual({ reading: null });
    expect((await t.json<{ count: number }>(`/readings/summary?sensor=${SENSOR.serial}`, { auth: partnerDevice.token })).count).toBe(0);
    expect((await t.request('/me/data/prefs/k', { auth: partnerDevice.token })).status).toBe(404);
    expect(await t.json<{ documents: unknown[] }>('/me/data', { auth: partnerDevice.token })).toEqual({ documents: [], now: NOW });
    const partnerPage = await (await t.request('/', { auth: null, headers: { cookie: partnerDevice.cookie } })).text();
    expect(partnerPage).toContain('partner-phone');
    expect(partnerPage).not.toContain('owner-phone');
    const foreignRevoke = await t.request(`/account/devices/${ownerDevice.tokenId}/revoke`, {
      method: 'POST',
      auth: null,
      headers: { cookie: partnerDevice.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrf: partnerDevice.csrf }).toString(),
    });
    expect(foreignRevoke.status).toBe(404);
    expect((await t.request('/sensors', { auth: ownerDevice.token })).status).toBe(200);

    // The partner cannot take over the serial either: the primary key is global, so it conflicts.
    expect((await t.request('/sensors', { ...(post(SENSOR)), auth: partnerDevice.token })).status).toBe(409);

    // Non-admins cannot use the admin endpoints.
    expect((await t.request('/admin/users', { auth: partnerDevice.token })).status).toBe(403);
    expect((await t.request('/admin/allowed-emails', { ...(post({ email: 'x@example.org' })), auth: partnerDevice.token })).status).toBe(403);

    // Admin allowlist management works and is visible to admins.
    const added = await t.request('/admin/allowed-emails', { ...(post({ email: 'new@example.org', role: 'member' })), auth: ownerDevice.token });
    expect(added.status).toBe(201);
    expect((await t.request('/admin/allowed-emails', { ...(post({ email: 'new@example.org' })), auth: ownerDevice.token })).status).toBe(409);
    const users = await t.json<{ users: Array<{ id: string }>; allowedEmails: Array<{ email: string }> }>('/admin/users', { auth: ownerDevice.token });
    expect(users.users.map((user) => user.id)).toContain(partnerMe.user.id);
    expect(users.allowedEmails.map((entry) => entry.email)).toContain('new@example.org');
    expect((await t.request('/admin/allowed-emails/new@example.org', { method: 'DELETE', auth: ownerDevice.token })).status).toBe(204);
    expect((await t.request('/admin/allowed-emails/new@example.org', { method: 'DELETE', auth: ownerDevice.token })).status).toBe(404);
  });

  it('rejects sessions on the data API and requires CSRF for session mutations', async () => {
    const { t, idp } = await oidcApp(['owner@example.org']);
    const cookie = await signIn(t, 'owner@example.org', idp);
    expect((await t.request('/sensors', { auth: null, headers: { cookie } })).status).toBe(401);
    expect((await t.request('/me', { auth: null, headers: { cookie } })).status).toBe(200);
    const patch = (headers: Record<string, string>) => t.request('/me', {
      method: 'PATCH',
      auth: null,
      headers: { cookie, 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ accountId: 'a4210000-1111-2222-3333-444455556666' }),
    });
    expect((await patch({})).status).toBe(403);
    expect((await patch({ origin: 'https://evil.example' })).status).toBe(403);
    const csrf = await csrfFromPage(t, cookie);
    expect((await patch({ 'x-csrf-token': csrf })).status).toBe(200);
    expect((await patch({ origin: PUBLIC_URL })).status).toBe(200);
  });
});

async function csrfFromPage(t: ReturnType<typeof testApp>, cookie: string): Promise<string> {
  const response = await t.request('/', { auth: null, headers: { cookie } });
  expect(response.status).toBe(200);
  const body = await response.text();
  const match = /name="csrf" value="([^"]+)"/.exec(body);
  expect(match).toBeTruthy();
  return match![1]!;
}

describe('OIDC sign-in', () => {
  it('signs the first allowed user in as the claimed bootstrap admin and others as members', async () => {
    const { t, idp } = await oidcApp(['owner@example.org']);
    const stranger = await t.request('/auth/login', { auth: null, redirect: 'manual' });
    const attemptCookie = stranger.headers.getSetCookie().find((cookie) => cookie.startsWith('sugar_oidc_attempt='))!;
    const authorize = new URL(stranger.headers.get('location')!);
    authorize.searchParams.set('account', 'stranger@example.org');
    const approved = await idp.app.request(authorize.href);
    const callback = new URL(approved.headers.get('location')!);
    const denied = await t.request(`${callback.pathname}${callback.search}`, {
      auth: null,
      redirect: 'manual',
      headers: { cookie: attemptCookie.split(';')[0]! },
    });
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: { code: string } }).error.code).toBe('not_allowed');
  });

  it('rejects a callback without a matching attempt cookie and without OIDC configured', async () => {
    const { t } = await oidcApp(['owner@example.org']);
    expect((await t.request('/auth/callback?code=x&state=y', { auth: null })).status).toBe(400);
    const plain = testApp();
    expect((await plain.request('/auth/login', { auth: null })).status).toBe(404);
    expect((await plain.request('/auth/device/start', { method: 'POST', auth: null })).status).toBe(404);
    expect((await plain.request('/auth/callback', { auth: null })).status).toBe(404);
  });

  it('mints an app bearer token through the device authorization grant after browser confirmation', async () => {
    const { t, idp } = await oidcApp(['owner@example.org']);
    const started = await t.json<{ deviceCode: string; userCode: string; verificationUri: string; interval: number }>(
      '/auth/device/start',
      { ...(post({ deviceName: 'iPhone', client: 'Sugar iOS' })), auth: null },
    );
    expect(started.userCode).toBeTruthy();
    const pending = await t.request('/auth/device/token', { ...(post({ deviceCode: started.deviceCode })), auth: null });
    expect(pending.status).toBe(202);
    expect(await pending.json()).toEqual({ status: 'pending' });

    idp.approveDevice(started.deviceCode, 'owner@example.org');
    const awaitConfirm = await t.request('/auth/device/token', { ...(post({ deviceCode: started.deviceCode })), auth: null });
    expect(awaitConfirm.status).toBe(202);
    const confirm = (await awaitConfirm.json()) as {
      status: string;
      confirmId: string;
      confirmUrl: string;
      deviceName: string;
      expiresIn: number;
      tokenExpiresInDays: number;
      user: { id: string };
    };
    expect(confirm).toMatchObject({
      status: 'pending_confirmation',
      deviceName: 'iPhone',
      expiresIn: 300,
      tokenExpiresInDays: 90,
      user: { id: BOOTSTRAP_USER_ID },
    });
    expect(confirm.confirmUrl).toBe(`${PUBLIC_URL}/auth/device/confirm?id=${confirm.confirmId}`);

    // Polling again before the person confirms never mints a token.
    const stillWaiting = await t.request('/auth/device/token', { ...(post({ deviceCode: started.deviceCode })), auth: null });
    expect(stillWaiting.status).toBe(202);
    expect(((await stillWaiting.json()) as { status: string }).status).toBe('pending_confirmation');

    // The confirmation page names the device, needs a session, and the POST needs the CSRF token.
    const signedOut = await t.request(`/auth/device/confirm?id=${confirm.confirmId}`, { auth: null, redirect: 'manual' });
    expect(signedOut.status).toBe(302);
    expect(signedOut.headers.get('location')).toBe(`/auth/login?next=${encodeURIComponent(`/auth/device/confirm?id=${confirm.confirmId}`)}`);

    const cookie = await signIn(t, 'owner@example.org', idp, `/auth/device/confirm?id=${confirm.confirmId}`);
    const page = await t.request(`/auth/device/confirm?id=${confirm.confirmId}`, { auth: null, headers: { cookie } });
    expect(page.status).toBe(200);
    const pageHtml = await page.text();
    expect(pageHtml).toContain('Approve sign-in for <span class="device">iPhone</span>?');
    expect(pageHtml).toContain('expires in 90 days');
    expect(pageHtml).toContain('Client: Sugar iOS');
    const csrf = /name="csrf" value="([^"]+)"/.exec(pageHtml)![1]!;

    const form = (fields: Record<string, string>) => ({
      method: 'POST',
      auth: null,
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    });
    const noCsrf = await t.request('/auth/device/confirm', form({ id: confirm.confirmId, decision: 'approve' }));
    expect(noCsrf.status).toBe(403);
    const noSession = await t.request('/auth/device/confirm', {
      method: 'POST',
      auth: null,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id: confirm.confirmId, decision: 'approve', csrf }).toString(),
    });
    expect(noSession.status).toBe(401);
    const badDecision = await t.request('/auth/device/confirm', form({ id: confirm.confirmId, decision: 'maybe', csrf }));
    expect(badDecision.status).toBe(400);

    // Still no token until the person approves.
    const beforeApprove = await t.request('/auth/device/token', { ...(post({ deviceCode: started.deviceCode })), auth: null });
    expect(((await beforeApprove.json()) as { status: string }).status).toBe('pending_confirmation');

    const approved = await t.request('/auth/device/confirm', form({ id: confirm.confirmId, decision: 'approve', csrf }));
    expect(approved.status).toBe(200);
    expect(await approved.text()).toContain('Device approved');

    const done = await t.json<{ status: string; token: string; tokenId: string; expiresAt: number; user: { id: string; role: string } }>(
      '/auth/device/token',
      { ...(post({ deviceCode: started.deviceCode })), auth: null },
    );
    expect(done.status).toBe('ok');
    expect(done.token.startsWith('sgr_')).toBe(true);
    expect(done.expiresAt).toBe(NOW + 90 * 86400);
    expect(done.user).toMatchObject({ id: BOOTSTRAP_USER_ID, role: 'admin' });
    expect((await t.request('/sensors', { auth: done.token })).status).toBe(200);

    // The device credential is listed on the account page with its bounded lifetime, and the sign-in is single-use.
    const devicesPage = await (await t.request('/', { auth: null, headers: { cookie } })).text();
    expect(devicesPage).toContain('iPhone');
    expect(devicesPage).toContain('Sugar iOS');
    expect(devicesPage).toContain('Signed-in devices');
    expect(devicesPage).not.toContain('Personal access tokens');
    expect(devicesPage).not.toContain('Create token');
    expect(devicesPage).toContain(`action="/account/devices/${done.tokenId}/revoke"`);
    const replay = await t.request('/auth/device/token', { ...(post({ deviceCode: started.deviceCode })), auth: null });
    expect(replay.status).toBe(410);
    const again = await t.request('/auth/device/confirm', form({ id: confirm.confirmId, decision: 'approve', csrf }));
    expect(again.status).toBe(410);
  });

  it('bounds the device credential lifetime with SUGAR_DEVICE_TOKEN_DAYS and defaults to 90 days', async () => {
    const { t, idp } = await oidcApp(['owner@example.org'], { deviceTokenDays: 30 });
    const started = await t.json<{ deviceCode: string }>('/auth/device/start', { ...(post({ deviceName: 'iPad' })), auth: null });
    idp.approveDevice(started.deviceCode, 'owner@example.org');
    const pending = (await (await t.request('/auth/device/token', { ...(post({ deviceCode: started.deviceCode })), auth: null })).json()) as {
      confirmId: string;
      tokenExpiresInDays: number;
    };
    expect(pending.tokenExpiresInDays).toBe(30);
    const cookie = await signIn(t, 'owner@example.org', idp);
    const csrf = await csrfFromPage(t, cookie);
    const approved = await t.request('/auth/device/confirm', {
      method: 'POST',
      auth: null,
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id: pending.confirmId, decision: 'approve', csrf }).toString(),
    });
    expect(approved.status).toBe(200);
    const done = await t.json<{ token: string; expiresAt: number }>('/auth/device/token', { ...(post({ deviceCode: started.deviceCode })), auth: null });
    expect(done.expiresAt).toBe(NOW + 30 * 86400);
    expect((await t.request('/sensors', { auth: done.token })).status).toBe(200);
    t.setNow(NOW + 30 * 86400 + 1);
    expect((await t.request('/sensors', { auth: done.token })).status).toBe(401);
  });

  it('denies a device sign-in from the confirmation page and reports it to the poll', async () => {
    const { t, idp } = await oidcApp(['owner@example.org']);
    const started = await t.json<{ deviceCode: string }>('/auth/device/start', { ...(post({ deviceName: 'iPhone' })), auth: null });
    idp.approveDevice(started.deviceCode, 'owner@example.org');
    const pending = (await (await t.request('/auth/device/token', { ...(post({ deviceCode: started.deviceCode })), auth: null })).json()) as { confirmId: string };
    const cookie = await signIn(t, 'owner@example.org', idp);
    const csrf = await csrfFromPage(t, cookie);
    const denied = await t.request('/auth/device/confirm', {
      method: 'POST',
      auth: null,
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id: pending.confirmId, decision: 'deny', csrf }).toString(),
    });
    expect(denied.status).toBe(200);
    expect(await denied.text()).toContain('Sign-in denied');
    const polled = await t.request('/auth/device/token', { ...(post({ deviceCode: started.deviceCode })), auth: null });
    expect(polled.status).toBe(403);
    expect(((await polled.json()) as { error: { code: string } }).error.code).toBe('denied');
  });

  it('expires a pending device confirmation after 5 minutes and refuses another account', async () => {
    const { t, idp } = await oidcApp(['owner@example.org', 'partner@example.org']);
    const started = await t.json<{ deviceCode: string }>('/auth/device/start', { ...(post({ deviceName: 'iPhone' })), auth: null });
    idp.approveDevice(started.deviceCode, 'owner@example.org');
    const pending = (await (await t.request('/auth/device/token', { ...(post({ deviceCode: started.deviceCode })), auth: null })).json()) as { confirmId: string };

    // A different signed-in account cannot see or decide it.
    const partnerCookie = await signIn(t, 'partner@example.org', idp);
    const partnerPage = await t.request(`/auth/device/confirm?id=${pending.confirmId}`, { auth: null, headers: { cookie: partnerCookie } });
    expect(partnerPage.status).toBe(403);
    const partnerCsrf = await csrfFromPage(t, partnerCookie);
    const partnerPost = await t.request('/auth/device/confirm', {
      method: 'POST',
      auth: null,
      headers: { cookie: partnerCookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id: pending.confirmId, decision: 'approve', csrf: partnerCsrf }).toString(),
    });
    expect(partnerPost.status).toBe(404);

    // The owner's confirmation page expires.
    t.setNow(NOW + 301);
    const cookie = await signIn(t, 'owner@example.org', idp);
    const expiredPage = await t.request(`/auth/device/confirm?id=${pending.confirmId}`, { auth: null, headers: { cookie } });
    expect(expiredPage.status).toBe(404);
    const expiredPoll = await t.request('/auth/device/token', { ...(post({ deviceCode: started.deviceCode })), auth: null });
    expect(expiredPoll.status).toBe(410);
    const csrf = await csrfFromPage(t, cookie);
    const expiredPost = await t.request('/auth/device/confirm', {
      method: 'POST',
      auth: null,
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id: pending.confirmId, decision: 'approve', csrf }).toString(),
    });
    expect(expiredPost.status).toBe(410);
  });

  it('reports denied and expired device sign-ins', async () => {
    const { t, idp } = await oidcApp(['owner@example.org']);
    const started = await t.json<{ deviceCode: string }>('/auth/device/start', { ...(post({ deviceName: 'iPhone' })), auth: null });
    idp.approveDevice(started.deviceCode, 'stranger@example.org');
    const denied = await t.request('/auth/device/token', { ...(post({ deviceCode: started.deviceCode })), auth: null });
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: { code: string } }).error.code).toBe('denied');
    const second = await t.json<{ deviceCode: string }>('/auth/device/start', { ...(post({ deviceName: 'iPhone' })), auth: null });
    idp.approveDevice(second.deviceCode, null, 'expired');
    const expired = await t.request('/auth/device/token', { ...(post({ deviceCode: second.deviceCode })), auth: null });
    expect(expired.status).toBe(410);
    expect((await t.request('/auth/device/token', { ...(post({ deviceCode: 'nope' })), auth: null })).status).toBe(410);
    expect((await t.request('/auth/device/token', { ...(post({})), auth: null })).status).toBe(400);
    expect((await t.request('/auth/device/start', { ...(post({ deviceName: 123 })), auth: null })).status).toBe(400);
    expect((await t.request('/auth/device/start', { ...(post({ deviceName: 'x'.repeat(201) })), auth: null })).status).toBe(400);
    expect((await t.request('/auth/device/start', { ...(post({ client: 'c'.repeat(101) })), auth: null })).status).toBe(400);
    expect((await t.request('/auth/device/start', { ...(post({})), auth: null })).status).toBe(200);
  });

  it('rate-limits device sign-in starts per address and caps active requests', async () => {
    const { t } = await oidcApp(['owner@example.org']);
    const at = (ip: string) => ({ ...(post({ deviceName: 'iPhone' })), auth: null, headers: { 'x-real-ip': ip } });
    for (let i = 0; i < 5; i += 1) {
      expect((await t.request('/auth/device/start', at('192.0.2.1'))).status).toBe(200);
    }
    const capped = await t.request('/auth/device/start', at('192.0.2.1'));
    expect(capped.status).toBe(429);
    expect(((await capped.json()) as { error: { code: string } }).error.code).toBe('too_many_pending');
    // Another address is unaffected.
    expect((await t.request('/auth/device/start', at('192.0.2.2'))).status).toBe(200);
    // Once the active requests expire, five more may start within the hour, then the hourly limit applies.
    t.setNow(NOW + 601);
    for (let i = 0; i < 5; i += 1) {
      expect((await t.request('/auth/device/start', at('192.0.2.1'))).status).toBe(200);
    }
    const limited = await t.request('/auth/device/start', at('192.0.2.1'));
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as { error: { code: string } }).error.code).toBe('rate_limited');
  });

  it('refuses sign-in when the provider marks the email unverified, unless trusted', async () => {
    const idp = await createTestIdp({
      issuer: ISSUER,
      clientId: 'sugar',
      clientSecret: 'secret',
      redirectUri: `${PUBLIC_URL}/auth/callback`,
      accounts: [{ email: 'owner@example.org', verified: false }],
    });
    const base = {
      issuer: ISSUER,
      clientId: 'sugar',
      clientSecret: 'secret',
      publicUrl: PUBLIC_URL,
      allowedEmails: ['owner@example.org'],
    };
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => idp.app.request(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, init)) as typeof fetch;
    const strict = testApp({ oidc: base, fetch: fetchImpl });
    const login = await strict.request('/auth/login', { auth: null, redirect: 'manual' });
    const attempt = login.headers.getSetCookie().find((cookie) => cookie.startsWith('sugar_oidc_attempt='))!.split(';')[0]!;
    const authorize = new URL(login.headers.get('location')!);
    authorize.searchParams.set('account', 'owner@example.org');
    const approved = await idp.app.request(authorize.href);
    const callback = new URL(approved.headers.get('location')!);
    const refused = await strict.request(`${callback.pathname}${callback.search}`, { auth: null, redirect: 'manual', headers: { cookie: attempt } });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('unverified_email');

    const trusting = testApp({ oidc: { ...base, trustEmails: true }, fetch: fetchImpl });
    const login2 = await trusting.request('/auth/login', { auth: null, redirect: 'manual' });
    const attempt2 = login2.headers.getSetCookie().find((cookie) => cookie.startsWith('sugar_oidc_attempt='))!.split(';')[0]!;
    const authorize2 = new URL(login2.headers.get('location')!);
    authorize2.searchParams.set('account', 'owner@example.org');
    const approved2 = await idp.app.request(authorize2.href);
    const callback2 = new URL(approved2.headers.get('location')!);
    const ok = await trusting.request(`${callback2.pathname}${callback2.search}`, { auth: null, redirect: 'manual', headers: { cookie: attempt2 } });
    expect(ok.status).toBe(302);
  });

  it('returns 502 when the provider is unreachable', async () => {
    const t = testApp({
      oidc: { issuer: ISSUER, clientId: 'sugar', clientSecret: 'secret', publicUrl: PUBLIC_URL, allowedEmails: [] },
      fetch: (async () => {
        throw new Error('connection refused');
      }) as typeof fetch,
    });
    const response = await t.request('/auth/login', { auth: null, redirect: 'manual' });
    expect(response.status).toBe(502);
  });
});

describe('metrics export with user and sensor labels', () => {
  it('tags exported series with the owning user id and the sensor serial', async () => {
    const { t, idp } = await oidcApp(['owner@example.org']);
    const device = await signInDevice(t, idp, 'owner@example.org', 'phone');
    await t.request('/sensors', { ...(post(SENSOR)), auth: device.token });
    await t.request('/readings', { ...(post({ readings: [{ sensorSerial: SENSOR.serial, lifeCount: 1, valueMgdl: 100, kind: 'realtime' }] })), auth: device.token });
    expect(t.exported).toEqual([`sugar_glucose_mgdl{user="${BOOTSTRAP_USER_ID}",sensor="SERIAL-001",kind="realtime"} 100 1700000060`]);
  });

  it('does not serve /metrics on the public app and serves it on the scrape app with per-user counts', async () => {
    const t = testApp();
    await t.request('/sensors', post(SENSOR));
    await t.request('/readings', post({ readings: [{ sensorSerial: SENSOR.serial, lifeCount: 1, valueMgdl: 100, kind: 'realtime' }] }));
    expect((await t.request('/metrics', { auth: null })).status).toBe(401);
    const metricsApp = createMetricsApp({ store: t.store, now: () => NOW, version: '0.2.0' });
    const response = await metricsApp.request('/metrics');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    const body = await response.text();
    expect(body).toContain('sugar_build_info{version="0.2.0"} 1');
    expect(body).toContain('sugar_users 1');
    expect(body).toContain('sugar_device_tokens_active 0');
    expect(body).toContain(`sugar_sensors{user="${BOOTSTRAP_USER_ID}",state="active"} 1`);
    expect(body).toContain(`sugar_readings{user="${BOOTSTRAP_USER_ID}"} 1`);
    expect(body).toContain(`sugar_readings_pending_export{user="${BOOTSTRAP_USER_ID}"} 0`);
  });
});

describe('account page and sessions', () => {
  it('serves the account page with a read-only device list, signs a device out from it and signs out with the form token', async () => {
    const { t, idp } = await oidcApp(['owner@example.org']);
    const cookie = await signIn(t, 'owner@example.org', idp);
    const page = await t.request('/', { auth: null, headers: { cookie } });
    expect(page.status).toBe(200);
    const html = await page.text();
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)![1]!;
    expect(html).toContain('Not a medical device');
    expect(html).toContain('Signed-in devices');
    expect(html).toContain('No signed-in devices.');
    expect(html).not.toContain('Personal access tokens');
    expect(html).not.toContain('action="/account/tokens"');
    expect((await t.request('/account/tokens', { method: 'POST', auth: null, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name: 'x', csrf }).toString() })).status).toBe(404);
    expect((await t.request('/account/tokens/tok_x/delete', { method: 'POST', auth: null, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf }).toString() })).status).toBe(404);

    // A device that signs in appears in the list, and Sign out cuts its credential off.
    const device = await signInDevice(t, idp, 'owner@example.org', 'iPhone', 'Sugar iOS');
    const listed = await (await t.request('/', { auth: null, headers: { cookie: device.cookie } })).text();
    expect(listed).toContain('iPhone');
    expect(listed).toContain('Sugar iOS');
    expect(listed).toContain(`action="/account/devices/${device.tokenId}/revoke"`);

    // The revoke form needs the CSRF token and a session, and refuses bearer tokens.
    const revoke = (headers: Record<string, string>, body: Record<string, string>, auth?: string) => t.request(`/account/devices/${device.tokenId}/revoke`, {
      method: 'POST',
      auth: auth ?? null,
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(body).toString(),
    });
    expect((await revoke({ cookie: device.cookie }, {})).status).toBe(403);
    expect((await revoke({}, { csrf: device.csrf })).status).toBe(401);
    expect((await revoke({ 'content-type': 'application/x-www-form-urlencoded' }, { csrf: device.csrf }, device.token)).status).toBe(403);
    expect((await t.request('/sensors', { auth: device.token })).status).toBe(200);
    const revoked = await revoke({ cookie: device.cookie }, { csrf: device.csrf });
    expect(revoked.status).toBe(302);
    expect(revoked.headers.get('location')).toBe('/');
    expect((await t.request('/sensors', { auth: device.token })).status).toBe(401);
    const after = await (await t.request('/', { auth: null, headers: { cookie: device.cookie } })).text();
    expect(after).toContain('No signed-in devices.');

    // Signing out drops the session.
    const logout = await t.request('/auth/logout', {
      method: 'POST',
      auth: null,
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrf }).toString(),
    });
    expect(logout.status).toBe(204);
    expect((await t.request('/me', { auth: null, headers: { cookie } })).status).toBe(401);
  });

  it('sends a signed-out browser to sign-in and refuses a forged attempt cookie', async () => {
    const { t } = await oidcApp(['owner@example.org']);
    const root = await t.request('/', { auth: null, redirect: 'manual' });
    expect(root.status).toBe(302);
    expect(root.headers.get('location')).toBe('/auth/login');
    const forged = await t.request('/auth/callback?code=x&state=y', {
      auth: null,
      headers: { cookie: 'sugar_oidc_attempt=eyJzdGF0ZSI6IngifQ.forged' },
    });
    expect(forged.status).toBe(400);
  });

  it('enforces the per-user key quota', async () => {
    const t = testApp();
    for (let i = 0; i < 5; i += 1) {
      await t.json(`/me/data/keys/k${i}`, { method: 'PUT', body: JSON.stringify({ value: i }) });
    }
    expect((await t.json<{ documents: unknown[] }>('/me/data?namespace=keys')).documents).toHaveLength(5);
    const big = await t.request('/me/data/keys/big', { method: 'PUT', body: JSON.stringify({ value: 'x'.repeat(65 * 1024) }) });
    expect(big.status).toBe(413);
    // Updating an existing key replaces its bytes rather than adding to the quota.
    const updated = await t.json<{ version: number }>('/me/data/keys/k0', { method: 'PUT', body: JSON.stringify({ value: 'y'.repeat(1000) }) });
    expect(updated.version).toBe(2);
  });
});

describe('sensor account ID', () => {
  const ACCOUNT_ID = 'a4210000-1111-2222-3333-444455556666';

  it('sets, reads and clears the account ID with a bearer token', async () => {
    const t = testApp();
    const initial = await t.json<{ user: Record<string, unknown> }>('/me');
    expect(initial.user).toEqual({
      id: BOOTSTRAP_USER_ID,
      email: '',
      name: 'Household',
      role: 'admin',
      bootstrap: true,
      accountId: null,
    });

    const set = await t.json<{ user: { id: string; accountId: string | null } }>('/me', {
      method: 'PATCH',
      body: JSON.stringify({ accountId: ACCOUNT_ID }),
    });
    expect(set.user).toEqual({ ...initial.user, accountId: ACCOUNT_ID });
    expect(await t.json<{ user: { accountId: string | null } }>('/me')).toMatchObject({ user: { accountId: ACCOUNT_ID } });

    // Surrounding whitespace is trimmed.
    const trimmed = await t.json<{ user: { accountId: string | null } }>('/me', {
      method: 'PATCH',
      body: JSON.stringify({ accountId: `  ${ACCOUNT_ID}  ` }),
    });
    expect(trimmed.user.accountId).toBe(ACCOUNT_ID);

    const cleared = await t.json<{ user: { accountId: string | null } }>('/me', {
      method: 'PATCH',
      body: JSON.stringify({ accountId: null }),
    });
    expect(cleared.user.accountId).toBeNull();
    expect(await t.json<{ user: { accountId: string | null } }>('/me')).toMatchObject({ user: { accountId: null } });
  });

  it('rejects invalid account ID values and keeps the stored one', async () => {
    const t = testApp();
    await t.json('/me', { method: 'PATCH', body: JSON.stringify({ accountId: ACCOUNT_ID }) });
    const bad: unknown[] = [{}, { accountId: undefined }, { accountId: 123 }, { accountId: true }, { accountId: ['abcd'] }, { accountId: '' }, { accountId: '   ' }, { accountId: 'abc' }, { accountId: 'aé12' }, { accountId: 'a'.repeat(65) }];
    for (const body of bad) {
      const response = await t.request('/me', { method: 'PATCH', body: JSON.stringify(body) });
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('invalid_request');
    }
    expect((await t.request('/me', { method: 'PATCH', body: '{' })).status).toBe(400);
    expect(await t.json<{ user: { accountId: string | null } }>('/me')).toMatchObject({ user: { accountId: ACCOUNT_ID } });
    // The 64-character cap is inclusive.
    const max = await t.json<{ user: { accountId: string | null } }>('/me', { method: 'PATCH', body: JSON.stringify({ accountId: 'a'.repeat(64) }) });
    expect(max.user.accountId).toBe('a'.repeat(64));
  });

  it('is per user and works over a session with CSRF', async () => {
    const { t, idp } = await oidcApp(['owner@example.org', 'partner@example.org']);
    const ownerCookie = await signIn(t, 'owner@example.org', idp);
    const partnerCookie = await signIn(t, 'partner@example.org', idp);
    const ownerCsrf = await csrfFromPage(t, ownerCookie);
    const partnerCsrf = await csrfFromPage(t, partnerCookie);

    const set = await t.json<{ user: { accountId: string | null } }>('/me', {
      method: 'PATCH',
      body: JSON.stringify({ accountId: ACCOUNT_ID }),
      auth: null,
      headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
    });
    expect(set.user.accountId).toBe(ACCOUNT_ID);
    // The partner is unaffected and cannot change the owner's value.
    expect(await t.json<{ user: { accountId: string | null } }>('/me', { auth: null, headers: { cookie: partnerCookie } })).toMatchObject({ user: { accountId: null } });
    const partnerSet = await t.json<{ user: { accountId: string | null } }>('/me', {
      method: 'PATCH',
      body: JSON.stringify({ accountId: 'b9990000-1111-2222-3333-444455556666' }),
      auth: null,
      headers: { cookie: partnerCookie, 'x-csrf-token': partnerCsrf },
    });
    expect(partnerSet.user.accountId).toBe('b9990000-1111-2222-3333-444455556666');
    expect(await t.json<{ user: { accountId: string | null } }>('/me', { auth: null, headers: { cookie: ownerCookie } })).toMatchObject({ user: { accountId: ACCOUNT_ID } });

    // A session mutation needs the CSRF token or same-origin.
    expect((await t.request('/me', { method: 'PATCH', body: JSON.stringify({ accountId: null }), auth: null, headers: { cookie: ownerCookie } })).status).toBe(403);
    const sameOrigin = await t.json<{ user: { accountId: string | null } }>('/me', {
      method: 'PATCH',
      body: JSON.stringify({ accountId: null }),
      auth: null,
      headers: { cookie: ownerCookie, origin: PUBLIC_URL },
    });
    expect(sameOrigin.user.accountId).toBeNull();
  });

  it('saves and clears from the account page form and shows the current value', async () => {
    const { t, idp } = await oidcApp(['owner@example.org']);
    const cookie = await signIn(t, 'owner@example.org', idp);
    const csrf = await csrfFromPage(t, cookie);
    const page = await t.request('/', { auth: null, headers: { cookie } });
    const html = await page.text();
    expect(html).toContain('Sensor account ID');
    expect(html).toContain('action="/account/account-id"');
    expect(html).toContain('name="accountId"');
    expect(html).toContain('NFC pairing');

    const form = (fields: Record<string, string>) => ({
      method: 'POST',
      auth: null,
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    });
    const saved = await t.request('/account/account-id', { ...form({ accountId: ACCOUNT_ID, csrf }), redirect: 'manual' });
    expect(saved.status).toBe(302);
    expect(saved.headers.get('location')).toBe('/');
    expect(await t.json<{ user: { accountId: string | null } }>('/me', { auth: null, headers: { cookie } })).toMatchObject({ user: { accountId: ACCOUNT_ID } });
    const after = await (await t.request('/', { auth: null, headers: { cookie } })).text();
    expect(after).toContain(`value="${ACCOUNT_ID}"`);

    // An invalid value re-renders the page with an error and leaves the stored value alone.
    const invalid = await t.request('/account/account-id', form({ accountId: 'abc', csrf }));
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).toContain('at least 4 ASCII characters');
    expect(await t.json<{ user: { accountId: string | null } }>('/me', { auth: null, headers: { cookie } })).toMatchObject({ user: { accountId: ACCOUNT_ID } });

    // An empty submission clears it.
    const cleared = await t.request('/account/account-id', { ...form({ accountId: '', csrf }), redirect: 'manual' });
    expect(cleared.status).toBe(302);
    expect(await t.json<{ user: { accountId: string | null } }>('/me', { auth: null, headers: { cookie } })).toMatchObject({ user: { accountId: null } });

    // The form route needs the CSRF token and a session, and refuses bearer tokens.
    expect((await t.request('/account/account-id', form({ accountId: ACCOUNT_ID }))).status).toBe(403);
    const bearer = await t.request('/account/account-id', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ accountId: ACCOUNT_ID, csrf }).toString(),
    });
    expect(bearer.status).toBe(403);
    expect((await t.request('/account/account-id', { method: 'POST', auth: null, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ accountId: ACCOUNT_ID, csrf }).toString() })).status).toBe(401);
    expect(await t.json<{ user: { accountId: string | null } }>('/me', { auth: null, headers: { cookie } })).toMatchObject({ user: { accountId: null } });
  });
});

describe('storage migration', () => {
  it('backfills existing single-user rows into the bootstrap user without loss', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'sugar-migrate-'));
    const file = join(dir, 'sugar.sqlite');
    // Build a v1 database by hand, as the previous server would have.
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE sensors (
        serial TEXT PRIMARY KEY, account_id TEXT NOT NULL, receiver_id INTEGER NOT NULL,
        k_auth TEXT NOT NULL, ble_pin TEXT NOT NULL, activation_time INTEGER NOT NULL,
        wear_duration_days INTEGER NOT NULL DEFAULT 14, warmup_minutes INTEGER NOT NULL DEFAULT 60,
        label TEXT, state TEXT NOT NULL DEFAULT 'active', last_reading_at INTEGER
      );
      CREATE TABLE leases (
        sensor_serial TEXT PRIMARY KEY REFERENCES sensors(serial), device_id TEXT NOT NULL,
        device_name TEXT, granted_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE TABLE readings (
        sensor_serial TEXT NOT NULL REFERENCES sensors(serial), life_count INTEGER NOT NULL,
        kind TEXT NOT NULL, value_mgdl REAL NOT NULL, measured_at INTEGER NOT NULL,
        quality INTEGER, received_at INTEGER NOT NULL, exported INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (sensor_serial, life_count, kind)
      );
      CREATE INDEX readings_by_time ON readings (sensor_serial, measured_at);
      CREATE INDEX readings_pending_export ON readings (exported) WHERE exported = 0;
      INSERT INTO sensors (serial, account_id, receiver_id, k_auth, ble_pin, activation_time)
      VALUES ('SERIAL-OLD', 'a421xyz', 1630810673, '00112233445566778899aabbccddeeff', '01020304', 1700000000);
      INSERT INTO readings (sensor_serial, life_count, kind, value_mgdl, measured_at, received_at)
      VALUES ('SERIAL-OLD', 1, 'realtime', 123.5, 1700000060, 1700000100);
      INSERT INTO leases (sensor_serial, device_id, granted_at, expires_at) VALUES ('SERIAL-OLD', 'phone-1', 1700000100, 4102444800);
      PRAGMA user_version = 1;
    `);
    db.close();

    const store = new Store(file);
    const user = store.ensureBootstrapUser(NOW);
    expect(user).toMatchObject({ id: BOOTSTRAP_USER_ID, bootstrap: true, role: 'admin' });
    const sensors = store.listSensors(BOOTSTRAP_USER_ID);
    expect(sensors.map((sensor) => sensor.serial)).toEqual(['SERIAL-OLD']);
    expect(sensors[0]!.lastReadingAt).toBe(1700000060);
    expect(store.queryReadings(BOOTSTRAP_USER_ID, { limit: 10 })).toEqual([
      { sensorSerial: 'SERIAL-OLD', valueMgdl: 123.5, measuredAt: 1700000060, kind: 'realtime', lifeCount: 1, quality: null },
    ]);
    expect(store.pendingExport(10)).toEqual([
      { sensorSerial: 'SERIAL-OLD', userId: BOOTSTRAP_USER_ID, valueMgdl: 123.5, measuredAt: 1700000060, kind: 'realtime', lifeCount: 1, quality: null },
    ]);
    expect(store.getLease('SERIAL-OLD', 1700000200)).toMatchObject({ deviceId: 'phone-1' });
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('adds users.account_id when upgrading a database created before the column existed', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'sugar-migrate-account-'));
    const file = join(dir, 'sugar.sqlite');
    // A current-schema (v3) database: create it with Store, then drop the column and roll back user_version.
    const first = new Store(file);
    first.ensureBootstrapUser(NOW);
    first.createUser({ id: 'u_existing', email: 'existing@example.org', name: 'Existing', role: 'member', issuer: ISSUER, subject: 'existing' }, NOW);
    first.close();
    const db = new DatabaseSync(file);
    db.exec('ALTER TABLE users DROP COLUMN account_id; ALTER TABLE api_tokens DROP COLUMN device_name; ALTER TABLE api_tokens DROP COLUMN client; PRAGMA user_version = 3;');
    db.close();

    const store = new Store(file);
    const existing = store.getUser('u_existing')!;
    expect(existing.accountId).toBeNull();
    expect(store.setUserAccountId('u_existing', 'a4210000-1111-2222-3333-444455556666')?.accountId).toBe('a4210000-1111-2222-3333-444455556666');
    expect(store.setUserAccountId('u_existing', null)?.accountId).toBeNull();
    expect(store.setUserAccountId('u_missing', 'abcd')).toBeNull();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('device credential migration', () => {
  it('revokes old personal access tokens and attributes existing device credentials to their device', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'sugar-migrate-devices-'));
    const file = join(dir, 'sugar.sqlite');
    // Build the previous schema (device_signins without token binding, api_tokens without device columns).
    const first = new Store(file);
    first.ensureBootstrapUser(NOW);
    first.close();
    const db = new DatabaseSync(file);
    db.exec(`
      ALTER TABLE api_tokens DROP COLUMN device_name;
      ALTER TABLE api_tokens DROP COLUMN client;
      PRAGMA user_version = 4;
      INSERT INTO api_tokens (id, user_id, name, token_hash, created_at, expires_at) VALUES
        ('tok_pat', 'household', 'phone', 'hash-pat', 1000, NULL),
        ('tok_forever', 'household', 'Device sign-in: Old phone', 'hash-forever', 1000, NULL),
        ('tok_device', 'household', 'Device sign-in: iPhone', 'hash-device', 1000, 4102444800),
        ('tok_orphan', 'household', 'Device sign-in: iPad', 'hash-orphan', 1000, 4102444800);
      INSERT INTO device_signins (id, device_code_hash, device_name, client, ip_hash, user_id, status, created_at, expires_at, decided_at)
        VALUES ('dev_1', 'code-1', 'iPhone', 'Sugar iOS', 'ip', 'household', 'consumed', 900, 1200, 1000);
    `);
    db.close();

    const store = new Store(file);
    // A personal access token (no 'Device sign-in:' name) is revoked.
    expect(store.findDeviceTokenByHash('hash-pat', NOW)).toBeNull();
    // A device credential without an expiry is revoked too: device credentials always expire.
    expect(store.findDeviceTokenByHash('hash-forever', NOW)).toBeNull();
    const devices = store.listDevices('household', NOW);
    expect(devices.map((device) => ({ id: device.id, deviceName: device.deviceName, client: device.client, expiresAt: device.expiresAt }))).toEqual([
      { id: 'tok_orphan', deviceName: 'iPad', client: null, expiresAt: 4102444800 },
      { id: 'tok_device', deviceName: 'iPhone', client: 'Sugar iOS', expiresAt: 4102444800 },
    ]);
    expect(store.findDeviceTokenByHash('hash-device', NOW)).toMatchObject({ token: { deviceName: 'iPhone', client: 'Sugar iOS' }, user: { id: 'household' } });
    expect(store.metricsSnapshot(NOW).activeDeviceTokens).toBe(2);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('Auth helper', () => {
  it('hashes tokens and compares them in constant time', async () => {
    const { tokensEqual } = await import('../src/auth.js');
    expect(hashToken('a')).not.toBe(hashToken('b'));
    expect(tokensEqual('a', 'a')).toBe(true);
    expect(tokensEqual('a', 'b')).toBe(false);
  });
});
