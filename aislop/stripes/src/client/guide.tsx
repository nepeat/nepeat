/** Getting a scanner connected, and what to check when nothing comes. */
import { useState } from 'preact/hooks';
import { Actions, Notice, Panel } from '@aislop/frontend/parts';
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
  return <div class="w-full max-w-[28rem]"><Barcode text={code} setting label={label} class="w-full" /></div>;
}

const step = 'grid min-w-0 gap-3';
const title = 'flex items-center gap-2';
const Step = ({ children }: { children: string }) =>
  <span aria-hidden="true" class="grid size-[1.8rem] shrink-0 place-items-center rounded-full bg-ink text-ground">{children}</span>;

export function Guide() {
  const { busy, other } = useLab();
  const [back, setBack] = useState(false);
  const hid = 'hid' in navigator;
  return <>
    {!hid && <Notice tone="warn" role="alert">This browser has no WebHID. Use Chrome or Edge on a computer.</Notice>}
    {other && <Notice tone="warn" role="alert">The scanner is in {usbMode(other)} mode. Scan the SNAPI barcode.</Notice>}
    <Panel>
      <h2>Connect</h2>
      <ol class="grid gap-6">
        <li class={step}>
          <h3 class={title}><Step>1</Step>{back ? 'Scan to type like a keyboard again' : 'Scan to switch to SNAPI'}</h3>
          <div class="grid justify-items-center rounded-md bg-white px-2 py-10">
            {back
              ? <SettingBarcode name="host-usb-keyboard" />
              : <SettingBarcode name="host-snapi-imaging" />}
          </div>
          <p class="font-semibold text-warn">In SNAPI mode the scanner stops typing like a keyboard.</p>
          <Actions>
            <button aria-pressed={!back} onClick={() => setBack(false)}>SNAPI</button>
            <button aria-pressed={back} onClick={() => setBack(true)}>USB keyboard</button>
          </Actions>
        </li>
        <li class={step}>
          <h3 class={title}><Step>2</Step>Press Connect</h3>
          <Actions><button class="main" disabled={!hid || busy} onClick={() => void connect()}>Connect</button></Actions>
        </li>
        <li class={step}><h3 class={title}><Step>3</Step>Choose the scanner in Chrome’s list</h3></li>
      </ol>
    </Panel>
    <Trouble />
  </>;
}

export function Trouble() {
  return <Panel>
    <h2>Nothing appears</h2>
    <ul class="grid list-disc gap-2 pl-5">
      <li>Still in keyboard mode: scan the SNAPI barcode</li>
      <li>Cradle only charges, or the cable has no data wires</li>
      <li>Scanner not <a href="#codes/pairing">paired with the cradle</a></li>
      <li>Scanner asleep: pull the trigger</li>
    </ul>
  </Panel>;
}
