import { expect, it } from 'vitest';
import { SERVER, startApp } from './helpers.js';

it.skipIf(!SERVER)('releases the PostgreSQL listener with the last page and can start listening again', async () => {
  const app = await startApp();
  const { db } = app;
  const listeners = async () =>
    (await db.all("SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'binventory listener'")).length;
  try {
    const first = db.listen(() => {});
    const second = db.listen(() => {});
    await expect.poll(listeners).toBe(1);
    first();
    expect(await listeners()).toBe(1);
    second();
    await expect.poll(listeners, { timeout: 2000 }).toBe(0);
    const heard: (string | null)[] = [];
    const stop = db.listen((page) => heard.push(page));
    await expect.poll(() => heard).toEqual([null]);
    await db.announce('new page');
    await expect.poll(() => heard).toEqual([null, 'new page']);
    stop();
    await expect.poll(listeners).toBe(0);
  } finally {
    await app.close();
  }
});
