import { serve } from '@hono/node-server';
import { createTestIdp, DEMO_ACCOUNTS } from './idp.js';

const setting = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing`);
  return value;
};

const { app } = await createTestIdp({
  issuer: setting('OIDC_ISSUER'),
  clientId: setting('OIDC_CLIENT_ID'),
  clientSecret: setting('OIDC_CLIENT_SECRET'),
  redirectUri: `${setting('PUBLIC_URL')}/auth/callback`,
  accounts: DEMO_ACCOUNTS,
});
const port = Number(setting('IDP_PORT'));
serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, () => console.log(`test sign-in on 127.0.0.1:${port}`));
