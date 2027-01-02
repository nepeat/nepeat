import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** `about` says what the text belongs to. Moved to anything else, it cannot be read. */
export function seal(text: string, key: Buffer, about: readonly unknown[]): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(Buffer.from(JSON.stringify(about)));
  return `v1:${Buffer.concat([nonce, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64url')}`;
}

export function unseal(sealed: string, key: Buffer, about: readonly unknown[]): string | null {
  try {
    const bytes = Buffer.from(sealed.slice('v1:'.length), 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)).setAAD(Buffer.from(JSON.stringify(about)));
    cipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString();
  } catch {
    return null;
  }
}
