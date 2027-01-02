import { createHash, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { html } from 'hono/html';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWTPayload } from 'jose';

export interface IdpOptions {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  accounts: { email: string; verified: boolean }[];
  /** Tells the address only there. */
  userinfo?: boolean;
}

interface Grant {
  challenge: string;
  nonce: string;
  email: string;
  verified: boolean;
}

export async function createTestIdp({ issuer, clientId, clientSecret, redirectUri, accounts, userinfo }: IdpOptions) {
  const makeKey = async (kid: string) => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    return { privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' } };
  };
  let current = await makeKey('test');
  const grants = new Map<string, Grant>();
  const people = new Map<string, JWTPayload>();
  const tampering: { claims?: JWTPayload; key?: CryptoKey } = {};
  /** `tokens` has who belongs to a refresh token. Without `isOn` it gives none. */
  const refreshing = { isOn: false, asked: 0, tokens: new Map<string, { email: string; verified: boolean }>(), isDown: false };

  const address = issuer.replace(/\/$/, '');
  const app = new Hono().basePath(new URL(address).pathname.replace(/\/$/, ''));

  app.get('/.well-known/openid-configuration', (c) =>
    c.json({
      issuer,
      authorization_endpoint: `${address}/authorize`,
      token_endpoint: `${address}/token`,
      jwks_uri: `${address}/jwks`,
      ...(userinfo && { userinfo_endpoint: `${address}/userinfo` }),
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      code_challenge_methods_supported: ['S256'],
      ...(refreshing.isOn && { scopes_supported: ['openid', 'email', 'profile', 'offline_access'] }),
    }),
  );

  app.get('/jwks', (c) => c.json({ keys: [current.jwk] }));

  app.get('/authorize', (c) => {
    const query = c.req.query();
    const valid =
      query['client_id'] === clientId &&
      query['redirect_uri'] === redirectUri &&
      query['response_type'] === 'code' &&
      query['code_challenge_method'] === 'S256' &&
      query['code_challenge'] &&
      query['state'] &&
      query['nonce'];
    if (!valid) return c.text('Invalid authorization request', 400);

    const chosen = accounts.find(({ email }) => email === query['account']);
    if (chosen) {
      const code = randomUUID();
      grants.set(code, { challenge: query['code_challenge']!, nonce: query['nonce']!, ...chosen });
      const target = new URL(redirectUri);
      target.searchParams.set('code', code);
      target.searchParams.set('state', query['state']!);
      return c.redirect(target.href);
    }

    const link = (email: string) => `?${new URLSearchParams({ ...(query as Record<string, string>), account: email })}`;
    return c.html(
      html`<!doctype html>
        <html lang="en">
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width" />
          <title>Test sign-in</title>
          <body style="font: 1.1rem/1.5 system-ui; max-width: 28rem; margin: 15vh auto; padding: 0 1.5rem">
            <h1 style="font-size: 1.5rem">Test sign-in</h1>
            <p>This stands in for Google while developing. Choose an account.</p>
            ${accounts.map(({ email }) => html`<p><a href="${link(email)}">${email}</a></p>`)}
          </body>
        </html>`,
    );
  });

  const answer = async (person: { email: string; verified: boolean }, more: JWTPayload) => {
    const now = Math.floor(Date.now() / 1000);
    const claims: JWTPayload = {
      iss: issuer,
      aud: clientId,
      sub: createHash('sha256').update(person.email).digest('hex'),
      iat: now,
      auth_time: now,
      exp: now + 300,
      email: person.email,
      email_verified: person.verified,
      ...more,
      ...tampering.claims,
    };
    const access = randomUUID();
    if (userinfo) {
      people.set(`Bearer ${access}`, { sub: claims.sub!, email: claims['email'], email_verified: claims['email_verified'] });
      delete claims['email'];
      delete claims['email_verified'];
    }
    const token = await new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: current.jwk.kid })
      .sign(tampering.key ?? current.privateKey);
    const refresh = refreshing.isOn ? randomUUID() : undefined;
    if (refresh) refreshing.tokens.set(refresh, person);
    return { access_token: access, token_type: 'Bearer', expires_in: 300, id_token: token, ...(refresh && { refresh_token: refresh }) };
  };

  app.post('/token', async (c) => {
    const form = await c.req.parseBody();
    if (form['grant_type'] === 'refresh_token') {
      refreshing.asked++;
      if (refreshing.isDown) return c.text('Bad gateway', 502);
      const old = String(form['refresh_token']);
      const person = refreshing.tokens.get(old);
      refreshing.tokens.delete(old);
      if (!person || form['client_secret'] !== clientSecret) return c.json({ error: 'invalid_grant' }, 400);
      return c.json(await answer(person, {}));
    }
    const code = String(form['code']);
    const grant = grants.get(code);
    grants.delete(code);
    const challenge = createHash('sha256').update(String(form['code_verifier'])).digest('base64url');
    const valid =
      grant &&
      form['grant_type'] === 'authorization_code' &&
      form['client_id'] === clientId &&
      form['client_secret'] === clientSecret &&
      form['redirect_uri'] === redirectUri &&
      challenge === grant.challenge;
    if (!valid) return c.json({ error: 'invalid_grant' }, 400);

    return c.json(await answer(grant, { nonce: grant.nonce }));
  });

  app.get('/userinfo', (c) => {
    const person = people.get(c.req.header('authorization') ?? '');
    return person ? c.json(person) : c.json({ error: 'invalid_token' }, 401);
  });

  /** Throws the key away and uses a new one. */
  const rotate = async () => {
    current = await makeKey(randomUUID());
  };

  return { app, tampering, refreshing, rotate };
}

export const DEMO_ACCOUNTS = [
  { email: 'demo@example.com', verified: true },
  { email: 'demo.second@example.com', verified: true },
  { email: 'stranger@example.com', verified: true },
];
