import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { calculateJwkThumbprint, SignJWT } from 'jose';
import { LABEL_LENGTHS, STATION_LENGTHS_HEADER } from '../shared/printers.js';

export type DaemonApi = <T>(path: string, body: unknown) => Promise<T>;
export type PairingNotice = { code: string; fingerprint: string; expiresAt: number } | { error: string };
type Notify = (info: PairingNotice) => Promise<void>;
type Session = { paired: true; token: string; expiresAt: number; serverTime: number };
type Login = Session | { paired: false; pending: boolean };
type Boot = { bootId: string; status: 'offline' | 'requested' | 'paired' };

/** Something that a person has to put right. The message holds nothing from the network. */
export class NeedsSomeone extends Error {}

const invalid = () => new Error('Unexpected response from binventory');
const digest = /^[\w-]{43}$/;

function site(appUrl: string) {
  const url = new URL(appUrl);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) {
    throw new NeedsSomeone('Use the HTTPS address of binventory');
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new NeedsSomeone('Use the site origin');
  return (path: string) => {
    if (!/^[a-z0-9-]+(?:\/[a-z0-9-]+)*$/.test(path)) throw new Error('Invalid daemon endpoint');
    return `${url.origin}/api/daemon/${path}`;
  };
}

async function post<T>(url: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: {
      ...headers, 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest',
      [STATION_LENGTHS_HEADER]: LABEL_LENGTHS.join(','),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`The app returned ${response.status}`);
  return response.json().catch(() => { throw invalid(); }) as Promise<T>;
}

function signingKey(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (statSync(directory).mode & 0o022) throw new NeedsSomeone('Only the daemon should be able to write to BINV_STATE_DIR');
  const path = join(directory, 'daemon.pem');
  if (!existsSync(path)) {
    const { privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(path, privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 });
  }
  const stat = lstatSync(path);
  if (!stat.isFile() || (stat.mode & 0o777) !== 0o600) throw new NeedsSomeone('The daemon private key needs mode 0600');
  const key = createPrivateKey(readFileSync(path));
  if (key.asymmetricKeyType !== 'ed25519') throw new NeedsSomeone('The daemon private key must be Ed25519');
  return key;
}

const reboot = () => new NeedsSomeone('Restart the computer to request a new pairing code');

async function firstLogin(
  directory: string, fingerprint: string, login: () => Promise<Login>,
  pair: () => Promise<{ code: string; expiresAt: number }>, notify?: Notify,
): Promise<Session> {
  const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  const path = join(directory, 'boot.json');
  const read = () => existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  let saved = read();
  const previous: Boot | undefined = saved ? JSON.parse(saved) : undefined;
  const status = previous?.bootId === bootId ? previous.status : undefined;
  const save = (status: Boot['status']) => {
    const temp = `${path}.${bootId}`;
    const next = JSON.stringify({ bootId, status });
    writeFileSync(temp, next, { flag: 'wx', mode: 0o600 });
    if (saved !== read()) {
      rmSync(temp);
      throw new Error('Another daemon login has started');
    }
    renameSync(temp, path);
    saved = next;
  };
  let result: Login;
  try {
    result = await login();
  } catch (error) {
    if (!status && previous?.status !== 'paired') {
      save('offline');
      await notify?.({ error: 'Cannot reach binventory' });
    }
    throw error;
  }
  if (!result.paired && (!status || status === 'offline')) {
    save('requested');
    const info = await pair().catch(async (error: unknown) => {
      if (!status) await notify?.({ error: 'Could not request a pairing code' });
      throw error;
    });
    console.info(`Pairing code: ${info.code}\nKey fingerprint: ${fingerprint}`);
    if (!status) await notify?.({ code: info.code, fingerprint, expiresAt: info.expiresAt });
    result = await login();
  }
  while (!result.paired) {
    if (status === 'paired' || !result.pending) throw reboot();
    await sleep(5000);
    result = await login();
  }
  if (status !== 'paired') save('paired');
  return result;
}

export async function connect(appUrl: string, keyFile?: string, onPairing?: Notify): Promise<DaemonApi> {
  const endpoint = site(appUrl);
  if (keyFile !== undefined) {
    const key = existsSync(keyFile) ? readFileSync(keyFile, 'utf8').trim() : '';
    if (!/^bpd_[\w-]{43}$/.test(key)) throw new NeedsSomeone('Check the print daemon key file');
    return async <T>(path: string, body: unknown) => post<T>(endpoint(path), body, { authorization: `Bearer ${key}` });
  }
  const directory = process.env['BINV_STATE_DIR'];
  if (!directory) throw new NeedsSomeone('Set BINV_STATE_DIR for the daemon private key');
  const key = signingKey(directory);
  const jwk = createPublicKey(key).export({ format: 'jwk' });
  const fingerprint = await calculateJwkThumbprint(jwk);
  const proof = (url: string, now: number, ath?: string) => new SignJWT({ htm: 'POST', htu: url, ath })
    .setProtectedHeader({ alg: 'EdDSA', typ: 'dpop+jwt', jwk })
    .setJti(randomUUID()).setIssuedAt(Math.floor(now / 1000)).sign(key);
  const exchange = async <T>(path: 'token' | 'pair') => {
    const challenge = endpoint('challenge');
    const { nonce, serverTime } = await post<{ nonce: string; serverTime: number }>(
      challenge, { publicKey: jwk.x }, { dpop: await proof(challenge, Date.now()) },
    );
    if (!digest.test(nonce) || !Number.isSafeInteger(serverTime)) throw invalid();
    const now = Math.floor(serverTime / 1000);
    const url = endpoint(path);
    const assertion = await new SignJWT({ nonce })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
      .setIssuer(fingerprint).setSubject(fingerprint).setAudience(url)
      .setJti(randomUUID()).setIssuedAt(now).setExpirationTime(now + 60).sign(key);
    return post<T>(url, {
      nonce, client_assertion: assertion, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    });
  };
  const login = async () => {
    const result = await exchange<Login>('token');
    if (result?.paired === false && typeof result.pending === 'boolean') return result;
    if (result?.paired === true && digest.test(result.token) && Number.isSafeInteger(result.serverTime) &&
        Number.isSafeInteger(result.expiresAt) && result.expiresAt > result.serverTime) return result;
    throw invalid();
  };
  const pair = async () => {
    const result = await exchange<{ code: string; expiresAt: number }>('pair');
    if (!/^[A-HJKMNP-Z2-9]{12}$/.test(result?.code) || !Number.isSafeInteger(result.expiresAt)) throw invalid();
    return result;
  };
  let session: Session | undefined = await firstLogin(directory, fingerprint, login, pair, onPairing);
  let received = performance.now();
  let refreshing: Promise<Session> | undefined;
  const refresh = async () => {
    const result = await login();
    if (!result.paired) throw reboot();
    session = result;
    received = performance.now();
    return result;
  };
  return async <T>(path: string, body: unknown): Promise<T> => {
    const url = endpoint(path);
    const elapsed = () => performance.now() - received;
    const active = session && session.serverTime + elapsed() < session.expiresAt - 30_000
      ? session
      : await (refreshing ??= refresh().finally(() => { refreshing = undefined; }));
    const ath = createHash('sha256').update(active.token).digest('base64url');
    const dpop = await proof(url, active.serverTime + elapsed(), ath);
    try {
      return await post<T>(url, body, { authorization: `DPoP ${active.token}`, dpop });
    } catch (error) {
      if (session === active) session = undefined;
      throw error;
    }
  };
}
