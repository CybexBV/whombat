// A small update as the app takes it (the Expo Updates protocol, version 1): a signed list of files. Everything the app
// trusts is in the signed text, the address and hash of each file too, so whoever holds the server can't change one.
import { createHash, createPrivateKey, randomUUID, sign, verify, X509Certificate } from 'node:crypto';

export const KEY_ID = 'main';
const ALGORITHM = 'rsa-v1_5-sha256';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest();

const TYPES = {
  gif: 'image/gif',
  jpg: 'image/jpeg',
  json: 'application/json',
  otf: 'font/otf',
  png: 'image/png',
  ttf: 'font/ttf',
  wav: 'audio/wav',
  webp: 'image/webp',
};

/** A file on the server is named after its contents: the same picture is uploaded once, and never changes. */
export const fileName = (bytes) => sha256(bytes).toString('hex');

/**
 * `bundle` is the compiled JavaScript, `assets` the pictures and sounds: `{ key, type, bytes }`, where `key` is the
 * name the bundle asks for. `metadata` stays empty: the server may send filters over it that aren't signed, and those
 * could offer an older update again.
 */
export function smallUpdate({ app, version, versionCode, runtime, config, base, bundle, size, assets, now }) {
  const file = (bytes) => ({
    hash: sha256(bytes).toString('base64url'),
    url: `${base}/files/${fileName(bytes)}?app=${app}`,
  });
  return {
    id: randomUUID(),
    createdAt: now.toISOString(),
    runtimeVersion: runtime,
    launchAsset: { key: fileName(bundle), contentType: 'application/javascript', ...file(bundle) },
    assets: assets.map(({ key, type, bytes }) => ({
      key,
      contentType: TYPES[type] ?? 'application/octet-stream',
      fileExtension: `.${type}`,
      ...file(bytes),
    })),
    metadata: {},
    extra: { expoClient: config, whombat: { app, version, versionCode, size } },
  };
}

/** The value of the `expo-signature` header for this exact text. */
export function signed(text, privateKey) {
  const signature = sign('RSA-SHA256', Buffer.from(text), createPrivateKey(privateKey)).toString('base64');
  return `sig="${signature}", keyid="${KEY_ID}", alg="${ALGORITHM}"`;
}

/** As the app checks it, with the certificate that is built into it. */
export function isSignedBy(text, header, certificate) {
  const signature = /^sig="([A-Za-z0-9+/=]+)", keyid="main", alg="rsa-v1_5-sha256"$/.exec(header)?.[1];
  if (!signature) return false;
  const { publicKey } = new X509Certificate(certificate);
  return verify('RSA-SHA256', Buffer.from(text), publicKey, Buffer.from(signature, 'base64'));
}
