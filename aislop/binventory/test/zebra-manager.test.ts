import { createPublicKey, publicEncrypt, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { DaemonApi } from '../src/daemon/api.js';
import { ZebraManager } from '../src/daemon/zebra-manager.js';
import { ZebraStore } from '../src/daemon/zebra-setup.js';
import { type PrinterTarget } from '../src/shared/printers.js';
import { passwordLabel, type ZebraRequest, type ZebraResult, type ZebraTask } from '../src/shared/zebra.js';
import { SimulatedZQ } from './link-os.js';

const apply = { action: 'apply', serial: 'DEMO-ZQ01', address: '192.0.2.11', name: 'Label cart', profile: 'Studio', replace: false } as const;
const printer: PrinterTarget = {
  id: 7, daemonId: 3, name: apply.name, serialNumber: apply.serial, address: apply.address, connection: 'network',
  port: 9100, kind: 'zebra', media: '2x1', dpi: 203, online: true, problem: null, battery: 82,
};

async function create(onTestFinished: (clean: () => Promise<void>) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'binventory-host-'));
  onTestFinished(() => rm(dir, { recursive: true }));
  const config = join(dir, 'profiles.json');
  await writeFile(config, JSON.stringify({
    profiles: [{ name: 'Studio', ssid: 'Sample only', security: 'wpa2', ipv4: 'dhcp' }],
    dhcpDomain: 'lab.example',
  }));
  const printer = new SimulatedZQ();
  let task: ZebraTask | null = null;
  let publicKey = '';
  const replies: ZebraResult[] = [];
  const api: DaemonApi = async <T>(path: string, body: unknown) => {
    expect(JSON.stringify(body)).not.toContain('Sample only');
    expect(JSON.stringify(body)).not.toContain('single use');
    if (path === 'zebra/poll') {
      publicKey = (body as { publicKey: string }).publicKey;
      return { task } as T;
    }
    expect(path).toBe('zebra/result');
    replies.push((body as { result: ZebraResult }).result);
    return { ok: true } as T;
  };
  const opened: string[] = [];
  const open = async (target: PrinterTarget) => {
    opened.push(target.address!);
    if (target.address !== printer.address) throw new Error('No route');
    return printer;
  };
  const manager = (dns = '192.0.2.98') => new ZebraManager((ip) => ip.startsWith('192.0.2.'), new ZebraStore(dir), config,
    async (hostname) => {
      expect(hostname).toMatch(/^zq-[a-f0-9]{12}\.lab\.example\.$/);
      return dns;
    });
  const queue = (request: ZebraRequest | null, secret?: string) => {
    if (!request) return void (task = null);
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), type: 'spki', format: 'der' });
    const sealed = secret ? publicEncrypt({ key, oaepHash: 'sha256', oaepLabel: passwordLabel(request) }, Buffer.from(secret)).toString('base64') : null;
    task = { id: randomUUID(), request, sealed };
  };
  return { dir, api, queue, open, printer, opened, replies, manager };
}

it('passes only the encrypted override, follows a registered lease after restart and checks identity before refreshing files', async ({ onTestFinished }) => {
  const host = await create(onTestFinished);
  const device = { ...printer, pending: true };
  const first = host.manager();
  await first.poll(host.api, [], host.open);
  host.queue(apply, 'single use');
  await first.poll(host.api, [device], host.open);
  expect(host.replies[0]).toMatchObject({ status: { managed: true, drift: [] } });
  const saved = await readFile(join(host.dir, `${apply.serial}.json`), 'utf8');
  expect(saved).not.toContain('single use');
  expect(saved).not.toContain(host.printer.vars['wlan.wpa.psk']);
  await first.poll(host.api, [device], host.open);
  expect(host.replies.pop()).toEqual({ problem: 'secret' });
  host.queue(null);
  host.printer.undock('192.0.2.98');
  host.printer.vars['device.unique_id'] = 'OTHER';
  host.printer.writes = [];
  await host.manager().poll(host.api, [device], host.open);
  expect(host.printer.writes).toEqual([]);
  expect(host.replies).toHaveLength(1);
  host.printer.vars['device.unique_id'] = apply.serial;
  await host.manager().poll(host.api, [device], host.open);
  expect(device.address).toBe(host.printer.address);
  expect(host.replies[1]).toMatchObject({ status: { network: 'wifi', waitingSince: null, drift: [] } });
  expect(host.printer.writes).toEqual(['BINVIP.BMP', 'BINVIP.WML']);
});

it('looks for a printer that is away only when asked to, and then at every address it may have', async ({ onTestFinished }) => {
  const host = await create(onTestFinished);
  const device = { ...printer };
  const manager = host.manager();
  await manager.poll(host.api, [], host.open, new Set());
  host.queue(apply, 'single use');
  await manager.poll(host.api, [device], host.open, new Set());
  host.queue(null);
  host.printer.undock('192.0.2.98');
  host.opened.length = 0;
  const restarted = host.manager();
  await restarted.poll(host.api, [device], host.open, new Set([device.id]));
  expect(host.opened).toEqual([]);
  await restarted.poll(host.api, [device], host.open, new Set());
  expect(host.opened).toEqual([apply.address]);
  expect(await restarted.follow(host.api, device, host.open)).toBe(true);
  expect(host.opened).toEqual([apply.address, apply.address, '192.0.2.98']);
  expect(device.address).toBe('192.0.2.98');
});

it('never opens a disallowed, unpinned or non-printer destination and never accepts raw commands', async ({ onTestFinished }) => {
  const host = await create(onTestFinished);
  const manager = host.manager();
  await manager.poll(host.api, [], host.open);
  for (const invalid of [
    { ...apply, serial: 'OTHER' }, { action: 'inspect', address: '203.0.113.2' },
    { ...apply, address: 'localhost' }, { ...apply, name: 'x\r\n! U1' },
    { ...apply, action: 'raw' }, { ...apply, profile: 'Unknown' },
  ] as ZebraRequest[]) {
    host.queue(invalid);
    await manager.poll(host.api, [printer], host.open);
    expect(host.replies.at(-1)).toHaveProperty('problem');
  }
  expect(host.opened).toEqual([]);
  host.queue({ action: 'inspect', address: '203.0.113.2' });
  await manager.poll(host.api, [printer], host.open);
  expect(host.replies.at(-1)).toEqual({ problem: 'unlisted' });
  host.queue(apply);
  await manager.poll(host.api, [printer], host.open);
  expect(host.replies.at(-1)).toEqual({ problem: 'secret' });
  expect(host.printer.writes).toEqual([]);
});
