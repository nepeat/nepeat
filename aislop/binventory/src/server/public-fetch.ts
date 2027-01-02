import { lookup } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { CustomFetch } from 'openid-client';

const MOST_BYTES = 256 * 1024;

const special = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) special.addSubnet(network, bits);
for (const [network, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) special.addSubnet(network, bits, 'ipv6');
/** All others of IPv6 are private, stand for an address of IPv4, or are not given out. */
const global = new BlockList();
global.addSubnet('2000::', 3, 'ipv6');

export function isPublic(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) return !special.check(address);
  return kind === 6 && global.check(address, 'ipv6') && !special.check(address, 'ipv6');
}

const failed = () => new TypeError('fetch failed');

/**
 * For addresses that somebody typed. Only https to a public address, no redirects and a short answer. The address that was
 * checked is the one it connects to. `allowed` are hosts that the operator has named, which may be anywhere.
 */
export function publicFetch(allowed: readonly string[], { resolve = lookup, ca }: { resolve?: typeof lookup; ca?: string } = {}): CustomFetch {
  return (address, { method, headers, body, signal }) => new Promise((done, refuse) => {
    const url = new URL(address);
    const isAllowed = allowed.includes(url.host);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (url.protocol !== 'https:' || url.username || url.password || (!isAllowed && (url.port || (isIP(host) && !isPublic(host))))) return refuse(failed());
    const find: LookupFunction = (name, options, tell) => resolve(name, { ...options, all: true }, (error, found) => {
      if (error || !found.length || (!isAllowed && !found.every(({ address }) => isPublic(address)))) return tell(error ?? failed(), '', 0);
      if (options.all) tell(null, found);
      else tell(null, found[0]!.address, found[0]!.family);
    });
    const text = body === undefined || body === null ? undefined : String(body);
    const asking = request(url, {
      method, agent: false, lookup: find, ...(signal && { signal }), ...(ca && { ca }),
      headers: { ...Object.fromEntries(new Headers(headers)), ...(text !== undefined && { 'content-length': Buffer.byteLength(text) }) },
    }, (response) => {
      const parts: Buffer[] = [];
      let size = 0;
      response.on('error', refuse).on('data', (part: Buffer) => {
        size += part.length;
        if (size > MOST_BYTES) asking.destroy(failed());
        else parts.push(part);
      }).on('end', () => {
        const status = response.statusCode!;
        const kind = response.headers['content-type'];
        done(new Response([204, 205, 304].includes(status) ? null : Buffer.concat(parts), { status, headers: kind ? { 'content-type': kind } : {} }));
      });
    });
    asking.on('error', (error) => refuse(signal?.aborted ? signal.reason as Error : error instanceof TypeError ? error : failed()));
    asking.end(text);
  });
}
