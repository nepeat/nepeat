import { join, resolve } from 'node:path';
import type { BucketSettings } from './s3.js';

export interface SignInSettings {
  publicUrl: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  allowedEmails: ReadonlySet<string>;
}

type Environment = Record<string, string | undefined>;

export const isLoopback = (url: URL) => url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);

function isPrivate(address: string): boolean {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return url.protocol === 'https:' || isLoopback(url);
}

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

  const settings: SignInSettings = {
    publicUrl: readUrl('PUBLIC_URL').replace(/\/+$/, ''),
    issuer: readUrl('OIDC_ISSUER'),
    clientId: read('OIDC_CLIENT_ID'),
    clientSecret: read('OIDC_CLIENT_SECRET'),
    allowedEmails: new Set(
      read('ALLOWED_EMAILS')
        .split(',')
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
    ),
  };
  if (settings.allowedEmails.size === 0 && env['ALLOWED_EMAILS']?.trim()) {
    problems.push('ALLOWED_EMAILS does not name anyone');
  }
  return problems.length > 0 ? { problems } : { settings };
}

export interface StorageSettings {
  directory: string;
  database: string;
  migrations: string;
  files: { bucket: BucketSettings } | { directory: string };
}

export function readStorageSettings(env: Environment): StorageSettings {
  const directory = resolve(env['DATA_DIR'] || '.data');
  return {
    directory,
    database: join(directory, 'binventory.db'),
    migrations: resolve('migrations'),
    files: readFileSettings(env),
  };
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
