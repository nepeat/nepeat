import { createHash, randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { html } from 'hono/html';
import * as oidc from 'openid-client';
import { z } from 'zod';
import type { SignInFailure } from './metrics.js';
import { isLoopback, type SignInSettings } from './settings.js';
import type { Database } from './storage.js';

const SESSION_COOKIE = '__Host-binventory';
const ATTEMPT_COOKIE = '__Host-binventory-attempt-';
const MOST_ATTEMPTS = 5;
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const ATTEMPT_SECONDS = 10 * 60;
const COOKIE = { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' } as const;

const attemptSchema = z.object({
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  returnTo: z.string(),
});
type Attempt = z.infer<typeof attemptSchema>;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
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

export function createSession(db: Database, email: string, now = Date.now()): string {
  const token = randomBytes(32).toString('base64url');
  db.run('DELETE FROM sessions WHERE expires_at <= ?', now);
  db.run(
    'INSERT INTO sessions (token_hash, email, expires_at) VALUES (?, ?, ?)',
    hash(token),
    email,
    now + SESSION_SECONDS * 1000,
  );
  return token;
}

export const sessionCookie = (token: string) => `${SESSION_COOKIE}=${token}`;

export function readSession(c: Context, db: Database, settings: SignInSettings): string | null {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const session = db.first<{ email: string }>(
    'SELECT email FROM sessions WHERE token_hash = ? AND expires_at > ?',
    hash(token),
    Date.now(),
  );
  return session && settings.allowedEmails.has(session.email) ? session.email : null;
}

const refusal = (c: Context, status: 400 | 403 | 502, message: string, returnTo = '/') =>
  c.html(
    html`<!doctype html>
      <html lang="en">
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width" />
        <title>binventory</title>
        <body style="font: 1.1rem/1.5 system-ui; max-width: 28rem; margin: 20vh auto; padding: 0 1.5rem">
          <h1 style="font-size: 1.5rem">You are not signed in</h1>
          <p>${message}</p>
          <p><a href="/auth/sign-in?to=${encodeURIComponent(returnTo)}">Sign in</a></p>
        </body>
      </html>`,
    status,
  );

interface SignInOptions {
  db: Database;
  settings: SignInSettings;
  onFailure(reason: SignInFailure): void;
  fetch?: oidc.CustomFetch | undefined;
}

export function signInRoutes({ db, settings, onFailure, fetch }: SignInOptions): Hono {
  const issuer = new URL(settings.issuer);
  const redirectUri = `${settings.publicUrl}/auth/callback`;
  let provider: Promise<oidc.Configuration> | undefined;
  const findProvider = () => {
    provider ??= oidc
      .discovery(issuer, settings.clientId, settings.clientSecret, undefined, {
        ...(fetch && { [oidc.customFetch]: fetch }),
        execute: [oidc.enableNonRepudiationChecks, ...(isLoopback(issuer) ? [oidc.allowInsecureRequests] : [])],
      })
      .catch((error: unknown) => {
        provider = undefined;
        throw error;
      });
    return provider;
  };

  const app = new Hono();

  app.onError((error, c) => {
    console.error('sign-in failed:', error.message, error.cause ?? '');
    onFailure('provider');
    return refusal(c, 502, 'The sign-in service did not answer as expected. Try again.');
  });

  const forgetOldAttempts = (c: Context) => {
    const attempts = Object.keys(getCookie(c)).filter((name) => name.startsWith(ATTEMPT_COOKIE));
    if (attempts.length >= MOST_ATTEMPTS) for (const name of attempts) deleteCookie(c, name, COOKIE);
  };

  app.get('/sign-in', async (c) => {
    const attempt: Attempt = {
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      verifier: oidc.randomPKCECodeVerifier(),
      returnTo: localPath(c.req.query('to')),
    };
    const target = oidc.buildAuthorizationUrl(await findProvider(), {
      redirect_uri: redirectUri,
      scope: 'openid email',
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(attempt.verifier),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    forgetOldAttempts(c);
    setCookie(c, attemptCookie(attempt.state), encode(attempt), { ...COOKIE, maxAge: ATTEMPT_SECONDS });
    return c.redirect(target.href);
  });

  app.get('/callback', async (c) => {
    const cookie = attemptCookie(c.req.query('state') ?? '');
    const attempt = decode(getCookie(c, cookie));
    deleteCookie(c, cookie, COOKIE);
    if (!attempt) {
      if (readSession(c, db, settings)) return c.redirect('/');
      onFailure('expired');
      return refusal(c, 400, 'This sign-in took too long or started in another browser.');
    }

    let claims: oidc.IDToken | undefined;
    try {
      const tokens = await oidc.authorizationCodeGrant(
        await findProvider(),
        new URL(redirectUri + new URL(c.req.url).search),
        {
          pkceCodeVerifier: attempt.verifier,
          expectedState: attempt.state,
          expectedNonce: attempt.nonce,
          idTokenExpected: true,
        },
      );
      claims = tokens.claims();
    } catch (error) {
      console.warn('sign-in refused:', error instanceof Error ? error.message : error);
      onFailure('invalid');
      return refusal(c, 403, 'The sign-in could not be verified.', attempt.returnTo);
    }

    const email = typeof claims?.['email'] === 'string' ? claims['email'].toLowerCase() : '';
    if (claims?.['email_verified'] !== true || !settings.allowedEmails.has(email)) {
      onFailure('not_allowed');
      return refusal(
        c,
        403,
        'This account is not on the list of people who can use binventory.',
        attempt.returnTo,
      );
    }
    setCookie(c, SESSION_COOKIE, createSession(db, email), { ...COOKIE, maxAge: SESSION_SECONDS });
    return c.redirect(attempt.returnTo);
  });

  app.post('/sign-out', (c) => {
    db.run('DELETE FROM sessions WHERE token_hash = ?', hash(getCookie(c, SESSION_COOKIE) ?? ''));
    deleteCookie(c, SESSION_COOKIE, COOKIE);
    return c.body(null, 204);
  });

  return app;
}
