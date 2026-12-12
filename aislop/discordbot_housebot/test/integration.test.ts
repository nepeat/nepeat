import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSnapshot, Repo } from '../src/db/repo';
import { handleInteraction } from '../src/discord/interactions';
import type { Interaction } from '../src/discord/types';
import { runScheduledRefresh } from '../src/scheduled/refresh';
import { HouseService } from '../src/service/house';
import { asD1, FakeD1 } from './helpers/d1';
import { fakeRest, htmlResponse, type RecordedCall } from './helpers/discord';

const HOUSE_CHANNEL = '1533771541106655423';

// Shaped like a real Routes TRANSIT response: walk, bus, light rail, bus, walk.
const TRANSIT_RESPONSE = {
  routes: [
    {
      duration: '3900s',
      legs: [
        {
          steps: [
            { travelMode: 'WALK', staticDuration: '360s' },
            {
              travelMode: 'TRANSIT',
              staticDuration: '900s',
              transitDetails: {
                stopCount: 12,
                transitLine: { nameShort: '535', name: 'Lynnwood - Bellevue', vehicle: { type: 'BUS' } },
              },
            },
            {
              travelMode: 'TRANSIT',
              staticDuration: '1200s',
              transitDetails: {
                stopCount: 6,
                transitLine: { nameShort: '1 Line', name: 'Link 1 Line', vehicle: { type: 'LIGHT_RAIL' } },
              },
            },
            {
              travelMode: 'TRANSIT',
              staticDuration: '600s',
              transitDetails: {
                stopCount: 4,
                transitLine: { nameShort: '8', name: 'Metro 8', vehicle: { type: 'BUS' } },
              },
            },
            { travelMode: 'WALK', staticDuration: '240s' },
          ],
        },
      ],
    },
  ],
};
const ZILLOW_LINK =
  'https://www.zillow.com/homedetails/400-Cedar-Ave-S-Renton-WA-98057/49059541_zpid/';

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');
}

interface Harness {
  repo: Repo;
  service: HouseService;
  calls: RecordedCall[];
  run: (i: Interaction) => Promise<Response>;
  setPage: (html: string | number) => void;
  now: () => number;
  setNow: (t: number) => void;
  routesCalls: () => number;
  setRoutesUp: (up: boolean) => void;
  listingHeaders: () => Array<Record<string, string>>;
  setPublicReplies: (v: boolean) => void;
}

function harness(opts: { channelType?: number } = {}): Harness {
  const d1 = new FakeD1();
  const repo = new Repo(asD1(d1));
  const { rest, calls } = fakeRest(opts);

  let page: string | number = fixture('zillow-active.html');
  let clock = 1_700_000_000;
  let routesCalls = 0;
  let routesUp = true;
  let publicReplies = false;

  const listingHeaders: Array<Record<string, string>> = [];
  const listingFetch: typeof fetch = async (_u: unknown, init?: RequestInit) => {
    listingHeaders.push((init?.headers as Record<string, string>) ?? {});
    if (page === 304) {
      // 304 cannot be built with `new Response`; stub the shape we read.
      return {
        status: 304,
        ok: false,
        headers: new Headers(),
        text: async () => '',
      } as unknown as Response;
    }
    return typeof page === 'number'
      ? new Response('', { status: page })
      : htmlResponse(page, { etag: 'W/"fixture"' });
  };

  const service = new HouseService({
    repo,
    rest,
    config: {
      houseChannelId: HOUSE_CHANNEL,
      userAgent: 'housebot-test/0.1',
      refreshIntervalSeconds: 3600,
      fetchTimeoutMs: 500,
    },
    // Airtable intentionally unconfigured: the Discord path must not care.
    airtable: {},
    isp: { fetchImpl: async () => new Response(null, { status: 503 }) },
    commute: {
      apiKey: 'test-key',
      departureIso: '2026-08-11T08:00:00-07:00',
      apiUrl: 'https://routes.test/compute',
      fetchImpl: (async (_u: unknown, init: RequestInit | undefined) => {
        routesCalls += 1;
        if (!routesUp) return new Response('boom', { status: 500 });
        const body = JSON.parse(String(init?.body)) as { travelMode: string };
        if (body.travelMode === 'TRANSIT') {
          return new Response(JSON.stringify(TRANSIT_RESPONSE), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            routes: [{ duration: '1115s', staticDuration: '1189s', distanceMeters: 18083 }],
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    },
    fetchImpl: listingFetch,
    now: () => clock,
  });

  const pending: Array<Promise<unknown>> = [];

  return {
    repo,
    service,
    calls,
    now: () => clock,
    setNow: (t) => {
      clock = t;
    },
    setPage: (html) => {
      page = html;
    },
    routesCalls: () => routesCalls,
    listingHeaders: () => listingHeaders,
    setPublicReplies: (v) => {
      publicReplies = v;
    },
    setRoutesUp: (up) => {
      routesUp = up;
    },
    run: async (interaction) => {
      const res = await handleInteraction(interaction, {
        repo,
        service,
        houseChannelId: HOUSE_CHANNEL,
        now: () => clock,
        waitUntil: (p) => pending.push(p),
        editOriginal: (token, content) => rest.editOriginalResponse(token, content),
        publicReplies,
      });
      await Promise.all(pending.splice(0));
      return res;
    },
  };
}

let seq = 0;
function interaction(
  sub: string,
  opts: {
    channelId?: string;
    parentId?: string | null;
    link?: string;
    id?: string;
    reenrich?: boolean;
  } = {},
): Interaction {
  seq += 1;
  const subOptions: Array<{ type: number; name: string; value: string | boolean }> = [];
  if (opts.link) subOptions.push({ type: 3, name: 'link', value: opts.link });
  if (opts.reenrich !== undefined) {
    subOptions.push({ type: 5, name: 'reenrich', value: opts.reenrich });
  }
  const options = subOptions.length
    ? [{ type: 1, name: sub, options: subOptions }]
    : [{ type: 1, name: sub }];
  return {
    id: opts.id ?? `interaction-${seq}`,
    type: 2,
    token: `token-${seq}`,
    application_id: '1234',
    guild_id: '555',
    channel_id: opts.channelId ?? HOUSE_CHANNEL,
    channel: {
      id: opts.channelId ?? HOUSE_CHANNEL,
      type: opts.parentId ? 11 : 0,
      parent_id: opts.parentId ?? null,
    },
    member: { user: { id: 'u1', username: 'nepeat' } },
    data: { name: 'house', options },
  };
}

function followUps(calls: RecordedCall[]): string[] {
  return calls
    // Routes.webhookMessage percent-encodes the '@' -> /messages/%40original
    .filter((c) => c.method === 'PATCH' && /\/messages\/(@|%40)original$/.test(c.path))
    .map((c) => String((c.body as { content?: string }).content));
}

interface EmbedShape {
  title?: string;
  url?: string;
  fields: Array<{ name: string; value: string }>;
  footer?: { text: string };
  color?: number;
  image?: { url: string };
  thumbnail?: { url: string };
}

function lastEmbed(calls: RecordedCall[]): EmbedShape | null {
  const withEmbeds = calls.filter(
    (c) => c.method === 'POST' && (c.body as { embeds?: unknown[] })?.embeds?.length,
  );
  const last = withEmbeds.at(-1);
  if (!last) return null;
  return ((last.body as { embeds: EmbedShape[] }).embeds[0] ?? null) as EmbedShape;
}

function threadMessages(calls: RecordedCall[]): string[] {
  return calls
    .filter((c) => c.method === 'POST' && /\/channels\/\d+\/messages$/.test(c.path))
    .map((c) => (c.body as { content?: string }).content)
    .filter((c): c is string => typeof c === 'string' && c.length > 0);
}

describe('interaction plumbing', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('answers PING with PONG', async () => {
    const res = await h.run({
      id: 'p1',
      type: 1,
      token: 't',
      application_id: '1234',
    } as Interaction);
    expect(await res.json()).toEqual({ type: 1 });
  });

  it('refuses /house outside the house channel and its threads', async () => {
    const res = await h.run(
      interaction('add', { channelId: '999', parentId: '888', link: ZILLOW_LINK }),
    );
    const body = (await res.json()) as { data: { content: string } };
    expect(body.data.content).toContain('only works in');
    expect(h.calls).toHaveLength(0);
  });

  it('is idempotent on a retried interaction id', async () => {
    await h.run(interaction('add', { link: ZILLOW_LINK, id: 'dup-1' }));
    const before = h.calls.length;
    const res = await h.run(interaction('add', { link: ZILLOW_LINK, id: 'dup-1' }));
    const body = (await res.json()) as { data: { content: string } };
    expect(body.data.content).toContain('already handled');
    expect(h.calls.length).toBe(before);
  });

  it('defers long-running subcommands and follows up', async () => {
    const res = await h.run(interaction('add', { link: ZILLOW_LINK }));
    expect((await res.json()) as unknown).toMatchObject({ type: 5, data: { flags: 64 } });
    expect(followUps(h.calls)).toHaveLength(1);
  });

  it('rejects a non-listing link without creating anything', async () => {
    await h.run(interaction('add', { link: 'https://www.realtor.com/x' }));
    expect(followUps(h.calls)[0]).toContain("doesn't look like a Zillow or Redfin listing URL");
    expect(h.calls.filter((c) => c.path.endsWith('/threads'))).toHaveLength(0);
  });
});

describe('/house add', () => {
  it('creates a thread with the canonical title and posts a snapshot', async () => {
    const h = harness();
    await h.run(interaction('add', { link: `${ZILLOW_LINK}?utm_source=x` }));

    const create = h.calls.find((c) => c.path === `/channels/${HOUSE_CHANNEL}/threads`);
    expect(create?.body).toMatchObject({
      name: '$725K - 4,670ft - 4b2b - 400 Cedar Avenue S, Renton, WA 98057',
      type: 11,
    });

    // One merged embed, not a plain-text snapshot plus a second card.
    const embed = lastEmbed(h.calls)!;
    expect(embed.title).toContain('400 Cedar Avenue S');
    expect(embed.url).toBe(ZILLOW_LINK);
    expect(embed.fields.find((f) => f.name === 'Price')?.value).toBe('$725,000');
    expect(threadMessages(h.calls)).toHaveLength(0);

    const row = await h.repo.getByListingKey('zillow:49059541');
    expect(row).toMatchObject({
      provider: 'zillow',
      listing_id: '49059541',
      source_url: ZILLOW_LINK,
      status: 'active',
      force_closed: 0,
      parent_channel_id: HOUSE_CHANNEL,
    });
    expect(row?.next_check_at).toBe(h.now() + 3600);
  });

  it('deduplicates by canonical listing key across url variants', async () => {
    const h = harness();
    await h.run(interaction('add', { link: ZILLOW_LINK }));
    const threadsBefore = h.calls.filter((c) => c.path.endsWith('/threads')).length;

    await h.run(interaction('add', { link: 'https://m.zillow.com/homedetails/49059541_zpid/?x=1' }));
    expect(h.calls.filter((c) => c.path.endsWith('/threads')).length).toBe(threadsBefore);
    expect(followUps(h.calls).at(-1)).toContain('already tracking');
  });

  it('claims simultaneous adds before creating a Discord thread', async () => {
    const h = harness();
    await Promise.all([1, 2].map(() => h.service.add({ link: ZILLOW_LINK, guildId: null })));
    expect(h.calls.filter(c => c.path.endsWith('/threads'))).toHaveLength(1);
    const row = await h.repo.getByListingKey('zillow:49059541');
    expect(await h.repo.listSnapshots(row!.id)).toHaveLength(1);
  });

  it('lets bind recover an interrupted enrollment without creating another thread', async () => {
    const threadId = '200000000000000001';
    const h = harness();
    const key = 'zillow:49059541';
    expect(await h.repo.claimEnrollment(key, null, h.now())).toBeTruthy();
    const bind = () => h.service.bind({ link: ZILLOW_LINK, guildId: null,
      threadId, parentChannelId: HOUSE_CHANNEL });
    expect((await bind()).message).toContain('pending');
    h.setNow(h.now() + 121);
    expect((await h.service.add({link: ZILLOW_LINK, guildId: null})).message).toContain('pending');
    expect((await bind()).message).toContain('bound');
    expect(h.calls.filter(c => c.path.endsWith('/threads'))).toHaveLength(0);
    expect((await h.repo.getByListingKey(key))?.thread_id).toBe(threadId);
  });

  it('preserves a confirmed thread when saving its first snapshot fails', async () => {
    const h = harness();
    const insert = vi.spyOn(h.repo, 'insertProperty').mockRejectedValueOnce(new Error('D1 unavailable'));
    try {
      const result = await h.service.add({ link: ZILLOW_LINK, guildId: null });
      const thread = result.message.match(/<#(\d+)>/)?.[1];
      expect(thread).toBeTruthy();
      h.setNow(h.now() + 121);
      const bind = (threadId: string) => h.service.bind({
        link: ZILLOW_LINK, guildId: null, threadId, parentChannelId: HOUSE_CHANNEL,
      });
      expect((await bind('200000000000000002')).message).toContain(`<#${thread}>`);
      expect((await bind(thread!)).message).toContain('bound');
      expect(h.calls.filter(c => c.path.endsWith('/threads'))).toHaveLength(1);
    } finally { insert.mockRestore(); }
  });

  it('keeps the purchased title when a manual refresh returns a full listing', async () => {
    const h = harness();
    await h.service.add({link: ZILLOW_LINK, guildId: null});
    const key = 'zillow:49059541';
    await h.service.close((await h.repo.getByListingKey(key))!, 'purchased');
    await h.service.refresh((await h.repo.getByListingKey(key))!, 'manual');
    expect((await h.repo.getByListingKey(key))?.title).toMatch(/^✅/);
  });

  it('reports a fetch failure cleanly and stores nothing', async () => {
    const h = harness();
    h.setPage(403);
    await h.run(interaction('add', { link: ZILLOW_LINK }));
    expect(followUps(h.calls)[0]).toContain('blocked');
    expect(await h.repo.getByListingKey('zillow:49059541')).toBeNull();
  });
});

describe('forum and media channels', () => {
  const LIVE_LINK =
    'https://www.zillow.com/homedetails/400-Cedar-Ave-S-Renton-WA-98057/49024254_zpid/';

  for (const [label, channelType] of [
    ['forum', 15],
    ['media', 16],
  ] as const) {
    it(`creates a thread with a starter message in a ${label} channel`, async () => {
      const h = harness({ channelType });
      h.setPage(fixture('zillow-live-2026.html'));
      await h.run(interaction('add', { link: LIVE_LINK }));

      const create = h.calls.find(
        (c) => c.method === 'POST' && c.path === `/channels/${HOUSE_CHANNEL}/threads`,
      )!;
      const body = create.body as {
        name: string;
        message?: { embeds?: EmbedShape[] };
        type?: number;
      };
      expect(body.name).toContain('$725K');
      // A forum thread body must NOT carry `type`.
      expect(body.type).toBeUndefined();

      // The starter IS the full house embed: facts + enrichment in one card.
      const starter = body.message?.embeds?.[0]!;
      expect(starter.fields.find((f) => f.name === 'Price')?.value).toBe('$725,000');
      expect(starter.fields.some((f) => f.name === '🚗 Driving')).toBe(true);
      expect(starter.fields.some((f) => f.name === '🔥 Heating')).toBe(true);
      expect(starter.image?.url).toMatch(/photos\.zillowstatic\.com/);

      // ...and it is not posted a second time.
      expect(h.calls.filter((c) => /\/channels\/\d+\/messages$/.test(c.path))).toHaveLength(0);

      expect(await h.repo.getByListingKey('zillow:49024254')).not.toBeNull();
      expect(h.calls.some((c) => c.method === 'GET' && c.path === `/channels/${HOUSE_CHANNEL}`)).toBe(
        true,
      );
    });
  }

  it('still uses the bare text-channel body for a normal channel', async () => {
    const h = harness({ channelType: 0 });
    h.setPage(fixture('zillow-live-2026.html'));
    await h.run(interaction('add', { link: LIVE_LINK }));

    const create = h.calls.find(
      (c) => c.method === 'POST' && c.path === `/channels/${HOUSE_CHANNEL}/threads`,
    )!;
    const body = create.body as { type?: number; message?: unknown };
    expect(body.type).toBe(11);
    expect(body.message).toBeUndefined();
    // Text channels need the embed posted separately, exactly once.
    const embedPosts = h.calls.filter(
      (c) => /\/channels\/\d+\/messages$/.test(c.path) &&
        (c.body as { embeds?: unknown[] })?.embeds?.length,
    );
    expect(embedPosts).toHaveLength(1);
  });

  it('uses an announcement thread under an announcement channel', async () => {
    const h = harness({ channelType: 5 });
    h.setPage(fixture('zillow-live-2026.html'));
    await h.run(interaction('add', { link: LIVE_LINK }));
    const create = h.calls.find(
      (c) => c.method === 'POST' && c.path === `/channels/${HOUSE_CHANNEL}/threads`,
    )!;
    expect((create.body as { type: number }).type).toBe(10);
  });
});

describe('public vs ephemeral replies', () => {
  it('defers and replies publicly when PUBLIC_REPLIES is on', async () => {
    const h = harness();
    h.setPublicReplies(true);
    const res = await h.run(interaction('add', { link: ZILLOW_LINK }));
    const body = (await res.json()) as { type: number; data: { flags?: number } };
    expect(body.type).toBe(5);
    expect(body.data.flags).toBeUndefined();
  });

  it('marks replies ephemeral when it is off', async () => {
    const h = harness();
    h.setPublicReplies(false);
    const res = await h.run(interaction('add', { link: ZILLOW_LINK }));
    const body = (await res.json()) as { data: { flags?: number } };
    expect(body.data.flags).toBe(64);
  });

  it('applies to inline validation replies too', async () => {
    const h = harness();
    h.setPublicReplies(true);
    const res = await h.run(interaction('update', { channelId: '999', parentId: '888' }));
    const body = (await res.json()) as { data: { flags?: number; content: string } };
    expect(body.data.content).toContain('only works in');
    expect(body.data.flags).toBeUndefined();
  });
});

describe('/house bind', () => {
  const THREAD = '7000000000000001';
  const inThread = (link?: string, name?: string) => {
    const i = interaction('bind', { channelId: THREAD, parentId: HOUSE_CHANNEL, link });
    if (name !== undefined) i.channel!.name = name;
    return i;
  };

  it('adopts an existing thread, renames it, and posts the first snapshot', async () => {
    const h = harness();
    await h.run(inThread(ZILLOW_LINK, 'old thread name'));

    const row = await h.repo.getByThreadId(THREAD);
    expect(row).toMatchObject({
      listing_key: 'zillow:49059541',
      thread_id: THREAD,
      parent_channel_id: HOUSE_CHANNEL,
      force_closed: 0,
    });
    // No thread was created -- it bound the one it was run in.
    expect(h.calls.filter((c) => c.path.endsWith('/threads'))).toHaveLength(0);

    const rename = h.calls.find((c) => c.method === 'PATCH' && c.path === `/channels/${THREAD}`);
    expect(rename?.body).toMatchObject({
      name: '$725K - 4,670ft - 4b2b - 400 Cedar Avenue S, Renton, WA 98057',
    });
    expect(lastEmbed(h.calls)!.fields.find((f) => f.name === 'Price')?.value).toBe('$725,000');
    expect(followUps(h.calls).at(-1)).toContain('bound this thread to `zillow:49059541`');
  });

  it('skips the rename when the thread name already matches', async () => {
    const h = harness();
    await h.run(
      inThread(ZILLOW_LINK, '$725K - 4,670ft - 4b2b - 400 Cedar Avenue S, Renton, WA 98057'),
    );
    expect(h.calls.filter((c) => c.method === 'PATCH' && c.path === `/channels/${THREAD}`)).toHaveLength(0);
  });

  it('refuses when run in the channel instead of a thread', async () => {
    const h = harness();
    const res = await h.run(interaction('bind', { channelId: HOUSE_CHANNEL, link: ZILLOW_LINK }));
    const body = (await res.json()) as { data: { content: string } };
    expect(body.data.content).toContain('inside the thread you want to bind');
    expect(h.calls).toHaveLength(0);
  });

  it('refuses to rebind an already-bound thread', async () => {
    const h = harness();
    await h.run(inThread(ZILLOW_LINK));
    await h.run(inThread('https://www.redfin.com/WA/Bellevue/x/home/173510'));
    expect(followUps(h.calls).at(-1)).toContain('already bound to `zillow:49059541`');
    expect(await h.repo.getByListingKey('redfin:173510')).toBeNull();
  });

  it('refuses when the listing is already tracked in another thread', async () => {
    const h = harness();
    await h.run(interaction('add', { link: ZILLOW_LINK }));
    const existing = await h.repo.getByListingKey('zillow:49059541');
    await h.run(inThread(ZILLOW_LINK));
    expect(followUps(h.calls).at(-1)).toContain(`already tracked in <#${existing!.thread_id}>`);
    expect(await h.repo.getByThreadId(THREAD)).toBeNull();
  });

  it('binds nothing when the listing fetch fails', async () => {
    const h = harness();
    h.setPage(403);
    await h.run(inThread(ZILLOW_LINK));
    expect(followUps(h.calls).at(-1)).toContain('blocked');
    expect(await h.repo.getByThreadId(THREAD)).toBeNull();
    expect(threadMessages(h.calls)).toHaveLength(0);
  });

  it('rejects a non-listing link', async () => {
    const h = harness();
    await h.run(inThread('https://www.realtor.com/x'));
    expect(followUps(h.calls).at(-1)).toContain("doesn't look like a Zillow or Redfin listing URL");
  });

  it('leaves the bound thread refreshable by the cron', async () => {
    const h = harness();
    await h.run(inThread(ZILLOW_LINK));
    h.setNow(h.now() + 7200);
    h.setPage(fixture('zillow-sold.html'));
    const report = await runScheduledRefresh({
      repo: h.repo,
      service: h.service,
      batchSize: 10,
      now: () => h.now(),
    });
    expect(report).toMatchObject({ considered: 1, changed: 1 });
    expect(threadMessages(h.calls).at(-1)).toContain('**Status:** Active → Closed / Sold');
  });
});

describe('enrichment', () => {
  const LIVE_LINK =
    'https://www.zillow.com/homedetails/400-Cedar-Ave-S-Renton-WA-98057/49024254_zpid/';

  function liveHarness() {
    const h = harness();
    h.setPage(fixture('zillow-live-2026.html'));
    return h;
  }

  it('stores coordinates from the listing page', async () => {
    const h = liveHarness();
    await h.run(interaction('add', { link: LIVE_LINK }));
    const row = await h.repo.getByListingKey('zillow:49024254');
    expect(row?.lat).toBeCloseTo(47.4779);
    expect(row?.lon).toBeCloseTo(-122.20163);
  });

  it('posts an enrichment embed with driving, transit and heating', async () => {
    const h = liveHarness();
    await h.run(interaction('add', { link: LIVE_LINK }));
    const embed = lastEmbed(h.calls)!;
    expect(embed.title).toContain('400 Cedar Avenue S');

    const names = embed.fields.map((f) => f.name);
    expect(names).toContain('Price');
    expect(names).toContain('🚗 Driving');
    expect(names.some((n) => n.startsWith('🚆 Transit'))).toBe(true);
    expect(names).toContain('🔥 Heating');

    const byName = Object.fromEntries(embed.fields.map((f) => [f.name, f.value]));
    expect(byName['🚗 Driving']).toContain('Bellevue office (nep): **19 min**');
    expect(byName['🔥 Heating']).toContain('heat pump');
    expect(byName['🔥 Heating']).toContain('unverified');
    expect(embed.footer?.text).toContain('TRAFFIC_AWARE_OPTIMAL');
    expect(h.routesCalls()).toBe(6);
  });

  it('puts the listing photo on the enrichment embed', async () => {
    const h = liveHarness();
    await h.run(interaction('add', { link: LIVE_LINK }));
    const embed = lastEmbed(h.calls)!;
    expect(embed.image?.url).toMatch(/^https:\/\/photos\.zillowstatic\.com\//);
  });

  it('renders the transit route as a vehicle chain', async () => {
    const h = liveHarness();
    await h.run(interaction('add', { link: LIVE_LINK }));
    const embed = lastEmbed(h.calls)!;
    const transit = embed.fields.find((f) => f.name.startsWith('🚆 Transit'))!;
    expect(transit.value).toContain(
      'House → 535 🚌 15m → 1 Line 🚈 20m → 8 🚌 10m → Bellevue office (nep)',
    );
    expect(transit.value).toContain('**65 min**');
    expect(transit.value).toContain('2 transfer(s)');
    expect(transit.value).toContain('10 min walking');
  });

  it('persists enrichment rows with provenance', async () => {
    const h = liveHarness();
    await h.run(interaction('add', { link: LIVE_LINK }));
    const row = await h.repo.getByListingKey('zillow:49024254');
    const rows = await h.repo.listEnrichment(row!.id);
    const byKind = Object.fromEntries(rows.map((r) => [r.kind, r]));
    expect(byKind['commute']?.status).toBe('ok');
    expect(byKind['commute']?.provenance).toContain('TRAFFIC_AWARE_OPTIMAL');
    expect(byKind['hvac']?.status).toBe('unverified');
    expect(JSON.parse(byKind['hvac']!.value_json!).kinds).toContain('heat-pump');
  });

  it('does NOT re-run enrichment on refresh when it already succeeded', async () => {
    const h = liveHarness();
    await h.run(interaction('add', { link: LIVE_LINK }));
    const before = h.routesCalls();
    const row = await h.repo.getByListingKey('zillow:49024254');
    await h.run(interaction('update', { channelId: row!.thread_id, parentId: HOUSE_CHANNEL }));
    expect(h.routesCalls()).toBe(before);
    expect(followUps(h.calls).at(-1)).not.toContain('filled in');
  });

  it('update self-heals a commute that was previously unavailable', async () => {
    const h = liveHarness();
    h.setRoutesUp(false);
    await h.run(interaction('add', { link: LIVE_LINK }));

    const row = await h.repo.getByListingKey('zillow:49024254');
    const before = await h.repo.listEnrichment(row!.id);
    expect(before.find((e) => e.kind === 'commute')?.status).toBe('unavailable');

    // Routing recovers; a routine update should backfill it with no /house enrich.
    h.setRoutesUp(true);
    await h.run(interaction('update', { channelId: row!.thread_id, parentId: HOUSE_CHANNEL }));

    const after = await h.repo.listEnrichment(row!.id);
    const commute = after.find((e) => e.kind === 'commute');
    expect(commute?.status).toBe('ok');
    expect(JSON.parse(commute!.value_json!).drive).toHaveLength(3);
    expect(lastEmbed(h.calls)!.fields.some((f) => f.value.includes('Bellevue office (nep)'))).toBe(
      true,
    );
    expect(followUps(h.calls).at(-1)).toContain('filled in');
  });

  it('update backfills commute once coordinates appear on the page', async () => {
    const h = harness(); // old fixture: no geo, so no origin to route from
    await h.run(interaction('add', { link: ZILLOW_LINK }));
    const row = await h.repo.getByListingKey('zillow:49059541');
    expect(h.routesCalls()).toBe(0);
    expect(row?.lat).toBeNull();

    // Same listing key, but the page now publishes geo.
    h.setPage(
      fixture('zillow-live-2026.html').replace(/49024254/g, '49059541'),
    );
    await h.run(interaction('update', { channelId: row!.thread_id, parentId: HOUSE_CHANNEL }));

    const updated = await h.repo.getByThreadId(row!.thread_id);
    expect(updated?.lat).toBeCloseTo(47.4779);
    expect(h.routesCalls()).toBe(6);
    const commute = (await h.repo.listEnrichment(row!.id)).find((e) => e.kind === 'commute');
    expect(commute?.status).toBe('ok');
  });

  it('re-classifies heating when the listing text changes, without routing again', async () => {
    const h = liveHarness();
    await h.run(interaction('add', { link: LIVE_LINK }));
    const row = await h.repo.getByListingKey('zillow:49024254');
    const routesBefore = h.routesCalls();

    h.setPage(
      fixture('zillow-live-2026.html').replace('Heating</h6>', 'Heating</h6>').replace(
        'Fireplace',
        'Oil furnace, Fireplace',
      ),
    );
    await h.run(interaction('update', { channelId: row!.thread_id, parentId: HOUSE_CHANNEL }));

    const hvac = (await h.repo.listEnrichment(row!.id)).find((e) => e.kind === 'hvac');
    expect(JSON.parse(hvac!.value_json!).disliked).toEqual(['oil']);
    expect(JSON.stringify(lastEmbed(h.calls))).toContain('⚠️');
    // Reclassifying is free; it must not trigger another pair of Google calls.
    expect(h.routesCalls()).toBe(routesBefore);
  });

  it('recomputes on /house update reenrich:true', async () => {
    const h = liveHarness();
    await h.run(interaction('add', { link: LIVE_LINK }));
    const before = h.routesCalls();
    const row = await h.repo.getByListingKey('zillow:49024254');
    await h.run(
      interaction('update', {
        channelId: row!.thread_id,
        parentId: HOUSE_CHANNEL,
        reenrich: true,
      }),
    );
    expect(h.routesCalls()).toBe(before + 6);
    expect(followUps(h.calls).at(-1)).toContain('filled in');
  });

  it('reenrich:false behaves like a normal update', async () => {
    const h = liveHarness();
    await h.run(interaction('add', { link: LIVE_LINK }));
    const before = h.routesCalls();
    const row = await h.repo.getByListingKey('zillow:49024254');
    await h.run(
      interaction('update', {
        channelId: row!.thread_id,
        parentId: HOUSE_CHANNEL,
        reenrich: false,
      }),
    );
    expect(h.routesCalls()).toBe(before);
  });

  it('still adds the house when routing is down', async () => {
    const h = liveHarness();
    h.setRoutesUp(false);
    await h.run(interaction('add', { link: LIVE_LINK }));

    const row = await h.repo.getByListingKey('zillow:49024254');
    expect(row).not.toBeNull();
    expect(followUps(h.calls).at(-1)).toContain('tracking');

    const rows = await h.repo.listEnrichment(row!.id);
    const commute = rows.find((r) => r.kind === 'commute');
    expect(commute?.status).toBe('unavailable');
    expect(commute?.value_json).toBeNull();
    // The card still renders; only the commute fields are missing from it.
    const embed = lastEmbed(h.calls)!;
    const names = embed.fields.map((f) => f.name);
    expect(names).toContain('🔥 Heating');
    expect(names).not.toContain('🚗 Driving');
    expect(embed.fields.find((f) => f.name === '🔥 Heating')!.value).toContain('heat pump');
  });

  it('records commute as unavailable when the page has no coordinates', async () => {
    const h = harness(); // the old fixture has no geo block
    await h.run(interaction('add', { link: ZILLOW_LINK }));
    const row = await h.repo.getByListingKey('zillow:49059541');
    const rows = await h.repo.listEnrichment(row!.id);
    const commute = rows.find((r) => r.kind === 'commute');
    expect(commute?.status).toBe('unavailable');
    expect(commute?.provenance).toContain('coordinates');
    expect(h.routesCalls()).toBe(0);
  });
});

describe('enrichment upgrade paths', () => {
  const LIVE_LINK =
    'https://www.zillow.com/homedetails/400-Cedar-Ave-S-Renton-WA-98057/49024254_zpid/';

  it('backfills enrichment even when the listing returns 304', async () => {
    const h = harness();
    h.setPage(fixture('zillow-live-2026.html'));
    h.setRoutesUp(false);
    await h.run(interaction('add', { link: LIVE_LINK }));

    const row = await h.repo.getByListingKey('zillow:49024254');
    expect(
      (await h.repo.listEnrichment(row!.id)).find((e) => e.kind === 'commute')?.status,
    ).toBe('unavailable');

    // Page is unchanged (304) but enrichment is still blank: it must retry.
    h.setRoutesUp(true);
    h.setPage(304);
    await h.run(interaction('update', { channelId: row!.thread_id, parentId: HOUSE_CHANNEL }));

    const commute = (await h.repo.listEnrichment(row!.id)).find((e) => e.kind === 'commute');
    expect(commute?.status).toBe('ok');
    expect(JSON.parse(commute!.value_json!).transit).toHaveLength(3);
  });

  it('upgrades a commute row stored in the pre-transit shape', async () => {
    const h = harness();
    h.setPage(fixture('zillow-live-2026.html'));
    await h.run(interaction('add', { link: LIVE_LINK }));
    const row = await h.repo.getByListingKey('zillow:49024254');

    // Simulate a row written by the older adapter: bare array, no transit key.
    await h.repo.putEnrichment({
      propertyId: row!.id,
      kind: 'commute',
      status: 'ok',
      provenance: 'google routes, TRAFFIC_AWARE_OPTIMAL, departing 2026-08-04T15:00:00.000Z',
      value: [{ label: 'Bellevue office (nep)', destination: 'x', driveSeconds: 2043 }],
      now: h.now(),
    });
    const before = h.routesCalls();

    await h.run(interaction('update', { channelId: row!.thread_id, parentId: HOUSE_CHANNEL }));

    // Not settled -> recomputed into the current shape, with transit.
    expect(h.routesCalls()).toBe(before + 6);
    const commute = (await h.repo.listEnrichment(row!.id)).find((e) => e.kind === 'commute');
    const value = JSON.parse(commute!.value_json!);
    expect(value.drive).toHaveLength(3);
    expect(value.transit).toHaveLength(3);
  });

  it('still renders a legacy row in /house status rather than hiding it', async () => {
    const h = harness();
    h.setPage(fixture('zillow-live-2026.html'));
    await h.run(interaction('add', { link: LIVE_LINK }));
    const row = await h.repo.getByListingKey('zillow:49024254');
    await h.repo.putEnrichment({
      propertyId: row!.id,
      kind: 'commute',
      status: 'ok',
      provenance: 'legacy',
      value: [
        { label: 'Bellevue office (nep)', destination: 'x', driveSeconds: 2043 },
      ],
      now: h.now(),
    });

    const res = await h.run(
      interaction('info', { channelId: row!.thread_id, parentId: HOUSE_CHANNEL }),
    );
    const body = (await res.json()) as { data: { embeds: EmbedShape[] } };
    const driving = body.data.embeds[0]!.fields.find((f) => f.name === '🚗 Driving');
    expect(driving?.value).toContain('34 min');
  });
});

describe('photo bootstrap', () => {
  const LIVE_LINK =
    'https://www.zillow.com/homedetails/400-Cedar-Ave-S-Renton-WA-98057/49024254_zpid/';

  /** The live fixture with its og:image stripped — i.e. a pre-photo house. */
  function noPhoto(): string {
    return fixture('zillow-live-2026.html').replace(/<meta property="og:image"[^>]*>/i, '');
  }

  it('a plain update posts an embed purely to surface a newly-found photo', async () => {
    const h = harness();
    h.setPage(noPhoto());
    await h.run(interaction('add', { link: LIVE_LINK }));
    const row = await h.repo.getByListingKey('zillow:49024254');
    expect(parseSnapshot(row!)?.photoUrl).toBeUndefined();

    const embedsBefore = h.calls.filter(
      (c) => (c.body as { embeds?: unknown[] })?.embeds?.length,
    ).length;
    const routesBefore = h.routesCalls();

    // Nothing about the listing changed except that we can now see the photo.
    h.setPage(fixture('zillow-live-2026.html'));
    await h.run(interaction('update', { channelId: row!.thread_id, parentId: HOUSE_CHANNEL }));

    const after = h.calls.filter((c) => (c.body as { embeds?: unknown[] })?.embeds?.length);
    expect(after.length).toBe(embedsBefore + 1);
    const embed = lastEmbed(h.calls)!;
    expect(embed.image?.url).toMatch(/photos\.zillowstatic\.com/);
    // The photo embed carries the facts we already had, not an empty card.
    expect(embed.fields.some((f) => f.name === '🚗 Driving')).toBe(true);
    // ...and it did not recompute anything to do it.
    expect(h.routesCalls()).toBe(routesBefore);

    expect(parseSnapshot((await h.repo.getByThreadId(row!.thread_id))!)?.photoUrl).toContain(
      'photos.zillowstatic.com',
    );
  });

  it('skips conditional headers while the photo is missing, so a 304 cannot strand it', async () => {
    const h = harness();
    h.setPage(noPhoto());
    await h.run(interaction('add', { link: LIVE_LINK }));
    const row = await h.repo.getByListingKey('zillow:49024254');

    h.setPage(fixture('zillow-live-2026.html'));
    await h.run(interaction('update', { channelId: row!.thread_id, parentId: HOUSE_CHANNEL }));

    // Once acquired, later updates go back to using validators.
    const before = h.listingHeaders().length;
    await h.run(interaction('update', { channelId: row!.thread_id, parentId: HOUSE_CHANNEL }));
    const latest = h.listingHeaders().at(-1)!;
    expect(before).toBeGreaterThan(0);
    expect(latest['If-None-Match']).toBe('W/"fixture"');
  });

  it('does not re-post an embed when the photo was already known', async () => {
    const h = harness();
    h.setPage(fixture('zillow-live-2026.html'));
    await h.run(interaction('add', { link: LIVE_LINK }));
    const row = await h.repo.getByListingKey('zillow:49024254');
    const embedsBefore = h.calls.filter(
      (c) => (c.body as { embeds?: unknown[] })?.embeds?.length,
    ).length;

    await h.run(interaction('update', { channelId: row!.thread_id, parentId: HOUSE_CHANNEL }));
    const after = h.calls.filter((c) => (c.body as { embeds?: unknown[] })?.embeds?.length).length;
    expect(after).toBe(embedsBefore);
  });
});

describe('/house update', () => {
  async function seeded() {
    const h = harness();
    await h.run(interaction('add', { link: ZILLOW_LINK }));
    const row = await h.repo.getByListingKey('zillow:49059541');
    return { h, threadId: row!.thread_id };
  }

  it('posts no notice when nothing material changed', async () => {
    const { h, threadId } = await seeded();
    const before = threadMessages(h.calls).length;
    await h.run(interaction('update', { channelId: threadId, parentId: HOUSE_CHANNEL }));
    expect(threadMessages(h.calls).length).toBe(before);
    expect(followUps(h.calls).at(-1)).toContain('nothing material changed');
  });

  it('posts a change notice and renames the thread when the listing sells', async () => {
    const { h, threadId } = await seeded();
    h.setPage(fixture('zillow-sold.html'));
    await h.run(interaction('update', { channelId: threadId, parentId: HOUSE_CHANNEL }));

    const rename = h.calls.filter((c) => c.method === 'PATCH' && c.path === `/channels/${threadId}`);
    expect(rename.at(-1)?.body).toMatchObject({
      name: '❌ $699K - 4,670ft - 4b2b - 400 Cedar Avenue S, Renton, WA 98057',
    });

    const notice = threadMessages(h.calls).at(-1)!;
    expect(notice.startsWith('❌ ')).toBe(true);
    expect(notice).toContain('**Price:** $725,000 → $699,000');
    expect(notice).toContain('**Status:** Active → Closed / Sold');

    const row = await h.repo.getByThreadId(threadId);
    expect(row?.status).toBe('closed');
    expect(row?.last_changed_at).toBe(h.now());
  });

  it('records a snapshot history row per change set', async () => {
    const { h, threadId } = await seeded();
    h.setPage(fixture('zillow-sold.html'));
    await h.run(interaction('update', { channelId: threadId, parentId: HOUSE_CHANNEL }));
    const row = await h.repo.getByThreadId(threadId);
    const history = await h.repo.listSnapshots(row!.id, 10);
    // one row for the initial add, one for the observed change set
    expect(history).toHaveLength(2);
    expect(history[0]?.source).toBe('manual');
    expect(JSON.parse(history[0]!.changes_json)).toHaveLength(2);
    expect(history[1]?.source).toBe('add');
    expect(JSON.parse(history[1]!.changes_json)).toEqual([]);
  });

  it('backs off after a failed refresh without losing the property', async () => {
    const { h, threadId } = await seeded();
    h.setPage(500);
    await h.run(interaction('update', { channelId: threadId, parentId: HOUSE_CHANNEL }));
    const row = await h.repo.getByThreadId(threadId);
    expect(row?.fail_count).toBe(1);
    expect(row?.last_error).toContain('http-status');
    expect(row!.next_check_at).toBeGreaterThan(h.now() + 3600);
    expect(followUps(h.calls).at(-1)).toContain('refresh failed');
  });

  it('refuses to run outside a tracked thread', async () => {
    const h = harness();
    await h.run(interaction('update', { channelId: HOUSE_CHANNEL }));
    expect(followUps(h.calls).at(-1)).toContain('run this inside a house thread');
  });

  it('accepts an explicit link for an already-tracked house', async () => {
    const { h } = await seeded();
    await h.run(interaction('update', { channelId: HOUSE_CHANNEL, link: ZILLOW_LINK }));
    expect(followUps(h.calls).at(-1)).toContain('nothing material changed');
  });
});

describe('/house close and /house open', () => {
  async function seeded() {
    const h = harness();
    await h.run(interaction('add', { link: ZILLOW_LINK }));
    const row = await h.repo.getByListingKey('zillow:49059541');
    return { h, threadId: row!.thread_id };
  }

  it('force-closes with the ❌ prefix and no fetch', async () => {
    const { h, threadId } = await seeded();
    await h.run(interaction('close', { channelId: threadId, parentId: HOUSE_CHANNEL }));

    const rename = h.calls.filter((c) => c.method === 'PATCH' && c.path === `/channels/${threadId}`);
    expect(String((rename.at(-1)?.body as { name: string }).name).startsWith('❌ ')).toBe(true);

    const row = await h.repo.getByThreadId(threadId);
    expect(row?.force_closed).toBe(1);
  });

  it('re-opens when the listing is still active', async () => {
    const { h, threadId } = await seeded();
    await h.run(interaction('close', { channelId: threadId, parentId: HOUSE_CHANNEL }));
    await h.run(interaction('open', { channelId: threadId, parentId: HOUSE_CHANNEL }));

    const row = await h.repo.getByThreadId(threadId);
    expect(row?.force_closed).toBe(0);
    expect(row?.title?.startsWith('❌')).toBe(false);
    expect(followUps(h.calls).at(-1)).toContain('re-opened');
  });

  it('refuses to re-open a sold listing and explains why', async () => {
    const { h, threadId } = await seeded();
    await h.run(interaction('close', { channelId: threadId, parentId: HOUSE_CHANNEL }));
    h.setPage(fixture('zillow-sold.html'));
    await h.run(interaction('open', { channelId: threadId, parentId: HOUSE_CHANNEL }));

    expect(followUps(h.calls).at(-1)).toContain('still reports sold/closed');
    expect((await h.repo.getByThreadId(threadId))?.force_closed).toBe(1);
  });

  it('leaves it closed when the source cannot be reached', async () => {
    const { h, threadId } = await seeded();
    await h.run(interaction('close', { channelId: threadId, parentId: HOUSE_CHANNEL }));
    h.setPage(500);
    await h.run(interaction('open', { channelId: threadId, parentId: HOUSE_CHANNEL }));
    expect(followUps(h.calls).at(-1)).toContain('left it closed');
    expect((await h.repo.getByThreadId(threadId))?.force_closed).toBe(1);
  });
});

describe('/house info', () => {
  it('answers inline from D1 with no outgoing fetch', async () => {
    const h = harness();
    await h.run(interaction('add', { link: ZILLOW_LINK }));
    const row = await h.repo.getByListingKey('zillow:49059541');
    const callsBefore = h.calls.length;

    const res = await h.run(
      interaction('info', { channelId: row!.thread_id, parentId: HOUSE_CHANNEL }),
    );
    const body = (await res.json()) as {
      type: number;
      data: { flags?: number; embeds?: EmbedShape[] };
    };
    expect(body.type).toBe(4);
    // Public on purpose: everyone in the thread should see the summary.
    expect(body.data.flags).toBeUndefined();
    const embed = body.data.embeds![0]!;
    expect(embed.footer?.text).toBe('zillow:49059541');
    expect(embed.fields.map((f) => f.name)).toContain('History');
    expect(h.calls.length).toBe(callsBefore); // no REST, no listing fetch
  });
});

describe('scheduled refresh', () => {
  it('only touches due properties and respects the batch bound', async () => {
    const h = harness();
    await h.run(interaction('add', { link: ZILLOW_LINK }));

    const notDue = await runScheduledRefresh({
      repo: h.repo,
      service: h.service,
      batchSize: 10,
      now: () => h.now(),
    });
    expect(notDue.considered).toBe(0);

    h.setNow(h.now() + 7200);
    h.setPage(fixture('zillow-sold.html'));
    const report = await runScheduledRefresh({
      repo: h.repo,
      service: h.service,
      batchSize: 10,
      now: () => h.now(),
    });
    expect(report).toMatchObject({ considered: 1, changed: 1, failed: 0 });
    expect(threadMessages(h.calls).at(-1)).toContain('**Status:** Active → Closed / Sold');
  });

  it('skips force-closed properties entirely', async () => {
    const h = harness();
    await h.run(interaction('add', { link: ZILLOW_LINK }));
    const row = await h.repo.getByListingKey('zillow:49059541');
    await h.run(interaction('close', { channelId: row!.thread_id, parentId: HOUSE_CHANNEL }));

    h.setNow(h.now() + 7200);
    const report = await runScheduledRefresh({
      repo: h.repo,
      service: h.service,
      batchSize: 10,
      now: () => h.now(),
    });
    expect(report.considered).toBe(0);
  });

  it('reports a per-property failure without failing the batch', async () => {
    const h = harness();
    await h.run(interaction('add', { link: ZILLOW_LINK }));
    h.setNow(h.now() + 7200);
    h.setPage(500);

    const report = await runScheduledRefresh({
      repo: h.repo,
      service: h.service,
      batchSize: 10,
      now: () => h.now(),
    });
    expect(report).toMatchObject({ considered: 1, failed: 1, changed: 0 });
    expect(report.errors[0]?.listingKey).toBe('zillow:49059541');
  });

  it('prunes the interaction log', async () => {
    const h = harness();
    await h.run(interaction('add', { link: ZILLOW_LINK, id: 'old-1' }));
    h.setNow(h.now() + 30 * 86400);
    await runScheduledRefresh({
      repo: h.repo,
      service: h.service,
      batchSize: 10,
      now: () => h.now(),
    });
    // The id is now free to be reused, proving the row was pruned.
    const res = await h.run(interaction('info', { id: 'old-1' }));
    const body = (await res.json()) as { data: { content: string } };
    expect(body.data.content).not.toContain('already handled');
  });
});
