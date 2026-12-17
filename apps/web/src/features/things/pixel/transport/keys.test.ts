import { constants, createHash, createPublicKey, publicDecrypt, webcrypto } from 'node:crypto';
import {
  AdbAuthType,
  AdbCommand,
  adbGeneratePublicKey,
  rsaParsePrivateKey,
  rsaSign,
  SHA1_DIGEST_INFO,
} from '@yume-chan/adb';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { PixelTransportError } from './errors';
import {
  createPixelAuthBundle,
  deletePixelAdbKey,
  ensurePixelAdbKey,
  getPixelAdbKeyInfo,
  listPixelAdbKeys,
  watchPixelAdbKeyDeletion,
} from './keys';
import { formatColonHex, formatLowerHex, md5 } from './md5';

function makeTestEnv() {
  const idb = new IDBFactory();
  const cryptoImpl = webcrypto as unknown as Crypto;
  return {
    isSecureContext: true,
    crypto: cryptoImpl,
    indexedDB: idb,
    location: { origin: 'https://app.example.com', hostname: 'app.example.com' },
  };
}

describe('md5 and Android fingerprint formatting', () => {
  it('matches RFC 1321 test vectors', () => {
    const enc = new TextEncoder();
    expect(formatLowerHex(md5(enc.encode('')))).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(formatLowerHex(md5(enc.encode('a')))).toBe('0cc175b9c0f1b6a831c399e269772661');
    expect(formatLowerHex(md5(enc.encode('abc')))).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(formatLowerHex(md5(enc.encode('message digest')))).toBe('f96b697d7cb7938d525a2f31aaf161d0');
    expect(formatLowerHex(md5(enc.encode('abcdefghijklmnopqrstuvwxyz')))).toBe(
      'c3fcd3d76192e4007dfb496cca67e13b',
    );
    expect(formatColonHex(new Uint8Array([0x0a, 0xff, 0x00, 0x42]))).toBe('0A:FF:00:42');
  });

  it('produces a 524-byte Android RSAPublicKey matching expected struct fields', async () => {
    const cryptoImpl = webcrypto as unknown as Crypto;
    const pair = await cryptoImpl.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-1',
      },
      true,
      ['sign', 'verify'],
    );
    const pkcs8 = new Uint8Array(await cryptoImpl.subtle.exportKey('pkcs8', pair.privateKey));
    const pub = adbGeneratePublicKey(pkcs8);
    expect(pub.byteLength).toBe(524);
    const view = new DataView(pub.buffer, pub.byteOffset, pub.byteLength);
    expect(view.getUint32(0, true)).toBe(64);
    expect(view.getUint32(520, true)).toBe(65537);
    const [n] = rsaParsePrivateKey(pkcs8);
    expect(n > 0n).toBe(true);
    const fp = formatColonHex(md5(pub));
    const nodeFp = formatColonHex(createHash('md5').update(pub).digest());
    expect(fp).toBe(nodeFp);
    expect(fp).toMatch(/^([0-9A-F]{2}:){15}[0-9A-F]{2}$/);

    // Verify ADB raw PKCS#1 v1.5 pre-hashed SHA-1 DigestInfo signature against public key.
    const spki = new Uint8Array(await cryptoImpl.subtle.exportKey('spki', pair.publicKey));
    const nodePub = createPublicKey({ key: Buffer.from(spki), format: 'der', type: 'spki' });
    const token = new Uint8Array(20).fill(0x5a);
    const sig = rsaSign(pkcs8, token);
    const recovered = publicDecrypt({ key: nodePub, padding: constants.RSA_PKCS1_PADDING }, sig);
    expect(recovered.equals(Buffer.concat([Buffer.from(SHA1_DIGEST_INFO), Buffer.from(token)]))).toBe(true);
  });
});

describe('per-target browser ADB key store', () => {
  it('keeps separate wrapped keys per paired target, never exposes private bytes, and supports delete', async () => {
    const env = makeTestEnv();
    const dbName = 'test-pixel-keys-isolation';

    expect(await getPixelAdbKeyInfo('target-a', { env, dbName })).toBeNull();

    // Concurrent calls for the same target converge on one identical key.
    const [firstA, secondA] = await Promise.all([
      ensurePixelAdbKey('target-a', { env, dbName }),
      ensurePixelAdbKey('target-a', { env, dbName }),
    ]);
    expect(firstA.fingerprint).toBe(secondA.fingerprint);
    expect(firstA.sha256).toBe(secondA.sha256);
    expect(firstA.fingerprint).toMatch(/^([0-9A-F]{2}:){15}[0-9A-F]{2}$/);
    expect(firstA.sha256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(firstA.label).toBe('whombat@app.example.com');
    expect(Object.keys(firstA).sort()).toEqual(['createdAt', 'fingerprint', 'label', 'sha256', 'targetId']);

    const keyB = await ensurePixelAdbKey('target-b', { env, dbName });
    expect(keyB.fingerprint).not.toBe(firstA.fingerprint);

    const listed = await listPixelAdbKeys({ env, dbName });
    expect(listed.map((k) => k.targetId).sort()).toEqual(['target-a', 'target-b']);

    // Inspect raw IndexedDB record to verify private PKCS#8 bytes are wrapped, not plaintext DER (0x30 0x82 ...).
    const rawRecord = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const req = env.indexedDB.open(dbName, 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('adb-keys', 'readonly');
        const getReq = tx.objectStore('adb-keys').get('target-a');
        getReq.onsuccess = () => {
          db.close();
          resolve(getReq.result as Record<string, unknown>);
        };
        getReq.onerror = () => reject(getReq.error);
      };
      req.onerror = () => reject(req.error);
    });
    expect(Object.prototype.toString.call(rawRecord.wrappedPkcs8)).toBe('[object ArrayBuffer]');
    const wrappedBytes = new Uint8Array(rawRecord.wrappedPkcs8 as ArrayBuffer);
    expect(wrappedBytes.byteLength).toBeGreaterThan(200);
    // Plaintext PKCS#8 DER starts with ASN.1 SEQUENCE long-form 0x30 0x82; wrapped ciphertext must not.
    expect(wrappedBytes[0] === 0x30 && wrappedBytes[1] === 0x82).toBe(false);
    expect(ArrayBuffer.isView(rawRecord.iv)).toBe(true);
    expect((rawRecord.iv as Uint8Array).byteLength).toBe(12);
    expect('privateKey' in rawRecord).toBe(false);

    // Deleting target-a notifies watchers and leaves target-b intact.
    const deletedSpy = vi.fn();
    const unwatch = watchPixelAdbKeyDeletion('target-a', deletedSpy);
    await deletePixelAdbKey('target-a', { env, dbName });
    unwatch();

    expect(deletedSpy).toHaveBeenCalledTimes(1);
    expect(await getPixelAdbKeyInfo('target-a', { env, dbName })).toBeNull();
    expect((await getPixelAdbKeyInfo('target-b', { env, dbName }))?.fingerprint).toBe(keyB.fingerprint);
  });

  it('refuses key access outside a secure context or without IndexedDB', async () => {
    const env = makeTestEnv();
    await expect(
      ensurePixelAdbKey('target-a', { env: { ...env, isSecureContext: false } }),
    ).rejects.toMatchObject({
      code: 'insecure_context',
    });
    await expect(
      ensurePixelAdbKey('target-a', { env: { ...env, indexedDB: undefined } }),
    ).rejects.toMatchObject({
      code: 'storage_unavailable',
    });
  });

  it('offers one signature, one public key with approval callback, then fails unauthorized', async () => {
    const env = makeTestEnv();
    const dbName = 'test-pixel-keys-auth';
    const onApprovalRequired = vi.fn();
    const bundle = await createPixelAuthBundle('target-auth', {
      env,
      dbName,
      onApprovalRequired,
    });

    const token1 = new Uint8Array(20).fill(0x11);
    const token2 = new Uint8Array(20).fill(0x22);
    const token3 = new Uint8Array(20).fill(0x33);

    const [sigAuth, pubAuth, rejectAuth] = bundle.authenticators;
    if (!sigAuth || !pubAuth || !rejectAuth) {
      throw new Error('expected three authenticators');
    }

    // 1. Signature authenticator yields one 256-byte RSA-2048 signature.
    const sigResponses: unknown[] = [];
    for await (const pkt of sigAuth(bundle.credentialStore, async () => ({
      command: AdbCommand.Auth,
      arg0: AdbAuthType.Token,
      arg1: 0,
      payload: token1,
    }))) {
      sigResponses.push(pkt);
    }
    expect(sigResponses).toHaveLength(1);
    expect(sigResponses[0]).toMatchObject({
      command: AdbCommand.Auth,
      arg0: AdbAuthType.Signature,
      arg1: 0,
    });
    expect((sigResponses[0] as { payload: Uint8Array }).payload.byteLength).toBe(256);
    expect(onApprovalRequired).not.toHaveBeenCalled();

    // 2. Public key authenticator notifies approval callback and emits NUL-terminated base64 key + label.
    const pubResponses: unknown[] = [];
    for await (const pkt of pubAuth(bundle.credentialStore, async () => ({
      command: AdbCommand.Auth,
      arg0: AdbAuthType.Token,
      arg1: 0,
      payload: token2,
    }))) {
      pubResponses.push(pkt);
    }
    expect(onApprovalRequired).toHaveBeenCalledTimes(1);
    expect(onApprovalRequired).toHaveBeenCalledWith(bundle.keyInfo);
    expect(pubResponses).toHaveLength(1);
    const pubPayload = (pubResponses[0] as { payload: Uint8Array }).payload;
    expect(pubPayload[pubPayload.byteLength - 1]).toBe(0x00);
    const text = new TextDecoder().decode(pubPayload.subarray(0, pubPayload.byteLength - 1));
    expect(text).toContain(` ${bundle.keyInfo.label}`);

    // 3. Third challenge fails closed as unauthorized.
    const runThird = async () => {
      for await (const _pkt of rejectAuth(bundle.credentialStore, async () => ({
        command: AdbCommand.Auth,
        arg0: AdbAuthType.Token,
        arg1: 0,
        payload: token3,
      }))) {
        // unreachable
      }
    };
    await expect(runThird()).rejects.toBeInstanceOf(PixelTransportError);
    await expect(runThird()).rejects.toMatchObject({ code: 'unauthorized' });

    // 4. Rejects malformed token length.
    const runBadToken = async () => {
      for await (const _pkt of sigAuth(bundle.credentialStore, async () => ({
        command: AdbCommand.Auth,
        arg0: AdbAuthType.Token,
        arg1: 0,
        payload: new Uint8Array(19),
      }))) {
        // unreachable
      }
    };
    await expect(runBadToken()).rejects.toMatchObject({ code: 'protocol_error' });
  });
});
