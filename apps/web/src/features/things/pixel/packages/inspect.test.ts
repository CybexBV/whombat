import { beforeAll, describe, expect, it } from 'vitest';
import { PixelApkError, type PixelApkErrorCode } from './errors';
import { checkGatewayApk, inspectPixelApk, PIXEL_APK_MAX_BYTES } from './inspect';
import {
  buildApk,
  buildManifest,
  buildZip,
  type FixtureSigner,
  ID,
  IDS,
  makeSigner,
  signZip,
  subtle,
  T,
} from './testApk';

async function code(promise: Promise<unknown>): Promise<PixelApkErrorCode | 'ok'> {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof PixelApkError) return error.code;
    throw error;
  }
}

const inspect = (apk: Blob | Uint8Array, signal?: AbortSignal) => inspectPixelApk(apk, { subtle, signal });
const app = {
  package: 'com.example.notes',
  versionCode: 12,
  versionName: '1.4.0',
  minSdk: 29,
  targetSdk: 35,
};
const unsignedZip = (manifest = buildManifest(app)) =>
  buildZip([{ name: 'AndroidManifest.xml', data: manifest, deflate: true }]);

let signer: FixtureSigner;
let other: FixtureSigner;
beforeAll(async () => {
  signer = await makeSigner('ec', 'owner');
  other = await makeSigner('ec', 'someone else');
});

describe('inspectPixelApk', () => {
  it('reads the manifest and the one signer of a v2+v3 APK', async () => {
    const apk = await buildApk({ ...app, signer });
    const facts = await inspect(new Blob([apk as Uint8Array<ArrayBuffer>]));
    expect(facts).toMatchObject({
      packageName: 'com.example.notes',
      versionCode: 12,
      versionName: '1.4.0',
      minSdk: 29,
      targetSdk: 35,
      schemes: ['v2', 'v3'],
      signerSha256: signer.certSha256,
      split: false,
      debuggable: false,
      testOnly: false,
      sizeBytes: apk.length,
    });
    expect(facts.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('verifies RSA signatures', async () => {
    const rsa = await makeSigner('rsa');
    const facts = await inspect(await buildApk({ ...app, signer: rsa, schemes: ['v2'] }));
    expect(facts.signerSha256).toBe(rsa.certSha256);
  });

  it('refuses a changed byte anywhere in the signed contents', async () => {
    const apk = await buildApk({
      ...app,
      signer,
      extra: [{ name: 'res/raw/a.bin', data: new Uint8Array(4096) }],
    });
    const changed = apk.slice();
    changed[2000] = (changed[2000] ?? 0) ^ 1;
    expect(await code(inspect(changed))).toBe('apk_digest_mismatch');
  });

  it('refuses a signature that does not verify or a key that is not the certificate’s', async () => {
    const zip = unsignedZip();
    expect(await code(inspect(await signZip(zip, { v2: [signer], corruptSignature: true })))).toBe(
      'apk_signature_invalid',
    );
    expect(await code(inspect(await signZip(zip, { v2: [signer], publicKeyOf: other })))).toBe(
      'apk_signature_invalid',
    );
  });

  it('allows exactly one signer and no key rotation', async () => {
    const zip = unsignedZip();
    expect(await code(inspect(zip))).toBe('apk_unsigned');
    expect(await code(inspect(await signZip(zip, { v2: [signer, other] })))).toBe('apk_multiple_signers');
    expect(await code(inspect(await signZip(zip, { v2: [signer], v3: [other] })))).toBe(
      'apk_multiple_signers',
    );
    const rotation = { id: IDS.rotation, value: new Uint8Array(8) };
    expect(await code(inspect(await signZip(zip, { v3: [signer], v3Attrs: [rotation] })))).toBe(
      'apk_signer_rotation_unsupported',
    );
    expect(await code(inspect(await signZip(zip, { v3: [signer], v31: true })))).toBe(
      'apk_signer_rotation_unsupported',
    );
  });

  it('refuses a v2 signature that says its v3 block was stripped', async () => {
    const stripped = { id: IDS.stripping, value: new Uint8Array([3, 0, 0, 0]) };
    expect(await code(inspect(await signZip(unsignedZip(), { v2: [signer], v2Attrs: [stripped] })))).toBe(
      'apk_signature_invalid',
    );
  });

  it('reports split, debuggable and test-only builds', async () => {
    const split = await inspect(
      await buildApk({
        ...app,
        signer,
        manifestAttrs: [
          { ns: 'android', name: 'versionCode', resId: ID.versionCode, type: T.intDec, data: 12 },
          { ns: null, name: 'split', resId: 0, type: T.string, raw: 'config.arm64_v8a' },
        ],
      }),
    );
    expect(split.split).toBe(true);
    const debug = await inspect(await buildApk({ ...app, signer, debuggable: true, testOnly: true }));
    expect(debug).toMatchObject({ debuggable: true, testOnly: true });
  });

  it('refuses manifests Android could read two ways', async () => {
    const versionCode = { ns: 'android', name: 'versionCode', type: T.intDec, data: 12 } as const;
    const wrongId = await buildApk({
      ...app,
      signer,
      manifestAttrs: [{ ...versionCode, resId: ID.versionName }],
    });
    expect(await code(inspect(wrongId))).toBe('apk_manifest_ambiguous');
    const twice = await buildApk({
      ...app,
      signer,
      manifestAttrs: [
        { ...versionCode, resId: ID.versionCode },
        { ...versionCode, resId: 0, data: 99 },
      ],
    });
    expect(await code(inspect(twice))).toBe('apk_manifest_ambiguous');
    const reference = await buildApk({
      ...app,
      signer,
      manifestAttrs: [{ ...versionCode, resId: ID.versionCode, type: T.reference, data: 0x7f0a0001 }],
    });
    expect(await code(inspect(reference))).toBe('apk_manifest_unsupported');
  });

  it('inflates only a bounded manifest and checks its declared size', async () => {
    const manifest = buildManifest(app);
    const bomb = await buildApk({
      ...app,
      signer,
      manifestBytes: new Uint8Array(3 * 1024 * 1024),
      manifestEntry: { declaredSize: 1024 },
    });
    expect(await code(inspect(bomb))).toBe('apk_malformed');
    const huge = await buildApk({
      ...app,
      signer,
      manifestBytes: manifest,
      manifestEntry: { declaredSize: 64 << 20 },
    });
    expect(await code(inspect(huge))).toBe('apk_manifest_invalid');
  });

  it('refuses archives with repeated names or data after the end record', async () => {
    const manifest = buildManifest(app);
    const repeated = buildZip([
      { name: 'AndroidManifest.xml', data: manifest },
      { name: 'AndroidManifest.xml', data: buildManifest({ ...app, package: 'com.example.other' }) },
    ]);
    expect(await code(inspect(await signZip(repeated, { v2: [signer] })))).toBe('apk_malformed');
    const apk = await buildApk({ ...app, signer });
    const trailing = new Uint8Array(apk.length + 3);
    trailing.set(apk);
    expect(await code(inspect(trailing))).toBe('apk_malformed');
  });

  it('refuses oversized files before reading them and stops when cancelled', async () => {
    const tooLarge = { size: PIXEL_APK_MAX_BYTES + 1 } as Blob;
    expect(await code(inspect(tooLarge))).toBe('apk_too_large');
    expect(await code(inspect(new Uint8Array(16)))).toBe('apk_too_small');
    const controller = new AbortController();
    controller.abort();
    expect(await code(inspect(await buildApk({ ...app, signer }), controller.signal))).toBe('aborted');
  });
});

describe('checkGatewayApk', () => {
  it('says whether a file matches the Gateway pins without naming the package', async () => {
    const result = await checkGatewayApk(await buildApk({ ...app, signer }), { subtle });
    expect(result).toMatchObject({
      packageMatches: false,
      signerMatches: false,
      installable: true,
      versionCode: 12,
    });
    expect(JSON.stringify(result)).not.toContain('com.example');
  });
});
