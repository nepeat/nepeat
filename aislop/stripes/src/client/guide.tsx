/** Getting a scanner connected, and what to check when nothing comes. */
import { useState } from 'preact/hooks';
import { command } from '../data/catalogue.js';
import { Barcode } from './barcode.js';
import { connect, useLab } from './lab.js';

const POS_USAGE_PAGE = 0x8c;

export function usbMode({ productId, collections }: Pick<HIDDevice, 'productId' | 'collections'>): string {
  if (productId === 0x1200) return 'USB keyboard';
  if (productId === 0x1701) return 'USB serial (CDC)';
  if (collections.some(one => one.usagePage === POS_USAGE_PAGE)) return 'USB HID POS';
  return `another USB (05e0:${productId.toString(16).padStart(4, '0')})`;
}

function SettingBarcode({ name }: { name: string }) {
  const { code, name: label } = command(name)!;
  return <Barcode text={code} setting label={label} />;
}

export function Guide() {
  const { busy, other } = useLab();
  const [back, setBack] = useState(false);
  const hid = 'hid' in navigator;
  return <>
    {!hid && <p class="notice" role="alert">This browser has no WebHID. Use Chrome or Edge on a computer.</p>}
    {other && <p class="notice" role="alert">The scanner is in {usbMode(other)} mode. Scan the SNAPI barcode.</p>}
    <section class="panel guide">
      <h2>Connect</h2>
      <ol>
        <li>
          <h3>{back ? 'Scan to type like a keyboard again' : 'Scan to switch to SNAPI'}</h3>
          <div class="target">
            {back
              ? <SettingBarcode name="host-usb-keyboard" />
              : <SettingBarcode name="host-snapi-imaging" />}
          </div>
          <p class="warning">In SNAPI mode the scanner stops typing like a keyboard.</p>
          <div class="actions">
            <button aria-pressed={!back} onClick={() => setBack(false)}>SNAPI</button>
            <button aria-pressed={back} onClick={() => setBack(true)}>USB keyboard</button>
          </div>
        </li>
        <li>
          <h3>Press Connect</h3>
          <div class="actions"><button class="main" disabled={!hid || busy} onClick={() => void connect()}>Connect</button></div>
        </li>
        <li><h3>Choose the scanner in Chrome’s list</h3></li>
      </ol>
    </section>
    <Trouble />
  </>;
}

export function Trouble() {
  return <section class="panel trouble">
    <h2>Nothing appears</h2>
    <ul>
      <li>Still in keyboard mode: scan the SNAPI barcode</li>
      <li>Cradle only charges, or the cable has no data wires</li>
      <li>Scanner not <a href="#codes/pairing">paired with the cradle</a></li>
      <li>Scanner asleep: pull the trigger</li>
    </ul>
  </section>;
}
