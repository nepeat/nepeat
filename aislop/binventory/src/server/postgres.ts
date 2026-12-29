import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { addHousehold } from './add-household.js';
import { currentHousehold, FIRST, inHousehold, requireMember } from './households.js';
import { pendingMigrations } from './migrations.js';
import { DatabaseUnavailable, storable, type Database, type Queries, type SqlValue } from './storage.js';

const SECOND = 1000;
const WRITE_LOCK = 20261225;
const CHANNEL = 'binventory_saved';
const HOUSEHOLDS = 'binventory_households';
/** Finds a connection that was lost without a word, as when the database moves to another machine. */
const CHECK_EVERY = 20 * SECOND;
const CONNECT_EVERY = 2 * SECOND;
const OUT_OF_REACH = /^(08|53|57)|^25006$/;
/**
 * A plan needs 100 to 200 times the memory of its query. A connection keeps those of so many characters, at most about
 * 20 MB, and then a new connection starts without any.
 */
const KEPT_TEXT = 100_000;
/** A longer query is planned each time, because its plan would take the room of many others. */
const LONGEST_KEPT = 10_000;
const HAS_PLAN = /^\s*(SELECT|WITH|INSERT|UPDATE|DELETE)\b/;

const getTypeParser = ((oid: number, format?: 'text' | 'binary') =>
  oid === pg.types.builtins.INT8 ? Number : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser;

function reason(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  const { code } = error as NodeJS.ErrnoException;
  return code && /^[A-Z0-9_]{3,48}$/.test(code) ? code : error.constructor.name;
}

function unavailable(error: unknown): DatabaseUnavailable {
  return new DatabaseUnavailable(`The database cannot be used: ${reason(error)}`, { cause: error });
}

/** A kept plan is of no use after a migration has changed what its query returns. Nothing has run yet then. */
const isOutdated = (error: unknown) => error instanceof pg.DatabaseError && error.code === '0A000' && error.routine === 'RevalidateCachedQuery';

function explain(error: unknown): unknown {
  if (isOutdated(error) || !(error instanceof pg.DatabaseError) || OUT_OF_REACH.test(error.code ?? '')) return unavailable(error);
  // It quotes the whole row, which can hold an address, and errors are logged.
  delete error.detail;
  return error;
}

/**
 * A list becomes one parameter, because otherwise each length of it is another query with its own plan. That would
 * change the numbers of the others, so a query that numbers any of them keeps its lists.
 */
function writeQuery(sql: string, given: SqlValue[]) {
  const from = given.map(storable);
  let used = 0;
  if (/\?\d/.test(sql)) return { text: sql.replace(/\?(\d*)/g, (_, number: string) => `$${number || ++used}`), values: from };
  const values: (SqlValue | SqlValue[])[] = [];
  const text = sql.replace(/(?<!NOT )\bIN \((\?(?:, ?\?)*)\)|\?/g, (_, list: string | undefined) => {
    if (!list) return `$${values.push(from[used++]!)}`;
    const { length } = list.split(',');
    return `= ANY($${values.push(from.slice(used, (used += length)))})`;
  });
  return { text, values };
}

/** The queries that a connection has a plan for, how long they are, and how many migrations there were before the first. */
interface Kept {
  migrations: number;
  names: Set<string>;
  length: number;
}
const kept = new WeakMap<pg.PoolClient, Kept>();
const isFull = (client: pg.PoolClient) => (kept.get(client)?.length ?? 0) > KEPT_TEXT;

async function ask<T>(client: pg.PoolClient, sql: string, given: SqlValue[]): Promise<T[]> {
  const { text, values } = writeQuery(sql, given);
  const plans = HAS_PLAN.test(text) && text.length <= LONGEST_KEPT ? kept.get(client) : undefined;
  if (!plans) return (await client.query(text, values)).rows as T[];
  const name = createHash('sha1').update(text).digest('hex');
  if (!plans.names.has(name)) plans.length += text.length;
  plans.names.add(name);
  return (await client.query({ name, text, values })).rows as T[];
}

function queriesWith(all: Queries['all']): Queries {
  return {
    all,
    first: async <T>(sql: string, ...values: SqlValue[]) => (await all<T>(sql, ...values))[0],
    run: async (sql, ...values) => {
      await all(sql, ...values);
    },
  };
}

const queriesOn = (client: pg.PoolClient) => queriesWith(async <T>(sql: string, ...values: SqlValue[]) => {
  try {
    return await ask<T>(client, sql, values);
  } catch (error) {
    throw explain(error);
  }
});

/** Keeps a connection for what other servers announce, until it is stopped. */
async function hearOthers(url: string, hear: (household: number, page: string | null) => void, signal: AbortSignal): Promise<void> {
  let isLost = false;
  while (!signal.aborted) {
    const client = new pg.Client({
      connectionString: url,
      application_name: 'binventory listener',
      keepAlive: true,
      connectionTimeoutMillis: 5 * SECOND,
      query_timeout: 10 * SECOND,
    });
    const lost = new AbortController();
    const untilLost = AbortSignal.any([signal, lost.signal]);
    client.on('error', (error) => lost.abort(error));
    client.on('notification', ({ channel, payload = '' }) => {
      if (untilLost.aborted) return;
      if (channel === CHANNEL) return hear(FIRST, payload);
      const colon = payload.indexOf(':');
      if (colon > 0) hear(Number(payload.slice(0, colon)), payload.slice(colon + 1));
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}; LISTEN ${HOUSEHOLDS}`);
      untilLost.throwIfAborted();
      isLost = false;
      hear(FIRST, null);
      for (;;) {
        await sleep(CHECK_EVERY, undefined, { signal: untilLost, ref: false });
        await client.query('SELECT 1');
      }
    } catch (error) {
      if (!isLost && !signal.aborted) console.error('Changes made elsewhere are not heard right now:', reason(lost.signal.reason ?? error));
      isLost = true;
    }
    const ended = client.end().catch(() => undefined);
    // A connection that was lost without a word never says that it ended, and the next one waits for this.
    if (signal.aborted) await Promise.race([ended, sleep(CONNECT_EVERY, undefined, { ref: false })]);
    else await sleep(CONNECT_EVERY, undefined, { signal, ref: false }).catch(() => undefined);
  }
}

const pathFor = (id: number | undefined) =>
  id === undefined ? 'public' : id === FIRST ? '"$user", public' : `household_${id}, public`;

const lockOf = (id: number | undefined) => (id === FIRST ? `${WRITE_LOCK}` : `${WRITE_LOCK}, ${id ?? 0}`);
const lock = (db: Queries, id: number | undefined) => db.run(`SELECT pg_advisory_xact_lock(${lockOf(id)})`);

export function openPostgres(url: string, migrations: string): Database {
  const openPool = (household: number | undefined) => {
    const isAlwaysUsed = household === undefined || household === FIRST;
    const options = {
      connectionString: url,
      application_name: 'binventory',
      types: { getTypeParser },
      keepAlive: true,
      max: isAlwaysUsed ? 10 : 4,
      // Every request of the first household needs one of each, and a page on a desktop sends three at once. Connecting
      // and planning takes longer than answering most of them.
      min: isAlwaysUsed ? 3 : 0,
      // Compiling a query takes longer than running any of these, and starts at about a thousand things. A plan for any
      // values is made once, and PostgreSQL would otherwise make a new one for the values of each request.
      options: '-c jit=off -c plan_cache_mode=force_generic_plan',
      onConnect: async (client: pg.ClientBase) => {
        await client.query(`SET search_path = ${pathFor(household)}`);
      },
      connectionTimeoutMillis: 5 * SECOND,
      statement_timeout: 8 * SECOND,
      idle_in_transaction_session_timeout: 8 * SECOND,
      query_timeout: 10 * SECOND,
    };
    const pool = new pg.Pool(options);
    pool.on('connect', (client) => {
      client.on('error', (error) => console.error('A database connection was lost:', reason(error)));
    });
    pool.on('error', () => undefined);
    return pool;
  };
  const pools = new Map<number | undefined, pg.Pool>();
  const poolOf = (household: number | undefined) => {
    let pool = pools.get(household);
    if (!pool) pools.set(household, (pool = openPool(household)));
    return pool;
  };

  /** Known when everything is migrated, and nothing keeps a plan before that. */
  let countMigrations: string | undefined;

  /** Every query outside a change. One whose plan is of no use any more is asked again on another connection. */
  const queriesIn = (household: number | undefined) => queriesWith(async <T>(sql: string, ...values: SqlValue[]) => {
    for (;;) {
      const client = await connect(household);
      try {
        if (countMigrations && !kept.has(client)) {
          const [{ migrations }] = (await client.query(countMigrations)).rows as [{ migrations: number }];
          kept.set(client, { migrations, names: new Set(), length: 0 });
        }
        const rows = await ask<T>(client, sql, values);
        client.release(isFull(client));
        return rows;
      } catch (error) {
        client.release(true);
        if (!isOutdated(error)) throw explain(error);
      }
    }
  });

  const connect = (household: number | undefined) =>
    poolOf(household).connect().catch((error: unknown) => {
      throw explain(error);
    });

  /**
   * A migration waits for this lock too. So whatever changed the tables is seen here, before the first query with a
   * plan from before, and nothing of the change has to be done again.
   */
  const begin = async (household: number | undefined) => {
    for (;;) {
      const client = await connect(household);
      try {
        const answers = await client.query(
          `BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE; SELECT pg_advisory_xact_lock(${lockOf(household)}); ${countMigrations}`,
        ) as unknown as pg.QueryResult<{ migrations: number }>[];
        const { migrations } = answers[2]!.rows[0]!;
        const known = kept.get(client);
        if (!known) kept.set(client, { migrations, names: new Set(), length: 0 });
        else if (known.migrations !== migrations) {
          client.release(true);
          continue;
        }
        return client;
      } catch (error) {
        client.release(true);
        throw unavailable(error);
      }
    }
  };

  const transaction = async <T>(work: (db: Queries) => Promise<T>, household = currentHousehold(), start = begin): Promise<T> => {
    const client = await start(household);
    const db = queriesOn(client);
    try {
      await requireMember(db);
      const result = await work(db);
      await db.run('COMMIT');
      client.release(isFull(client));
      return result;
    } catch (error) {
      const lost = error instanceof DatabaseUnavailable || (await db.run('ROLLBACK').then(() => false, () => true));
      client.release(lost);
      throw error;
    }
  };

  /** Without plans, because there is no table to count in yet, and the tables change under it. */
  const beginMigration = async () => {
    const client = await connect(FIRST);
    try {
      await client.query(`BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE; SELECT pg_advisory_xact_lock(${lockOf(FIRST)})`);
      return client;
    } catch (error) {
      client.release(true);
      throw unavailable(error);
    }
  };

  const migrate = () =>
    transaction(async (db) => {
      await db.run(`CREATE TABLE IF NOT EXISTS migrations (
        name       TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      const { applied } = (await db.first<{ applied: number }>('SELECT COUNT(*) AS applied FROM migrations'))!;
      for (const { name, sql } of pendingMigrations(migrations, applied)) {
        if (name <= '0028_households.sql') {
          await db.run(sql);
          await db.run('INSERT INTO migrations (name) VALUES (?)', name);
          continue;
        }
        const homes = await db.all<{ id: number }>('SELECT id FROM public.households ORDER BY id');
        const shared = name.endsWith('_shared.sql');
        await lock(db, undefined);
        if (shared) {
          await db.run('SET LOCAL search_path = public');
          await db.run(sql);
        }
        for (const { id } of homes) {
          if (id !== FIRST) await lock(db, id);
          await db.run(`SET LOCAL search_path = ${pathFor(id)}`);
          if (!shared) await db.run(sql);
          await db.run('INSERT INTO migrations (name) VALUES (?)', name);
        }
        await db.run(`SET LOCAL search_path = ${pathFor(FIRST)}`);
      }
      const at = await db.first<{ schema: string }>("SELECT relnamespace::regnamespace AS schema FROM pg_class WHERE oid = 'migrations'::regclass");
      countMigrations = `SELECT count(*) AS migrations FROM ${at!.schema}.migrations`;
    }, FIRST, beginMigration);

  let migrated: Promise<void> | undefined;
  const whenMigrated = () =>
    (migrated ??= migrate().catch((error: unknown) => {
      migrated = undefined;
      throw error;
    }));

  const listeners = new Set<(household: number, page: string | null) => void>();
  let listening: AbortController | undefined;
  let hearing = Promise.resolve();
  const tell = (household: number, page: string | null) => {
    for (const each of listeners) each(household, page);
  };

  const queries = () => queriesIn(currentHousehold());
  return {
    kind: 'postgres',
    all: (sql, ...values) => whenMigrated().then(() => queries().all(sql, ...values)),
    first: (sql, ...values) => whenMigrated().then(() => queries().first(sql, ...values)),
    run: (sql, ...values) => whenMigrated().then(() => queries().run(sql, ...values)),
    transaction: (work) => whenMigrated().then(() => transaction(work)),
    announce: (page) => {
      const home = currentHousehold();
      const [channel, message]: [string, string] = home === FIRST ? [CHANNEL, page] : [HOUSEHOLDS, `${home ?? 0}:${page}`];
      return queries().run('SELECT pg_notify(?, ?)', channel, message).catch((error: unknown) => {
        console.error('Open pages were not told about a change:', reason(error));
      });
    },
    listen: (hearPage) => {
      const own = currentHousehold();
      const hear = (household: number, page: string | null) => {
        if (page !== null && household !== (own ?? 0)) return;
        if (own) inHousehold(own, () => hearPage(page));
        else hearPage(page);
      };
      listeners.add(hear);
      if (!listening) {
        const { signal } = (listening = new AbortController());
        hearing = hearing.then(() => hearOthers(url, tell, signal));
      }
      return () => {
        listeners.delete(hear);
        if (!listeners.size) {
          listening?.abort();
          listening = undefined;
        }
      };
    },
    addHousehold,
    close: async () => {
      listening?.abort();
      await Promise.all([hearing, ...[...pools.values()].map((pool) => pool.end())]);
    },
  };
}
