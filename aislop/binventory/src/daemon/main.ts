import { setTimeout as pause } from 'node:timers/promises';
import { connect, NeedsSomeone } from './api.js';
import { isAllowedAddress, NO_NETWORKS, openPrinter, pairingPrinters } from './link.js';
import { type Manager, showPairing, worker } from './worker.js';
import { ZebraManager } from './zebra-manager.js';

const appUrl = process.env.BINV_APP_URL;
if (!appUrl) throw new Error('Set BINV_APP_URL');
if (!process.env.BINV_PRINTER_NETWORKS) console.info(NO_NETWORKS);

let poll: ReturnType<typeof worker> | undefined;
const zebras = new ZebraManager(isAllowedAddress);
const report = () => console.error('Zebra setup is unavailable. Printing will continue.');
const manager: Manager = {
  poll: (...args) => zebras.poll(...args).catch(report),
  follow: (...args) => zebras.follow(...args).catch(() => { report(); return false; }),
};
let retry = 3000;
let told: string | undefined;
for (;;) {
  try {
    if (!poll) {
      const api = await connect(appUrl, process.env.BINV_KEY_FILE, async (notice) => {
        void showPairing(appUrl, notice, pairingPrinters(), openPrinter, () => !!poll)
          .then((shown) => shown || console.error('No USB printer was ready for the pairing label. The code is in this log once binventory answers.'))
          .catch(() => console.error('The pairing label could not be confirmed. Check the printer.'));
      });
      poll = worker(api, openPrinter, manager);
    }
    const printed = await poll();
    if (told) console.info('Reconnected to binventory.');
    told = undefined;
    retry = 3000;
    if (!printed) await pause(3000);
  } catch (error) {
    const problem = error instanceof NeedsSomeone
      ? `${error.message}.`
      : 'Cannot contact binventory. Check the service address and daemon access. Retrying.';
    if (problem !== told) console.error(problem);
    told = problem;
    await pause(retry);
    retry = Math.min(60_000, retry * 2);
  }
}
