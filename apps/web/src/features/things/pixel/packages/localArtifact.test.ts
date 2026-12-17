import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkGatewayApk } from './inspect';
import { subtle } from './testApk';

const path = process.env.PIXEL_GATEWAY_APK;

/**
 * Checks a real Gateway release file offline, only when asked:
 *   PIXEL_GATEWAY_APK=/path/to/release.apk pnpm exec vitest run src/features/things/pixel/packages/localArtifact.test.ts
 * It prints whether the pins match, the version and the file's digest, never the application id or the file name.
 */
describe.skipIf(!path)('a local Gateway release', () => {
  it('matches the pinned application id and release certificate', async () => {
    const apk = new Uint8Array(readFileSync(path as string));
    const result = await checkGatewayApk(apk, { subtle });
    console.info(
      JSON.stringify({
        packageMatches: result.packageMatches,
        signerMatches: result.signerMatches,
        installable: result.installable,
        versionCode: result.versionCode,
        versionName: result.versionName,
        minSdk: result.minSdk,
        targetSdk: result.targetSdk,
        sha256: result.sha256,
        sizeBytes: result.sizeBytes,
      }),
    );
    expect(result).toMatchObject({ packageMatches: true, signerMatches: true, installable: true });
    const offset = Math.floor(apk.length / 2);
    apk[offset] = (apk[offset] ?? 0) ^ 1;
    await expect(checkGatewayApk(apk, { subtle })).rejects.toMatchObject({ code: 'apk_digest_mismatch' });
  });
});
