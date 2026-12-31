import { getRequestListener } from '@hono/node-server';
import type { Connect } from 'vite';
import { createMock } from './mock/index.js';

export function middleware(): Connect.NextHandleFunction {
  const mock = createMock();
  const handle = getRequestListener(async (req) => {
    const { pathname, search } = new URL(req.url);
    const body = req.headers.get('Content-Type')?.startsWith('multipart/') ? await req.formData() : await req.text();
    const response = await mock.request(pathname + search, { method: req.method, body: body || undefined });
    response.headers.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    return response;
  });
  return (req, res, next) => {
    if (req.url?.startsWith('/auth/look/')) return next();
    if (!req.url?.startsWith('/api/v1/') && !req.url?.startsWith('/auth/')) return next();
    void handle(req, res);
  };
}
