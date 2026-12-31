import { expect, it } from 'vitest';
import { startApp } from './helpers.js';
import { labelFor, readJobs } from './printing.js';

it('does not queue a late send after Stop got there first', async ({ onTestFinished }) => {
  const app = await startApp();
  onTestFinished(app.close);
  const label = labelFor((await app.add({ name: 'Light meter' })).id);
  const stop = () => app.send('POST', '/api/print/answers', { answer: 'stop', requests: [label.request] });
  expect((await stop()).ok).toBe(true);
  expect((await stop()).ok).toBe(true);
  expect((await app.send('POST', '/api/print/jobs', label)).status).toBe(410);
  expect(await readJobs(app)).toEqual([]);
});

it('does not print again when a tab retries after the finished job left history', async ({ onTestFinished }) => {
  const app = await startApp();
  onTestFinished(app.close);
  const bin = await app.add({ type: 'bin', name: 'Lamp parts' });
  const label = labelFor(bin.id);
  const send = () => app.send('POST', '/api/print/jobs', label);
  expect((await send()).ok).toBe(true);
  await app.db.run("UPDATE print_jobs SET state = 'printed', changed_at = 1");
  expect((await app.send('POST', '/api/print/jobs', labelFor(bin.id))).ok).toBe(true);
  expect(await readJobs(app)).toHaveLength(1);
  expect((await send()).status).toBe(410);
  expect(await readJobs(app)).toHaveLength(1);
});
