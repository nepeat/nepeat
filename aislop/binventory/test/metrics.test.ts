import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';

let app: TestApp;

beforeEach(async () => {
  app = await startApp();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
});

it('labels requests by route and never by code, search text or email address', async () => {
  const drill = await app.add({ name: 'Secret drill' });
  await app.detail(drill.code);
  await app.search('secret words');
  await app.request(`/${drill.code}`);
  await app.request('/api/nothing/here');
  await app.open().request('/files/private-file');
  const text = await app.metrics();
  expect(text).toContain('binventory_http_requests_total{method="GET",route="/api/things/:thing",status="200"} 1');
  expect(text).toContain('binventory_http_requests_total{method="GET",route="/files/:id",status="401"} 1');
  expect(text).toContain('binventory_http_request_duration_seconds_bucket{le="0.005",method="GET",route="/api/search"');
  expect(text).not.toMatch(/ITM-|secret|private-file|nothing|example\.com/i);
});

it('reports the build, the database and the inventory by state', async () => {
  const tote = await app.add({ type: 'bin', name: 'Tote' });
  const drill = await app.add({ name: 'Drill', parent: tote.id });
  await app.add({ name: 'Saw' });
  await app.count(tote.code, []);
  const text = await app.metrics();
  expect(text).toMatch(/binventory_build_info\{version="\d+\.\d+\.\d+",commit="abc1234"\} 1/);
  expect(text).toMatch(/binventory_database_size_bytes [1-9]\d+/);
  expect(text).toContain('binventory_bins{type="bin",state="active"} 1');
  expect(text).toContain('binventory_items{type="asset",state="active"} 1');
  expect(text).toContain('binventory_items{type="asset",state="unverified"} 1');
  expect(text).toContain('binventory_items{type="asset",state="lost"} 0');
  expect(text).toContain('binventory_database_up 1');
  expect(text.includes('binventory_last_backup_timestamp_seconds 0')).toBe(app.db.kind === 'sqlite');
  expect(text).toMatch(/process_resident_memory_bytes \d+/);

  await app.count(tote.code, [drill.id]);
  expect(await app.metrics()).toContain('binventory_items{type="asset",state="unverified"} 0');
});

it('counts file store errors', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const failing = async () => Promise.reject(new Error('offline'));
  const broken = app.open({ files: { put: failing, get: failing, delete: failing, list: failing } });
  const drill = await app.add({ name: 'Drill' });
  const { id } = (await (await app.upload(drill.code, 'image/jpeg', JPEG)).json()) as { id: string };
  expect((await app.request(`/files/${id}`, {}, broken)).status).toBe(500);
  expect((await app.request(`/api/files/${id}`, { method: 'DELETE' }, broken)).status).toBe(500);
  expect((await app.detail(drill.code)).files).toHaveLength(1);
  const text = await app.metrics();
  expect(text).toContain('binventory_file_store_errors_total{operation="get"} 1');
  expect(text).toContain('binventory_file_store_errors_total{operation="delete"} 1');
  expect(text).toContain('binventory_file_store_errors_total{operation="put"} 0');
});

it('does not serve metrics on the app itself', async () => {
  const response = await app.request('/metrics');
  expect(await response.text()).not.toContain('binventory_');
});

it('stays alive but stops being ready when the database cannot be used', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const closed = await startApp();
  expect((await closed.request('/readyz')).status).toBe(200);
  await closed.db.close();
  expect((await closed.request('/readyz')).status).toBe(503);
  expect((await closed.request('/healthz')).status).toBe(200);
});
