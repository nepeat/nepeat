import { field, type Card, type Field } from './reader-card.js';
import { decoded, digitalLink } from './reader-gs1.js';

/** Splits at `separator` where no backslash stands ahead of it, and then drops the backslashes. */
function split(text: string, separator: string): string[] {
  const parts = [''];
  for (let at = 0; at < text.length; at++) {
    if (text[at] === '\\' && at + 1 < text.length) parts[parts.length - 1] += text[at]! + text[++at]!;
    else if (text[at] === separator) parts.push('');
    else parts[parts.length - 1] += text[at]!;
  }
  return parts;
}

const unescape = (text: string) => text.replace(/\\([\s\S])/g, (_, char: string) => char === 'n' || char === 'N' ? '\n' : char);

function pairs(body: string): [string, string][] {
  return split(body, ';').filter(part => part.includes(':')).map(part => {
    const at = part.indexOf(':');
    return [part.slice(0, at).toUpperCase(), unescape(part.slice(at + 1))];
  });
}

export function wifi(text: string): Card | undefined {
  if (!/^WIFI:/i.test(text)) return;
  const values = new Map(pairs(text.slice(5)));
  const plain = (value = '') => /^".*"$/.test(value) ? value.slice(1, -1) : value;
  const password = plain(values.get('P'));
  return {
    title: 'Wi-Fi network',
    secret: Boolean(password),
    fields: [
      field('Network', plain(values.get('S'))),
      field('Security', values.get('T') || 'None'),
      ...password ? [field('Password', password, { secret: true })] : [],
      ...values.get('H')?.toLowerCase() === 'true' ? [field('Hidden', 'Yes')] : [],
    ],
  };
}

const CONTACT: Record<string, string> = {
  FN: 'Name', N: 'Name', NICKNAME: 'Nickname', ORG: 'Organisation', TITLE: 'Title', TEL: 'Phone', EMAIL: 'Email', ADR: 'Address',
  URL: 'Website', BDAY: 'Birthday', NOTE: 'Note',
};

export function contact(text: string): Card | undefined {
  if (/^MECARD:/i.test(text)) {
    const fields = pairs(text.slice(7)).filter(([key]) => key in CONTACT).map(([key, value]) => field(CONTACT[key]!, key === 'N' ? value.split(',').reverse().join(' ').trim() : value));
    return { title: 'Contact (MECARD)', fields };
  }
  if (!/^BEGIN:VCARD/i.test(text)) return;
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const full = lines.some(line => /^([\w-]+\.)?FN[;:]/i.test(line));
  const fields: Field[] = [];
  for (const line of lines) {
    const match = /^(?:[\w-]+\.)?([\w-]+)(?:;[^:]*)?:(.*)$/.exec(line);
    const key = match?.[1]!.toUpperCase() ?? '';
    if (!match || !(key in CONTACT) || (key === 'N' && full)) continue;
    const value = split(match[2]!, ';').map(unescape).filter(Boolean).join(', ');
    if (value) fields.push(field(CONTACT[key]!, value));
  }
  return { title: 'Contact (vCard)', fields };
}

export function geo(text: string): Card | undefined {
  const match = /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(-?\d+(?:\.\d+)?))?([;?].*)?$/i.exec(text);
  if (!match) return;
  const [, latitude, longitude, altitude, rest] = match;
  const query = /[?&]q=([^&]*)/.exec(rest ?? '')?.[1];
  return {
    title: 'Place',
    fields: [
      field('Latitude', latitude!, { bad: Math.abs(Number(latitude)) > 90 }),
      field('Longitude', longitude!, { bad: Math.abs(Number(longitude)) > 180 }),
      ...altitude ? [field('Altitude', `${altitude} m`)] : [],
      ...query ? [field('Query', decoded(query.replaceAll('+', ' ')))] : [],
    ],
  };
}

export function address(text: string): Card[] {
  if (!/^[a-z][a-z0-9+.-]*:\S*$/i.test(text) && !/^www\.\S+$/i.test(text)) return [];
  let url: URL;
  try {
    url = new URL(/^www\./i.test(text) ? `https://${text}` : text);
  } catch {
    return [];
  }
  const query = [...url.searchParams];
  if (url.protocol === 'otpauth:') {
    const label = decoded(url.pathname.replace(/^\//, ''));
    return [{
      title: 'One-time password',
      secret: true,
      fields: [
        field('Type', url.host.toUpperCase()),
        field('Account', label),
        ...query.map(([key, value]) => field(key, value, { secret: key.toLowerCase() === 'secret' })),
      ],
    }];
  }
  const web = url.protocol === 'http:' || url.protocol === 'https:';
  if (!web && !url.host && !['mailto:', 'tel:', 'sms:', 'smsto:', 'bitcoin:', 'urn:'].includes(url.protocol)) return [];
  const card: Card = {
    title: web ? 'Web address' : 'Address',
    link: web ? url.href : undefined,
    secret: Boolean(url.password),
    fields: [
      field('Scheme', url.protocol.slice(0, -1), { bad: url.protocol === 'http:' }),
      ...url.username ? [field('User', url.username, { bad: true })] : [],
      ...url.password ? [field('Password', url.password, { secret: true, bad: true })] : [],
      ...url.hostname ? [field('Host', url.hostname, { bad: /(^|\.)xn--/.test(url.hostname) })] : [],
      ...url.port ? [field('Port', url.port)] : [],
      ...url.pathname && url.pathname !== '/' ? [field('Path', url.pathname)] : [],
      ...query.map(([key, value]) => field(`? ${key}`, value)),
      ...url.hash ? [field('Fragment', url.hash.slice(1))] : [],
    ],
  };
  const link = web ? digitalLink(url) : undefined;
  return link ? [link, card] : [card];
}

const ELEMENTS: Record<string, string> = {
  DCA: 'Vehicle class', DCB: 'Restrictions', DCD: 'Endorsements', DBA: 'Expiry date', DCS: 'Family name', DAC: 'First name', DAD: 'Middle name',
  DBD: 'Issue date', DBB: 'Date of birth', DBC: 'Sex', DAY: 'Eye colour', DAU: 'Height', DAG: 'Street', DAH: 'Street, line 2', DAI: 'City',
  DAJ: 'State', DAK: 'Postal code', DAQ: 'Licence number', DCF: 'Document number', DCG: 'Country', DDE: 'Family name truncated',
  DDF: 'First name truncated', DDG: 'Middle name truncated', DAZ: 'Hair colour', DAW: 'Weight (lb)', DAX: 'Weight (kg)', DCU: 'Name suffix',
  DCK: 'Inventory control number', DDA: 'Compliance type', DDB: 'Card revision date', DDK: 'Organ donor', DDL: 'Veteran', DDD: 'Limited duration',
  DCJ: 'Audit information', DCL: 'Race or ethnicity', DAA: 'Full name', DBN: 'Alias family name', DBG: 'Alias first name', DBS: 'Alias suffix',
};

/** The PDF417 on a North American driver licence. */
export function licence(text: string): Card | undefined {
  if (!/^@[\s\x1e]*(ANSI |AAMVA)/.test(text)) return;
  const fields: Field[] = [];
  for (const line of text.split(/[\r\n]+/)) {
    // The first element of a subfile shares its line with the header or with the two letters of the subfile.
    const match = /^(?:.*?(?:DL|ID)(?=D[A-Z]{2}))?((?:D|Z)[A-Z]{2})(.*)$/.exec(line.replace(/^(DL|ID|Z[A-Z])(?=(D|Z)[A-Z]{2})/, ''));
    if (match) fields.push(field(ELEMENTS[match[1]!] ?? match[1]!, match[2]!.trim(), { secret: true }));
  }
  return fields.length ? { title: 'Driver licence (AAMVA)', secret: true, fields } : undefined;
}
