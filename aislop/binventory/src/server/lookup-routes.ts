import { HTTPException } from 'hono/http-exception';
import { Hono } from 'hono';
import { containsPieceLabel } from '../shared/amazon.js';
import { SCANNED } from '../shared/attributes.js';
import { pairingName } from '../shared/pairing.js';
import { labelKey } from '../shared/kinds.js';
import type { LookupAnswer, LookupOffer, LookupQuery, LookupResult } from '../shared/lookup.js';
import { listAttributes, validAttribute } from './attributes.js';
import { ClaudeError, type Claude } from './claude.js';
import { fail, readBody, type AppEnv } from './context.js';
import { limitCalls } from './limit-calls.js';
import { askSources, reserveLookup, savedLookup, saveLookup } from './lookup-cache.js';
import { mergeLookup } from './lookup-claude.js';
import { lookupParts } from './lookup-parts.js';
import { lookupInput, lookupKey, readLookup } from './lookup-query.js';
import { lookupSources } from './lookup-sources.js';
import type { Metrics } from './metrics.js';
import type { Database } from './storage.js';

async function combine(db: Database, query: LookupQuery, answers: LookupAnswer[], synthesis: LookupOffer[] | null) {
  const offers = answers.flatMap(({ name, facts }) => facts.map((fact): LookupOffer => ({ ...fact, sources: [name] })));
  if (query.kind !== 'text' && !offers.some(({ field }) => field === 'barcode')) {
    offers.push({ field: 'barcode', value: query.value, sources: [query.kind === 'asin' ? 'Your ASIN' : 'Your barcode'] });
  }
  const definitions = new Map((await listAttributes(db)).map((field) => [labelKey(field.name), field]));
  const result = new Map<string, LookupOffer>();
  let suggested: string | undefined;
  for (const offer of [...offers, ...(synthesis ?? [])]) {
    const { field, value } = offer;
    if (!value.trim() || value.length > 200 || /[<>\p{C}]/u.test(value) || containsPieceLabel(value)) continue;
    const next = { ...offer };
    if (field === 'attribute' || field === 'packSize') {
      const attribute = field === 'packSize' ? { name: 'Pack size', type: 'text' as const } : offer.attribute;
      if (!attribute || pairingName(attribute.name)) continue;
      const key = labelKey(attribute.name);
      const known = definitions.get(key);
      if (!key || known?.id === SCANNED || !validAttribute[known?.type ?? attribute.type].safeParse(value).success) continue;
      if (!known && field === 'attribute') {
        if (suggested && key !== suggested) continue;
        suggested = key;
      }
      next.attribute = known ? { id: known.id, name: known.name, type: known.type } : attribute;
    }
    const key = JSON.stringify([field, next.attribute?.name, value]);
    const before = result.get(key);
    if (before) {
      if (offer.preferred) before.preferred = true;
      before.sources = [...new Set([...before.sources, ...offer.sources])];
    } else result.set(key, next);
  }
  return [...result.values()];
}

export function lookupRoutes(db: Database, claude: Claude | null, metrics: Metrics) {
  const app = new Hono<AppEnv>();
  const limit = (what: string) => limitCalls({
    perHour: 30,
    tooMany: `${what} is limited to 30 times an hour. Try again later or fill in the fields by hand.`,
    busy: `${what} is already in progress.`,
  });
  const catalogLimit = limit('Product lookup');
  const claudeLimit = limit('Product identification with Claude');

  async function lookup(query: LookupQuery, user: number, refine: boolean, signal: AbortSignal): Promise<LookupResult> {
    const key = lookupKey(query);
    const catalogs = [...lookupSources(query, process.env['OPEN_FOOD_FACTS_CONTACT']), ...lookupParts(query)];
    const saved = await savedLookup(db, key, catalogs);
    let answers = saved.answers;
    let offers = saved.offers;
    let note = '';
    if (!refine && (!answers || saved.retry)) {
      answers = await catalogLimit(user, async () => {
        const reservation = await reserveLookup(db, key, catalogs, false);
        if (!reservation) {
          const current = await savedLookup(db, key, catalogs);
          offers = current.offers;
          return current.answers;
        }
        const found = await askSources(db, catalogs, reservation.answers);
        const added = found.some(({ status, name }) => status === 'found' &&
          !reservation.answers?.some((old) => old.name === name && old.status === 'found'));
        offers = added ? null : reservation.offers;
        await saveLookup(db, key, reservation.until, found, offers);
        return found;
      });
    }
    if (!answers) throw fail(409, refine ? 'Look up this product first.' : 'This lookup is already running. Try again shortly.');
    if (refine && claude && !offers) {
      offers = await claudeLimit(user, async () => {
        const reservation = await reserveLookup(db, key, catalogs, true);
        if (!reservation?.answers) return (await savedLookup(db, key, catalogs)).offers;
        const start = performance.now();
        let merged: LookupOffer[] | null = null;
        try {
          merged = await mergeLookup(claude, query, reservation.answers, signal);
          metrics.aiCalled('ok', (performance.now() - start) / 1000);
        } catch (error) {
          if (error instanceof HTTPException) note = error.message;
          else {
            metrics.aiCalled(error instanceof ClaudeError ? error.reason : 'unusable', (performance.now() - start) / 1000);
            note = 'Claude could not finish. You can still use the catalog results.';
          }
        }
        await saveLookup(db, key, reservation.until, reservation.answers, merged);
        return merged;
      });
    }
    const sources = answers.map(({ name, status, url, credit }) => ({ name, status, ...(url && { url }), ...(credit && { credit }) }));
    if (!note && !sources.some(({ status }) => status === 'found')) {
      note = 'No catalog match.';
    }
    return {
      sources,
      offers: await combine(db, query, answers, offers),
      refine: !!claude && !refine && !offers,
      ...(note && { note }),
    };
  }

  for (const route of ['/', '/refine']) {
    app.post(route, async (c) => {
      const { local, query } = await readLookup(db, await readBody(c, lookupInput));
      return c.json(local ?? await lookup(query, c.get('session').userId, route === '/refine', c.req.raw.signal));
    });
  }
  return app;
}
