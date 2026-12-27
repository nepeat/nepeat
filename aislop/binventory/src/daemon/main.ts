import { setTimeout as pause } from 'node:timers/promises';
import { connect } from './api.js';
import { openPrinter, pairingPrinters } from './link.js';
import { printPairing, worker } from './worker.js';

const appUrl = process.env.BINV_APP_URL;
if (!appUrl) throw new Error('Set BINV_APP_URL');

let poll: ReturnType<typeof worker> | undefined;
let retry = 3000;
for (;;) {
  try {
    if (!poll) {
      const api = await connect(appUrl, process.env.BINV_KEY_FILE, async (notice) => {
        await printPairing(appUrl, notice, pairingPrinters(), openPrinter).catch(() => {
          console.error('The pairing label could not be confirmed. Check the printer.');
        });
      });
      poll = worker(api, openPrinter);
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
