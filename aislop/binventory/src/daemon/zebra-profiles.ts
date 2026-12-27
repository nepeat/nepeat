import { createHash, generateKeyPairSync, pbkdf2Sync, privateDecrypt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { printerAddress } from '../shared/printers.js';
import { passwordLabel, PROFILE_NAME, type ZebraTask } from '../shared/zebra.js';
import { safeValue, type Reading, type Values, ZebraError } from './zebra-link.js';

interface Profile {
  name: string;
  ssid: string;
  security: 'wpa2' | 'wpa3';
  password?: string;
  country?: string;
  band?: '2.4' | '5' | 'none';
  ipv4: 'dhcp' | { address: string; netmask: string; gateway: string };
}

export interface ZebraConfig {
  profiles: Profile[];
  dhcpDomain?: string;
}

function validProfile(p: Profile) {
  if (!p || typeof p.name !== 'string' || !PROFILE_NAME.test(p.name) ||
      !safeValue(p.ssid) || !p.ssid.length || p.ssid.length > 32 ||
      !['wpa2', 'wpa3'].includes(p.security) ||
      (p.password !== undefined && typeof p.password !== 'string') ||
      (p.country !== undefined && (!safeValue(p.country) || !/^[a-z /()-]{2,40}$/.test(p.country))) ||
      (p.band !== undefined && !['2.4', '5', 'none'].includes(p.band))) return false;
  if (p.ipv4 === 'dhcp') return true;
  if (!p.ipv4 || ![p.ipv4.address, p.ipv4.netmask, p.ipv4.gateway].every((ip) =>
    typeof ip === 'string' && printerAddress(ip) === ip)) return false;
  const bits = p.ipv4.netmask.split('.').map((part) => Number(part).toString(2).padStart(8, '0')).join('');
  if (!/^1+0{2,}$/.test(bits)) return false;
  const number = (ip: string) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
  const address = number(p.ipv4.address);
  const gateway = number(p.ipv4.gateway);
  const mask = number(p.ipv4.netmask);
  const host = address & ~mask;
  return (address & mask) === (gateway & mask) && address !== gateway &&
    host !== 0 && host !== ~mask && (gateway & ~mask) !== 0 && (gateway & ~mask) !== ~mask;
}

export async function readProfiles(path: string | undefined): Promise<ZebraConfig> {
  if (!path) return { profiles: [] };
  try {
    const config: ZebraConfig = JSON.parse(await readFile(path, 'utf8'));
    if (!Array.isArray(config.profiles) || config.profiles.length > 32 ||
        !config.profiles.every(validProfile) ||
        new Set(config.profiles.map((p) => p.name)).size !== config.profiles.length ||
        (config.dhcpDomain !== undefined && (typeof config.dhcpDomain !== 'string' ||
          !/^[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(config.dhcpDomain) || config.dhcpDomain.length > 200))) {
      throw new ZebraError('profile');
    }
    return config;
  } catch {
    throw new ZebraError('profile');
  }
}

export const hostName = (serial: string) => `zq-${createHash('sha256').update(serial).digest('hex').slice(0, 12)}`;

export function wireless(profile: Profile, config: ZebraConfig, serial: string): Values {
  const { ipv4, country, band, ssid, security } = profile;
  return {
    ...(country && { 'wlan.country_code': country }),
    ...(band && { 'wlan.band_preference': band }),
    'wlan.operating_mode': 'infrastructure',
    'wlan.ip.protocol': ipv4 === 'dhcp' ? 'dhcp' : 'permanent',
    ...(ipv4 === 'dhcp' ? config.dhcpDomain && {
      'wlan.ip.dhcp.option12': 'on',
      'wlan.ip.dhcp.option12_format': hostName(serial),
    } : {
      'wlan.ip.addr': ipv4.address,
      'wlan.ip.netmask': ipv4.netmask,
      'wlan.ip.gateway': ipv4.gateway,
    }),
    'wlan.security': security === 'wpa3' ? 'wpa sae' : 'wpa psk',
    'wlan.essid': ssid,
    'wlan.enable': 'on',
  };
}

export function credential(read: Reading, wifi: Values, password: string | undefined) {
  if (wifi['wlan.security'] === 'none') return null;
  if (wifi['wlan.security'] === 'wpa sae') {
    const [major, minor] = read['appl.link_os_version'].split('.').map(Number);
    if (read['device.feature.802_11ax'] !== 'present' || !(major! > 6 || major === 6 && minor! >= 8)) {
      throw new ZebraError('sae');
    }
    if (!safeValue(password) || password.length < 8 || password.length > 32) throw new ZebraError('secret');
    return { key: 'wlan.password' as const, value: password };
  }
  if (wifi['wlan.security'] !== 'wpa psk' || !wifi['wlan.essid']) throw new ZebraError('backup');
  if (!password || !/^[\x20-\x7e]{8,63}$/.test(password)) throw new ZebraError('secret');
  const value = pbkdf2Sync(password, wifi['wlan.essid'], 4096, 32, 'sha1').toString('hex');
  return { key: 'wlan.wpa.psk' as const, value };
}

export function passwordEnvelope() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    open({ request, sealed }: ZebraTask) {
      if (!sealed) return undefined;
      try {
        if (sealed.length !== 344) throw new ZebraError('secret');
        return privateDecrypt({
          key: privateKey, oaepHash: 'sha256', oaepLabel: passwordLabel(request),
        }, Buffer.from(sealed, 'base64')).toString();
      } catch {
        throw new ZebraError('secret');
      }
    },
  };
}
