import { randomUUID } from 'node:crypto';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import pkceChallenge from 'pkce-challenge';
import { expect } from 'vitest';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import type { TestApp } from './helpers.js';

export const callback = 'https://assistant.example/connected';
export const metadata = { client_name: 'Workbench', redirect_uris: [callback], token_endpoint_auth_method: 'none' };

export async function begin(origin: string, details = metadata, redirect = callback, resource = `${origin}/mcp`) {
  const response = await fetch(`${origin}/oauth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(details),
  });
  expect(response.status).toBe(201);
  const client = await response.json() as OAuthClientInformationFull;
  const { code_verifier, code_challenge } = await pkceChallenge();
  const params = { client_id: client.client_id, redirect_uri: redirect, resource };
  const query = new URLSearchParams({
    ...params, response_type: 'code', code_challenge_method: 'S256', code_challenge, state: randomUUID(), scope: 'mcp',
  });
  const form = { grant_type: 'authorization_code', ...params, code_verifier };
  return { client, query, form, url: `${origin}/oauth/authorize?${query}` };
}

export async function consent(app: TestApp, url: string, access = 'change', name = 'Workbench', login = app.loginId) {
  const { origin } = new URL(url);
  const cookie = sessionCookie(await createSession(app.db, login));
  const request = await fetch(url, { headers: { cookie }, redirect: 'manual' });
  expect(request.status).toBe(302);
  const ticket = new URL(request.headers.get('location')!, url).hash.slice(1);
  const headers = { cookie, origin, 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' };
  const body = JSON.stringify({ ticket, allow: { access, name } });
  const answer = await fetch(`${origin}/oauth/answer`, { method: 'POST', headers, body });
  expect(answer.status).toBe(200);
  const target = new URL((await answer.json() as { location: string }).location);
  expect(target.searchParams.get('state')).toBe(new URL(url).searchParams.get('state'));
  expect(target.searchParams.has('code')).toBe(true);
  return { code: target.searchParams.get('code')!, headers, body };
}

export const exchange = (origin: string, form: Record<string, string>) => fetch(`${origin}/oauth/token`, {
  method: 'POST', body: new URLSearchParams(form),
});
