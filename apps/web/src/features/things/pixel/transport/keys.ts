/**
 * Origin-scoped per-target Android ADB key store.
 *
 * Each paired target gets its own RSA-2048 key in IndexedDB, wrapped at rest with a non-extractable
 * WebCrypto AES-256-GCM key bound to the target ID via AAD. Private key bytes never leave the browser
 * and are zero-filled immediately after signing an ADB AUTH token. Android's USB debugging approval
 * dialog shows the uppercase colon-separated MD5 of the 524-byte Android RSAPublicKey struct.
 */

import {
  type AdbAuthenticator,
  AdbAuthType,
  AdbCommand,
  type AdbCredentialStore,
  adbGeneratePublicKey,
  encodeBase64,
  rsaSign,
} from '@yume-chan/adb';
import {
  assertSecureCryptoContext,
  type PixelBrowserEnv,
  PixelTransportError,
  resolveBrowserEnv,
} from './errors';
import { formatColonHex, md5 } from './md5';

const DB_NAME = 'whombat-pixel-adb-keys';
const DB_VERSION = 1;
const WRAPPING_STORE = 'wrapping-keys';
const KEYS_STORE = 'adb-keys';
const WRAPPING_KEY_ID = 'default';
const DELETE_CHANNEL = 'whombat:pixel-adb-key-deleted';
const ADB_AUTH_TOKEN_BYTES = 20;
const MAX_TARGET_ID_LENGTH = 256;
const MAX_LABEL_LENGTH = 64;

const textEncoder = new TextEncoder();

export interface PixelAdbKeyInfo {
  readonly targetId: string;
  /** Uppercase colon-separated MD5 fingerprint shown in Android's USB debugging approval dialog. */
  readonly fingerprint: string;
  /** Uppercase colon-separated SHA-256 fingerprint of the 524-byte Android public key. */
  readonly sha256: string;
  /** ASCII host label sent in the ADB public key packet (for example `whombat@app.example`). */
  readonly label: string;
  readonly createdAt: string;
}

export interface PixelKeyStoreOptions {
  readonly env?: PixelBrowserEnv;
  readonly dbName?: string;
}

export interface EnsurePixelAdbKeyOptions extends PixelKeyStoreOptions {
  readonly label?: string;
}

interface StoredKeyRecord {
  readonly targetId: string;
  readonly label: string;
  readonly createdAt: string;
  readonly androidPublicKey: Uint8Array;
  readonly fingerprint: string;
  readonly sha256: string;
  readonly iv: Uint8Array;
  readonly wrappedPkcs8: ArrayBuffer;
}

const sameTabDeleteListeners = new Map<string, Set<() => void>>();
const pendingEnsureByKey = new Map<string, Promise<StoredKeyRecord>>();

function normalizeTargetId(targetId: string): string {
  const trimmed = targetId.trim();
  if (!trimmed || trimmed.length > MAX_TARGET_ID_LENGTH) {
    throw new PixelTransportError('protocol_error', 'Invalid paired target identifier for ADB key.');
  }
  return trimmed;
}

function sanitizeLabel(rawLabel: string | undefined, hostname: string | undefined): string {
  const host = (hostname || 'browser').replace(/[^a-zA-Z0-9.-]/g, '').slice(0, 48) || 'browser';
  const candidate = (rawLabel ?? `whombat@${host}`)
    .replace(/[^a-zA-Z0-9._@-]/g, '')
    .slice(0, MAX_LABEL_LENGTH);
  return candidate || 'whombat@browser';
}

function getIndexedDb(env?: PixelBrowserEnv): IDBFactory {
  const resolved = resolveBrowserEnv(env);
  if (resolved.isSecureContext !== true) {
    throw new PixelTransportError('insecure_context', 'ADB key storage requires a secure browser context.');
  }
  if (!resolved.indexedDB || typeof resolved.indexedDB.open !== 'function') {
    throw new PixelTransportError('storage_unavailable', 'IndexedDB is unavailable in this browser.');
  }
  return resolved.indexedDB;
}

function openKeyDatabase(idb: IDBFactory, dbName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(dbName, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(WRAPPING_STORE)) {
        db.createObjectStore(WRAPPING_STORE);
      }
      if (!db.objectStoreNames.contains(KEYS_STORE)) {
        db.createObjectStore(KEYS_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(
        new PixelTransportError('storage_unavailable', 'Could not open browser ADB key storage.', {
          cause: req.error,
        }),
      );
  });
}

function runTx<T>(
  idb: IDBFactory,
  dbName: string,
  storeName: string,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openKeyDatabase(idb, dbName).then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        let req: IDBRequest<T>;
        try {
          req = action(tx.objectStore(storeName));
        } catch (cause) {
          db.close();
          reject(
            new PixelTransportError('storage_unavailable', 'ADB key storage transaction failed.', { cause }),
          );
          return;
        }
        tx.oncomplete = () => {
          db.close();
          resolve(req.result);
        };
        tx.onabort = tx.onerror = () => {
          db.close();
          reject(
            new PixelTransportError('storage_unavailable', 'ADB key storage transaction aborted.', {
              cause: tx.error,
            }),
          );
        };
      }),
  );
}

async function getOrCreateWrappingKey(
  idb: IDBFactory,
  dbName: string,
  cryptoImpl: Crypto,
): Promise<CryptoKey> {
  const existing = await runTx<CryptoKey | undefined>(idb, dbName, WRAPPING_STORE, 'readonly', (s) =>
    s.get(WRAPPING_KEY_ID),
  );
  if (existing) return existing;

  const generated = await cryptoImpl.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);

  // Check-before-put in a single readwrite transaction so concurrent tabs converge on one wrapping key.
  const selected = await runTx<CryptoKey | undefined>(idb, dbName, WRAPPING_STORE, 'readwrite', (s) => {
    const req = s.get(WRAPPING_KEY_ID);
    req.onsuccess = () => {
      if (!req.result) s.put(generated, WRAPPING_KEY_ID);
    };
    return req;
  });
  return selected ?? generated;
}

function toKeyInfo(record: StoredKeyRecord): PixelAdbKeyInfo {
  return {
    targetId: record.targetId,
    fingerprint: record.fingerprint,
    sha256: record.sha256,
    label: record.label,
    createdAt: record.createdAt,
  };
}

function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function generateStoredKeyRecord(
  targetId: string,
  label: string,
  idb: IDBFactory,
  dbName: string,
  cryptoImpl: Crypto,
): Promise<StoredKeyRecord> {
  const wrappingKey = await getOrCreateWrappingKey(idb, dbName, cryptoImpl);
  const keyPair = await cryptoImpl.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([0x01, 0x00, 0x01]),
      hash: 'SHA-1',
    },
    true,
    ['sign', 'verify'],
  );

  const pkcs8Buffer = await cryptoImpl.subtle.exportKey('pkcs8', keyPair.privateKey);
  const pkcs8Bytes = new Uint8Array(pkcs8Buffer);
  try {
    const androidPublicKey = adbGeneratePublicKey(pkcs8Bytes);
    const fingerprint = formatColonHex(md5(androidPublicKey));
    const sha256Digest = await cryptoImpl.subtle.digest('SHA-256', copyToArrayBuffer(androidPublicKey));
    const sha256 = formatColonHex(new Uint8Array(sha256Digest));

    const iv = new Uint8Array(12);
    cryptoImpl.getRandomValues(iv);
    const aad = textEncoder.encode(targetId);
    const wrappedPkcs8 = await cryptoImpl.subtle.encrypt(
      { name: 'AES-GCM', iv: copyToArrayBuffer(iv), additionalData: copyToArrayBuffer(aad) },
      wrappingKey,
      copyToArrayBuffer(pkcs8Bytes),
    );

    return {
      targetId,
      label,
      createdAt: new Date().toISOString(),
      androidPublicKey,
      fingerprint,
      sha256,
      iv,
      wrappedPkcs8,
    };
  } finally {
    pkcs8Bytes.fill(0);
  }
}

async function loadStoredRecord(
  targetId: string,
  options: PixelKeyStoreOptions = {},
): Promise<StoredKeyRecord | null> {
  const normalized = normalizeTargetId(targetId);
  const idb = getIndexedDb(options.env);
  const dbName = options.dbName ?? DB_NAME;
  const record = await runTx<StoredKeyRecord | undefined>(idb, dbName, KEYS_STORE, 'readonly', (s) =>
    s.get(normalized),
  );
  return record ?? null;
}

async function ensureStoredRecord(
  targetId: string,
  options: EnsurePixelAdbKeyOptions = {},
): Promise<StoredKeyRecord> {
  const normalized = normalizeTargetId(targetId);
  const dbName = options.dbName ?? DB_NAME;
  const dedupeKey = `${dbName}:${normalized}`;
  const inFlight = pendingEnsureByKey.get(dedupeKey);
  if (inFlight) return inFlight;

  const task = (async () => {
    const cryptoImpl = assertSecureCryptoContext(options.env);
    const idb = getIndexedDb(options.env);
    const existing = await runTx<StoredKeyRecord | undefined>(idb, dbName, KEYS_STORE, 'readonly', (s) =>
      s.get(normalized),
    );
    if (existing) return existing;

    const resolved = resolveBrowserEnv(options.env);
    const label = sanitizeLabel(options.label, resolved.location?.hostname);
    const generated = await generateStoredKeyRecord(normalized, label, idb, dbName, cryptoImpl);

    const selected = await runTx<StoredKeyRecord | undefined>(idb, dbName, KEYS_STORE, 'readwrite', (s) => {
      const req = s.get(normalized);
      req.onsuccess = () => {
        if (!req.result) s.put(generated, normalized);
      };
      return req;
    });
    return selected ?? generated;
  })();

  pendingEnsureByKey.set(dedupeKey, task);
  try {
    return await task;
  } finally {
    if (pendingEnsureByKey.get(dedupeKey) === task) {
      pendingEnsureByKey.delete(dedupeKey);
    }
  }
}

async function signChallengeWithRecord(
  record: StoredKeyRecord,
  token: Uint8Array,
  options: PixelKeyStoreOptions = {},
): Promise<Uint8Array> {
  const cryptoImpl = assertSecureCryptoContext(options.env);
  const idb = getIndexedDb(options.env);
  const dbName = options.dbName ?? DB_NAME;
  const wrappingKey = await runTx<CryptoKey | undefined>(idb, dbName, WRAPPING_STORE, 'readonly', (s) =>
    s.get(WRAPPING_KEY_ID),
  );
  if (!wrappingKey) {
    throw new PixelTransportError('storage_unavailable', 'Browser ADB wrapping key is missing.');
  }

  const aad = textEncoder.encode(record.targetId);
  let plainBuffer: ArrayBuffer;
  try {
    plainBuffer = await cryptoImpl.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: copyToArrayBuffer(record.iv),
        additionalData: copyToArrayBuffer(aad),
      },
      wrappingKey,
      record.wrappedPkcs8,
    );
  } catch (cause) {
    throw new PixelTransportError('storage_unavailable', 'Could not unwrap browser ADB key.', { cause });
  }

  const pkcs8 = new Uint8Array(plainBuffer);
  try {
    return rsaSign(pkcs8, token);
  } finally {
    pkcs8.fill(0);
  }
}

function buildAndroidPublicKeyPayload(record: StoredKeyRecord): Uint8Array {
  const encodedPubKey = encodeBase64(record.androidPublicKey);
  const labelBytes = textEncoder.encode(record.label);
  const out = new Uint8Array(encodedPubKey.byteLength + 1 + labelBytes.byteLength + 1);
  out.set(encodedPubKey, 0);
  out[encodedPubKey.byteLength] = 0x20; // ASCII space
  out.set(labelBytes, encodedPubKey.byteLength + 1);
  out[out.byteLength - 1] = 0x00; // NUL terminator required by adbd
  return out;
}

/** Read metadata for a target's stored browser ADB key without creating one. */
export async function getPixelAdbKeyInfo(
  targetId: string,
  options: PixelKeyStoreOptions = {},
): Promise<PixelAdbKeyInfo | null> {
  const record = await loadStoredRecord(targetId, options);
  return record ? toKeyInfo(record) : null;
}

/** Load or create the origin-scoped browser ADB key for a paired target. */
export async function ensurePixelAdbKey(
  targetId: string,
  options: EnsurePixelAdbKeyOptions = {},
): Promise<PixelAdbKeyInfo> {
  const record = await ensureStoredRecord(targetId, options);
  return toKeyInfo(record);
}

/** List metadata for all paired targets that have a stored browser ADB key in this origin. */
export async function listPixelAdbKeys(options: PixelKeyStoreOptions = {}): Promise<PixelAdbKeyInfo[]> {
  const idb = getIndexedDb(options.env);
  const dbName = options.dbName ?? DB_NAME;
  const records = await runTx<StoredKeyRecord[]>(idb, dbName, KEYS_STORE, 'readonly', (s) => s.getAll());
  return records.map(toKeyInfo);
}

/** Delete a paired target's browser ADB key and notify active tabs so open sessions close immediately. */
export async function deletePixelAdbKey(targetId: string, options: PixelKeyStoreOptions = {}): Promise<void> {
  const normalized = normalizeTargetId(targetId);
  const idb = getIndexedDb(options.env);
  const dbName = options.dbName ?? DB_NAME;
  await runTx(idb, dbName, KEYS_STORE, 'readwrite', (s) => s.delete(normalized));

  const localListeners = sameTabDeleteListeners.get(normalized);
  if (localListeners) {
    for (const listener of [...localListeners]) {
      try {
        listener();
      } catch {
        // Listener failures must not prevent remaining cleanup handlers from running.
      }
    }
  }

  if (typeof BroadcastChannel === 'function') {
    try {
      const channel = new BroadcastChannel(DELETE_CHANNEL);
      channel.postMessage(normalized);
      channel.close();
    } catch {
      // Deletion already succeeded locally when BroadcastChannel is unavailable.
    }
  }
}

/** Subscribe to deletions of `targetId`'s browser ADB key across this tab and other tabs in the origin. */
export function watchPixelAdbKeyDeletion(targetId: string, onDeleted: () => void): () => void {
  const normalized = normalizeTargetId(targetId);
  let set = sameTabDeleteListeners.get(normalized);
  if (!set) {
    set = new Set();
    sameTabDeleteListeners.set(normalized, set);
  }
  set.add(onDeleted);

  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel === 'function') {
    try {
      channel = new BroadcastChannel(DELETE_CHANNEL);
      channel.onmessage = (event) => {
        if (event.data === normalized) onDeleted();
      };
    } catch {
      channel = null;
    }
  }

  return () => {
    const current = sameTabDeleteListeners.get(normalized);
    current?.delete(onDeleted);
    if (current && current.size === 0) {
      sameTabDeleteListeners.delete(normalized);
    }
    try {
      channel?.close();
    } catch {
      // Ignore BroadcastChannel close errors during teardown.
    }
  };
}

export interface PixelAuthBundle {
  readonly signedChallenge: boolean;
  readonly keyInfo: PixelAdbKeyInfo;
  readonly credentialStore: AdbCredentialStore;
  readonly authenticators: readonly AdbAuthenticator[];
}

export interface CreatePixelAuthOptions extends EnsurePixelAdbKeyOptions {
  /** Called once when Android asks for the public key, before sending AUTH(PublicKey). */
  readonly onApprovalRequired?: (keyInfo: PixelAdbKeyInfo) => void;
}

/**
 * Prepare a single-key ADB authenticator pair for `targetId`.
 *
 * Offers at most one RSA signature for this target's key. If Android challenges again,
 * emits `onApprovalRequired` and sends that key's public key once. A third challenge fails
 * immediately as `unauthorized` without trying any other target's key.
 */
export async function createPixelAuthBundle(
  targetId: string,
  options: CreatePixelAuthOptions = {},
): Promise<PixelAuthBundle> {
  const record = await ensureStoredRecord(targetId, options);
  const keyInfo = toKeyInfo(record);

  const assertAuthTokenPacket = (packet: { arg0: number; arg1: number; payload: Uint8Array }) => {
    if (
      packet.arg0 !== AdbAuthType.Token ||
      packet.arg1 !== 0 ||
      packet.payload.byteLength !== ADB_AUTH_TOKEN_BYTES
    ) {
      throw new PixelTransportError(
        'protocol_error',
        `Unexpected ADB AUTH packet (type=${packet.arg0}, len=${packet.payload.byteLength}).`,
      );
    }
  };

  let signedChallenge = false;
  const signatureAuthenticator: AdbAuthenticator = async function* (_store, getNextRequest) {
    const packet = await getNextRequest();
    assertAuthTokenPacket(packet);
    const signature = await signChallengeWithRecord(record, packet.payload, options);
    signedChallenge = true;
    yield {
      command: AdbCommand.Auth,
      arg0: AdbAuthType.Signature,
      arg1: 0,
      payload: signature,
    };
  };

  const publicKeyAuthenticator: AdbAuthenticator = async function* (_store, getNextRequest) {
    const packet = await getNextRequest();
    assertAuthTokenPacket(packet);
    options.onApprovalRequired?.(keyInfo);
    yield {
      command: AdbCommand.Auth,
      arg0: AdbAuthType.PublicKey,
      arg1: 0,
      payload: buildAndroidPublicKeyPayload(record),
    };
  };

  const rejectFurtherChallenges: AdbAuthenticator = (_store, getNextRequest) => ({
    [Symbol.asyncIterator]() {
      return {
        async next() {
          await getNextRequest();
          throw new PixelTransportError(
            'unauthorized',
            'Android rejected or did not authorize this browser ADB key.',
          );
        },
      };
    },
  });

  // Unused by our custom authenticators, provided only to satisfy AdbDaemonTransport's option signature.
  const credentialStore: AdbCredentialStore = {
    generateKey() {
      throw new PixelTransportError('protocol_error', 'Direct credential generation is disabled.');
    },
    async *iterateKeys() {
      // Deliberately empty: signing runs through the wrapped key in signatureAuthenticator.
    },
  };

  return {
    get signedChallenge() {
      return signedChallenge;
    },
    keyInfo,
    credentialStore,
    authenticators: [signatureAuthenticator, publicKeyAuthenticator, rejectFurtherChallenges],
  };
}
