import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { get as getHttp } from 'node:http';
import { get as getHttps } from 'node:https';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { createLocalJWKSet, errors, jwtVerify, type JSONWebKeySet } from 'jose';
import { z } from 'zod';
import { paperId, sentInvoice } from '../shared/invoices.js';
import { fail } from './context.js';
import { MAX_FILE_BYTES } from './files.js';
import { asMember } from './households.js';
import { keepSent, sentState } from './invoices.js';
import { inTurn, limitStrangers } from './limit-calls.js';
import type { Metrics } from './metrics.js';
import type { Provider } from './settings.js';
import { DatabaseUnavailable, type Database, type FileStore } from './storage.js';

/** What a token has to be made for. No other service takes one like it, and this one takes no other. */
export const AUDIENCE = 'inventory-invoices';
/** Asked for again after half of it. A cluster that does not answer for all of it is not believed any more. */
const KEYS_FOR = 60 * 60 * 1000;
const ASK_AGAIN_AFTER = 30 * 1000;
const ALGORITHMS = ['RS256', 'ES256', 'ES384', 'ES512'];
const MAX_DETAILS = 512 * 1024;

export interface PapersSettings {
  /** The service account of papers' server. */
  account: string;
  /** The Kubernetes API, which knows the keys that tokens are signed with. */
  cluster: string;
  /** How this pod signs in there, and whom it trusts. A cluster for tests needs neither. */
  tokenFile?: string | undefined;
  caFile?: string | undefined;
}

export function readPapersSettings(env: Record<string, string | undefined>): PapersSettings | null {
  const account = env['PAPERS_ACCOUNT']?.trim();
  if (!account) return null;
  if (!/^system:serviceaccount:[a-z\d-]+:[a-z\d.-]+$/.test(account)) throw new Error('PAPERS_ACCOUNT must be system:serviceaccount:<namespace>:<name>');
  const cluster = (env['CLUSTER_URL']?.trim() || 'https://kubernetes.default.svc').replace(/\/+$/, '');
  if (!URL.canParse(cluster)) throw new Error('CLUSTER_URL must be an address');
  return { account, cluster, tokenFile: env['CLUSTER_TOKEN_FILE'], caFile: env['CLUSTER_CA_FILE'] };
}

/** Where papers is for people, or nothing when there is no papers. */
export function readPapersUrl(env: Record<string, string | undefined>): string | undefined {
  const address = env['PAPERS_URL']?.trim().replace(/\/+$/, '');
  if (address && !/^https?:$/.test(URL.parse(address)?.protocol ?? '')) throw new Error('PAPERS_URL must be an address');
  return address || undefined;
}

class NoKeys extends Error {}

async function askCluster({ cluster, tokenFile, caFile }: PapersSettings, path: string): Promise<unknown> {
  const url = new URL(cluster + path);
  // Read each time, because Kubernetes replaces the token.
  const [token, ca] = await Promise.all([tokenFile && readFile(tokenFile, 'utf8'), caFile && readFile(caFile)]);
  const get = url.protocol === 'https:' ? getHttps : getHttp;
  return new Promise((resolve, reject) => {
    const request = get(url, {
      signal: AbortSignal.timeout(5000), ...(ca && { ca }), headers: { accept: 'application/json, application/jwk-set+json', ...(token && { authorization: `Bearer ${token.trim()}` }) },
    }, (response) => {
      let text = '';
      response.setEncoding('utf8').on('data', (part: string) => {
        text += part;
        if (text.length > MAX_DETAILS) request.destroy(new Error('The answer is too long'));
      }).on('error', reject).on('end', () => {
        if (response.statusCode !== 200) return reject(new Error(`status ${response.statusCode}`));
        try {
          resolve(JSON.parse(text));
        } catch (error) {
          reject(error as Error);
        }
      });
    }).on('error', reject);
  });
}

type Verify = (token: string) => Promise<boolean>;

/** Checks a token with the keys of the cluster, which are asked for again when they are old or one is new. */
export function trustCluster(settings: PapersSettings): Verify {
  let known: { issuer: string; keys: ReturnType<typeof createLocalJWKSet>; at: number } | undefined;
  let loading: Promise<void> | undefined;
  let triedAt = 0;
  const load = () => (loading ??= (async () => {
    triedAt = Date.now();
    try {
      const [about, keys] = await Promise.all([askCluster(settings, '/.well-known/openid-configuration'), askCluster(settings, '/openid/v1/jwks')]);
      known = { issuer: z.object({ issuer: z.string().min(1) }).parse(about).issuer, keys: createLocalJWKSet(keys as JSONWebKeySet), at: triedAt };
    } catch (error) {
      console.error('The cluster did not give its signing keys:', error instanceof Error ? error.message.slice(0, 200) : 'unknown error');
    } finally {
      loading = undefined;
    }
  })());
  const check = async (token: string) => {
    if (!known || Date.now() - known.at > KEYS_FOR) throw new NoKeys();
    await jwtVerify(token, known.keys, {
      issuer: known.issuer, audience: AUDIENCE, subject: settings.account, algorithms: ALGORITHMS, requiredClaims: ['exp', 'iat'], maxTokenAge: '1h', clockTolerance: 5,
    });
  };
  return async (token) => {
    if ((!known || Date.now() - known.at > KEYS_FOR / 2) && (loading || Date.now() - triedAt > (known ? ASK_AGAIN_AFTER : 1000))) await load();
    try {
      await check(token);
      return true;
    } catch (error) {
      if (error instanceof NoKeys) throw error;
      if (!(error instanceof errors.JWKSNoMatchingKey) || Date.now() - triedAt < ASK_AGAIN_AFTER) return false;
    }
    await load();
    return check(token).then(() => true, () => false);
  };
}

/** Who pressed the button, as Google told papers. */
const person = z.strictObject({ issuer: z.string().min(1).max(300), subject: z.string().min(1).max(300), email: z.string().min(3).max(320) });

function readPerson(header: string | undefined) {
  try {
    return person.parse(JSON.parse(Buffer.from(header ?? '', 'base64url').toString()));
  } catch {
    throw fail(400, 'It is not clear who sends this');
  }
}

interface Home {
  id: number;
  name: string;
  userId: number;
}

interface PapersOptions {
  db: Database;
  files: FileStore;
  metrics: Pick<Metrics, 'measureRequests' | 'watchFiles'>;
  providers: readonly Provider[];
  verify: Verify;
}

/**
 * The only thing that papers' server can reach, on a port of its own that the internet does not get to. It puts an
 * invoice into the household of the person who sends it, and says what became of it.
 */
export function papersApp({ db, metrics, providers, verify, ...options }: PapersOptions) {
  const app = new Hono<{ Variables: { person: z.output<typeof person>; homes: Home[] } }>();
  const files = metrics.watchFiles(options.files);
  const limit = limitStrangers({ atOnce: 2, inLine: 8, perMinute: 60 });

  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    if (error instanceof DatabaseUnavailable || error instanceof NoKeys) return c.json({ error: 'Inventory is not available right now' }, 503);
    console.error('A request of papers failed:', error.constructor.name);
    return c.json({ error: 'Something went wrong in inventory' }, 500);
  });
  app.notFound((c) => c.json({ error: 'There is nothing here' }, 404));
  app.use(metrics.measureRequests);
  app.use(async (c, next) => {
    const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(c.req.header('authorization') ?? '')?.[1];
    if (!token || token.length > 8192 || !await verify(token)) throw fail(401, 'Only papers can send invoices');
    c.header('cache-control', 'no-store');
    c.set('person', readPerson(c.req.header('x-person')));
    const { issuer, subject, email } = c.get('person');
    const answered = await limit(subject, async () => {
      const key = issuer.replace(/\/+$/, '');
      // The permanent number of the account too, because an address alone can be given to somebody else.
      // An invoice shows prices and addresses, so only writers send and see them.
      c.set('homes', providers.some((provider) => provider.key === key) ? await db.all<Home>(
        `SELECT h.id, h.name, l.user_id AS "userId" FROM logins l JOIN members m ON m.user_id = l.user_id
         JOIN households h ON h.id = m.household_id AND h.closed_at IS NULL
         WHERE l.issuer = ? AND l.subject = ? AND l.email = ? AND (m.role = 'owner' OR m.is_restricted IS NULL) ORDER BY h.id`,
        key, subject, email.trim().toLowerCase(),
      ) : []);
      if (!c.get('homes').length) throw fail(403, 'This account is not a member of any space in inventory');
      await next();
      return {};
    });
    if (!answered) throw fail(429, 'Too many invoices at once. Try again in a minute.');
  });

  /** Where the paper already is, with what became of it. */
  const whereIs = async (homes: Home[], paper: string) => {
    for (const home of homes) {
      const state = await asMember(home.id, home.userId, 'writer', () => sentState(db, paper));
      if (state) return { home, state };
    }
    return undefined;
  };
  const idOf = (paper: string) => {
    const id = paperId.safeParse(paper);
    if (!id.success) throw fail(400, 'That is not a paper');
    return id.data;
  };
  const answer = (paper: string, home: Home, { state, order }: { state: string; order?: number }) => ({
    state, ...(order !== undefined && { order }), path: `/orders/${order ?? `invoices/${paper}`}?household=${home.id}`,
  });

  app.get('/invoices/:paper', async (c) => {
    const paper = idOf(c.req.param('paper'));
    const found = await whereIs(c.get('homes'), paper);
    return c.json(found ? answer(paper, found.home, found.state) : { state: 'none' });
  });

  app.put('/invoices/:paper', bodyLimit({ maxSize: MAX_FILE_BYTES + MAX_DETAILS, onError: () => { throw fail(413, 'The file is too large for inventory'); } }), async (c) => {
    const paper = idOf(c.req.param('paper'));
    const homes = c.get('homes');
    const asked = c.req.query('household');
    let home = (await whereIs(homes, paper))?.home;
    if (asked !== undefined) home ??= homes.find(({ id }) => String(id) === asked);
    else if (homes.length === 1) home ??= homes[0];
    if (!home) return c.json({ error: 'Choose a space', households: homes.map(({ id, name }) => ({ id, name })) }, 409);

    const form = await c.req.formData().catch(() => { throw fail(400, 'The invoice could not be read'); });
    const [details, file] = [form.get('invoice'), form.get('file')];
    if (typeof details !== 'string' || !(file instanceof File)) throw fail(400, 'The invoice could not be read');
    if (details.length > MAX_DETAILS) throw fail(413, 'The invoice is too long for inventory');
    let json: unknown;
    try {
      json = JSON.parse(details);
    } catch {
      throw fail(400, 'The invoice could not be read');
    }
    const invoice = sentInvoice.safeParse(json);
    if (!invoice.success) {
      const isLong = invoice.error.issues.some(({ code, path }) => code === 'too_big' && path[0] === 'lines');
      throw isLong ? fail(413, 'The invoice has too many lines for inventory') : fail(400, 'Inventory does not understand this invoice');
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== invoice.data.file.sha256) throw fail(400, 'The file did not arrive whole');
    const { id, userId } = home;
    return asMember(id, userId, 'writer', () => inTurn(async () => {
      const upload = { size: bytes.length, body: new Blob([bytes]).stream() };
      await keepSent({ db, userId, now: Date.now() }, files, { paper, invoice: invoice.data, file: upload });
      await db.announce('');
      return c.json(answer(paper, home, (await sentState(db, paper))!));
    }));
  });
  return app;
}
