import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import app from '../src/worker/index.js';
import type { Env } from '../src/worker/env.js';

// Vite 5 predates the node:sqlite builtin. Load it directly through Node.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
let db: InstanceType<typeof DatabaseSync>;
let env: Env;
const admin = { authorization: 'Bearer fixture' };

// Execute the Worker's actual statements against the schema shipped to D1.
function prepare(sql: string, args: SQLInputValue[] = []) {
  const stmt = db.prepare(sql);
  return {
    bind: (...values: SQLInputValue[]) => prepare(sql, values),
    first: () => stmt.get(...args) ?? null,
    all: () => ({ results: stmt.all(...args) }),
    run: () => stmt.run(...args),
  };
}

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  for (const name of ['0001_init', '0002_mem_source', '0003_firmware']) {
    db.exec(readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));
  }
  env = {
    DB: { prepare, batch: (queries: ReturnType<typeof prepare>[]) => queries.map(q => q.run()) },
    SECRET_CACHE: { get: async () => 'ok' }, ADMIN_TOKEN: 'fixture',
    LEASE_TTL_SECONDS: '3600', MGR_URL: 'https://manager.example',
  } as unknown as Env;
  db.exec(`INSERT INTO hosts (id,name,state,serial,initiator_iqn,first_seen,last_seen)
    VALUES ('h','test','approved','needle','iqn.test',0,0), ('h2','other','approved','other','iqn.other',0,0);
    INSERT INTO volumes (id,name,zvol_path,portal_host,target_iqn,created_at,updated_at)
    VALUES ('v','pool','pool','target','iqn.volume',0,0);
    INSERT INTO assignments(id,volume_id,mode) VALUES ('a','v','general-exclusive');`);
});
afterEach(() => db.close());

function preview() { return app.request('/v1/render/test', { headers: admin }, env); }
function boot(serial: string) {
  return app.request('/v1/boot?serial=' + serial, { headers: { 'x-boot-secret': 'test' } }, env);
}
function assignment() { return db.prepare('SELECT * FROM assignments').get(); }

it('previews and boots the same script, with leases and events written only on boot', async () => {
  const before = assignment();
  const script = await (await preview()).text();
  expect(script).toContain('volume=pool');
  expect(assignment()).toEqual(before);
  expect(db.prepare('SELECT count(*) AS n FROM boot_events').get()?.n).toBe(0);
  expect(await (await boot('needle')).text()).toBe(script);
  expect(assignment()?.lease_host_id).toBe('h');
  expect(await (await boot('other')).text()).not.toContain('volume=pool');
  db.exec('UPDATE assignments SET lease_expires_at=1');
  await preview();
  expect(assignment()?.lease_expires_at).toBe(1);
});

it('selects pinned, held, available, then shared volumes in both paths', async () => {
  db.exec(`INSERT INTO volumes(id,name,zvol_path,portal_host,target_iqn,created_at,updated_at) VALUES
      ('p','pinned','p','target','iqn.p',0,0), ('r','rescue','r','target','iqn.r',0,0),
      ('o','owned','o','target','iqn.o',0,0);
    INSERT INTO assignments(id,volume_id,mode,host_id,lease_host_id,priority) VALUES
      ('ap','p','pinned','h',NULL,100), ('ar','r','shared-ro',NULL,NULL,1),
      ('ao','o','general-exclusive',NULL,'h',200);`);
  for (const [id, name] of [['p', 'pinned'], ['o', 'owned'], ['v', 'pool'], ['r', 'rescue']] as const) {
    const script = await (await preview()).text();
    expect(script).toContain('host=test volume=' + name + '\n');
    expect(await (await boot('needle')).text()).toBe(script);
    db.prepare("UPDATE volumes SET state='offline' WHERE id=?").run(id);
  }
});

it('lets exactly one of two concurrent boots claim the last pooled volume', async () => {
  const responses = await Promise.all([boot('needle'), boot('other')]);
  const scripts = await Promise.all(responses.map(response => response.text()));
  expect(scripts.filter(script => script.includes('volume=pool'))).toHaveLength(1);
  expect(assignment()?.lease_host_id).toBe(scripts[0]?.includes('volume=pool') ? 'h' : 'h2');
});

it('previews the same disabled refusal as boot', async () => {
  db.exec("UPDATE hosts SET state='disabled' WHERE id='h'");
  const script = await (await preview()).text();
  expect(script).toContain('disabled');
  expect(await (await boot('needle')).text()).toBe(script);
  expect(assignment()?.lease_host_id).toBe(null);
});

it('returns the persisted id when updating a named boot profile', async () => {
  async function save(arch: string) {
    const res = await app.request('/v1/profiles', { method: 'POST', headers: admin,
      body: JSON.stringify({ name: 'lab', arch, efiCandidates: [] }) }, env);
    expect(res.status).toBe(201);
    return res.json();
  }
  expect(await save('i386')).toEqual(await save('arm64'));
  expect(db.prepare('SELECT arch FROM boot_profiles').all()).toEqual([{ arch: 'arm64' }]);
});
