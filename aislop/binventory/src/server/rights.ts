import type { MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import type { AppEnv } from './context.js';
import { fail } from './context.js';
import { needRight, type Right } from './households.js';

/**
 * What somebody has to be in the space for each request. A member looks, moves, counts and lends. A writer changes
 * everything else. `apart` is for what is no matter of a space, and asks in its own way who calls.
 * Something that is missing here is refused to everybody, and a test fails.
 */
export const ROUTE_RIGHTS: Readonly<Record<string, Right | 'apart'>> = Object.fromEntries(Object.entries({
  apart: [
    'GET /healthz', 'GET /readyz', 'GET /about', 'GET /icon.svg', 'GET /apple-touch-icon.png', 'GET /manifest.webmanifest',
    'GET /splash/:file{[\\w-]+\\.(js|svg|woff2)}',
    'GET /.well-known/oauth-protected-resource/mcp', 'GET /.well-known/oauth-protected-resource', 'GET /.well-known/oauth-authorization-server',
    'POST /oauth/register', 'POST /oauth/token', 'ALL /mcp', 'PUT /mcp/photo',
    'GET /auth/sign-in', 'GET /auth/invite', 'POST /auth/invite', 'GET /auth/callback', 'GET /auth/callback/home/:household{[1-9]\\d{0,8}}',
    'GET /auth/home/:address', 'POST /auth/home/:address', 'POST /auth/test-provider', 'POST /auth/add-login', 'POST /auth/sign-out',
    'POST /api/daemon/challenge', 'POST /api/daemon/pair', 'POST /api/daemon/token', 'POST /api/daemon/poll', 'POST /api/daemon/status',
    'POST /api/daemon/result', 'POST /api/daemon/zebra/poll', 'POST /api/daemon/zebra/result',
    'GET /api/admin', 'GET /api/admin/build', 'GET /api/admin/people', 'GET /api/admin/invites', 'GET /api/admin/invalid-codes', 'POST /api/admin/invites',
    'DELETE /api/admin/invites/:id', 'PUT /api/admin/homes/:id/premium', 'PUT /api/admin/homes/:id/sign-in', 'PUT /api/admin/homes/:id',
    'GET /admin', 'GET /admin/households', 'GET /admin/people', 'GET /admin/invite-codes', 'GET /admin/ux-preview', 'GET /admin/ux-preview/game',
  ],
  member: [
    // Their own account, assistants and way out.
    'GET /api/session', 'PUT /api/session/household/:id', 'GET /api/account', 'DELETE /api/logins/:id', 'GET /api/assistants', 'DELETE /api/assistants/:id',
    'GET /oauth/authorize', 'POST /oauth/question', 'POST /oauth/answer', 'GET /api/household/people', 'POST /api/household',
    'GET /api/cat', 'PUT /api/cat/visit', 'PUT /api/cat',
    // Looking.
    'GET /*', 'GET /assets/*', 'GET /files/:id', 'GET /api/changes', 'GET /api/overview', 'GET /api/search', 'POST /api/search', 'GET /api/scan', 'GET /api/hints',
    'GET /api/pace', 'GET /api/history', 'GET /api/dates', 'GET /api/attributes', 'GET /api/vendors', 'GET /api/kinds', 'GET /api/tags',
    'GET /api/things', 'GET /api/things/:thing', 'GET /api/products', 'GET /api/products/:id', 'GET /api/products/:id/history',
    'GET /api/products/:id/things', 'GET /api/products/:id/manuals', 'GET /api/orders', 'GET /api/orders/:id', 'GET /api/orders/:id/history',
    'GET /api/return-checks', 'GET /api/loans', 'GET /api/loans/borrowers', 'GET /api/picks', 'GET /api/picks/:id', 'GET /api/picks/:id/preview',
    'GET /api/print', 'GET /api/print/font', 'GET /api/print/pairs', 'GET /api/print/recent',
    // Places and numbers. What of it goes further asks `requireWriter`, and `requireOwn` when it takes something back.
    'POST /api/moves', 'POST /api/things/:thing/move', 'POST /api/things/:thing/move/undo', 'POST /api/things/:thing/count',
    'POST /api/things/:thing/pick', 'POST /api/things/:thing/restock', 'POST /api/things/:thing/stock', 'POST /api/things/:thing/lot',
    'POST /api/things/:thing/stock/count', 'POST /api/things/:thing/stock/undo', 'POST /api/loans/:thing', 'POST /api/loans/:thing/return', 'POST /api/loans/:thing/undo',
    'POST /api/picks', 'POST /api/picks/:id',
    'POST /api/print/fold', 'POST /api/print/batch', 'POST /api/print/jobs', 'POST /api/print/answers',
  ],
  writer: [
    'POST /api/things', 'POST /api/shelves', 'PATCH /api/things/:thing', 'DELETE /api/things/:thing', 'GET /api/things/:thing/factory-login',
    'POST /api/things/:thing/organizer', 'POST /api/things/:thing/split', 'POST /api/things/:thing/note', 'POST /api/notes',
    'POST /api/things/:thing/hint', 'POST /api/things/:thing/rack-photo', 'POST /api/things/:thing/rack-photo/undo', 'POST /api/things/:thing/rack-photo/adjust',
    'POST /api/things/:thing/liquidate', 'POST /api/things/:thing/liquidate/undo', 'POST /api/things/:thing/files', 'DELETE /api/files/:id',
    'POST /api/things/:thing/tags/undo', 'POST /api/tags/:id', 'POST /api/disposals', 'POST /api/disposals/undo',
    'GET /api/suggestions', 'POST /api/suggestions',
    'POST /api/attributes', 'PATCH /api/attributes/:id', 'DELETE /api/attributes/:id', 'PUT /api/manuals', 'DELETE /api/manuals',
    'POST /api/products', 'PUT /api/products/:id', 'DELETE /api/products/:id', 'PUT /api/products/:id/scan', 'DELETE /api/products/:id/scan/:scan',
    'POST /api/orders', 'PUT /api/orders/:id', 'DELETE /api/orders/:id', 'POST /api/orders/:id/checks', 'POST /api/orders/:id/flow', 'POST /api/orders/:id/flow/undo',
    'POST /api/orders/:id/lines/:line/receive', 'POST /api/orders/:id/lines/:line/things', 'DELETE /api/orders/:id/lines/:line/things/:thing',
    'POST /api/orders/:id/files', 'GET /api/orders/:id/files/:file', 'DELETE /api/orders/:id/files/:file',
    'GET /api/invoices', 'GET /api/invoices/:paper', 'GET /api/invoices/:paper/file', 'POST /api/invoices/:paper/pair', 'POST /api/invoices/:paper/order',
    'POST /api/invoices/:paper/dismiss', 'POST /api/invoices/:paper/restore', 'DELETE /api/invoices/:paper/order/:order',
    'GET /api/labels', 'POST /api/labels', 'POST /api/receipt-reading', 'POST /api/lookup', 'POST /api/lookup/refine',
    'GET /api/scripts', 'POST /api/scripts', 'POST /api/scripts/try', 'POST /api/scripts/offer', 'POST /api/scripts/write',
    'GET /api/scripts/:id{[0-9]{1,9}}', 'PUT /api/scripts/:id{[0-9]{1,9}}', 'DELETE /api/scripts/:id{[0-9]{1,9}}',
    'PUT /api/print/item-label', 'GET /api/print/socket',
    // A code opens the space to whoever reads it, and with the rights that it gives.
    'GET /api/household/invites',
  ],
  owner: [
    'GET /api/household', 'POST /api/household/invites', 'DELETE /api/household/invites/:id', 'DELETE /api/household/people/:id',
    'GET /api/household/sign-in', 'PUT /api/household/sign-in', 'POST /api/household/sign-in/on', 'POST /api/household/sign-in/off', 'DELETE /api/household/sign-in', 'GET /api/household/removed', 'POST /api/household/removed',
    'GET /api/print/zebra', 'POST /api/print/zebra', 'POST /api/print/printers', 'POST /api/print/daemons', 'DELETE /api/print/daemons/:id',
    'POST /api/print/daemons/pairing', 'POST /api/print/daemons/pair',
  ],
} satisfies Record<Right | 'apart', string[]>).flatMap(([right, routes]) => routes.map((route) => [route, right as Right | 'apart'])));

/** The same for the tools of an assistant, which has the rights of the person who connected it. */
export const TOOL_RIGHTS: Readonly<Record<string, Right>> = {
  find: 'member', look: 'member', pace: 'member', orders: 'member', picks: 'member', jobs: 'member',
  move: 'member', undo: 'member', stock: 'member', pick: 'member', labels: 'member',
  suggestions: 'writer', suggest: 'writer', add: 'writer', edit: 'writer', split: 'writer', upload: 'writer', barcodes: 'writer', attach: 'writer',
  order: 'writer', receive: 'writer',
};

/** Runs for everybody who is in a space, before anything that belongs to it. */
export const requireRights: MiddlewareHandler<AppEnv> = async (c, next) => {
  // What comes before this has let the request pass, as the operator's pages do for everybody else.
  const route = matchedRoutes(c).slice(c.req.routeIndex + 1).find(({ method }) => method !== 'ALL');
  if (route) {
    const right = ROUTE_RIGHTS[`${route.method} ${route.path}`];
    if (!right || right === 'apart') throw fail(403, 'Nobody may do this yet.');
    // These say themselves that only an owner can do it.
    needRight(right === 'owner' ? 'member' : right);
  }
  return next();
};
