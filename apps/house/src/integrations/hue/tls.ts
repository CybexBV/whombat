// HTTPS certificate verification for Philips Hue bridges:
// Every supported Hue bridge presents a certificate chaining to Signify's private root CA (`root-bridge` on
// Bridge v2 or `Hue Root CA 01` on Bridge Pro / V3) whose Common Name equals the bridge's lowercase 16-hex
// bridge ID (no IP SAN). Bridges whose certificate does not chain to Signify's roots are refused rather than
// pinned on first use so a LAN attacker cannot intercept setup.
import { X509Certificate } from 'node:crypto';
import https from 'node:https';
import tls, { type DetailedPeerCertificate } from 'node:tls';
import { normalizeBridgeId } from './types.js';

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

export type HueTlsErrorCode = 'old_bridge_cert' | 'not_a_bridge' | 'wrong_bridge_id' | 'no_cert';

export class HueTlsError extends Error {
  readonly code: HueTlsErrorCode;
  constructor(code: HueTlsErrorCode, message: string) {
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
  /** Normalized 16-hex bridge ID from the certificate's Common Name. */
  certBridgeId: string;
}

/**
 * Verifies a bridge's presented X.509 certificate during setup:
 * - Must chain to one of Signify's public Hue root CAs and carry a valid 16-hex bridge-ID Common Name.
 * - A self-signed certificate (`issuer === subject`) with a 16-hex bridge-ID CN looks like an old Hue bridge
 *   (or a Bridge Pro on early firmware) and throws `HueTlsError('old_bridge_cert', ...)` so setup asks the
 *   owner to update the bridge's software.
 * - Any other non-Signify certificate (router, Hue Sync Box, wrong host) throws `HueTlsError('not_a_bridge', ...)`
 *   so setup returns `not_found` with the address form.
 */
export function verifyHueCertificate(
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
  const expected = options.expectedBridgeId ? normalizeBridgeId(options.expectedBridgeId) : null;
  const roots = (options.trustedCaPems ?? SIGNIFY_HUE_ROOT_CAS).map((pem) => new X509Certificate(pem));

  if (verifyAgainstRoots(leaf, intermediates, roots, nowMs)) {
    if (!certBridgeId) {
      throw new HueTlsError('not_a_bridge', `Certificate CN "${cn ?? ''}" is not a Hue bridge ID.`);
    }
    if (expected && certBridgeId !== expected) {
      throw new HueTlsError(
        'wrong_bridge_id',
        `Bridge certificate belongs to ${certBridgeId}, not ${expected}.`,
      );
    }
    return { certBridgeId };
  }

  if (certBridgeId && leaf.subject === leaf.issuer) {
    if (expected && certBridgeId !== expected) {
      throw new HueTlsError(
        'wrong_bridge_id',
        `Bridge certificate belongs to ${certBridgeId}, not ${expected}.`,
      );
    }
    throw new HueTlsError('old_bridge_cert', `Old self-signed Hue certificate for ${certBridgeId}.`);
  }

  throw new HueTlsError('not_a_bridge', 'Certificate is not a Hue Bridge certificate.');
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
 * Connects over TLS to inspect and verify a Hue bridge's presented certificate without sending any HTTP request.
 * Closes the socket immediately after verifying the certificate.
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
      // Probe reads the presented chain so we can distinguish an old self-signed Hue cert (`old_bridge_cert`),
      // an unrelated LAN host (`not_a_bridge`), and a bridge-ID mismatch without sending HTTP bytes or credentials.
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
        const verified = verifyHueCertificate(leaf, chain.slice(1), {
          expectedBridgeId: options.expectedBridgeId,
          trustedCaPems: options.trustedCaPems,
          nowMs: options.nowMs,
        });
        finish(null, verified);
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    });

    socket.once('error', (err) => finish(err));
  });
}

/**
 * Builds an `https.Agent` that validates the bridge certificate against Signify's public root CAs and verifies
 * leaf `CN === bridgeId` BEFORE any HTTP request or `hue-application-key` is transmitted.
 */
export function createHueHttpsAgent(options: {
  bridgeId: string;
  trustedCaPems?: readonly string[];
  maxSockets?: number;
  keepAlive?: boolean;
}): https.Agent {
  const expectedBridgeId = normalizeBridgeId(options.bridgeId);
  if (!expectedBridgeId) {
    throw new HueTlsError('wrong_bridge_id', `Invalid Hue bridge ID "${options.bridgeId}".`);
  }

  const ca = [...(options.trustedCaPems ?? SIGNIFY_HUE_ROOT_CAS)];
  return new https.Agent({
    keepAlive: options.keepAlive ?? true,
    keepAliveMsecs: 30_000,
    maxSockets: options.maxSockets ?? 3,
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
