import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { printerAddress, ZEBRA_SERIAL } from '../shared/printers.js';
import { zebraWidth } from '../shared/zpl.js';
import { ZQ_NAME, type Difference, type ZebraRequest, type ZebraStatus } from '../shared/zebra.js';
import { entries, LinkOS, type Reading, safeValue, settings, type Values, ZebraError } from './zebra-link.js';
import { CARD, IMAGE, menuFiles, ROOT } from './zebra-menu.js';
import { credential, type ZebraConfig, wireless } from './zebra-profiles.js';

interface Saved {
  serial: string;
  name: string;
  before: Values;
  profile: string | null;
  pendingKey: boolean;
  wrotePsk: boolean;
  wroteSae: boolean;
  waitingSince: number | null;
  menuAddress: string | null;
  ethernet: string | null;
  wifi: string | null;
}

export class ZebraStore {
  constructor(private readonly directory: string) {}

  private path(serial: string) {
    if (!ZEBRA_SERIAL.test(serial) || !this.directory) throw new ZebraError('backup');
    return join(this.directory, `${serial}.json`);
  }

  async load(serial: string): Promise<Saved | null> {
    try {
      const state: Saved = JSON.parse(await readFile(this.path(serial), 'utf8'));
      if (state.serial !== serial || !ZQ_NAME.test(state.name) || !Object.hasOwn(state.before, 'display.root_wml') ||
          entries(state.before).some(([key, value]) => !Object.hasOwn(settings, key) || !safeValue(value))) {
        throw new ZebraError('backup');
      }
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw new ZebraError('backup');
    }
  }

  async save(state: Saved) {
    try {
      const path = this.path(state.serial);
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await writeFile(`${path}.new`, JSON.stringify(state), { mode: 0o600, flush: true });
      await rename(`${path}.new`, path);
    } catch {
      throw new ZebraError('backup');
    }
  }

  async clear(serial: string) {
    await rm(this.path(serial));
  }
}

/** The page says after this time that the Wi-Fi is not confirmed. */
const WIFI_WITHIN = 120_000;

const networkOf = (read: Reading) => {
  switch (read['ip.active_network']) {
    case 'internal wired':
    case 'external wired': return 'ethernet';
    case 'wireless': return 'wifi';
    default: return 'unknown';
  }
};

const percent = (value: string) => /^\d{1,3}%?$/.test(value) && parseInt(value) <= 100 ? parseInt(value) : null;

export function identify(read: Reading, address: string, serial?: string) {
  if (!ZEBRA_SERIAL.test(read['device.unique_id']) || (serial && serial !== read['device.unique_id']) ||
      printerAddress(address) !== address || read['interface.network.active.ip_addr'] !== address) {
    throw new ZebraError('identity');
  }
  if (!/\bZQ610(?:\s*Plus)?\b/i.test(read['device.product_name']) || !/^V(85|100)\./i.test(read['appl.name']) ||
      !['203', '?'].includes(read['head.resolution.in_dpi'])) {
    throw new ZebraError('model');
  }
}

const basic = (name: string): Values => ({
  'device.friendly_name': name,
  'ezpl.media_type': 'gap/notch',
  'ezpl.print_width': String(zebraWidth(203)),
  'zpl.label_length': '203',
  'display.root_wml': `E:${ROOT}`,
});

function changed(read: Reading, values: Values) {
  return entries(values).filter(([key, value]) => read[key] !== value);
}

async function writeSettings(link: LinkOS, read: Reading, values: Values) {
  for (const [key, value] of changed(read, values)) await link.set(key, value);
}

function capture(before: Values, read: Reading, values: Values) {
  for (const [key] of entries(values)) {
    if (!safeValue(read[key]) || read[key] === '?') throw new ZebraError(key.startsWith('wlan.') ? 'radio' : 'backup');
    before[key] ??= read[key];
  }
}

async function checkMenu(link: LinkOS, serial: string, address: string, update: boolean) {
  const files = menuFiles(address);
  const present = await link.directory(serial);
  const drift: Difference[] = [];
  for (const file of [IMAGE, CARD, ROOT] as const) {
    if (present.includes(file) && await link.matches(serial, file, files[file])) continue;
    if (update) await link.upload(serial, file, files[file]);
    else drift.push(file === ROOT ? 'menu' : 'code');
  }
  return drift;
}

function previousWifi(state: Saved) {
  return Object.fromEntries(entries(state.before).filter(([key]) => key.startsWith('wlan.'))) as Values;
}

export async function configure(
  link: LinkOS, config: ZebraConfig, store: ZebraStore, request: ZebraRequest, password?: string, follow?: string,
): Promise<ZebraStatus> {
  const { address, action } = request;
  let read = await link.read();
  identify(read, address, 'serial' in request ? request.serial : follow);
  const serial = read['device.unique_id'];
  const network = networkOf(read);
  let state = await store.load(serial);
  const saved = state && JSON.stringify(state);
  const verify = async (values: Values) => {
    read = await link.read();
    identify(read, address, serial);
    if (changed(read, values).length) throw new ZebraError('verify');
  };
  const writeWifi = async (values: Values, key: ReturnType<typeof credential>) => {
    const { 'wlan.enable': enabled, 'wlan.essid': ssid, ...rest } = values;
    if (networkOf(read) !== 'ethernet') throw new ZebraError('wired');
    await writeSettings(link, read, rest);
    await verify(rest);
    if (networkOf(read) !== 'ethernet') throw new ZebraError('wired');
    if (action === 'restore') {
      if (state?.wrotePsk && key?.key !== 'wlan.wpa.psk') await link.set('wlan.wpa.psk', '0'.repeat(64));
      if (state?.wroteSae && key?.key !== 'wlan.password') await link.set('wlan.password', 'password');
    }
    if (ssid !== undefined && read['wlan.essid'] !== ssid) await link.set('wlan.essid', ssid);
    if (key) await link.set(key.key, key.value);
    if (enabled && read['wlan.enable'] !== enabled) await link.set('wlan.enable', enabled);
  };
  if (action === 'restore') {
    if (!state) throw new ZebraError('backup');
    const wifi = previousWifi(state);
    const hadWifi = !!wifi['wlan.security'];
    if (hadWifi && network !== 'ethernet') throw new ZebraError('wired');
    const key = hadWifi ? credential(read, wifi, password) : null;
    const other = Object.fromEntries(entries(state.before).filter(([name]) => !name.startsWith('wlan.')));
    await writeSettings(link, read, other);
    await verify(other);
    for (const file of await link.directory(serial)) await link.remove(file);
    if ((await link.directory(serial)).length) throw new ZebraError('verify');
    if (hadWifi) await writeWifi(wifi, key);
    await verify(state.before);
    await store.clear(serial);
    state = null;
  }

  const apply = action === 'apply' || action === 'resend';
  if (action === 'resend' && !state) throw new ZebraError('backup');
  const name = action === 'apply' ? request.name : state?.name;
  const selected = (action === 'apply' && request.profile) || state?.profile || null;
  const profile = config.profiles.find((p) => p.name === selected);
  const wifi = profile ? wireless(profile, config, serial) : {};
  const expected = name ? basic(name) : {};
  if (apply && name) {
    if (!ZQ_NAME.test(name)) throw new ZebraError('verify');
    if (selected && !profile) throw new ZebraError('profile');
    if (!state) {
      if (read['display.root_wml'].toUpperCase() === `E:${ROOT}` || (await link.directory(serial)).length) {
        throw new ZebraError('files');
      }
      state = { serial, name, before: {}, profile: null, pendingKey: false, wrotePsk: false, wroteSae: false, waitingSince: null,
        menuAddress: null, ethernet: null, wifi: null };
    }
    const withWifi = profile && (action === 'resend' || (action === 'apply' && request.profile));
    // It never joined, so the password may have been wrong and may be right on the host by now.
    const isLate = state.waitingSince !== null && Date.now() - state.waitingSince > WIFI_WITHIN;
    const changeWifi = withWifi && (state.profile !== selected || state.pendingKey || (isLate && profile.password !== undefined) ||
      changed(read, wifi).length > 0 || (action === 'apply' && request.replace) || password !== undefined);
    if (changeWifi && network !== 'ethernet') throw new ZebraError('wired');
    if (changeWifi && profile.ipv4 !== 'dhcp' && profile.ipv4.address === address) throw new ZebraError('profile');
    const key = changeWifi ? credential(read, wifi, password ?? profile.password) : null;
    capture(state.before, read, expected);
    if (changeWifi) {
      capture(state.before, read, wifi);
      const security = state.before['wlan.security'];
      if (security !== 'none' && security !== 'wpa psk' && security !== 'wpa sae') throw new ZebraError('backup');
      state.pendingKey = true;
      state.wrotePsk ||= key?.key === 'wlan.wpa.psk';
      state.wroteSae ||= key?.key === 'wlan.password';
      state.profile = selected;
    }
    state.name = name;
    await store.save(state);
    await checkMenu(link, serial, address, true);
    state.menuAddress = address;
    await writeSettings(link, read, expected);
    await verify(expected);
    if (changeWifi) {
      await writeWifi(wifi, key);
      await verify({ ...expected, ...wifi });
      state.pendingKey = false;
      state.waitingSince = Date.now();
    }
  }

  const drift = new Set<Difference>();
  if (state) {
    if (!apply) {
      const refresh = !!follow && state.menuAddress !== address && read['display.root_wml'] === `E:${ROOT}`;
      for (const reason of await checkMenu(link, serial, address, refresh)) drift.add(reason);
      if (refresh) state.menuAddress = address;
    }
    for (const [key] of changed(read, { ...expected, ...wifi })) drift.add(settings[key]);
    if (selected && !profile) drift.add('profile');
    if (state.pendingKey) drift.add('wifi');
    if (network === 'wifi') {
      state.wifi = address;
      if (profile && read['wlan.wpa.wpa_version'].toLowerCase() !== profile.security) drift.add('wifi');
      if (!drift.has('profile') && !drift.has('wifi') && !drift.has('ip')) state.waitingSince = null;
    }
    if (network === 'ethernet') state.ethernet = address;
    if (saved !== JSON.stringify(state) || apply) await store.save(state);
  }
  const error = read['zpl.system_error'].match(/^[01],[01],[\da-f]{8},([\da-f]{8})$/i);
  return {
    serial, address, network, model: read['device.product_name'], firmware: read['appl.name'],
    linkOs: read['appl.link_os_version'], battery: percent(read['power.relative_state_of_charge']),
    signal: network === 'wifi' ? percent(read['wlan.signal_strength']) : null,
    paper: error ? (parseInt(error[1]!, 16) & 1 ? 'out' : 'loaded') : 'unknown',
    managed: !!state, profile: state?.profile ?? null, waitingSince: state?.waitingSince ?? null,
    restorePassword: !!state?.before['wlan.security'] && state.before['wlan.security'] !== 'none',
    drift: [...drift],
  };
}
