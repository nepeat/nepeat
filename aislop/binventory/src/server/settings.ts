import { resolve } from 'node:path';
import type { BucketSettings } from './s3.js';

export interface Provider {
  id: string;
  name: string;
  issuer: string;
  key: string;
  clientId: string;
  clientSecret: string;
  callback: string;
  /** Counts its addresses as verified whatever it says, where people cannot choose their own. */
  trustEmails?: boolean;
  /** Asked again about its people while they are signed in. */
  isAsked?: boolean;
  /** The household that everybody whom it lets in becomes a member of. */
  opens?: number;
  /** In the claim `groups`: who has to have it to get in and to stay, and who may change everything after joining. */
  memberGroup?: string;
  writerGroup?: string;
}

export interface SignInSettings {
  publicUrl: string;
  trustTraefik?: boolean;
  providers: readonly Provider[];
  /** For households with a provider of their own. Without it there are none. */
  households?: { key: Buffer; privateHosts: readonly { household: number; host: string }[] };
}

export interface FirstUser {
  name: string;
  emails: string[];
}

export const GOOGLE = 'https://accounts.google.com';

type Environment = Record<string, string | undefined>;

export const isLoopback = (url: URL) => url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);

function isPrivate(address: string): boolean {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return url.protocol === 'https:' || isLoopback(url);
}

const list = (text: string | undefined) =>
  (text ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

export function readSignInSettings(env: Environment): { settings: SignInSettings } | { problems: string[] } {
  const problems: string[] = [];
  const read = (name: string) => {
    const value = env[name]?.trim() ?? '';
    if (!value) problems.push(`${name} is missing`);
    return value;
  };
  const readUrl = (name: string) => {
    const value = read(name);
    if (value && !isPrivate(value)) problems.push(`${name} must be an https address`);
    return value;
  };
  const readJoining = (prefix: string) => {
    if (env[`${prefix}EVERYBODY_JOINS`]?.trim() !== '1') return {};
    // Everybody in the world has an account there.
    if (env[`${prefix}ISSUER`]?.trim().replace(/\/+$/, '') === GOOGLE) problems.push(`${prefix}EVERYBODY_JOINS cannot be used with Google`);
    const [memberGroup, writerGroup] = [env[`${prefix}GROUP`]?.trim(), env[`${prefix}WRITER_GROUP`]?.trim()];
    return { isAsked: true, opens: 1, ...(memberGroup && { memberGroup }), ...(writerGroup && { writerGroup }) };
  };
  const readProvider = (id: string, prefix: string, callback: string): Provider => {
    const issuer = readUrl(`${prefix}ISSUER`);
    const host = URL.canParse(issuer) ? new URL(issuer).host : issuer;
    return {
      id,
      name: env[`${prefix}NAME`]?.trim() || (issuer.startsWith(GOOGLE) ? 'Google' : host),
      issuer,
      key: issuer.replace(/\/+$/, ''),
      clientId: read(`${prefix}CLIENT_ID`),
      clientSecret: read(`${prefix}CLIENT_SECRET`),
      callback,
      ...(env[`${prefix}TRUST_EMAILS`]?.trim() === '1' && { trustEmails: true }),
      ...readJoining(prefix),
    };
  };

  const publicUrl = readUrl('PUBLIC_URL').replace(/\/+$/, '');
  const providers = [readProvider('main', 'OIDC_', '/auth/callback')];
  for (const id of list(env['OIDC_PROVIDERS'])) {
    if (!/^[a-z][a-z0-9]*$/.test(id) || providers.some((provider) => provider.id === id)) {
      problems.push(`OIDC_PROVIDERS cannot contain ${id}`);
      continue;
    }
    providers.push(readProvider(id, `OIDC_${id.toUpperCase()}_`, `/auth/callback/${id}`));
  }
  if (new Set(providers.map((provider) => provider.key)).size < providers.length) {
    problems.push('Two sign-in services have the same issuer');
  }
  const households = readHouseholdSettings(env);
  return problems.length > 0 ? { problems } : {
    settings: { publicUrl, providers, ...(households && { households }), ...(env['TRUST_TRAEFIK'] === '1' && { trustTraefik: true }) },
  };
}

function readHouseholdSettings(env: Environment): SignInSettings['households'] {
  const text = env['HOUSEHOLD_SIGN_IN_KEY']?.trim();
  if (!text) return undefined;
  const key = Buffer.from(text, 'base64');
  if (key.length !== 32) {
    console.error('No space can have its own sign-in: HOUSEHOLD_SIGN_IN_KEY must be 32 bytes in base64');
    return undefined;
  }
  const privateHosts = list(env['SIGN_IN_PRIVATE_HOSTS']).map((entry) => {
    const [, household, host] = /^(\d+)=([a-z\d.:[\]-]+)$/i.exec(entry) ?? [];
    if (!household || !host) throw new Error('SIGN_IN_PRIVATE_HOSTS must be like 1=auth.lan,2=sso.lan:8443');
    return { household: Number(household), host: host.toLowerCase() };
  });
  return { key, privateHosts };
}

export function readFirstUser(env: Environment): FirstUser | null {
  const name = env['FIRST_USER']?.trim() ?? '';
  const emails = list(env['FIRST_USER_EMAILS']).filter((email) => email.includes('@'));
  return name && emails.length > 0 ? { name, emails } : null;
}

export interface StorageSettings {
  database: { url: string } | { directory: string };
  files: { bucket: BucketSettings } | { directory: string };
}

export const readStorageSettings = (env: Environment): StorageSettings => ({
  database: readDatabaseSettings(env),
  files: readFileSettings(env),
});

export function readDatabaseSettings(env: Environment): StorageSettings['database'] {
  const url = env['DATABASE_URL']?.trim();
  if (!url) return { directory: resolve(env['DATA_DIR'] || '.data') };
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error('DATABASE_URL must start with postgresql://');
  return { url };
}

function readFileSettings(env: Environment): StorageSettings['files'] {
  if (!env['BUCKET_HOST']) {
    if (env['FILES_DIR']) return { directory: resolve(env['FILES_DIR']) };
    throw new Error('Set BUCKET_HOST and the other bucket settings, or FILES_DIR to keep files in a directory');
  }
  const read = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is missing`);
    return value;
  };
  const port = read('BUCKET_PORT');
  return {
    bucket: {
      endpoint: `${port === '443' ? 'https' : 'http'}://${env['BUCKET_HOST']}:${port}`,
      bucket: read('BUCKET_NAME'),
      region: env['BUCKET_REGION'] || 'us-east-1',
      accessKeyId: read('AWS_ACCESS_KEY_ID'),
      secretAccessKey: read('AWS_SECRET_ACCESS_KEY'),
    },
  };
}
