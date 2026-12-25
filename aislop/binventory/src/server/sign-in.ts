import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { html } from 'hono/html';
import * as oidc from 'openid-client';
import { z } from 'zod';
import { fail, readBody } from './context.js';
import type { SignInFailure } from './metrics.js';
import { COOKIE, endSession, hash, isRecent, readSession, startSession } from './sessions.js';
import { isLoopback, type Provider, type SignInSettings } from './settings.js';
import { DatabaseUnavailable, type Database } from './storage.js';
import { addLogin, recognizeLogin, type Identity } from './users.js';

const ATTEMPT_COOKIE = '__Host-binventory-attempt-';
const ATTEMPT_SECONDS = 10 * 60;
const MOST_ATTEMPTS = 5;

const attemptSchema = z.object({
  provider: z.string(),
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  returnTo: z.string(),
  addToSession: z.string().nullable(),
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
  return url.origin === origin ? url.pathname + url.search : '/';
}

const signInPath = (returnTo: string, provider?: Provider) =>
  `/auth/sign-in?${new URLSearchParams({ to: returnTo, ...(provider && { with: provider.id }) })}`;

interface Notice {
  title: string;
  message?: string;
  links: { href: string; text: string }[];
}

const page = ({ title, message, links }: Notice) =>
  html`<!doctype html>
    <html lang="en">
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width" />
      <title>binventory</title>
      <body style="font: 1.1rem/1.5 system-ui; max-width: 28rem; margin: 20vh auto; padding: 0 1.5rem">
        <h1 style="font-size: 1.5rem">${title}</h1>
        ${message && html`<p>${message}</p>`} ${links.map(({ href, text }) => html`<p><a href="${href}">${text}</a></p>`)}
      </body>
    </html>`;

const refuse = (c: Context, status: 400 | 403 | 409 | 502, message: string, returnTo = '/') =>
  c.html(page({ title: 'You are not signed in', message, links: [{ href: signInPath(returnTo), text: 'Sign in' }] }), status);

const refuseLogin = (c: Context, status: 400 | 403 | 409, message: string) =>
  c.html(
    page({ title: 'The login was not added', message, links: [{ href: '/account', text: 'Back to your account' }] }),
    status,
  );

interface SignInOptions {
  db: Database;
  settings: SignInSettings;
  onFailure(reason: SignInFailure): void;
  fetch?: oidc.CustomFetch | undefined;
}

export function signInRoutes({ db, settings, onFailure, fetch }: SignInOptions): Hono {
  const { providers } = settings;
  const configurations = new Map<string, Promise<oidc.Configuration>>();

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

  const begin = async (c: Context, provider: Provider, returnTo: string, addToSession: string | null = null) => {
    const attempt: Attempt = {
      provider: provider.id,
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      verifier: oidc.randomPKCECodeVerifier(),
      returnTo,
      addToSession,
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
    setCookie(c, attemptCookie(attempt.state), encode(attempt), { ...COOKIE, maxAge: ATTEMPT_SECONDS });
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
    return c.redirect(`/account?login=${result}`);
  };

  const finish = async (c: Context, provider: Provider) => {
    const cookie = attemptCookie(c.req.query('state') ?? '');
    const attempt = decode(getCookie(c, cookie));
    deleteCookie(c, cookie, COOKIE);
    if (!attempt) {
      if (await readSession(c, db, providers)) return c.redirect('/');
      onFailure('expired');
      return refuse(c, 400, 'This sign-in took too long or started in another browser.');
    }

    let identity: Identity;
    try {
      identity = await verify(c, provider, attempt);
    } catch (error) {
      console.warn('sign-in refused:', error instanceof Error ? error.message : error);
      onFailure('invalid');
      const message = 'The sign-in could not be verified.';
      return attempt.addToSession ? refuseLogin(c, 403, message) : refuse(c, 403, message, attempt.returnTo);
    }
    if (attempt.addToSession) return finishAdding(c, provider, identity, attempt.addToSession);

    const loginId = await recognizeLogin(db, provider.key, identity);
    if (loginId === null) {
      onFailure('not_allowed');
      return refuse(c, 403, 'This account is not on the list of people who can use binventory.', attempt.returnTo);
    }
    await startSession(c, db, loginId);
    return c.redirect(attempt.returnTo);
  };

  const app = new Hono();

  app.onError((error, c) => {
    if ('getResponse' in error) return c.json({ error: error.message }, error.getResponse().status as 401);
    if (error instanceof DatabaseUnavailable) throw error;
    console.error('sign-in failed:', error.message, error.cause ?? '');
    onFailure('provider');
    const message = 'The sign-in service did not answer as expected. Try again.';
    return c.req.method === 'POST' ? c.json({ error: message }, 502) : refuse(c, 502, message);
  });

  app.get('/sign-in', async (c) => {
    const returnTo = localPath(c.req.query('to'));
    const chosen = providers.length === 1 ? providers[0] : providers.find(({ id }) => id === c.req.query('with'));
    if (chosen) return c.redirect(await begin(c, chosen, returnTo));
    const links = providers.map((provider) => ({ href: signInPath(returnTo, provider), text: `Sign in with ${provider.name}` }));
    return c.html(page({ title: 'Sign in to binventory', links }));
  });

  for (const provider of providers) {
    app.get(provider.callback.replace(/^\/auth/, ''), (c) => finish(c, provider));
  }

  app.post('/add-login', async (c) => {
    const session = await readSession(c, db, providers);
    if (!session) throw fail(401, 'You are not signed in');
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
