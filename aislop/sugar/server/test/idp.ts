import { createHash, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';

export interface TestIdpOptions {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  accounts: { email: string; verified?: boolean }[];
  /** Support the OAuth 2.0 device authorization grant. */
  device?: boolean;
}

interface CodeGrant {
  challenge: string;
  nonce: string;
  email: string;
  verified: boolean;
}

interface DeviceGrant {
  email: string | null;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  interval?: number;
}

/**
 * A tiny OpenID Connect provider for tests: discovery, JWKS, authorization code with
 * PKCE, the device authorization grant, and userinfo. Ported from binventory's dev/idp.
 */
export async function createTestIdp({ issuer, clientId, clientSecret, redirectUri, accounts, device = false }: TestIdpOptions) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, CodeGrant>();
  const devices = new Map<string, DeviceGrant>();
  const people = new Map<string, JWTPayload>();
  const address = issuer.replace(/\/$/, '');
  const app = new Hono().basePath(new URL(address).pathname.replace(/\/$/, ''));

  app.get('/.well-known/openid-configuration', (c) =>
    c.json({
      issuer,
      authorization_endpoint: `${address}/authorize`,
      token_endpoint: `${address}/token`,
      jwks_uri: `${address}/jwks`,
      userinfo_endpoint: `${address}/userinfo`,
      ...(device ? { device_authorization_endpoint: `${address}/device` } : {}),
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      code_challenge_methods_supported: ['S256'],
      grant_types_supported: device ? ['authorization_code', 'urn:ietf:params:oauth:grant-type:device_code'] : ['authorization_code'],
    }),
  );

  app.get('/jwks', (c) => c.json({ keys: [jwk] }));

  const subjectOf = (email: string) => createHash('sha256').update(email).digest('hex');

  const signTokens = async (email: string, verified: boolean, nonce?: string) => {
    const now = Math.floor(Date.now() / 1000);
    const claims: JWTPayload = {
      iss: issuer,
      aud: clientId,
      sub: subjectOf(email),
      iat: now,
      exp: now + 300,
      email,
      email_verified: verified,
      ...(nonce ? { nonce } : {}),
    };
    const idToken = await new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).sign(privateKey);
    const access = randomUUID();
    people.set(`Bearer ${access}`, { sub: claims.sub!, email, email_verified: verified });
    return { access_token: access, token_type: 'Bearer', expires_in: 300, id_token: idToken };
  };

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
    if (!chosen) return c.text('Choose an account with ?account=', 400);
    const code = randomUUID();
    codes.set(code, { challenge: query['code_challenge']!, nonce: query['nonce']!, email: chosen.email, verified: chosen.verified ?? true });
    const target = new URL(redirectUri);
    target.searchParams.set('code', code);
    target.searchParams.set('state', query['state']!);
    return c.redirect(target.href);
  });

  app.post('/device', async (c) => {
    if (!device) return c.json({ error: 'unsupported_grant_type' }, 400);
    const form = await c.req.parseBody();
    if (form['client_id'] !== clientId) return c.json({ error: 'invalid_client' }, 401);
    const deviceCode = randomUUID();
    const userCode = randomUUID().slice(0, 8).toUpperCase();
    devices.set(deviceCode, { email: null, status: 'pending' });
    return c.json({
      device_code: deviceCode,
      user_code: userCode,
      verification_uri: `${address}/device/verify`,
      verification_uri_complete: `${address}/device/verify?code=${userCode}`,
      expires_in: 600,
      interval: 1,
    });
  });

  /** Test hook: approve or deny a device sign-in as an account. */
  const approveDevice = (deviceCode: string, email: string | null, status: DeviceGrant['status'] = 'approved') => {
    const grant = devices.get(deviceCode);
    if (!grant) throw new Error('unknown device code');
    grant.email = email;
    grant.status = status;
  };

  app.post('/token', async (c) => {
    const form = await c.req.parseBody();
    if (form['client_id'] !== clientId || form['client_secret'] !== clientSecret) return c.json({ error: 'invalid_client' }, 401);
    if (form['grant_type'] === 'urn:ietf:params:oauth:grant-type:device_code') {
      const grant = devices.get(String(form['device_code']));
      if (!grant || grant.status === 'expired') return c.json({ error: 'expired_token' }, 400);
      if (grant.status === 'pending') return c.json({ error: 'authorization_pending' }, 400);
      if (grant.status === 'denied' || !grant.email) return c.json({ error: 'access_denied' }, 400);
      const account = accounts.find(({ email }) => email === grant.email);
      if (!account) return c.json({ error: 'access_denied' }, 400);
      return c.json(await signTokens(account.email, account.verified ?? true));
    }
    const code = String(form['code']);
    const grant = codes.get(code);
    codes.delete(code);
    const challenge = createHash('sha256').update(String(form['code_verifier'])).digest('base64url');
    const valid =
      grant &&
      form['grant_type'] === 'authorization_code' &&
      form['redirect_uri'] === redirectUri &&
      challenge === grant.challenge;
    if (!valid || !grant) return c.json({ error: 'invalid_grant' }, 400);
    return c.json(await signTokens(grant.email, grant.verified, grant.nonce));
  });

  app.get('/userinfo', (c) => {
    const person = people.get(c.req.header('authorization') ?? '');
    return person ? c.json(person) : c.json({ error: 'invalid_token' }, 401);
  });

  return { app, approveDevice };
}
