import { expect, it } from 'vitest';
import { saveResult, takeJob, welcome } from '../src/server/printing.js';
import { pictureBytes } from '../src/shared/printing.js';
import { startApp } from './helpers.js';

it('can deliver and acknowledge a custom job without an inventory or sticker ID', async ({ onTestFinished }) => {
  const app = await startApp();
  onTestFinished(() => app.close());
  const picture = Buffer.alloc(pictureBytes(30), 0xff).toString('base64');
  const now = Date.now();
  await app.db.run(`INSERT INTO print_jobs (request, custom_label, length, picture, sent_by, created_at, asked_at, changed_at)
    VALUES ('demo', ?, 30, ?, 1, ?, ?, ?)`, JSON.stringify({ heading: 'Care', text: 'Glass' }), picture, now, now, now);
  expect(await app.get('/api/print')).toMatchObject({ jobs: [{ state: 'waiting' }] });
  const station = await welcome(app.db, crypto.randomUUID(), {
    type: 'hello', computer: crypto.randomUUID(), page: crypto.randomUUID(), name: 'Desk', problem: null, holding: [],
  });
  const job = await takeJob(app.db, station);
  expect(job).toMatchObject({ picture, length: 30 });
  await saveResult(app.db, station, { type: 'result', job: job!.job, attempt: 1, outcome: 'printed', problem: null });
  expect(await app.get('/api/print')).toMatchObject({ jobs: [{ state: 'printed' }] });
});
