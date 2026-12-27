import { setTimeout as pause } from 'node:timers/promises';
import { connect } from './api.js';
import { isAllowedAddress, openPrinter, pairingPrinters } from './link.js';
import { type Manager, printPairing, worker } from './worker.js';
import { ZebraManager } from './zebra-manager.js';

const appUrl = process.env.BINV_APP_URL;
if (!appUrl) throw new Error('Set BINV_APP_URL');

let poll: ReturnType<typeof worker> | undefined;
const zebras = new ZebraManager(isAllowedAddress);
const report = () => console.error('Zebra setup is unavailable. Printing will continue.');
const manager: Manager = {
  poll: (...args) => zebras.poll(...args).catch(report),
  follow: (...args) => zebras.follow(...args).catch(() => { report(); return false; }),
};
let retry = 3000;
for (;;) {
  try {
    if (!poll) {
      const api = await connect(appUrl, process.env.BINV_KEY_FILE, async (notice) => {
        await printPairing(appUrl, notice, pairingPrinters(), openPrinter).catch(() => {
          console.error('The pairing label could not be confirmed. Check the printer.');
        });
      });
      poll = worker(api, openPrinter, manager);
    }
    const printed = await poll();
    if (retry > 3000) console.info('Reconnected to binventory.');
    retry = 3000;
    if (!printed) await pause(3000);
  } catch {
    if (retry === 3000) console.error('Cannot contact binventory. Check the service address and daemon access. Retrying.');
    await pause(retry);
    retry = Math.min(60_000, retry * 2);
  }
}
