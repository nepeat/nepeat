import { Hono } from 'hono';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose';
import { AUDIENCE } from '../src/server/papers.js';

export const PAPERS_ACCOUNT = 'system:serviceaccount:nepeat-papers:papers-api';

interface Claims {
  subject?: string;
  audience?: string;
  issuer?: string;
  /** Seconds from now. */
  expires?: number;
  issued?: number;
  /** Signed with a key that the cluster does not know. */
  forged?: boolean;
}

/** Stands in for the part of a Kubernetes API that says how its tokens are signed. */
export async function createTestCluster(issuer = 'https://cluster.example.com') {
  let made = 0;
  const createKey = async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const kid = `key-${++made}`;
    return { kid, privateKey, jwk: { ...await exportJWK(publicKey), kid, alg: 'RS256', use: 'sig' } as JWK };
  };
  let key: { kid: string; privateKey: CryptoKey; jwk: JWK } = await createKey();
  const state = { isDown: false, asked: 0 };
  const app = new Hono();
  app.use(async (c, next) => {
    state.asked++;
    if (state.isDown) return c.text('down', 503);
    return next();
  });
  app.get('/.well-known/openid-configuration', (c) => c.json({ issuer, jwks_uri: `${issuer}/openid/v1/jwks` }));
  app.get('/openid/v1/jwks', (c) => c.json({ keys: [key.jwk] }));
  return {
    app,
    state,
    replaceKey: async () => {
      key = await createKey();
    },
    token: async ({ subject = PAPERS_ACCOUNT, audience = AUDIENCE, issuer: from = issuer, expires = 600, issued = 0, forged = false }: Claims = {}) => {
      const now = Math.floor(Date.now() / 1000);
      const { kid, privateKey } = forged ? { ...await createKey(), kid: key.kid } : key;
      return new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid }).setIssuer(from).setSubject(subject).setAudience(audience)
        .setIssuedAt(now + issued).setExpirationTime(now + expires).sign(privateKey);
    },
  };
}
