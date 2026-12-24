import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { fileName, isSignedBy, signed, smallUpdate } from '../../scripts/small-update.mjs';

const certificate = readFileSync(new URL('../../certs/small-updates.pem', import.meta.url), 'utf8');
const update = () =>
  smallUpdate({
    app: 'home',
    version: '1.7.0',
    versionCode: 1_007_000,
    runtime: 'whombat-home-a',
    config: { name: 'Whombat Home' },
    base: 'https://api.whombat.com/v1/downloads/android-small',
    bundle: Buffer.from('code'),
    size: 3,
    assets: [{ key: 'k', type: 'webp', bytes: Buffer.from('picture') }],
    now: new Date('2026-12-24T21:00:00Z'),
  });

it('names every file by its contents and its app, and signs nothing the server could filter on', () => {
  const made = update();
  const picture = fileName(Buffer.from('picture'));
  expect(made.assets).toEqual([
    {
      key: 'k',
      contentType: 'image/webp',
      fileExtension: '.webp',
      hash: Buffer.from(picture, 'hex').toString('base64url'),
      url: `https://api.whombat.com/v1/downloads/android-small/files/${picture}?app=home`,
    },
  ]);
  expect(made.launchAsset.url).toContain(fileName(Buffer.from('code')));
  expect(made).toMatchObject({ runtimeVersion: 'whombat-home-a', createdAt: '2026-12-24T21:00:00.000Z' });
  // Filters over it come from the server without a signature, and could offer an older update again.
  expect(made.metadata).toEqual({});
  expect(update().id).not.toBe(made.id);
});

it('takes no signature of another key', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const text = JSON.stringify(update());
  const header = signed(text, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  expect(header).toMatch(/^sig="[A-Za-z0-9+/=]+", keyid="main", alg="rsa-v1_5-sha256"$/);
  expect(isSignedBy(text, header, certificate)).toBe(false);
  expect(isSignedBy(text, '', certificate)).toBe(false);
});
