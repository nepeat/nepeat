import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { takeJob, welcome } from '../src/server/printing.js';
import { startApp } from './helpers.js';
import { labelFor } from './printing.js';

it('keeps old senders on WebUSB and leaves other queues and their deadlines alone', async () => {
  const app = await startApp();
  const { db } = app;
  try {
    const thing = await app.add({ type: 'bin', name: 'Paper' });
    const now = Date.now();
    await db.run("INSERT INTO print_daemons (name) VALUES ('Workshop')");
    await db.run(`INSERT INTO printers (name, daemon_id, kind, connection, dpi, media)
                  VALUES ('Desk', 1, 'zebra', 'usb', 203, '2x1')`);
    await db.run(`INSERT INTO print_jobs (request, thing_id, length, picture, sent_by, created_at, asked_at, changed_at, printer_id)
                  VALUES ('other', ?1, 25, '', 1, ?2, ?2, ?2, 2)`, thing.id, now);
    const browser = await welcome(db, randomUUID(), {
      type: 'hello', computer: randomUUID(), page: randomUUID(), name: 'Laptop', holding: [], problem: null,
    });
    expect(await takeJob(db, browser)).toBeNull();
    const label = labelFor(thing.id);
    expect((await app.send('POST', '/api/print/jobs', label)).status).toBe(201);
    expect(await takeJob(db, browser, now + 5000)).toMatchObject({ picture: label.picture, code: thing.code });
    expect(await db.first("SELECT asked_at, state FROM print_jobs WHERE request = 'other'")).toEqual({ asked_at: now, state: 'waiting' });
    await expect(db.run('UPDATE print_jobs SET sticker_id = 1')).rejects.toThrow();
  } finally {
    await app.close();
  }
});
