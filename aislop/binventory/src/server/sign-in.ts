import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, getSignedCookie, setCookie, setSignedCookie } from 'hono/cookie';
import * as oidc from 'openid-client';
import { z } from 'zod';
import { codeIn } from '../shared/invite-code.js';
import { newHousehold } from '../shared/households.js';
import { fail, inTransaction, readBody, requireSameAccount } from './context.js';
import {
  fetchFor, HOUSEHOLD_CONFIRMED, openProvider, passTest, providerAt, readProvider, stillOpen, ANSWERS_WITHIN_SECONDS, type HouseholdProvider,
} from './household-sign-in.js';
import { FIRST, inHousehold, keepHousehold, startHousehold } from './households.js';
import { inviteAttempts } from './invite-attempts.js';
import { codeHash, inviteKey, isAdmin, lookupHashes } from './invites.js';
import { endLogin, groupsOf, keepCheck, mayEnter } from './login-checks.js';
import { limitStrangers } from './limit-calls.js';
import type { SignInFailure } from './metrics.js';
import { requestAddress, visitor } from './request-address.js';
import { logFailure } from './request-failure.js';
import { securityEvent } from './security-events.js';
import { COOKIE, endSession, hash, isRecent, readSession, startSession, type ActiveSession } from './sessions.js';
import { GOOGLE, isLoopback, type Provider, type SignInSettings } from './settings.js';
import type { Notice, Splash } from './splash.js';
import { DatabaseUnavailable, type Database } from './storage.js';
import { addLogin, resolveSignIn, type Identity } from './users.js';

const ATTEMPT_COOKIE = '__Host-binventory-attempt-';
/** The address of the household's own sign-in page that this browser has used. */
const HOME_COOKIE = '__Host-binventory-sign-in';
const YEAR = 365 * 24 * 60 * 60;
const ATTEMPT_SECONDS = 10 * 60;
const MOST_ATTEMPTS = 5;
/** Services move their addresses now and then. */
const KNOWN_FOR = 60 * 60 * 1000;
const ASK_AGAIN_AFTER = 60 * 1000;

const attemptSchema = z.strictObject({
  provider: z.string(),
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  returnTo: z.string().transform(localPath),
  addToSession: z.string().nullable(),
  test: z.boolean().optional(),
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

const CONFIRMED = '/account?login=confirmed';

/** Leads through a fresh sign-in with the login that is in use, which is asked for before logins change. */
export const confirmPath = ({ issuer }: ActiveSession, providers: readonly Provider[], to = CONFIRMED) =>
  `/auth/sign-in?${new URLSearchParams({
    to, with: providers.find(({ key }) => key === issuer)!.id, again: '1',
  })}`;

export const LIMITED = 'Sign in with another login to change this.';

/** What the general page shows only to a browser that has come in this way. */
export const rememberedProvider = (c: Context, db: Database, settings: SignInSettings) => providerAt(db, getCookie(c, HOME_COOKIE), settings);

const householdOf = (provider: Provider) => ('household' in provider ? (provider as HouseholdProvider) : null);

/** The service could not be reached or did not say anything about the sign-in. */
const isUnanswered = (error: unknown) =>
  (error instanceof TypeError && error.message === 'fetch failed') ||
  (error instanceof oidc.ClientError &&
    [undefined, 'OAUTH_TIMEOUT', 'OAUTH_RESPONSE_IS_NOT_CONFORM', 'OAUTH_RESPONSE_IS_NOT_JSON'].includes(error.code));

interface Begin {
  returnTo: string;
  addToSession?: string;
  invite?: Attempt['invite'];
  /** An owner tries a household's own provider before turning it on. */
  test?: boolean;
  /** The service asks for the password again, also when it still knows the browser. Google has no such question. */
  again?: boolean;
}

/** The groups are in `profile`, as with Authentik. A refresh token comes only where the service knows that scope. */
const scopeFor = ({ isAsked }: Provider, configuration: oidc.Configuration) => ['openid', 'email', ...(isAsked
  ? ['profile', 'offline_access'].filter((scope) => configuration.serverMetadata().scopes_supported?.includes(scope)) : [])].join(' ');

class OtherPerson extends Error {}
class TurnedOff extends Error {}

/** For an answer that no sign-in of this browser has asked for. Nothing is ever sent to it. */
const UNKNOWN: Provider = { id: '', name: '', issuer: 'https://unknown.invalid', key: '', clientId: '', clientSecret: '', callback: '' };

/** The service that the request is about, for the page that says it did not answer. */
type SignInEnv = { Variables: { asked?: Provider } };

interface SignInOptions {
  db: Database;
  allowNewHouseholds: boolean;
  settings: SignInSettings;
  splash: Splash;
  onFailure(reason: SignInFailure): void;
  fetch?: oidc.CustomFetch | undefined;
}

export function signInRoutes({ db, allowNewHouseholds, settings, splash, onFailure, fetch }: SignInOptions): Hono<SignInEnv> {
  const { providers } = settings;
  const lookupKey = inviteKey(providers[0]!.clientSecret, 'lookup');
  const checkInvite = inviteAttempts(db, lookupKey);
  const cookieKey = hash(`binventory:attempt:${providers[0]!.clientSecret}`);
  const configurations = new Map<string, { found: Promise<oidc.Configuration>; until: number }>();

  const refuseLogin = (c: Context, status: Notice['status'], detail: string) =>
    splash.sendBack(
      c,
      { status, reason: 'The login was not added', detail, temper: 'judging' },
      { href: '/account', text: 'Back to your account' },
    );

  const configure = (provider: Provider) => {
    const known = configurations.get(provider.id);
    if (known && Date.now() < known.until) return known.found;
    const issuer = new URL(provider.issuer);
    const own = householdOf(provider);
    // What was known of an earlier one of this household must not answer for this one.
    if (own) for (const id of configurations.keys()) if (id.startsWith(`household:${own.household}:`)) configurations.delete(id);
    const ask = fetch ?? (own ? fetchFor(own.household, settings) : undefined);
    const asked = oidc
      .discovery(issuer, provider.clientId, provider.clientSecret, undefined, {
        ...(ask && { [oidc.customFetch]: ask }),
        execute: [oidc.enableNonRepudiationChecks, ...(!own && isLoopback(issuer) ? [oidc.allowInsecureRequests] : [])],
        timeout: ANSWERS_WITHIN_SECONDS,
      });
    const next = { found: asked, until: Date.now() + KNOWN_FOR };
    next.found = asked.catch((error: unknown) => {
      if (!known) {
        configurations.delete(provider.id);
        throw error;
      }
      next.until = Date.now() + ASK_AGAIN_AFTER;
      return known.found;
    });
    configurations.set(provider.id, next);
    return next.found;
  };

  const forgetOldAttempts = (c: Context) => {
    const attempts = Object.keys(getCookie(c)).filter((name) => name.startsWith(ATTEMPT_COOKIE));
    if (attempts.length >= MOST_ATTEMPTS) for (const name of attempts) deleteCookie(c, name, COOKIE);
  };

  const begin = async (c: Context<SignInEnv>, provider: Provider, { returnTo, addToSession, invite, test, again }: Begin) => {
    c.set('asked', provider);
    const attempt: Attempt = {
      provider: provider.id,
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      verifier: oidc.randomPKCECodeVerifier(),
      returnTo,
      addToSession: addToSession ?? null,
      test,
      invite,
      expiresAt: Date.now() + ATTEMPT_SECONDS * 1000,
    };
    const configuration = await configure(provider);
    const target = oidc.buildAuthorizationUrl(configuration, {
      redirect_uri: settings.publicUrl + provider.callback,
      scope: scopeFor(provider, configuration),
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(attempt.verifier),
      code_challenge_method: 'S256',
      prompt: 'select_account',
      ...(again && provider.key !== GOOGLE && { max_age: '60' }),
    });
    if (householdOf(provider) && target.protocol !== 'https:') throw new Error('the page of the service is not private');
    forgetOldAttempts(c);
    await setSignedCookie(c, attemptCookie(attempt.state), encode(attempt), cookieKey, { ...COOKIE, maxAge: ATTEMPT_SECONDS });
    return target.href;
  };

  const verify = async (c: Context, provider: Provider, attempt: Attempt): Promise<Identity & { signedInAt?: number }> => {
    if (attempt.provider !== provider.id) throw new Error('the answer came from another provider');
    const configuration = await configure(provider);
    const tokens = await oidc.authorizationCodeGrant(
      configuration,
      new URL(settings.publicUrl + provider.callback + new URL(c.req.url).search),
      {
        pkceCodeVerifier: attempt.verifier,
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
        idTokenExpected: true,
      },
    );
    const claims = tokens.claims()!;
    // Some services tell the address only when they are asked for it.
    const about = claims['email'] === undefined && configuration.serverMetadata().userinfo_endpoint
      ? await oidc.fetchUserInfo(configuration, tokens.access_token, claims.sub) : claims;
    const email = typeof about['email'] === 'string' ? about['email'] : '';
    return {
      subject: claims.sub, email, verified: (provider.trustEmails === true || about['email_verified'] === true) && email !== '',
      // A service that still knew the browser did not ask for anything, so that is no fresh sign-in, and nor is one that says nothing.
      ...(provider.isAsked && { groups: await groupsOf(provider, configuration, { claims, token: tokens.access_token }), refreshToken: tokens.refresh_token }),
      ...(provider.key !== GOOGLE && { signedInAt: Math.min(Date.now(), (claims.auth_time ?? 0) * 1000) }),
    };
  };

  const finishAdding = async (c: Context, provider: Provider, identity: Identity, attempt: Attempt) => {
    const session = await readSession(c, db, providers);
    if (session?.id !== attempt.addToSession || session.only !== null) {
      onFailure('other_session');
      return refuseLogin(c, 403, 'You signed out or changed accounts in the meantime. Start again from your account page.');
    }
    if (!isRecent(session)) {
      onFailure('expired');
      return refuseLogin(c, 403, 'It took too long. Start again from your account page.');
    }
    const own = householdOf(provider);
    if (!mayEnter(provider, identity)) return refuseLogin(c, 403, `You are not in the group ${provider.memberGroup}.`);
    if (own && attempt.test) {
      const isSame = await db.transaction((tx) => inHousehold(own.household, async () => await isAdmin(tx, session.userId) && passTest(tx, own)));
      if (!isSame) return refuseLogin(c, 409, 'The settings changed in the meantime. Test them again.');
      securityEvent(session.userId, { event: 'sign-in-tested', household: own.household });
    }
    const result = await addLogin(db, session.userId, provider.key, identity, undefined, own?.household ?? null);
    if (result === 'taken') {
      onFailure('login_taken');
      return refuseLogin(c, 409, 'That login already belongs to someone else.');
    }
    if (result === 'added') securityEvent(session.userId, { event: 'login-added' });
    return c.redirect(attempt.test ? '/account/household?sign-in=tested' : `/account?login=${result}`);
  };

  const notAnswered = (c: Context, provider: Provider | undefined, returnTo: string) => {
    onFailure('provider');
    return splash.askToSignIn(c, {
      returnTo,
      notice: {
        status: 502,
        reason: `${provider?.name ?? 'The sign-in service'} did not answer as expected`,
        detail: 'Please try again in a moment. The cats say they did not touch the cable.',
      },
    });
  };

  const finish = async (c: Context<SignInEnv>, provider: Provider) => {
    c.set('asked', provider);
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

    let identity: Awaited<ReturnType<typeof verify>>;
    try {
      identity = await verify(c, provider, attempt);
    } catch (error) {
      // Whoever typed the address of a household's own service is not told what is there.
      if (householdOf(provider) || isUnanswered(error)) {
        logFailure(c, 'sign-in failed:', error);
        if (!attempt.addToSession) return notAnswered(c, provider, attempt.returnTo);
        onFailure('provider');
        return refuseLogin(c, 502, `${provider.name} did not answer as expected. Please try again in a moment.`);
      }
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
    if (attempt.addToSession) return finishAdding(c, provider, identity, attempt);

    const { invite } = attempt;
    const proof = invite && { id: invite.id, hashes: lookupHashes(lookupKey, invite.codeHash) };
    const home = invite?.start;
    if (home && !allowNewHouseholds) return splash.refuseInvite(c, 'Invites for new spaces are off.');
    const own = householdOf(provider);
    const before = own && await readSession(c, db, providers);
    const open = provider.opens === undefined ? undefined
      : { household: provider.opens, writer: provider.writerGroup !== undefined && identity.groups!.includes(provider.writerGroup) };
    const complete = () => db.transaction(async (tx) => {
      if (!mayEnter(provider, identity)) {
        const known = await tx.first<{ id: number }>('SELECT id FROM logins WHERE issuer = ? AND subject = ?', provider.key, identity.subject);
        if (known) await endLogin(tx, known.id);
        return null;
      }
      const result = await resolveSignIn(tx, provider.key, identity, proof,
        home && ((person) => startHousehold(inTransaction(db, tx), home.name, person, Date.now(), home.country)), own?.household ?? null, open);
      if (before && result && typeof result !== 'string' && result.userId !== before.userId) throw new OtherPerson();
      // It could have been turned off or changed while it answered, which has ended only the sessions of that time.
      if (own && !await stillOpen(tx, own)) throw new TurnedOff();
      if (result && typeof result !== 'string') {
        await keepCheck(tx, provider, result.loginId, identity.refreshToken);
        await startSession(c, tx, result.loginId, identity.signedInAt);
      }
      return result;
    });
    let login: Awaited<ReturnType<typeof complete>>;
    try {
      login = await (home ? inHousehold(FIRST, complete) : complete());
    } catch (error) {
      if (error instanceof TurnedOff) return notAnswered(c, provider, attempt.returnTo);
      if (!(error instanceof OtherPerson)) throw error;
      onFailure('other_session');
      return splash.sendBack(
        c, { status: 409, reason: 'You are signed in as somebody else here', detail: 'Sign out first.', temper: 'judging' }, { href: '/', text: 'Open my inventory' },
      );
    }
    if (typeof login === 'string') return splash.refuseInvite(c, login);
    if (login === null) {
      onFailure('not_allowed');
      if (invite && !identity.verified) {
        return splash.sendBack(
          c,
          { status: 403, reason: `${provider.name} has not verified your email address`, detail: 'The invite is still open.', temper: 'sad' },
          { href: '/auth/invite', text: 'Enter the code again' },
        );
      }
      return splash.askToSignIn(c, {
        returnTo: attempt.returnTo,
        refusedBy: provider,
        ...(own && { own }),
        notice: {
          status: 403,
          reason: `This ${provider.name} account is not on the list`,
          detail: 'Only people on it can use inventory. The cats checked twice.',
          temper: 'judging',
        },
      });
    }
    if ('usedInvite' in login) securityEvent(login.userId, { event: 'invite-used', invite: login.usedInvite as number });
    if ('joined' in login) securityEvent(login.userId, { event: 'joined', household: login.household as number });
    if ('added' in login) securityEvent(login.userId, { event: 'login-added' });
    securityEvent(login.userId, { event: 'signed-in' });
    if ('household' in login && login.household) {
      await inHousehold(login.household, () => db.announce(''));
      keepHousehold(c, login.household);
    }
    if (own) {
      keepHousehold(c, own.household);
      setCookie(c, HOME_COOKIE, own.address, { ...COOKIE, maxAge: YEAR });
    }
    const isFresh = identity.signedInAt === undefined || isRecent({ signedInAt: identity.signedInAt });
    const isConfirming = [CONFIRMED, HOUSEHOLD_CONFIRMED].includes(attempt.returnTo);
    return c.redirect(isConfirming && !isFresh ? '/account?login=remembered' : attempt.returnTo);
  };

  const app = new Hono<SignInEnv>();

  app.onError((error, c) => {
    if ('getResponse' in error) return c.json({ error: error.message }, error.getResponse().status as 401);
    if (error instanceof DatabaseUnavailable) throw error;
    logFailure(c, 'sign-in failed:', error);
    const asked = c.get('asked') ?? (providers.length === 1 ? providers[0] : undefined);
    if (c.req.method === 'POST' && /\/(add-login|test-provider)$/.test(c.req.path)) {
      onFailure('provider');
      return c.json({ error: `${asked?.name ?? 'The sign-in service'} did not answer as expected. Try again.` }, 502);
    }
    return notAnswered(c, asked, localPath(c.req.query('to')));
  });

  app.get('/sign-in', async (c) => {
    const returnTo = localPath(c.req.query('to'));
    const named = providers.find(({ id }) => id === c.req.query('with'));
    const chosen = named ?? (providers.length === 1 && !await rememberedProvider(c, db, settings) ? providers[0] : undefined);
    if (chosen) return c.redirect(await begin(c, chosen, { returnTo, again: c.req.query('again') === '1' }));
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
    const own = invite.household_id === null ? null : await openProvider(db, invite.household_id, settings);
    const chosen = (body?.['with'] === 'household' && own) || (providers.find(({ id }) => id === body?.['with']) ?? providers[0]!);
    if (invite.household_id === null) {
      if (!allowNewHouseholds) return splash.refuseInvite(c, 'Invites for new spaces are off.');
      const start = newHousehold.safeParse(body);
      if (body?.['join'] !== '1' || !start.success) return splash.offerHousehold(c, invite.inviter, code);
      return c.redirect(await begin(c, chosen, { returnTo: '/', invite: { id: invite.id, codeHash: codeHash(code), start: start.data } }), 303);
    }
    if (body?.['join'] !== '1') return splash.offerInvite(c, invite.inviter, invite.household, code, own);
    return c.redirect(await begin(c, chosen, { returnTo: '/', invite: { id: invite.id, codeHash: codeHash(code) } }), 303);
  });

  // Each answer is a question to the sign-in service, and anybody can make one up.
  const queue = () => limitStrangers({ atOnce: 4, inLine: 40, perMinute: 30 });
  const answer = async (c: Context<SignInEnv>, provider: Provider, inTurn: ReturnType<typeof queue>) => {
    const answered = await inTurn(visitor(requestAddress(c, settings.trustTraefik)), () => finish(c, provider));
    if (answered) return answered;
    onFailure('too_many');
    c.header('Retry-After', '60');
    return splash.sendBack(
      c,
      { status: 429, reason: 'Too many sign-ins at once', detail: 'The cats need a minute.', temper: 'sleepy' },
      { href: provider.callback + new URL(c.req.url).search, text: 'Try again' },
    );
  };
  for (const provider of providers) {
    // For each, so that one that hangs does not hold up the others.
    const inTurn = queue();
    app.get(provider.callback.replace(/^\/auth/, ''), (c) => answer(c, provider, inTurn));
  }

  const ofHouseholds = new Map<number, ReturnType<typeof queue>>();
  app.get('/callback/home/:household{[1-9]\\d{0,8}}', async (c) => {
    const household = Number(c.req.param('household'));
    // Only the browser that began has the cookie, so nobody learns which households have a provider.
    const attempt = decode((await getSignedCookie(c, cookieKey, attemptCookie(c.req.query('state') ?? ''))) || undefined);
    const provider = attempt && await readProvider(db, household, settings);
    const isOpen = provider && attempt.provider === provider.id && (attempt.test || await openProvider(db, household, settings));
    if (!isOpen) return finish(c, UNKNOWN);
    if (!ofHouseholds.has(household)) ofHouseholds.set(household, queue());
    return answer(c, provider, ofHouseholds.get(household)!);
  });

  app.get('/home/:address', async (c) => {
    const own = await providerAt(db, c.req.param('address'), settings);
    return splash.askToSignIn(c, { returnTo: '/', ...(own && { own }) });
  });

  app.post('/home/:address', async (c) => {
    const own = await providerAt(db, c.req.param('address'), settings);
    const returnTo = localPath(new URLSearchParams(await c.req.text()).get('to') ?? undefined);
    return own ? c.redirect(await begin(c, own, { returnTo }), 303) : splash.askToSignIn(c, { returnTo });
  });

  const forOwnLogins = async (c: Context) => {
    const session = await readSession(c, db, providers);
    if (!session) throw fail(401, 'You are not signed in');
    requireSameAccount(c, session);
    if (session.only !== null) throw fail(403, LIMITED);
    return session;
  };

  app.post('/test-provider', async (c) => {
    const session = await forOwnLogins(c);
    const { household } = await readBody(c, z.strictObject({ household: z.int().positive() }));
    if (!await inHousehold(household, () => isAdmin(db, session.userId))) throw fail(403, 'Only owners can change how people sign in.');
    if (!isRecent(session)) return c.json({ location: confirmPath(session, providers, HOUSEHOLD_CONFIRMED) });
    const provider = await readProvider(db, household, settings);
    if (!provider) throw fail(409, 'Set it up first.');
    return c.json({ location: await begin(c, provider, { returnTo: '/account/household', addToSession: session.id, test: true }) });
  });

  app.post('/add-login', async (c) => {
    const session = await forOwnLogins(c);
    const { provider: id } = await readBody(c, z.object({ provider: z.string() }));
    const household = Number(/^household:([1-9]\d{0,8})$/.exec(id)?.[1]);
    const isMember = household && await db.first('SELECT 1 FROM members WHERE household_id = ? AND user_id = ?', household, session.userId);
    const provider = isMember ? await openProvider(db, household, settings) : providers.find((candidate) => candidate.id === id);
    if (!provider) throw fail(400, 'Unknown sign-in service');
    if (!isRecent(session)) return c.json({ location: confirmPath(session, providers) });
    return c.json({ location: await begin(c, provider, { returnTo: '/account', addToSession: session.id }) });
  });

  app.post('/sign-out', async (c) => {
    await endSession(c, db);
    return c.body(null, 204);
  });

  return app;
}
