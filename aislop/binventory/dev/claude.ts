import { Hono } from 'hono';

export const TEST_KEY = 'test-api-key';

export interface ClaudeRequest {
  signal: AbortSignal;
  headers: Headers;
  body: {
    model: string;
    max_tokens: number;
    system: string;
    messages: {
      role: string;
      content: ({ type: 'text'; text: string } | { type: 'image' | 'document'; source: { media_type: string; data: string } })[];
    }[];
    output_config: { format: { type: string; schema: Record<string, unknown> } };
  };
}

export const EMPTY_ANSWER = {
  name: null,
  description: null,
  vendor: null,
  model: null,
  serialNumber: null,
  assetTag: null,
  factoryUsername: null,
  factoryPassword: null,
  factoryHostname: null,
  partNumbers: [],
  knownProduct: null,
  otherNumbers: [],
  codes: [],
  kind: null,
  quantity: null,
  seller: null,
  purchaseDate: null,
  price: null,
  receiptPhotos: [],
};

export const EMPTY_RECEIPT = {
  seller: null,
  orderNumber: null,
  purchaseDate: null,
  paymentDate: null,
  returnBy: '',
  returnWindow: [],
  billingAddress: null,
  shippingAddress: null,
  currency: null,
  lines: [],
  products: [],
  tax: null,
  shipping: null,
  fees: [],
  total: null,
};

export const isAboutReceipt = ({ body }: ClaudeRequest) =>
  Object.keys(EMPTY_RECEIPT).every((field) => field in (body.output_config.format.schema['properties'] as object));

export const reply = (answer: unknown, stopReason = 'end_turn') =>
  Response.json({
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content: [{ type: 'text', text: typeof answer === 'string' ? answer : JSON.stringify(answer) }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 4000, output_tokens: 150 },
  });

export const refuse = (status: number, type: string, message = 'refused by the test server') =>
  Response.json({ type: 'error', error: { type, message } }, { status, headers: { 'request-id': 'req_test' } });

/** Stands in for the Claude API: the Messages endpoint, and the token exchange with its single-use identity tokens. */
export function createTestClaude(answer: (request: ClaudeRequest) => Response | Promise<Response>) {
  const requests: ClaudeRequest[] = [];
  const exchanges: Record<string, string>[] = [];
  const identities = new Set<string>();
  const accessTokens = new Set<string>();
  const state = { answer, tokenSeconds: 3600, exchangeHangs: false };

  const app = new Hono();
  app.post('/v1/oauth/token', async (c) => {
    const body = await c.req.json<Record<string, string>>();
    exchanges.push(body);
    if (state.exchangeHangs) return new Promise<never>(() => undefined);
    if (!identities.delete(body['assertion'] ?? '')) {
      return refuse(401, 'authentication_error', `Authentication failed for ${body['assertion']}`);
    }
    const token = `test-access-token-${exchanges.length}`;
    accessTokens.add(token);
    return c.json({ access_token: token, token_type: 'Bearer', expires_in: state.tokenSeconds, scope: 'workspace:inference' });
  });
  app.post('/v1/messages', async (c) => {
    const token = c.req.header('authorization')?.replace(/^Bearer /, '') ?? '';
    if (token !== TEST_KEY && !accessTokens.has(token)) return refuse(401, 'authentication_error');
    const { headers, signal } = c.req.raw;
    const request = { headers, signal, body: await c.req.json<ClaudeRequest['body']>() };
    requests.push(request);
    return state.answer(request);
  });

  return { app, requests, exchanges, identities, accessTokens, state };
}
