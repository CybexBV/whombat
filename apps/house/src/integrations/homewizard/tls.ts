// TLS verification for HomeWizard Energy API v2 (HTTPS and WSS).
// HomeWizard devices present a certificate signed by HomeWizard's Appliance Access CA whose Common Name identifies
// the device as `appliance/<legacy_product_type>/<serial>` (https://api-documentation.homewizard.com/docs/v2/authorization).
import type { PeerCertificate } from 'node:tls';

/**
 * HomeWizard Appliance Access CA root certificate (C=NL, ST=ZH, O=HomeWizard, CN=Appliance Access CA).
 * Published in HomeWizard's official API v2 authorization documentation (valid 2021-12-18 to 2031-12-16).
 */
export const HOMEWIZARD_CA_CERT_PEM = [
  '-----BEGIN CERTIFICATE-----',
  'MIIDITCCAgkCFDn7cwYLioTM3VxdAygLl/Px9ovFMA0GCSqGSIb3DQEBCwUAME0x',
  'CzAJBgNVBAYTAk5MMQswCQYDVQQIDAJaSDETMBEGA1UECgwKSG9tZVdpemFyZDEc',
  'MBoGA1UEAwwTQXBwbGlhbmNlIEFjY2VzcyBDQTAeFw0yMTEyMTgxOTEyMTJaFw0z',
  'MTEyMTYxOTEyMTJaME0xCzAJBgNVBAYTAk5MMQswCQYDVQQIDAJaSDETMBEGA1UE',
  'CgwKSG9tZVdpemFyZDEcMBoGA1UEAwwTQXBwbGlhbmNlIEFjY2VzcyBDQTCCASIw',
  'DQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAPBIvW8NRffqdvzHZY0M32fQHiGm',
  'pJgNGhiaQmpJfRDhT9yihM0S/hYcN8IqnfrMqoCQb/56Ub0+dZizmtfcGsE+Lpm1',
  'K1znkWqSDlpnuTNOb70TrsxBmbFuNOZQEi/xOjzT2j98wT0GSfxz1RVq6lZhDRRz',
  'xoe08+Xo4+ttUGanfOggJi0BXygeFEVBpbctVVJ9EgqeEE9itjcMlcxMe1QN14f8',
  'hCcOnId+9PSsdmyUCLrTB0FVYrbNfbJPk/vMU57fu6swBjWhYBxPx9ZhFy+7WnPR',
  '9BFg4seHNVQIqZNrf1YwBXlmZQIL32SRPaiH/+AVNMrYGXBvncY0Km6ZHIMCAwEA',
  'ATANBgkqhkiG9w0BAQsFAAOCAQEA6ybM8xm0PCXg8Rr/q0v1vPxQy44PmwXTDj0e',
  'r2vW4ZMiEwXZCp0Kk2K16KJYz4iJyfiQk8ikAIMiRSbyXzmyQ7XmL1O4l4d8E1Pg',
  '8EImvcyoBxFhd0Lq7VKriLc8Bw8SXbahPMGT+Y8Yz0uIsLAYVwlkLfgppVPmBaLD',
  'QautcQnI8WxPvCIQf5anyzgAyJC5ac6/CkB+iyPcuWcG3RMYvXnC0QoTlRa5YMlE',
  'FweVDlT2C/MdDyOxiAD/H1EP/eaySnU0zsxyD0yNFRKsQfQ+UJEPd2GS1AGA1lTy',
  'CGdyYj/Gghrusw0hM4rYXQSERWGF0mpEnuJ+7bHDolHu0rzgTQ==',
  '-----END CERTIFICATE-----',
  '',
].join('\n');

/** Legacy product type tokens used inside HomeWizard v2 device certificates. */
export const CERT_PRODUCT_TYPES: Readonly<Record<string, string>> = {
  'HWE-P1': 'p1dongle',
  'HWE-SKT': 'energysocket',
  'HWE-KWH1': 'energymeter',
  'HWE-KWH3': 'energymeter',
  'SDM230-wifi': 'energymeter',
  'SDM630-wifi': 'energymeter',
  'HWE-WTR': 'watermeter',
  'HWE-BAT': 'battery',
  'HWE-DSP': 'display',
};

const SERIAL_HEX_RE = /^[0-9a-f]{12}$/i;
const CERT_ID_RE = /^appliance\/([a-z0-9_-]+)\/([0-9a-f]{12})$/i;

const TLS_VERIFY_ERROR_CODES = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'CERT_REJECTED',
  'CERT_SIGNATURE_FAILURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** Raised when a device presents an untrusted certificate or one whose identity does not match the device. */
export class HomeWizardTlsError extends Error {
  readonly code = 'HOMEWIZARD_TLS_ERROR';

  constructor(message: string) {
    super(message);
    this.name = 'HomeWizardTlsError';
  }
}

export function isTlsVerificationError(err: unknown): boolean {
  if (err instanceof HomeWizardTlsError) return true;
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && TLS_VERIFY_ERROR_CODES.has(code);
}

export function normalizeSerial(serial: string): string | null {
  const trimmed = serial.trim().toLowerCase();
  return SERIAL_HEX_RE.test(trimmed) ? trimmed : null;
}

/** Builds the expected `appliance/<legacy_type>/<serial>` certificate identity for a known product type. */
export function expectedDeviceCertId(productType: string, serial: string): string | null {
  const normSerial = normalizeSerial(serial);
  if (!normSerial) return null;
  const certType = CERT_PRODUCT_TYPES[productType];
  if (!certType) return null;
  return `appliance/${certType}/${normSerial}`;
}

export function isValidHomeWizardCertId(id: string): boolean {
  return CERT_ID_RE.test(id.trim());
}

/** Extracts the 12-hex serial from an `appliance/<type>/<serial>` identity string, or null if malformed. */
export function serialFromCertId(id: string): string | null {
  const match = CERT_ID_RE.exec(id.trim());
  return match?.[2]?.toLowerCase() ?? null;
}

/**
 * Checks that a verified TLS certificate identity belongs to the device reported by `/api`.
 * Known product types require an exact match; unknown future product types still require the same serial.
 */
export function certIdMatchesDevice(certId: string, productType: string, serial: string): boolean {
  const trimmed = certId.trim().toLowerCase();
  if (!CERT_ID_RE.test(trimmed)) return false;
  const normSerial = normalizeSerial(serial);
  if (!normSerial) return false;
  const expected = expectedDeviceCertId(productType, normSerial);
  if (expected) return trimmed === expected;
  return serialFromCertId(trimmed) === normSerial;
}

/** Extracts candidate identity strings from a peer certificate's CN and any DNS/URI Subject Alternative Names. */
export function extractPeerCertIdentities(
  cert: Pick<PeerCertificate, 'subject' | 'subjectaltname'>,
): string[] {
  const out: string[] = [];
  const cn = cert.subject?.CN;
  if (typeof cn === 'string' && cn.trim()) {
    out.push(cn.trim());
  } else if (Array.isArray(cn)) {
    for (const item of cn) {
      if (typeof item === 'string' && item.trim()) out.push(item.trim());
    }
  }
  if (typeof cert.subjectaltname === 'string' && cert.subjectaltname.trim()) {
    for (const part of cert.subjectaltname.split(',')) {
      const trimmed = part.trim();
      if (trimmed.startsWith('DNS:')) {
        const value = trimmed.slice(4).trim();
        if (value) out.push(value);
      } else if (trimmed.startsWith('URI:')) {
        const value = trimmed.slice(4).trim();
        if (value) out.push(value);
      }
    }
  }
  return out;
}

/**
 * Node `tls.checkServerIdentity` callback for HomeWizard v2 devices.
 *
 * OpenSSL verifies the chain against `HOMEWIZARD_CA_CERT_PEM` before calling this function; here we verify that the
 * leaf certificate's CN (or SAN) matches the expected `appliance/<type>/<serial>` identity (or, during initial manual
 * IP setup before the serial is known, that it is a valid HomeWizard appliance identity whose value we record and check
 * against `/api`).
 */
export function verifyHomeWizardPeerIdentity(
  cert: Pick<PeerCertificate, 'subject' | 'subjectaltname'>,
  expectedCertId: string | null,
  onMatched?: (matchedId: string) => void,
): Error | undefined {
  const candidates = extractPeerCertIdentities(cert);
  if (expectedCertId) {
    const want = expectedCertId.trim().toLowerCase();
    const hit = candidates.find((c) => c.toLowerCase() === want);
    if (hit) {
      onMatched?.(hit.toLowerCase());
      return undefined;
    }
    return new HomeWizardTlsError(
      `Certificate identity mismatch: expected ${want}, got ${candidates.join(', ') || 'none'}`,
    );
  }
  const hit = candidates.find((c) => isValidHomeWizardCertId(c));
  if (hit) {
    onMatched?.(hit.toLowerCase());
    return undefined;
  }
  return new HomeWizardTlsError(
    `Certificate does not identify a HomeWizard device: ${candidates.join(', ') || 'no CN'}`,
  );
}
