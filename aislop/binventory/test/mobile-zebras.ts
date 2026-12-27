import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { connect } from '../src/daemon/api.js';
import { ZebraManager } from '../src/daemon/zebra-manager.js';
import { ZebraStore } from '../src/daemon/zebra-setup.js';
import type { PrinterTarget } from '../src/shared/printers.js';
import { serveBrowserApp } from './browser-app.js';
import { SimulatedZQ } from './link-os.js';

export async function mobileZebras(site: string) {
  const app = await serveBrowserApp(site);
  const { running, address } = app;
  const { key } = await (await running.send('POST', '/api/print/daemons', { name: 'Workshop' })).json() as { key: string };
  const keyFile = join(running.directory, 'test-key');
  const profiles = join(running.directory, 'profiles.json');
  await writeFile(keyFile, key);
  await writeFile(profiles, JSON.stringify({ profiles: [
    { name: 'Studio', ssid: 'Demo wireless', security: 'wpa2', ipv4: 'dhcp', password: 'test profile only' },
    { name: 'Workshop', ssid: 'Demo workshop', security: 'wpa2', ipv4: 'dhcp' },
  ] }));
  const api = await connect(address, keyFile);
  const blue = new SimulatedZQ();
  const green = new SimulatedZQ();
  Object.assign(green.vars, {
    'device.unique_id': 'DEMO-ZQ02', 'interface.network.active.ip_addr': '192.0.2.12',
    'power.relative_state_of_charge': '63',
  });
  const manager = new ZebraManager((ip) => ip.startsWith('192.0.2.'), new ZebraStore(running.directory), profiles);
  const poll = async () => {
    const printers = await api<PrinterTarget[]>('poll', {});
    await manager.poll(api, printers, async (target) => {
      const simulator = [blue, green].find((printer) => printer.address === target.address);
      if (!simulator) throw new Error('Printer offline');
      return simulator;
    });
  };
  await poll();
  let closed = false;
  const loop = (async () => {
    while (!closed) {
      await pause(50);
      if (!closed) await poll();
    }
  })();
  return {
    blue, green, running, address,
    async close() {
      closed = true;
      try {
        await loop;
      } finally {
        await app.close();
      }
    },
  };
}
