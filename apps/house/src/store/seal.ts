// AES-256-GCM sealing for native integration secrets in the house service's SQLite store.
// Every seal uses a fresh 12-byte random nonce and binds the ciphertext to its instance via AAD.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const SEAL_PREFIX = 'v1';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

/** Parses a 32-byte sealing key from raw bytes, 64-char hex, or base64/base64url. */
export function parseSealingKey(raw: Buffer): Buffer {
  if (raw.length === KEY_BYTES) return Buffer.from(raw);
  const trimmed = raw.toString('utf8').trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === KEY_BYTES && trimmed.length >= 43 && trimmed.length <= 48) {
    return b64;
  }
  throw new Error(`House sealing key must be 32 bytes (got ${raw.length} bytes).`);
}

/**
 * Loads the 32-byte sealing key from `filePath`. In development (`createIfMissing: true`), creates a new
 * random key with mode 0600 if the file does not exist yet.
 */
export function loadSealingKey(filePath: string, opts: { createIfMissing?: boolean } = {}): Buffer {
  if (!existsSync(filePath)) {
    if (!opts.createIfMissing) {
      throw new Error(`House sealing key not found at ${filePath}.`);
    }
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const generated = randomBytes(KEY_BYTES);
    writeFileSync(filePath, generated, { mode: 0o600, flag: 'wx' });
    chmodSync(filePath, 0o600);
    return generated;
  }
  return parseSealingKey(readFileSync(filePath));
}

/** Encrypts a JSON-serializable value with AES-256-GCM using a fresh 12-byte random nonce. */
export function sealJson(key: Buffer, aad: string, value: unknown): string {
  if (key.length !== KEY_BYTES) {
    throw new Error('House sealing key must be 32 bytes.');
  }
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${SEAL_PREFIX}:${nonce.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

/** Decrypts and parses a value sealed by {@link sealJson}, verifying its AAD and auth tag. */
export function unsealJson(key: Buffer, aad: string, sealed: string): unknown {
  if (key.length !== KEY_BYTES) {
    throw new Error('House sealing key must be 32 bytes.');
  }
  const parts = sealed.split(':');
  if (parts.length !== 4 || parts[0] !== SEAL_PREFIX) {
    throw new Error('Invalid sealed config format.');
  }
  const nonce = Buffer.from(parts[1] as string, 'base64url');
  const tag = Buffer.from(parts[2] as string, 'base64url');
  const ciphertext = Buffer.from(parts[3] as string, 'base64url');
  if (nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES) {
    throw new Error('Invalid sealed config envelope.');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8'));
}

/** What an instance's sealed config is bound to: its id and integration. */
export function instanceAad(id: string, integration: string): string {
  return `whombat:house:instance:${id}:${integration}`;
}

/** What one of an instance's sealed keys is bound to. */
export function instanceKvAad(instanceId: string, key: string): string {
  return `whombat:house:kv:v1:${instanceId}:${key}`;
}

/** What one of the service's own sealed keys (Apple Home's pairing, say) is bound to. */
export function serviceKvAad(scope: string, key: string): string {
  return `whombat:house:service-kv:v1:${scope}:${key}`;
}
