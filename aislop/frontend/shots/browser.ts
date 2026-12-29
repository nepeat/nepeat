import { spawn } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, type Browser, type Page } from 'playwright-core';

export async function missRailInsetOnce(page: Page) {
  await page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
  await page.clock.install();
  await page.evaluate(`(() => {
    const probe = document.querySelector('.rail-probe');
    probe.style.transition = 'none';
    probe.style.height = '0px';
    if (getComputedStyle(probe).height !== '0px') throw new Error('Expected the probe to miss the right inset');
    window.dispatchEvent(new Event('resize'));
    probe.style.removeProperty('height');
  })()`);
  await page.clock.runFor(200);
}

async function freePort() {
  const server = createServer();
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

export function launchChromium(args: string[] = []) {
  return chromium.launch({ args, executablePath: process.env['CHROME'] }).catch(() => chromium.launch({ args, channel: 'chrome' }));
}

export async function openBrowser(safari = false): Promise<Browser> {
  if (!safari) return launchChromium();
  const installed = await webkit.launch().catch(() => undefined);
  if (installed) return installed;
  const port = await freePort();
  const name = `shots-webkit-${port}`;
  const core = dirname(fileURLToPath(import.meta.resolve('playwright-core/package.json')));
  const { version } = (await import('playwright-core/package.json', { with: { type: 'json' } })).default;
  const server = spawn('docker', ['run', '--rm', '--name', name, '--network', 'host', '--volume', `${core}:/app/playwright-core:ro`,
    `mcr.microsoft.com/playwright:v${version}-noble`, 'node', '/app/playwright-core/cli.js', 'run-server', '--host', '127.0.0.1', '--port', String(port)],
  { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.stdout.on('data', (part: Buffer) => { if (part.toString().includes('Listening')) done(); });
    server.once('exit', () => fail(new Error('WebKit is not installed here, and Playwright did not start in Docker')));
  });
  const stop = () => void spawn('docker', ['kill', name], { stdio: 'ignore' });
  try {
    const browser = await webkit.connect(`ws://127.0.0.1:${port}/`);
    return browser.once('disconnected', stop);
  } catch (error) {
    stop();
    throw error;
  }
}
