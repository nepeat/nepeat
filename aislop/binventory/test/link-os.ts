import { Buffer } from 'node:buffer';

export class SimulatedZQ {
  readonly vars: Record<string, string> = {
    'device.unique_id': 'DEMO-ZQ01',
    'device.product_name': 'ZQ610',
    'device.friendly_name': 'Demo',
    'appl.name': 'V85.20.20Z',
    'appl.link_os_version': '6.1',
    'head.resolution.in_dpi': '203',
    'device.feature.802_11ax': 'not available',
    'interface.network.active.ip_addr': '192.0.2.11',
    'ip.active_network': 'internal wired',
    'display.root_wml': 'Z:INDEX.WML',
    'power.relative_state_of_charge': '89',
    'wlan.signal_strength': '74',
    'zpl.system_error': '0,0,00000000,00000000',
    'ezpl.media_type': 'continuous',
    'ezpl.print_width': '364',
    'zpl.label_length': '400',
    'wlan.essid': '',
    'wlan.security': 'none',
    'wlan.operating_mode': 'infrastructure',
    'wlan.enable': 'on',
    'wlan.band_preference': 'none',
    'wlan.country_code': 'usa/canada',
    'wlan.ip.protocol': 'all',
    'wlan.ip.addr': '0.0.0.0',
    'wlan.ip.netmask': '0.0.0.0',
    'wlan.ip.gateway': '0.0.0.0',
    'wlan.ip.dhcp.option12': 'on',
    'wlan.ip.dhcp.option12_format': '',
    'wlan.wpa.wpa_version': 'not available',
  };
  files = new Map<string, Buffer>();
  writes: string[] = [];
  refuse = '';
  private answer: Buffer = Buffer.alloc(0);
  private page = '';

  get address() {
    return this.vars['interface.network.active.ip_addr']!;
  }

  undock(address: string) {
    this.vars['interface.network.active.ip_addr'] = address;
    this.vars['ip.active_network'] = 'wireless';
    this.vars['wlan.ip.addr'] = address;
    this.vars['wlan.wpa.wpa_version'] = this.vars['wlan.security'] === 'wpa sae' ? 'WPA3' : 'WPA2';
  }

  async write(data: Uint8Array) {
    const bytes = Buffer.from(data);
    const text = bytes.toString('latin1');
    const upload = /^! CISDFCRC16\r\n0000\r\n([A-Z]+\.(?:WML|BMP))\r\n([0-9A-F]{8})\r\n0000\r\n/.exec(text);
    if (upload) {
      const body = bytes.subarray(upload[0].length);
      if (body.length !== parseInt(upload[2]!, 16)) throw new Error('Invalid file length');
      if (this.refuse !== upload[1]) this.files.set(upload[1]!, body);
      this.writes.push(upload[1]!);
      return;
    }
    if (!text.endsWith('\r\n')) throw new Error('Unterminated SGD');
    for (const line of text.slice(0, -2).split('\r\n')) {
      const match = /^! U1 (setvar|getvar|do) "([a-z_.0-9]+)"(?: "([^"]*)")?$/.exec(line);
      if (!match) throw new Error('Malformed SGD or print command');
      const [, action, key = '', value = ''] = match;
      let result: string | Buffer;
      if (action === 'getvar') {
        if (/psk|password|allcv/.test(key)) throw new Error('Forbidden read');
        result = `"${this.vars[key] ?? '?'}"`;
      } else if (action === 'setvar') {
        if (!(key in this.vars) && !['wlan.password', 'wlan.wpa.psk'].includes(key)) throw new Error('Unexpected write');
        this.writes.push(key);
        if (key !== this.refuse) this.vars[key] = value;
        continue;
      } else if (key === 'file.dir' && value === 'E:') {
        result = `- DIR E:*.*\r\n${[...this.files.keys()].map((file) => `E:${file}`).join('\r\n')}\r\n- 10000 bytes free`;
      } else if (key === 'file.type') {
        result = this.files.get(value.slice(2)) ?? '?';
      } else if (key === 'file.delete' && /^E:BINV/.test(value)) {
        this.files.delete(value.slice(2));
        this.writes.push('delete');
        continue;
      } else throw new Error('Unexpected operation');
      this.answer = Buffer.concat([this.answer, Buffer.from(result)]);
    }
  }

  async read() {
    const chunk = this.answer.subarray(0, 97);
    this.answer = this.answer.subarray(chunk.length);
    return chunk;
  }

  async close() {}

  screen(press?: 'left' | 'right') {
    if (!this.page) this.page = this.vars['display.root_wml']!.slice(2);
    let card = this.files.get(this.page)?.toString() ?? '';
    if (press) {
      const target = new RegExp(`<p${press === 'left' ? 1 : 2} [^>]*href="([^"]+)"`).exec(card)?.[1];
      if (!target) throw new Error('Missing soft key');
      this.page = target;
      card = this.files.get(target)?.toString() ?? '';
    }
    const content = card.replace(/<if condition="([\w.]+) ([=!]) ([^"]+)">([\s\S]*?)<\/if>/g,
      (_, name, op, value, body) => (this.vars[name] === value) === (op === '=') ? body : '')
      .replace(/\$\(([\w.]+)\)/g, (_, name) => this.vars[name] ?? '?');
    const image = this.files.get(/<img src="([^"]+)"/.exec(content)?.[1] ?? '');
    const data = new Uint8ClampedArray(288 * 240 * 4).fill(255);
    if (image) {
      const width = image.readUInt32LE(18);
      const height = image.readUInt32LE(22);
      const row = Math.ceil(width / 32) * 4;
      if (image.readUInt16LE(28) !== 1 || width > 288 || height > 176) throw new Error('Invalid bitmap');
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const pixel = image[image.readUInt32LE(10) + (height - 1 - y) * row + (x >> 3)]! & (128 >> (x % 8));
          const color = image[pixel ? 58 : 54]!;
          const position = ((y + 32) * 288 + x + 16) * 4;
          data.fill(color, position, position + 3);
        }
      }
    }
    return { text: content.replace(/<[^>]*>/g, '').trim(), data, width: 288, height: 240 };
  }
}
