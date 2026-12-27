import { encode } from 'uqr';
import { printerAddress } from '../shared/printers.js';

export const ROOT = 'BINV.WML';
export const CARD = 'BINVIP.WML';
export const IMAGE = 'BINVIP.BMP';
export const MENU_FILES = [ROOT, CARD, IMAGE] as const;
export type MenuFile = typeof MENU_FILES[number];

function bitmap(address: string) {
  const qr = encode(address, { border: 4, ecc: 'L', maxVersion: 1 });
  const width = 256;
  const scale = 5;
  const height = qr.size * scale;
  const offset = 62;
  const bytes = Buffer.alloc(offset + height * width / 8);
  bytes.write('BM');
  bytes.writeUInt32LE(bytes.length, 2);
  bytes.writeUInt32LE(offset, 10);
  bytes.writeUInt32LE(40, 14);
  bytes.writeUInt32LE(width, 18);
  bytes.writeUInt32LE(height, 22);
  bytes.writeUInt16LE(1, 26);
  bytes.writeUInt16LE(1, 28);
  bytes.writeUInt32LE(bytes.length - offset, 34);
  bytes.writeUInt32LE(0xffffff, 54);
  const left = Math.floor((width - height) / 2);
  for (let y = 0; y < height; y++) {
    const row = qr.data[Math.floor(y / scale)]!;
    for (let x = left; x < left + height; x++) {
      if (!row[Math.floor((x - left) / scale)]) continue;
      const index = offset + (height - y - 1) * width / 8 + (x >> 3);
      bytes[index] = bytes[index]! | (0x80 >> (x % 8));
    }
  }
  return bytes;
}

function wml(card: string) {
  return Buffer.from(`<wml>\n<display>\n${card}\n</display>\n</wml>\n`.replaceAll('\n', '\r\n'));
}

export function menuFiles(address: string): Record<MenuFile, Buffer> {
  if (printerAddress(address) !== address) throw new Error('Invalid printer address');
  return {
    [ROOT]: wml(`<card id="Home" title="" ontimer="#Home" alerts="on" translate="off">
<timer value="30"></timer>
<p align="center" allcaps="off">$(device.friendly_name)</p><br/>
<p align="center">$(device.product_name)</p><br/>
<p align="center">$(device.unique_id)</p><br/>
<p align="center">Link-OS $(appl.link_os_version)</p><br/>
<p align="center">$(interface.network.active.ip_addr)</p>
<nav_bar>
<p1 highlight="off" href="Z:INDEX.WML">Menu</p1>
<p2 highlight="off" href="${CARD}">IPBarcode</p2>
</nav_bar>
</card>`),
    [CARD]: wml(`<card id="Address" title="" ontimer="${CARD}" alerts="on" translate="off">
<timer value="30"></timer>
<if condition="interface.network.active.ip_addr = ${address}">
<img src="${IMAGE}"/>
</if>
<if condition="interface.network.active.ip_addr ! ${address}">
<p align="center">Updating QR</p><br/>
<p align="center">$(interface.network.active.ip_addr)</p>
</if>
<nav_bar><p1 highlight="off" href="${ROOT}">Back</p1></nav_bar>
</card>`),
    [IMAGE]: bitmap(address),
  };
}
