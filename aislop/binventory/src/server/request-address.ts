import { isIP } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';
import { hash } from './sessions.js';

export function requestAddress(c: Context, trustTraefik = false) {
  const address = trustTraefik ? c.req.header('x-real-ip') : c.env ? getConnInfo(c).remote.address : undefined;
  return address ?? 'local';
}

export function visitor(address: string) {
  if (isIP(address) !== 6) return hash(address);
  const ip = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const [left, right] = ip.split('::');
  const start = left ? left.split(':') : [];
  const end = right ? right.split(':') : [];
  const parts = [...start, ...Array<string>(8 - start.length - end.length).fill('0'), ...end];
  if (ip.startsWith('::ffff:')) {
    return hash(parts.slice(-2).flatMap((part) => [parseInt(part, 16) >> 8, parseInt(part, 16) & 255]).join('.'));
  }
  return hash(parts.slice(0, 4).join(':'));
}
