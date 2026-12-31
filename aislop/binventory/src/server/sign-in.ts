import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, getSignedCookie, setSignedCookie } from 'hono/cookie';
import * as oidc from 'openid-client';
import { z } from 'zod';
import { codeIn } from '../shared/invite-code.js';
import { newHousehold } from '../shared/households.js';
import { fail, inTransaction, readBody, requireSameAccount } from './context.js';
import { FIRST, inHousehold, keepHousehold, startHousehold } from './households.js';
import { inviteAttempts } from './invite-attempts.js';
import { codeHash, inviteKey, lookupHashes } from './invites.js';
import { limitStrangers } from './limit-calls.js';
import type { SignInFailure } from './metrics.js';
import { requestAddress, visitor } from './request-address.js';
import { logFailure } from './request-failure.js';
import { securityEvent } from './security-events.js';
import { COOKIE, endSession, hash, isRecent, readSession, startSession } from './sessions.js';
import { isLoopback, type Provider, type SignInSettings } from './settings.js';
import type { Notice, Splash } from './splash.js';
import { DatabaseUnavailable, type Database } from './storage.js';
import { addLogin, resolveSignIn, type Identity } from './users.js';

const ATTEMPT_COOKIE = '__Host-binventory-attempt-';
const ATTEMPT_SECONDS = 10 * 60;
const MOST_ATTEMPTS = 5;

const attemptSchema = z.strictObject({
  provider: z.string(),
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  returnTo: z.string().transform(localPath),
  addToSession: z.string().nullable(),
  invite: z.object({ id: z.number(), codeHash: z.string(), start: newHousehold.optional() }).optional(),
  expiresAt: z.number(),
});
type Attempt = z.infer<typeof attemptSchema>;

const attemptCookie = (state: string) => ATTEMPT_COOKIE + hash(state).slice(0, 12);
const encode = (attempt: Attempt) => Buffer.from(JSON.stringify(attempt)).toString('base64url');

function decode(cookie: string | undefined): Attempt | null {
  try {
    return attemptSchema.parse(JSON.parse(Buffer.from(cookie ?? '', 'base64url').toString()));
  } catch {
    return null;
  }
}

function localPath(path: string | undefined): string {
  const origin = 'https://binventory.invalid';
  if (!path?.startsWith('/') || !URL.canParse(path, origin)) return '/';
  const url = new URL(path, origin);
  const local = url.pathname + url.search;
  return url.origin === origin && !local.startsWith('//') ? local : '/';
}

const signInPath = (returnTo: string) => `/auth/sign-in?${new URLSearchParams({ to: returnTo })}`;

interface SignInOptions {
  db: Database;
  allowNewHouseholds: boolean;
  settings: SignInSettings;
  splash: Splash;
  onFailure(reason: SignInFailure): void;
  fetch?: oidc.CustomFetch | undefined;
}

export function signInRoutes({ db, allowNewHouseholds, settings, splash, onFailure, fetch }: SignInOptions): Hono {
  const { providers } = settings;
  const lookupKey = inviteKey(providers[0]!.clientSecret, 'lookup');
  const checkInvite = inviteAttempts(db, lookupKey);
  const cookieKey = hash(`binventory:attempt:${providers[0]!.clientSecret}`);
  const configurations = new Map<string, Promise<oidc.Configuration>>();

  const refuseLogin = (c: Context, status: Notice['status'], detail: string) =>
    splash.sendBack(
      c,
      { status, reason: 'The login was not added', detail, temper: 'judging' },
      { href: '/account', text: 'Back to your account' },
    );

  const configure = (provider: Provider) => {
    const existing = configurations.get(provider.id);
    if (existing) return existing;
    const issuer = new URL(provider.issuer);
    const found = oidc
      .discovery(issuer, provider.clientId, provider.clientSecret, undefined, {
        ...(fetch && { [oidc.customFetch]: fetch }),
        execute: [oidc.enableNonRepudiationChecks, ...(isLoopback(issuer) ? [oidc.allowInsecureRequests] : [])],
      })
      .catch((error: unknown) => {
        configurations.delete(provider.id);
        throw error;
      });
    configurations.set(provider.id, found);
    return found;
  };

  const forgetOldAttempts = (c: Context) => {
    const attempts = Object.keys(getCookie(c)).filter((name) => name.startsWith(ATTEMPT_COOKIE));
    if (attempts.length >= MOST_ATTEMPTS) for (const name of attempts) deleteCookie(c, name, COOKIE);
  };

  const begin = async (
    c: Context, provider: Provider, returnTo: string, addToSession: string | null = null, invite?: Attempt['invite'],
  ) => {
    const attempt: Attempt = {
      provider: provider.id,
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      verifier: oidc.randomPKCECodeVerifier(),
      returnTo,
      addToSession,
      invite,
      expiresAt: Date.now() + ATTEMPT_SECONDS * 1000,
    };
    const target = oidc.buildAuthorizationUrl(await configure(provider), {
      redirect_uri: settings.publicUrl + provider.callback,
      scope: 'openid email',
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(attempt.verifier),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    forgetOldAttempts(c);
    await setSignedCookie(c, attemptCookie(attempt.state), encode(attempt), cookieKey, { ...COOKIE, maxAge: ATTEMPT_SECONDS });
    return target.href;
  };

  const verify = async (c: Context, provider: Provider, attempt: Attempt): Promise<Identity> => {
    if (attempt.provider !== provider.id) throw new Error('the answer came from another provider');
    const tokens = await oidc.authorizationCodeGrant(
      await configure(provider),
      new URL(settings.publicUrl + provider.callback + new URL(c.req.url).search),
      {
        pkceCodeVerifier: attempt.verifier,
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
        idTokenExpected: true,
      },
    );
    const claims = tokens.claims()!;
    const email = typeof claims['email'] === 'string' ? claims['email'] : '';
    return { subject: claims.sub, email, verified: claims['email_verified'] === true && email !== '' };
  };

  const finishAdding = async (c: Context, provider: Provider, identity: Identity, sessionId: string) => {
    const session = await readSession(c, db, providers);
    if (session?.id !== sessionId) {
      onFailure('other_session');
      return refuseLogin(c, 403, 'You signed out or changed accounts in the meantime. Start again from your account page.');
    }
    const result = await addLogin(db, session.userId, provider.key, identity);
    if (result === 'taken') {
      onFailure('login_taken');
      return refuseLogin(c, 409, 'That login already belongs to someone else.');
    }
    if (result === 'added') securityEvent(session.userId, { event: 'login-added' });
    return c.redirect(`/account?login=${result}`);
  };

  const finish = async (c: Context, provider: Provider) => {
    const cookie = attemptCookie(c.req.query('state') ?? '');
    const attempt = decode((await getSignedCookie(c, cookieKey, cookie)) || undefined);
    deleteCookie(c, cookie, COOKIE);
    if (!attempt || attempt.expiresAt <= Date.now()) {
      if (await readSession(c, db, providers)) return c.redirect('/');
      onFailure('expired');
      return splash.askToSignIn(c, {
        returnTo: '/',
        notice: {
          status: 400,
          reason: 'That sign-in took too long',
          detail: 'Or it started in another browser. The cats fell asleep waiting, so please start again.',
          temper: 'sleepy',
        },
      });
    }

    let identity: Identity;
    try {
      identity = await verify(c, provider, attempt);
    } catch (error) {
      console.warn('sign-in refused:', error instanceof Error ? error.constructor.name : 'unknown error');
      onFailure('invalid');
      if (attempt.addToSession) return refuseLogin(c, 403, 'The sign-in could not be verified.');
      return splash.askToSignIn(c, {
        returnTo: attempt.returnTo,
        notice: {
          status: 403,
          reason: 'That sign-in could not be verified',
          detail: 'The cats sniffed it and were not convinced. Please try again.',
          temper: 'judging',
        },
      });
    }
    if (attempt.addToSession) return finishAdding(c, provider, identity, attempt.addToSession);

    const { invite } = attempt;
    const proof = invite && { id: invite.id, hashes: lookupHashes(lookupKey, invite.codeHash) };
    const home = invite?.start;
    if (home && !allowNewHouseholds) return splash.refuseInvite(c, 'Invites for new households are off.');
    const complete = () => db.transaction(async (tx) => {
      const result = await resolveSignIn(tx, provider.key, identity, proof,
        home && ((person) => startHousehold(inTransaction(db, tx), home.name, person, Date.now(), home.country)));
      if (result && typeof result !== 'string') await startSession(c, tx, result.loginId);
      return result;
    });
    const login = await (home ? inHousehold(FIRST, complete) : complete());
    if (typeof login === 'string') return splash.refuseInvite(c, login);
    if (login === null) {
      onFailure('not_allowed');
      return splash.askToSignIn(c, {
        returnTo: attempt.returnTo,
        refusedBy: provider,
        notice: {
          status: 403,
          reason: `This ${provider.name} account is not on the list`,
          detail: 'Only people on it can use inventory. The cats checked twice.',
          temper: 'judging',
        },
      });
    }
    if ('usedInvite' in login) securityEvent(login.userId, { event: 'invite-used', invite: login.usedInvite });
    if ('added' in login) securityEvent(login.userId, { event: 'login-added' });
    securityEvent(login.userId, { event: 'signed-in' });
    if ('household' in login && login.household) {
      await inHousehold(login.household, () => db.announce(''));
      keepHousehold(c, login.household);
    }
    return c.redirect(attempt.returnTo);
  };

  const app = new Hono();

  app.onError((error, c) => {
    if ('getResponse' in error) return c.json({ error: error.message }, error.getResponse().status as 401);
    if (error instanceof DatabaseUnavailable) throw error;
    logFailure(c, 'sign-in failed:', error);
    onFailure('provider');
    if (c.req.method === 'POST') {
      return c.json({ error: 'The sign-in service did not answer as expected. Try again.' }, 502);
    }
    return splash.askToSignIn(c, {
      returnTo: '/',
      notice: {
        status: 502,
        reason: `${providers.length === 1 ? providers[0]!.name : 'The sign-in service'} did not answer as expected`,
        detail: 'Please try again in a moment. The cats say they did not touch the cable.',
      },
    });
  });

  app.get('/sign-in', async (c) => {
    const returnTo = localPath(c.req.query('to'));
    const chosen = providers.length === 1 ? providers[0] : providers.find(({ id }) => id === c.req.query('with'));
    if (chosen) return c.redirect(await begin(c, chosen, returnTo));
    return splash.askToSignIn(c, { returnTo });
  });

  app.get('/invite', async (c) => {
    if (!c.req.header('accept')?.includes('text/html') && await readSession(c, db, providers)) return c.redirect('/#');
    return splash.enterInvite(c);
  });

  app.post('/invite', async (c) => {
    const body = c.req.header('content-type')?.startsWith('application/json')
      ? await c.req.json<Record<string, unknown>>().catch(() => null)
      : Object.fromEntries(new URLSearchParams(await c.req.text()));
    const input = typeof body?.['code'] === 'string' ? body['code'] : '';
    const code = codeIn(input, settings.publicUrl);
    const { invite, error } = await checkInvite(requestAddress(c, settings.trustTraefik), code);
    if (!invite) return splash.refuseInvite(c, error ?? 'That code didn’t work');
    if (invite.household_id === null) {
      if (!allowNewHouseholds) return splash.refuseInvite(c, 'Invites for new households are off.');
      const start = newHousehold.safeParse(body);
      if (body?.['join'] !== '1' || !start.success) return splash.offerHousehold(c, invite.inviter, code);
      return c.redirect(await begin(c, providers[0]!, '/', null, { id: invite.id, codeHash: codeHash(code), start: start.data }), 303);
    }
    if (body?.['join'] !== '1') return splash.offerInvite(c, invite.inviter, invite.household, code);
    return c.redirect(await begin(c, providers[0]!, '/', null, { id: invite.id, codeHash: codeHash(code) }), 303);
  });

  // Each answer is a question to the sign-in service, and anybody can make one up.
  const inTurn = limitStrangers({ atOnce: 4, inLine: 40, perMinute: 30 });
  for (const provider of providers) {
    app.get(provider.callback.replace(/^\/auth/, ''), async (c) => {
      const answer = await inTurn(visitor(requestAddress(c, settings.trustTraefik)), () => finish(c, provider));
      if (answer) return answer;
      onFailure('too_many');
      c.header('Retry-After', '60');
      return splash.sendBack(
        c,
        { status: 429, reason: 'Too many sign-ins at once', detail: 'The cats need a minute.', temper: 'sleepy' },
        { href: provider.callback + new URL(c.req.url).search, text: 'Try again' },
      );
    });
  }

  app.post('/add-login', async (c) => {
    const session = await readSession(c, db, providers);
    if (!session) throw fail(401, 'You are not signed in');
    requireSameAccount(c, session);
    const { provider: id } = await readBody(c, z.object({ provider: z.string() }));
    const provider = providers.find((candidate) => candidate.id === id);
    if (!provider) throw fail(400, 'Unknown sign-in service');
    if (!isRecent(session)) return c.json({ location: signInPath('/account?login=confirmed') });
    return c.json({ location: await begin(c, provider, '/account', session.id) });
  });

  app.post('/sign-out', async (c) => {
    await endSession(c, db);
    return c.body(null, 204);
  });

  return app;
}
