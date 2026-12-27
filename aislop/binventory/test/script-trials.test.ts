import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { codeHash } from '../src/server/invites.js';
import type { ScriptOutcome } from '../src/server/script-runner.js';
import { tryScript } from '../src/server/scripts.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { loginFor } from '../src/server/users.js';
import { MAX_SCRIPTS } from '../src/shared/scripts.js';
import type { NewInvite } from '../src/shared/types.js';
import { identityOf, MAIN, startApp, type TestApp } from './helpers.js';

const source = 'return null';
const TRIALS = 4;
let app: TestApp;
let site: ReturnType<TestApp['open']>;
beforeEach(async () => {
  app = await startApp();
  site = app.open();
});
afterEach(() => app.close());

async function trial(loginId = app.loginId) {
  const cookie = sessionCookie(await createSession(app.db, loginId));
  return site.request('/api/scripts/try', {
    method: 'POST',
    headers: { cookie, 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json' },
    body: JSON.stringify({ source, sample: 'SN:0012345' }),
  });
}

it('allows one pending trial per person across windows, and another after a failure', async () => {
  const finish = Promise.withResolvers<ScriptOutcome>();
  const run = vi.spyOn(app.runner, 'run').mockReturnValueOnce(finish.promise);
  const first = trial();
  try {
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    const next = await trial();
    expect(next.status).toBe(429);
    expect(await next.json()).toMatchObject({ error: expect.stringContaining('already trying a script') });
    expect(run).toHaveBeenCalledOnce();
  } finally {
    finish.reject(new Error('The script worker stopped'));
    await first;
  }
  expect(await (await trial()).json()).toEqual({ findings: [] });
});

it('keeps a short line for people trying scripts and frees their places afterwards', async () => {
  const finish = Promise.withResolvers<ScriptOutcome>();
  const run = vi.spyOn(app.runner, 'run');
  const pending = [];
  for (let index = 0; index < TRIALS; index++) {
    const { id, code } = (await (await app.send('POST', '/api/household/invites')).json()) as NewInvite;
    const identity = identityOf(`reader${index}@example.com`);
    const login = await app.db.transaction((tx) => loginFor(tx, MAIN.key, identity, { id, codeHash: codeHash(code) }));
    if (typeof login !== 'number') throw new Error('Could not add a reader');
    run.mockReturnValueOnce(finish.promise);
    pending.push(trial(login));
  }
  try {
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(TRIALS));
    const next = await trial();
    expect(next.status).toBe(503);
    expect(await next.json()).toMatchObject({ error: expect.stringContaining('Try again') });
    expect(run).toHaveBeenCalledTimes(TRIALS);
  } finally {
    finish.resolve({ ok: true, value: null });
    await Promise.all(pending);
  }
  expect((await trial()).status).toBe(200);
});

it('leaves room for a full set of label readers alongside trials and reopens after they finish', async () => {
  const run = () => app.runner.run({ source, codes: [] });
  const line = Promise.all(Array.from({ length: MAX_SCRIPTS + TRIALS }, run));
  await expect(tryScript(app.runner, source, [])).rejects.toMatchObject({ status: 503, message: expect.stringContaining('Try again') });
  expect((await line).every((outcome) => outcome.ok)).toBe(true);
  expect(await tryScript(app.runner, source, [])).toEqual({ findings: [] });
});
