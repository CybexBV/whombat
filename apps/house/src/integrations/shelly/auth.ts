// Authentication helpers for Shelly Gen1 (HTTP Basic) and Gen2/Gen3/Gen4 (HTTP Digest SHA-256 and
// JSON-RPC WebSocket Digest SHA-256).
import { createHash, randomInt } from 'node:crypto';

export interface HttpDigestChallenge {
  realm: string;
  nonce: string;
  qop: string | null;
  algorithm: string;
  opaque: string | null;
  stale: boolean;
}

export interface RpcAuthChallenge {
  realm: string;
  nonce: string | number;
  nc?: number | string;
  algorithm: string;
}

export interface RpcAuthPayload {
  realm: string;
  username: string;
  nonce: string | number;
  cnonce: number;
  nc: string;
  response: string;
  algorithm: string;
}

/** Encodes Gen1 HTTP Basic credentials. */
export function basicAuthHeader(username: string, password: string): string {
  const token = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
  return `Basic ${token}`;
}

function hashHex(algorithm: string, input: string): string {
  const alg = algorithm.toUpperCase();
  const nodeAlg = alg === 'MD5' ? 'md5' : 'sha256';
  return createHash(nodeAlg).update(input, 'utf8').digest('hex');
}

/** Parses an RFC 7616 `WWW-Authenticate: Digest ...` response header. */
export function parseWwwAuthenticate(header: string | null): HttpDigestChallenge | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!/^digest\s+/i.test(trimmed)) return null;
  const body = trimmed.replace(/^digest\s+/i, '');
  const params: Record<string, string> = {};
  const re = /([a-zA-Z0-9_-]+)=(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/g;
  for (const match of body.matchAll(re)) {
    const key = match[1]?.toLowerCase();
    const rawVal = match[2] !== undefined ? match[2].replace(/\\(.)/g, '$1') : match[3];
    if (key && rawVal !== undefined) params[key] = rawVal;
  }
  if (!params.realm || !params.nonce) return null;
  const qopList = (params.qop ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const qop = qopList.includes('auth') ? 'auth' : (qopList[0] ?? null);
  return {
    realm: params.realm,
    nonce: params.nonce,
    qop,
    algorithm: (params.algorithm ?? 'SHA-256').toUpperCase(),
    opaque: params.opaque ?? null,
    stale: params.stale?.toLowerCase() === 'true',
  };
}

/** Formats an 8-digit lowercase hex nonce count (`00000001`). */
export function formatNcHex(nc: number): string {
  return Math.max(1, Math.floor(nc)).toString(16).padStart(8, '0');
}

/** Generates a random client nonce for HTTP Digest or WS RPC auth. */
export function randomCnonce(): number {
  return randomInt(100_000_000, 999_999_999);
}

/** Builds an RFC 7616 `Authorization: Digest ...` header for Shelly Gen2+ HTTP `/rpc/...` calls. */
export function buildHttpDigestHeader(
  challenge: HttpDigestChallenge,
  opts: {
    username: string;
    password: string;
    method: string;
    uri: string;
    nc: number;
    cnonce?: string;
  },
): string {
  const alg = challenge.algorithm || 'SHA-256';
  const ha1 = hashHex(alg, `${opts.username}:${challenge.realm}:${opts.password}`);
  const ha2 = hashHex(alg, `${opts.method.toUpperCase()}:${opts.uri}`);
  const ncHex = formatNcHex(opts.nc);
  const cnonce = opts.cnonce ?? String(randomCnonce());

  const response = challenge.qop
    ? hashHex(alg, `${ha1}:${challenge.nonce}:${ncHex}:${cnonce}:${challenge.qop}:${ha2}`)
    : hashHex(alg, `${ha1}:${challenge.nonce}:${ha2}`);

  const parts = [
    `username="${opts.username}"`,
    `realm="${challenge.realm}"`,
    `nonce="${challenge.nonce}"`,
    `uri="${opts.uri}"`,
    `algorithm=${alg}`,
    `response="${response}"`,
  ];
  if (challenge.qop) {
    parts.push(`qop=${challenge.qop}`, `nc=${ncHex}`, `cnonce="${cnonce}"`);
  }
  if (challenge.opaque) {
    parts.push(`opaque="${challenge.opaque}"`);
  }
  return `Digest ${parts.join(', ')}`;
}

/** Parses the JSON-encoded challenge inside a Shelly Gen2+ WebSocket 401 error `message`. */
export function parseRpcAuthChallenge(errorMessage: unknown): RpcAuthChallenge | null {
  if (typeof errorMessage !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(errorMessage);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const realm = typeof obj.realm === 'string' && obj.realm ? obj.realm : null;
  const nonce = typeof obj.nonce === 'string' || typeof obj.nonce === 'number' ? obj.nonce : null;
  if (!realm || nonce === null) return null;
  const nc = typeof obj.nc === 'number' || typeof obj.nc === 'string' ? obj.nc : undefined;
  const algorithm = typeof obj.algorithm === 'string' && obj.algorithm ? obj.algorithm : 'SHA-256';
  return { realm, nonce, ...(nc !== undefined ? { nc } : {}), algorithm };
}

/**
 * Builds the `auth` object carried inside a Shelly Gen2+ WebSocket JSON-RPC request frame.
 * Per Shelly's Gen2+ RPC spec, non-HTTP transports fix `HA2 = SHA256("dummy_method:dummy_uri")`
 * and send/hash `nc` as an 8-hex-digit string (e.g. `"00000001"`).
 */
export function buildRpcAuthObject(
  challenge: RpcAuthChallenge,
  opts: {
    username: string;
    password: string;
    nc?: number;
    cnonce?: number;
  },
): RpcAuthPayload {
  const alg = challenge.algorithm || 'SHA-256';
  const cnonce = opts.cnonce ?? randomCnonce();
  const challengeNcNum =
    typeof challenge.nc === 'string'
      ? Number.parseInt(challenge.nc, 16) || 1
      : typeof challenge.nc === 'number' && Number.isFinite(challenge.nc) && challenge.nc > 0
        ? Math.floor(challenge.nc)
        : 1;
  const ncHex = formatNcHex(opts.nc ?? challengeNcNum);

  const ha1 = hashHex(alg, `${opts.username}:${challenge.realm}:${opts.password}`);
  const ha2 = hashHex(alg, 'dummy_method:dummy_uri');
  const response = hashHex(alg, `${ha1}:${challenge.nonce}:${ncHex}:${cnonce}:auth:${ha2}`);

  return {
    realm: challenge.realm,
    username: opts.username,
    nonce: challenge.nonce,
    cnonce,
    nc: ncHex,
    response,
    algorithm: alg,
  };
}
