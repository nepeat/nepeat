import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { startApp } from './helpers.js';
import { startPod } from './printing.js';

it('explains USB-only operation at startup if no addresses are listed', async ({ onTestFinished }) => {
  const app = await startApp();
  onTestFinished(app.close);
  const station = spawn(process.execPath, ['--import', 'tsx', 'src/daemon/main.ts'], {
    env: { PATH: process.env['PATH'], BINV_APP_URL: 'https://example.invalid', BINV_KEY_FILE: join(app.directory, 'missing') },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  onTestFinished(() => void station.kill());
  const [message] = await once(station.stdout.setEncoding('utf8'), 'data', { signal: AbortSignal.timeout(10_000) });
  expect(message).toContain('No printer addresses are listed on this station.');
});

it('names what a person has to do, and not only that there is no contact', async ({ onTestFinished }) => {
  const app = await startApp();
  onTestFinished(app.close);
  const pod = await startPod(app);
  onTestFinished(pod.stop);
  const state = join(app.directory, 'station');
  mkdirSync(state, { mode: 0o700 });
  const firstWords = (env: Record<string, string>) =>
    new Promise<string>((resolve, reject) => {
      const station = spawn(process.execPath, ['--import', 'tsx', 'src/daemon/main.ts'], {
        env: { PATH: process.env['PATH'], BINV_APP_URL: pod.address, BINV_STATE_DIR: state, ...env },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      onTestFinished(() => void station.kill());
      station.once('error', reject);
      station.stderr.setEncoding('utf8').once('data', resolve);
    });
  const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  writeFileSync(join(state, 'boot.json'), JSON.stringify({ bootId: boot, status: 'requested' }));
  expect(await firstWords({})).toBe('Restart the computer to request a new pairing code.\n');
  expect(await firstWords({ BINV_KEY_FILE: join(state, 'missing') })).toBe('Check the print daemon key file.\n');
  expect(await firstWords({ BINV_APP_URL: 'http://192.0.2.1' })).toBe('Use the HTTPS address of binventory.\n');
});
