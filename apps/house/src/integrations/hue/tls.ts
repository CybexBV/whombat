// HTTPS certificate verification for Philips Hue bridges:
// 1. Modern bridges (Bridge v2 / Bridge Pro) present a certificate signed by Signify's private root CA whose Common Name
//    equals the bridge's lowercase 16-hex bridge ID (no IP SAN). We verify the chain against Signify's two public root
//    CAs and check CN === bridgeId.
// 2. Older Bridge v2 firmware presents a self-signed certificate whose CN equals the bridge ID. During setup we verify
//    it is genuinely self-signed and pin its SHA-256 leaf fingerprint on first use; every later connection accepts only
//    that exact leaf certificate, verified before any HTTP bytes or application key are written.
import { X509Certificate } from 'node:crypto';
import https from 'node:https';
import type { Socket } from 'node:net';
import tls, { type DetailedPeerCertificate } from 'node:tls';
import { type HueTlsConfig, normalizeBridgeId, normalizeCertPin } from './types.js';

/**
 * Signify private Root CA for Philips Hue Bridge v2 (BSB002), published in Signify's Hue developer documentation
 * (`Using HTTPS` / `Application Design Guidance`). Valid 2017-01-01 to 2038-01-19.
 */
export const SIGNIFY_HUE_ROOT_CA_V2 = `-----BEGIN CERTIFICATE-----
MIICMjCCAdigAwIBAgIUO7FSLbaxikuXAljzVaurLXWmFw4wCgYIKoZIzj0EAwIw
OTELMAkGA1UEBhMCTkwxFDASBgNVBAoMC1BoaWxpcHMgSHVlMRQwEgYDVQQDDAty
b290LWJyaWRnZTAiGA8yMDE3MDEwMTAwMDAwMFoYDzIwMzgwMTE5MDMxNDA3WjA5
MQswCQYDVQQGEwJOTDEUMBIGA1UECgwLUGhpbGlwcyBIdWUxFDASBgNVBAMMC3Jv
b3QtYnJpZGdlMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEjNw2tx2AplOf9x86
aTdvEcL1FU65QDxziKvBpW9XXSIcibAeQiKxegpq8Exbr9v6LBnYbna2VcaK0G22
jOKkTqOBuTCBtjAPBgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBhjAdBgNV
HQ4EFgQUZ2ONTFrDT6o8ItRnKfqWKnHFGmQwdAYDVR0jBG0wa4AUZ2ONTFrDT6o8
ItRnKfqWKnHFGmShPaQ7MDkxCzAJBgNVBAYTAk5MMRQwEgYDVQQKDAtQaGlsaXBz
IEh1ZTEUMBIGA1UEAwwLcm9vdC1icmlkZ2WCFDuxUi22sYpLlwJY81Wrqy11phcO
MAoGCCqGSM49BAMCA0gAMEUCIEBYYEOsa07TH7E5MJnGw557lVkORgit2Rm1h3B2
sFgDAiEA1Fj/C3AN5psFMjo0//mrQebo0eKd3aWRx+pQY08mk48=
-----END CERTIFICATE-----`;

/**
 * Signify private Root CA 01 for newer Philips Hue bridges (Bridge Pro / V3), published in Signify's Hue developer
 * documentation. Valid 2025-02-25 to 2050-12-31.
 */
export const SIGNIFY_HUE_ROOT_CA_01 = `-----BEGIN CERTIFICATE-----
MIIBzDCCAXOgAwIBAgICEAAwCgYIKoZIzj0EAwIwPDELMAkGA1UEBhMCTkwxFDAS
BgNVBAoMC1NpZ25pZnkgSHVlMRcwFQYDVQQDDA5IdWUgUm9vdCBDQSAwMTAgFw0y
NTAyMjUwMDAwMDBaGA8yMDUwMTIzMTIzNTk1OVowPDELMAkGA1UEBhMCTkwxFDAS
BgNVBAoMC1NpZ25pZnkgSHVlMRcwFQYDVQQDDA5IdWUgUm9vdCBDQSAwMTBZMBMG
ByqGSM49AgEGCCqGSM49AwEHA0IABFfOO0jfSAUXGQ9kjEDzyBrcMQ3ItyA5krE+
cyvb1Y3xFti7KlAad8UOnAx0FBLn7HZrlmIwm1QnX0fK3LPM13mjYzBhMB0GA1Ud
DgQWBBTF1pSpsCASX/z0VHLigxU2CAaqoTAfBgNVHSMEGDAWgBTF1pSpsCASX/z0
VHLigxU2CAaqoTAPBgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBBjAKBggq
hkjOPQQDAgNHADBEAiAk7duT+IHbOGO4UUuGLAEpyYejGZK9Z7V9oSfnvuQ5BQIg
IYSgwwxHXm73/JgcU9lAM6c8Bmu3UE3kBIUwBs1qXFw=
-----END CERTIFICATE-----`;

export const SIGNIFY_HUE_ROOT_CAS: readonly string[] = [SIGNIFY_HUE_ROOT_CA_V2, SIGNIFY_HUE_ROOT_CA_01];

export class HueTlsError extends Error {
  readonly code: 'untrusted' | 'wrong_bridge_id' | 'expired' | 'pin_mismatch' | 'no_cert';
  constructor(
    code: 'untrusted' | 'wrong_bridge_id' | 'expired' | 'pin_mismatch' | 'no_cert',
    message: string,
  ) {
    super(message);
    this.name = 'HueTlsError';
    this.code = code;
  }
}

/** Extracts the `CN=...` field from an X.509 certificate's subject string. */
export function extractCertCommonName(cert: X509Certificate): string | null {
  for (const line of cert.subject.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('CN=')) {
      const value = trimmed.slice(3).trim();
      return value || null;
    }
  }
  return null;
}

function isCertValidAt(cert: X509Certificate, nowMs: number): boolean {
  const from = Date.parse(cert.validFrom);
  const to = Date.parse(cert.validTo);
  return Number.isFinite(from) && Number.isFinite(to) && nowMs >= from && nowMs <= to;
}

/**
 * Verifies a presented leaf certificate (plus optional intermediate chain) against Signify's root CAs.
 * Returns true if the leaf chains cleanly to a trusted root CA and every certificate in the chain is time-valid.
 */
function verifyAgainstRoots(
  leaf: X509Certificate,
  intermediates: readonly X509Certificate[],
  roots: readonly X509Certificate[],
  nowMs: number,
): boolean {
  if (!isCertValidAt(leaf, nowMs)) return false;

  // Walk from leaf up through intermediates (bounded depth) until a trusted root verifies the signature.
  const visited = new Set<string>([leaf.fingerprint256]);
  let current = leaf;
  for (let depth = 0; depth < 5; depth++) {
    for (const root of roots) {
      if (!isCertValidAt(root, nowMs)) continue;
      if (current.checkIssued(root) && current.verify(root.publicKey)) {
        return true;
      }
    }
    const issuer = intermediates.find(
      (cand) =>
        !visited.has(cand.fingerprint256) &&
        cand.ca &&
        isCertValidAt(cand, nowMs) &&
        current.checkIssued(cand) &&
        current.verify(cand.publicKey),
    );
    if (!issuer) break;
    visited.add(issuer.fingerprint256);
    current = issuer;
  }
  return false;
}

export interface HueCertProbeResult {
  tls: HueTlsConfig;
  /** Normalized 16-hex bridge ID from the certificate's Common Name. */
  certBridgeId: string;
  /** Normalized 64-hex SHA-256 fingerprint of the leaf certificate. */
  fingerprint256: string;
}

/**
 * Classifies a bridge's presented X.509 certificate during setup:
 * - Signed by a Signify root CA with a valid bridge-ID CN -> `{ mode: 'signify_ca' }`.
 * - Self-signed (`subject === issuer`, self-verified) with a valid bridge-ID CN -> `{ mode: 'pinned', certSha256 }`.
 * - Otherwise throws `HueTlsError`.
 */
export function classifyHueCertificate(
  leaf: X509Certificate,
  intermediates: readonly X509Certificate[] = [],
  options: {
    expectedBridgeId?: string | null;
    trustedCaPems?: readonly string[];
    nowMs?: number;
  } = {},
): HueCertProbeResult {
  const nowMs = options.nowMs ?? Date.now();
  const cn = extractCertCommonName(leaf);
  const certBridgeId = normalizeBridgeId(cn);
  if (!certBridgeId) {
    throw new HueTlsError(
      'wrong_bridge_id',
      `Bridge certificate common name "${cn ?? ''}" is not a Hue bridge ID.`,
    );
  }

  const expected = options.expectedBridgeId ? normalizeBridgeId(options.expectedBridgeId) : null;
  if (expected && certBridgeId !== expected) {
    throw new HueTlsError(
      'wrong_bridge_id',
      `Bridge certificate belongs to ${certBridgeId}, not ${expected}.`,
    );
  }

  const roots = (options.trustedCaPems ?? SIGNIFY_HUE_ROOT_CAS).map((pem) => new X509Certificate(pem));
  const pin = normalizeCertPin(leaf.fingerprint256);
  if (!pin) {
    throw new HueTlsError('no_cert', 'Could not compute bridge certificate fingerprint.');
  }

  if (verifyAgainstRoots(leaf, intermediates, roots, nowMs)) {
    return {
      tls: { mode: 'signify_ca' },
      certBridgeId,
      fingerprint256: pin,
    };
  }

  // Fallback ONLY for older bridges whose certificate is genuinely self-signed: pin its leaf on first use.
  const isSelfSigned = leaf.subject === leaf.issuer && leaf.verify(leaf.publicKey);
  if (isSelfSigned) {
    if (!isCertValidAt(leaf, nowMs)) {
      throw new HueTlsError('expired', 'Self-signed Hue bridge certificate is expired.');
    }
    return {
      tls: { mode: 'pinned', certSha256: pin },
      certBridgeId,
      fingerprint256: pin,
    };
  }

  if (!isCertValidAt(leaf, nowMs)) {
    throw new HueTlsError('expired', 'Hue bridge certificate is expired.');
  }
  throw new HueTlsError(
    'untrusted',
    'Bridge certificate is neither signed by Signify’s Hue root CA nor a self-signed bridge certificate.',
  );
}

/** Extracts `[leaf, ...intermediates]` from Node's detailed peer certificate chain. */
function peerCertChain(peer: DetailedPeerCertificate): X509Certificate[] {
  const out: X509Certificate[] = [];
  const seen = new Set<string>();
  let cur: DetailedPeerCertificate | undefined = peer;
  while (cur?.raw && cur.raw.length > 0) {
    const x509 = new X509Certificate(cur.raw);
    if (seen.has(x509.fingerprint256)) break;
    seen.add(x509.fingerprint256);
    out.push(x509);
    cur = cur.issuerCertificate;
  }
  return out;
}

/**
 * Connects over TLS to inspect a Hue bridge's presented certificate without sending any HTTP request.
 * Closes the socket immediately after reading the certificate.
 */
export function probeHueBridgeCertificate(
  host: string,
  port: number,
  options: {
    expectedBridgeId?: string | null;
    trustedCaPems?: readonly string[];
    timeoutMs?: number;
    signal?: AbortSignal;
    nowMs?: number;
  } = {},
): Promise<HueCertProbeResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }

    let settled = false;
    const finish = (err: Error | null, result?: HueCertProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      socket.destroy();
      if (err) reject(err);
      else resolve(result as HueCertProbeResult);
    };

    const socket = tls.connect({
      host,
      port,
      // Probe reads and classifies the certificate manually without sending any application data.
      rejectUnauthorized: false,
      checkServerIdentity: () => undefined,
      session: undefined,
    });

    const onAbort = () => finish(new Error('Aborted'));
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      finish(new Error(`Timed out connecting to Hue bridge at ${host}:${port}`));
    }, options.timeoutMs ?? 8_000);
    timer.unref?.();

    socket.once('secureConnect', () => {
      try {
        const peer = socket.getPeerCertificate(true);
        const chain = peerCertChain(peer);
        const leaf = chain[0];
        if (!leaf) {
          finish(new HueTlsError('no_cert', 'Hue bridge presented no TLS certificate.'));
          return;
        }
        const classified = classifyHueCertificate(leaf, chain.slice(1), {
          expectedBridgeId: options.expectedBridgeId,
          trustedCaPems: options.trustedCaPems,
          nowMs: options.nowMs,
        });
        finish(null, classified);
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    });

    socket.once('error', (err) => finish(err));
  });
}

/**
 * Builds an `https.Agent` that enforces the bridge's TLS policy BEFORE any HTTP request or `hue-application-key`
 * is transmitted:
 * - `signify_ca`: validates the certificate chain against Signify's public root CAs and verifies leaf `CN === bridgeId`.
 * - `pinned`: verifies the leaf certificate's SHA-256 fingerprint equals `certSha256` byte-for-byte.
 */
export function createHueHttpsAgent(options: {
  tls: HueTlsConfig;
  bridgeId: string;
  trustedCaPems?: readonly string[];
  maxSockets?: number;
  keepAlive?: boolean;
}): https.Agent {
  const expectedBridgeId = normalizeBridgeId(options.bridgeId);
  if (!expectedBridgeId) {
    throw new HueTlsError('wrong_bridge_id', `Invalid Hue bridge ID "${options.bridgeId}".`);
  }

  const maxSockets = options.maxSockets ?? 3;
  const keepAlive = options.keepAlive ?? true;

  if (options.tls.mode === 'signify_ca') {
    const ca = [...(options.trustedCaPems ?? SIGNIFY_HUE_ROOT_CAS)];
    return new https.Agent({
      keepAlive,
      keepAliveMsecs: 30_000,
      maxSockets,
      ca,
      rejectUnauthorized: true,
      checkServerIdentity(_host, cert) {
        if (!cert.raw || cert.raw.length === 0) {
          return new HueTlsError('no_cert', 'Hue bridge presented no TLS certificate.');
        }
        const x509 = new X509Certificate(cert.raw);
        const cn = extractCertCommonName(x509);
        const seenBridgeId = normalizeBridgeId(cn);
        if (seenBridgeId !== expectedBridgeId) {
          return new HueTlsError(
            'wrong_bridge_id',
            `Bridge certificate CN "${cn ?? ''}" does not match expected bridge ID ${expectedBridgeId}.`,
          );
        }
        return undefined;
      },
    });
  }

  // Pinned legacy self-signed mode: disable TLS session resumption so every connection checks the presented leaf pin.
  const expectedPin = normalizeCertPin(options.tls.certSha256);
  if (!expectedPin) {
    throw new HueTlsError('pin_mismatch', 'Invalid pinned certificate fingerprint.');
  }

  const agent = new https.Agent({ keepAlive, keepAliveMsecs: 30_000, maxSockets, maxCachedSessions: 0 });
  type Done = (err: Error | null, socket?: Socket) => void;
  (
    agent as unknown as { createConnection: (opts: tls.ConnectionOptions, cb: Done) => undefined }
  ).createConnection = (connOpts, callback) => {
    let called = false;
    const done: Done = (err, socket) => {
      if (called) return;
      called = true;
      callback(err, socket);
    };
    const socket = tls.connect({
      ...connOpts,
      rejectUnauthorized: false,
      checkServerIdentity: () => undefined,
      session: undefined,
    });
    const onError = (err: Error) => done(err);
    socket.once('error', onError);
    socket.once('secureConnect', () => {
      const peer = socket.getPeerCertificate();
      const seenPin = peer?.fingerprint256 ? normalizeCertPin(peer.fingerprint256) : null;
      if (seenPin !== expectedPin) {
        socket.destroy();
        done(
          new HueTlsError('pin_mismatch', 'Hue bridge certificate does not match its pinned fingerprint.'),
        );
        return;
      }
      socket.removeListener('error', onError);
      done(null, socket);
    });
    return undefined;
  };
  return agent;
}
