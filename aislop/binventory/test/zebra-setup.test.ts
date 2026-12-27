import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { LinkOS } from '../src/daemon/zebra-link.js';
import { readProfiles, type ZebraConfig } from '../src/daemon/zebra-profiles.js';
import { configure, ZebraStore } from '../src/daemon/zebra-setup.js';
import { SimulatedZQ } from './link-os.js';

const setup = { action: 'apply', address: '192.0.2.11', serial: 'DEMO-ZQ01', name: 'Blue cart', profile: 'Shop', replace: false } as const;
const restore = { action: 'restore', address: setup.address, serial: setup.serial } as const;
const profile = { name: 'Shop', ssid: 'Demo wireless', security: 'wpa2', password: 'example only', ipv4: 'dhcp' } as const;
const config: ZebraConfig = { profiles: [profile], dhcpDomain: 'lab.example' };
let directory: string;
let store: ZebraStore;
let printer: SimulatedZQ;
let link: LinkOS;

beforeAll(async () => {
  const path = createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm');
  const wasmBinary = new Uint8Array(await readFile(path)).buffer;
  await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
});

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'binventory-zq-'));
  store = new ZebraStore(directory);
  printer = new SimulatedZQ();
  link = new LinkOS(printer);
  return () => rm(directory, { recursive: true });
});

async function scan() {
  const screen = printer.screen('right');
  expect(screen.text).toContain('Back');
  const [code] = await readBarcodes(screen as Parameters<typeof readBarcodes>[0], { formats: ['QRCode'] });
  expect(printer.screen('left').text).toContain('IPBarcode');
  return code?.text;
}

it('backs up before writing, reads the settings and files back, does nothing twice and restores only its own files', async () => {
  const original = { ...printer.vars };
  printer.files.set('OLD.WML', Buffer.from('existing menu'));
  const status = await configure(link, config, store, setup);
  expect(status).toMatchObject({ managed: true, network: 'ethernet', battery: 89, paper: 'loaded', drift: [] });
  expect(status.waitingSince).toBeGreaterThan(0);
  expect(printer.vars['wlan.wpa.psk']).toMatch(/^[a-f0-9]{64}$/);
  expect(printer.writes.indexOf('display.root_wml')).toBeLessThan(printer.writes.indexOf('wlan.security'));
  expect(JSON.stringify(await store.load(setup.serial))).not.toContain(profile.password);
  expect(JSON.stringify(status)).not.toContain(profile.ssid);
  expect(await scan()).toBe(setup.address);
  printer.writes = [];
  await configure(link, config, store, setup);
  expect(printer.writes).toEqual([]);
  printer.vars['ezpl.print_width'] = '352';
  printer.vars['zpl.system_error'] = '0,1,00000000,00000001';
  expect(await configure(link, config, store, { action: 'inspect', address: setup.address }))
    .toMatchObject({ drift: ['media'], paper: 'out' });
  await configure(link, config, store, { ...setup, action: 'resend' });
  expect(printer.writes).toEqual(['ezpl.print_width']);
  await configure(link, config, store, restore);
  expect(printer.vars).toMatchObject({ ...original, 'zpl.system_error': '0,1,00000000,00000001' });
  expect(printer.vars['wlan.wpa.psk']).toBe('0'.repeat(64));
  expect([...printer.files.keys()]).toEqual(['OLD.WML']);
  expect(await store.load(setup.serial)).toBeNull();
});

it('does not expose a passphrase to a printer that refused the security mode', async () => {
  printer.refuse = 'wlan.security';
  await expect(configure(link, config, store, setup)).rejects.toMatchObject({ problem: 'verify' });
  expect(printer.writes).not.toContain('wlan.wpa.psk');
  expect(printer.writes).not.toContain('wlan.essid');
  expect(printer.vars['ip.active_network']).toBe('internal wired');
});

it('suppresses an old code, follows the verified interface and redraws a decodable bare address after a lease change', async () => {
  await configure(link, config, store, setup);
  for (const address of ['192.0.2.23', '192.168.122.212', setup.address]) {
    if (address !== setup.address) printer.undock(address);
    else {
      printer.vars['ip.active_network'] = 'internal wired';
      printer.vars['interface.network.active.ip_addr'] = address;
    }
    expect(await scan()).toBeUndefined();
    const status = await configure(link, config, store, { action: 'inspect', address }, undefined, setup.serial);
    expect(status.waitingSince).toBeNull();
    expect(status.drift).toEqual([]);
    expect(await scan()).toBe(address);
  }
});

it('refuses unsupported WPA3, an unexpected serial, settings over Wi-Fi, and mismatched files without sending the credential', async () => {
  const sae: ZebraConfig = { profiles: [{ ...profile, security: 'wpa3' }] };
  await expect(configure(link, sae, store, setup)).rejects.toMatchObject({ problem: 'sae' });
  await expect(configure(link, config, store, { ...setup, serial: 'OTHER' })).rejects.toMatchObject({ problem: 'identity' });
  printer.vars['ip.active_network'] = 'wireless';
  await expect(configure(link, config, store, setup)).rejects.toMatchObject({ problem: 'wired' });
  printer.vars['ip.active_network'] = 'internal wired';
  printer.files.set('BINVIP.BMP', Buffer.from('occupied'));
  await expect(configure(link, config, store, setup)).rejects.toMatchObject({ problem: 'files' });
  expect(printer.writes).toEqual([]);
  printer.files.clear();
  printer.refuse = 'BINV.WML';
  await expect(configure(link, config, store, setup)).rejects.toMatchObject({ problem: 'verify' });
  expect(printer.writes).not.toContain('wlan.wpa.psk');
  expect((await store.load(setup.serial))?.before['display.root_wml']).toBe('Z:INDEX.WML');
});

it('accepts SAE only on a capable Plus, with a fixed wireless address and no credential readback', async () => {
  Object.assign(printer.vars, {
    'device.product_name': 'ZQ610 Plus', 'appl.name': 'V100.21.25Z', 'device.feature.802_11ax': 'present',
    'appl.link_os_version': '6.8', 'wlan.security': 'wpa psk', 'wlan.essid': 'Previous',
  });
  const ipv4 = { address: '192.0.2.80', netmask: '255.255.255.0', gateway: '192.0.2.1' };
  const sae: ZebraConfig = { profiles: [{ ...profile, security: 'wpa3', ipv4, band: '5', country: 'usa/canada' }] };
  const result = await configure(link, sae, store, setup);
  expect(result.restorePassword).toBe(true);
  expect(printer.vars).toMatchObject({ 'wlan.security': 'wpa sae', 'wlan.ip.addr': ipv4.address, 'wlan.ip.protocol': 'permanent' });
  await expect(configure(link, sae, store, restore)).rejects.toMatchObject({ problem: 'secret' });
  await configure(link, sae, store, restore, 'old demo secret');
  expect(printer.vars).toMatchObject({ 'wlan.security': 'wpa psk', 'wlan.essid': 'Previous' });
});

it('sends the password of the host again when the printer never joined its Wi-Fi', async ({ onTestFinished }) => {
  await configure(link, { ...config, profiles: [{ ...profile, password: 'mistyped' }] }, store, setup);
  const wrong = printer.vars['wlan.wpa.psk'];
  const again = { ...restore, action: 'resend' } as const;
  await configure(link, config, store, again);
  expect(printer.vars['wlan.wpa.psk']).toBe(wrong);
  const later = Date.now() + 121_000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
  onTestFinished(() => clock.mockRestore());
  printer.writes = [];
  expect(await configure(link, config, store, again)).toMatchObject({ waitingSince: later, drift: [] });
  expect(printer.writes).toEqual(['wlan.wpa.psk']);
  expect(printer.vars['wlan.wpa.psk']).not.toBe(wrong);
});

it('waits for a printer that answers slowly, but not for one that has stopped', async ({ onTestFinished }) => {
  let now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  onTestFinished(() => clock.mockRestore());
  let wait = 1400;
  const slow = new LinkOS({
    write: (data) => printer.write(data),
    async read(timeout) {
      now += Math.min(timeout, wait);
      return timeout < wait ? new Uint8Array() : printer.read();
    },
    close: () => printer.close(),
  });
  const inspect = { action: 'inspect', address: setup.address } as const;
  expect(await configure(slow, config, store, inspect)).toMatchObject({ serial: setup.serial });
  wait = Infinity;
  const from = now;
  await expect(configure(slow, config, store, inspect)).rejects.toMatchObject({ problem: 'offline' });
  expect(now - from).toBe(3000);
});

it('rejects malformed host profiles and command delimiters before changing anything', async () => {
  const path = join(directory, 'profiles.json');
  await writeFile(path, JSON.stringify(config));
  expect(await readProfiles(path)).toEqual(config);
  await writeFile(path, JSON.stringify({ profiles: [{ ...profile, ssid: 'label"\r\n! U1' }] }));
  await expect(readProfiles(path)).rejects.toMatchObject({ problem: 'profile' });
  await expect(configure(link, config, store, { ...setup, name: 'photo"\n' })).rejects.toMatchObject({ problem: 'verify' });
  expect(printer.writes).toEqual([]);
});
