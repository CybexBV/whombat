/**
 * A new passkey's public key as WebAuthn's authenticator data carries it (a COSE key), read on the device. Your passkey's
 * signed list names its credential and that key before the box sees the registration (Whombat one-passkey.md OPK-04),
 * so the device reads it itself: from the registration's `authenticatorData` where the browser or phone gave it, else
 * from inside the `attestationObject`. Only definite-length CBOR is read, which is all WebAuthn writes.
 */
import { base64urlDecode, base64urlEncode } from '@whombat/protocol';

/** Where the CBOR item that starts at `at` ends. Throws on anything malformed or deeper than WebAuthn writes. */
function cborEnd(bytes: Uint8Array, at: number, depth = 0): number {
  if (depth > 16 || at >= bytes.length) throw new Error('cbor');
  const head = bytes[at] as number;
  const major = head >> 5;
  const info = head & 0x1f;
  let i = at + 1;
  let n: number;
  if (info < 24) n = info;
  else if (info === 24) {
    n = bytes[i] as number;
    i += 1;
  } else if (info === 25) {
    n = ((bytes[i] as number) << 8) | (bytes[i + 1] as number);
    i += 2;
  } else if (info === 26) {
    n = new DataView(bytes.buffer, bytes.byteOffset + i, 4).getUint32(0);
    i += 4;
  } else if (info === 27) {
    // Only a number (or a float) may be this long: a length that big is never WebAuthn's.
    if (major !== 0 && major !== 1 && major !== 7) throw new Error('cbor');
    n = 0;
    i += 8;
  } else throw new Error('cbor');
  if (i > bytes.length) throw new Error('cbor');
  switch (major) {
    case 0:
    case 1:
    case 7:
      return i;
    case 2:
    case 3:
      if (i + n > bytes.length) throw new Error('cbor');
      return i + n;
    case 4:
      for (let k = 0; k < n; k++) i = cborEnd(bytes, i, depth + 1);
      return i;
    case 5:
      for (let k = 0; k < 2 * n; k++) i = cborEnd(bytes, i, depth + 1);
      return i;
    default:
      // A tag: the item it tags.
      return cborEnd(bytes, i, depth + 1);
  }
}

/** The byte string under the text key `key` of the CBOR map at the start of `bytes`, or null. */
function cborMapBytes(bytes: Uint8Array, key: string): Uint8Array | null {
  const head = bytes[0];
  if (head === undefined || head >> 5 !== 5 || (head & 0x1f) >= 24) return null;
  const count = head & 0x1f;
  let i = 1;
  for (let k = 0; k < count; k++) {
    const keyEnd = cborEnd(bytes, i);
    const keyHead = bytes[i] as number;
    const name =
      keyHead >> 5 === 3 && (keyHead & 0x1f) < 24
        ? new TextDecoder().decode(bytes.slice(i + 1, keyEnd))
        : null;
    const valueEnd = cborEnd(bytes, keyEnd);
    if (name === key) {
      const valueHead = bytes[keyEnd] as number;
      if (valueHead >> 5 !== 2) return null;
      const info = valueHead & 0x1f;
      const skip = info < 24 ? 1 : info === 24 ? 2 : info === 25 ? 3 : 5;
      return bytes.slice(keyEnd + skip, valueEnd);
    }
    i = valueEnd;
  }
  return null;
}

/**
 * The credential's public key (COSE, base64url) in authenticator data: after the RP ID's hash (32), the flags (1), the
 * counter (4), the AAGUID (16) and the credential id with its length (2 + L). Null without attested credential data.
 */
export function coseKeyOfAuthenticatorData(authData: Uint8Array): string | null {
  const flags = authData[32];
  if (flags === undefined || (flags & 0x40) === 0 || authData.length < 55) return null;
  const idLength = ((authData[53] as number) << 8) | (authData[54] as number);
  const start = 55 + idLength;
  try {
    const end = cborEnd(authData, start);
    return base64urlEncode(authData.slice(start, end));
  } catch {
    return null;
  }
}

/** A registration's public key (COSE, base64url), from its authenticator data or its attestation object; or null. */
export function credentialPublicKeyOf(registration: {
  response: { authenticatorData?: string; attestationObject: string };
}): string | null {
  try {
    const direct = registration.response.authenticatorData;
    if (direct) {
      const key = coseKeyOfAuthenticatorData(base64urlDecode(direct));
      if (key) return key;
    }
    const authData = cborMapBytes(base64urlDecode(registration.response.attestationObject), 'authData');
    return authData ? coseKeyOfAuthenticatorData(authData) : null;
  } catch {
    return null;
  }
}
