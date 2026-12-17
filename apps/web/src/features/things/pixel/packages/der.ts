/**
 * Just enough DER to take the public key out of an X.509 certificate, name its algorithm, and turn an ECDSA
 * signature into the fixed-width form WebCrypto verifies. Definite lengths only, bounded nesting.
 */

import { equalBytes } from './bytes';
import { fail } from './errors';

interface Tlv {
  readonly tag: number;
  readonly start: number;
  readonly contentStart: number;
  readonly end: number;
}

function readTlv(bytes: Uint8Array, offset: number, limit: number): Tlv {
  if (offset + 2 > limit) fail('apk_signature_invalid');
  const tag = bytes[offset] ?? 0;
  if ((tag & 0x1f) === 0x1f) fail('apk_signature_invalid');
  let length = bytes[offset + 1] ?? 0;
  let contentStart = offset + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4 || contentStart + count > limit) fail('apk_signature_invalid');
    length = 0;
    for (let i = 0; i < count; i += 1) length = length * 256 + (bytes[contentStart + i] ?? 0);
    contentStart += count;
  }
  const end = contentStart + length;
  if (end > limit) fail('apk_signature_invalid');
  return { tag, start: offset, contentStart, end };
}

function children(bytes: Uint8Array, parent: Tlv, max: number): Tlv[] {
  const out: Tlv[] = [];
  let offset = parent.contentStart;
  while (offset < parent.end) {
    if (out.length >= max) fail('apk_signature_invalid');
    const tlv = readTlv(bytes, offset, parent.end);
    out.push(tlv);
    offset = tlv.end;
  }
  return out;
}

const SEQUENCE = 0x30;

/** The DER SubjectPublicKeyInfo inside a certificate, byte for byte. */
export function certificatePublicKey(cert: Uint8Array): Uint8Array {
  const top = readTlv(cert, 0, cert.length);
  if (top.tag !== SEQUENCE || top.end !== cert.length) fail('apk_signature_invalid');
  const [tbs] = children(cert, top, 3);
  if (!tbs || tbs.tag !== SEQUENCE) fail('apk_signature_invalid');
  const fields = children(cert, tbs, 16);
  // [0] version is optional; then serial, signature algorithm, issuer, validity, subject, public key.
  const index = fields[0]?.tag === 0xa0 ? 6 : 5;
  const spki = fields[index];
  if (!spki || spki.tag !== SEQUENCE) fail('apk_signature_invalid');
  return cert.subarray(spki.start, spki.end);
}

const OID_RSA = Uint8Array.of(0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01);
const OID_EC = Uint8Array.of(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01);
const CURVES: readonly { oid: Uint8Array; name: 'P-256' | 'P-384' | 'P-521'; size: number }[] = [
  { oid: Uint8Array.of(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07), name: 'P-256', size: 32 },
  { oid: Uint8Array.of(0x2b, 0x81, 0x04, 0x00, 0x22), name: 'P-384', size: 48 },
  { oid: Uint8Array.of(0x2b, 0x81, 0x04, 0x00, 0x23), name: 'P-521', size: 66 },
];

export type PublicKeyKind =
  | { readonly kind: 'rsa' }
  | { readonly kind: 'ec'; readonly curve: 'P-256' | 'P-384' | 'P-521'; readonly size: number }
  | { readonly kind: 'other' };

export function publicKeyKind(spki: Uint8Array): PublicKeyKind {
  const top = readTlv(spki, 0, spki.length);
  if (top.tag !== SEQUENCE || top.end !== spki.length) fail('apk_signature_invalid');
  const [algorithm] = children(spki, top, 2);
  if (!algorithm || algorithm.tag !== SEQUENCE) fail('apk_signature_invalid');
  const [oid, params] = children(spki, algorithm, 2);
  if (oid?.tag !== 0x06) fail('apk_signature_invalid');
  const oidBytes = spki.subarray(oid.contentStart, oid.end);
  if (equalBytes(oidBytes, OID_RSA)) return { kind: 'rsa' };
  if (equalBytes(oidBytes, OID_EC)) {
    if (params?.tag !== 0x06) return { kind: 'other' };
    const curveOid = spki.subarray(params.contentStart, params.end);
    const curve = CURVES.find((c) => equalBytes(c.oid, curveOid));
    return curve ? { kind: 'ec', curve: curve.name, size: curve.size } : { kind: 'other' };
  }
  return { kind: 'other' };
}

/** DER `SEQUENCE { INTEGER r, INTEGER s }` to WebCrypto's fixed-width `r || s`. */
export function ecdsaDerToRaw(signature: Uint8Array, size: number): Uint8Array {
  const top = readTlv(signature, 0, signature.length);
  if (top.tag !== SEQUENCE || top.end !== signature.length) fail('apk_signature_invalid');
  const parts = children(signature, top, 2);
  if (parts.length !== 2) fail('apk_signature_invalid');
  const out = new Uint8Array(size * 2);
  parts.forEach((part, i) => {
    if (part.tag !== 0x02) fail('apk_signature_invalid');
    let value = signature.subarray(part.contentStart, part.end);
    while (value.length > 1 && value[0] === 0) value = value.subarray(1);
    if (value.length > size || value.length === 0) fail('apk_signature_invalid');
    out.set(value, i * size + (size - value.length));
  });
  return out;
}
