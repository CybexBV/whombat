/**
 * URL safety checks for Digger's browser tools:
 * - Only `http://`, `https://`, or `about:blank` may be opened.
 * - Cloud metadata / IMDS hostnames and addresses (`169.254.0.0/16`, `100.100.100.200`,
 *   `168.63.129.16`, `fd00:ec2::254`, `metadata.google.internal`, `metadata.goog`) are ALWAYS
 *   blocked regardless of `allowPrivateUrls`.
 * - URLs embedding API keys, tokens, or registered turn/vault secrets are ALWAYS blocked.
 * - When `sites` is a non-null list, only those domains (and their subdomains) are allowed, and
 *   private/loopback addresses are always blocked.
 * - Private, loopback, link-local, CGNAT, reserved, and unspecified addresses are blocked unless
 *   `allowPrivateUrls` is explicitly true (normal pod turns behind the commands' egress proxy) and
 *   `sites` is null.
 * - Checked before every navigation, on every redirect target, after navigation/back, and on URL
 *   literals inside `browser_console` JavaScript expressions.
 */
import { lookup } from 'node:dns/promises';
import { classifyAddress, type IpAddress, ipv4MappedOf, parseIp } from '@whombat/core';
import { type BrowserRedactor, hasSecretInUrl } from './redaction.js';

export type HostResolver = (hostname: string, signal?: AbortSignal) => Promise<readonly string[]>;

export interface UrlSafetyOptions {
  /** Allowed site domains (and their subdomains) when restricted; `null` for unrestricted turns. */
  readonly sites: readonly string[] | null;
  /**
   * When true and `sites` is `null`, private/loopback addresses are allowed (matching Whombat's
   * pod browser config where Chromium sits behind the commands' egress proxy). Defaults to `false`.
   */
  readonly allowPrivateUrls?: boolean;
  /** Optional redactor so URLs embedding registered turn/vault secrets are also refused. */
  readonly redactor?: BrowserRedactor;
  /** Injectable DNS resolver (defaults to `dns.promises.lookup(host, { all: true })`). */
  readonly resolveHost?: HostResolver;
  /** Environment checked for proxy configuration (`HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Optional abort signal for DNS resolution. */
  readonly signal?: AbortSignal;
}

const PROXY_ENV_VARS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
] as const;

const METADATA_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'instance-data',
]);

const PRIVATE_HOST_SUFFIXES = ['.localhost', '.local', '.lan', '.internal'] as const;

// biome-ignore lint/suspicious/noControlCharactersInRegex: blocking control characters in URLs is required.
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/** Default DNS resolver using Node's `dns.promises.lookup` (all A/AAAA records). */
export async function defaultResolveHost(hostname: string, signal?: AbortSignal): Promise<readonly string[]> {
  if (signal?.aborted) throw new Error('aborted');
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
}

function proxyConfigured(env: Readonly<Record<string, string | undefined>>): boolean {
  return PROXY_ENV_VARS.some((name) => Boolean(env[name]?.trim()));
}

/**
 * Unwraps IPv4-mapped (`::ffff:a.b.c.d`) AND RFC 2765 IPv4-translated (`::ffff:0:a.b.c.d`) IPv6
 * addresses into their underlying IPv4 address so IP classification never misses them.
 */
function unwrapEmbeddedIpv4(address: IpAddress): IpAddress {
  if (address.family !== 6) return address;
  const mapped = ipv4MappedOf(address);
  if (mapped) return { family: 4, bytes: mapped };
  // ::ffff:0:a.b.c.d -> bytes[0..7]=0, bytes[8..9]=0xff, bytes[10..11]=0, bytes[12..15]=ipv4
  const b = address.bytes;
  let translated = b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0;
  for (let i = 0; i < 8 && translated; i++) {
    if (b[i] !== 0) translated = false;
  }
  if (translated) return { family: 4, bytes: b.slice(12) };
  return address;
}

/** True when `ip` hits the unconditional cloud-metadata / IPv4 link-local floor. */
export function isAlwaysBlockedIp(rawIp: string): boolean {
  const bare = rawIp.split('%')[0] ?? rawIp;
  const parsed = parseIp(bare);
  if (!parsed) return false;
  const addr = unwrapEmbeddedIpv4(parsed);
  const cls = classifyAddress(addr);
  if (cls === 'metadata') return true;
  // Entire IPv4 link-local range 169.254.0.0/16 (includes AWS/GCP/Azure IMDS and ECS wire server).
  if (addr.family === 4 && addr.bytes[0] === 169 && addr.bytes[1] === 254) return true;
  return false;
}

/** True when `ip` is private, loopback, link-local, metadata, CGNAT, reserved, multicast, or unspecified. */
export function isNonPublicIp(rawIp: string): boolean {
  const bare = rawIp.split('%')[0] ?? rawIp;
  const parsed = parseIp(bare);
  if (!parsed) return true; // Fail closed on unparseable IP.
  const addr = unwrapEmbeddedIpv4(parsed);
  if (isAlwaysBlockedIp(bare)) return true;
  return classifyAddress(addr) !== 'public';
}

/** Extracts raw authority before WHATWG normalization to reject parser-differential tricks. */
function rawAuthorityProblem(trimmed: string, strict: boolean): string | null {
  if (CONTROL_CHAR_RE.test(trimmed)) return 'Blocked: URL contains control characters.';
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(trimmed);
  if (!schemeMatch) return 'Open an http:// or https:// address.';
  const scheme = (schemeMatch[1] as string).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return 'Open an http:// or https:// address.';
  const rest = trimmed.slice(schemeMatch[0].length);
  if (!rest.startsWith('//')) return 'Blocked: URL authority must start with //.';
  const afterSlashes = rest.slice(2);
  // Authority ends at the first `/`, `?`, or `#` (NOT `\`, because WHATWG treats `\` as path separator
  // while RFC parsers keep it inside the authority).
  const endIdx = afterSlashes.search(/[/?#]/);
  const authority = endIdx === -1 ? afterSlashes : afterSlashes.slice(0, endIdx);
  if (!authority) return 'Blocked: URL has no host.';
  if (authority.includes('\\')) return 'Blocked: ambiguous backslash in URL authority.';
  if (!strict) return null;
  const atIdx = authority.lastIndexOf('@');
  if (atIdx !== -1) return 'Blocked: URLs with embedded credentials are not allowed.';
  const hostPort = authority;
  if (hostPort.includes('%')) return 'Blocked: percent-encoding in URL host is not allowed.';
  if (/\s/.test(hostPort)) return 'Blocked: whitespace in URL host is not allowed.';
  return null;
}

/** Normalizes a URL's origin (`scheme://host[:port]`, lowercased, default port dropped), or null. */
export function normalizeOrigin(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed === 'about:blank') return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    return u.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Matches Whombat's relay `siteAllows`: `about:blank`, or an `http(s)` URL whose hostname equals
 * one of `sites` or is a subdomain of one of `sites`.
 */
export function siteAllows(rawUrl: string, sites: readonly string[]): boolean {
  const trimmed = rawUrl.trim();
  if (trimmed === '' || trimmed === 'about:blank') return true;
  let host: string;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    host = u.hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return false;
  }
  if (!host) return false;
  return sites.some((entry) => {
    const site = entry
      .trim()
      .toLowerCase()
      .replace(/^\.+|\.+$/g, '');
    if (!site) return false;
    return host === site || host.endsWith(`.${site}`);
  });
}

function isPrivateHostname(hostname: string): boolean {
  if (hostname === 'localhost') return true;
  return PRIVATE_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
}

function formatSitesList(sites: readonly string[]): string {
  return sites.length ? sites.join(', ') : 'none';
}

/**
 * Checks whether `rawUrl` is safe to open under the turn's browser policy.
 * Returns `null` when allowed, or a concise plain-English refusal message when blocked.
 */
export async function checkUrlSafety(rawUrl: string, options: UrlSafetyOptions): Promise<string | null> {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return 'Open an http:// or https:// address.';
  if (trimmed === 'about:blank') return null;

  // When `sites` is a list, private/loopback addresses are never permitted regardless of `allowPrivateUrls`.
  const allowPrivate = options.sites === null && options.allowPrivateUrls === true;

  // 1. Scheme and raw authority ambiguity checks (before WHATWG normalization can mask tricks).
  const authorityErr = rawAuthorityProblem(trimmed, !allowPrivate);
  if (authorityErr) return authorityErr;

  // 2. Parse with WHATWG URL (normalizes IDNA, fullwidth dots, hex/octal/decimal/short IPv4).
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return 'Open an http:// or https:// address.';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'Open an http:// or https:// address.';
  }

  // 3. Secrets in URL (raw, normalized, and percent-decoded) — ALWAYS blocked.
  if (hasSecretInUrl(trimmed, options.redactor) || hasSecretInUrl(parsed.href, options.redactor)) {
    return 'Blocked: URL contains what appears to be an API key or token. Secrets must not be sent in URLs.';
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return 'Blocked: URL has no host.';

  // 4. Unconditional cloud metadata / IMDS floor.
  if (METADATA_HOSTNAMES.has(host)) {
    return 'Blocked: URL targets a cloud metadata endpoint.';
  }
  const literalIp = parseIp(host);
  if (literalIp) {
    if (isAlwaysBlockedIp(host)) {
      return 'Blocked: URL targets a cloud metadata endpoint.';
    }
  }

  // 5. Site allowlist when `sites` is a list.
  if (options.sites !== null) {
    if (options.sites.length === 0) {
      return 'Blocked: no sites are allowed in this turn.';
    }
    if (!siteAllows(parsed.href, options.sites)) {
      return `Blocked: this turn only allows opening ${formatSitesList(options.sites)}.`;
    }
  }

  // 6. Literal private/loopback/reserved IP & hostname checks when private URLs are not allowed.
  if (!allowPrivate) {
    if (isPrivateHostname(host)) {
      return 'Blocked: URL targets a private or internal address.';
    }
    if (literalIp && isNonPublicIp(host)) {
      return 'Blocked: URL targets a private or internal address.';
    }
  }

  // 7. DNS resolution check for non-IP hostnames (catches DNS rebinding to metadata or private IPs).
  if (!literalIp) {
    const resolve = options.resolveHost ?? defaultResolveHost;
    let ips: readonly string[];
    try {
      ips = await resolve(host, options.signal);
    } catch {
      // If private URLs are allowed (or an HTTP proxy handles DNS), let the browser/proxy surface DNS errors.
      const env = options.env ?? process.env;
      if (allowPrivate || proxyConfigured(env)) {
        return null;
      }
      return 'Blocked: could not resolve hostname.';
    }
    for (const ip of ips) {
      if (isAlwaysBlockedIp(ip)) {
        return 'Blocked: URL targets a cloud metadata endpoint.';
      }
      if (!allowPrivate && isNonPublicIp(ip)) {
        return 'Blocked: URL targets a private or internal address.';
      }
    }
  }

  return null;
}

/* URL literal scanning for JavaScript expressions (`browser_console`) --------------------------------------------- */

const URL_BODY = '(?=[^\\s\'"`)\\]<>])(?:[^\\s\'"`)\\[\\]<>]*\\[[^\\s\'"`)\\[\\]<>]*\\])?[^\\s\'"`)\\]<>]*';
const JS_URL_LITERAL_RE = new RegExp(
  `(?:https?://|(?<![\\w:/\\\\])[/\\\\]{2,}(?=[^/\\\\\\s]))${URL_BODY}`,
  'gi',
);

/** Extracts http(s) and scheme-relative URL literals from a JavaScript expression. */
export function extractUrlLiterals(expression: string): string[] {
  if (!expression) return [];
  JS_URL_LITERAL_RE.lastIndex = 0;
  const found: string[] = [];
  for (const match of expression.matchAll(JS_URL_LITERAL_RE)) {
    const raw = match[0].replace(/[.,;]+$/, '');
    if (raw) found.push(raw);
  }
  return found;
}

/**
 * Checks URL literals inside a JS expression evaluated by `browser_console`.
 * Cloud metadata targets are always refused; private/loopback/disallowed-site literals are refused
 * whenever private URLs are disallowed or `sites` is set.
 */
export async function checkExpressionUrlLiterals(
  expression: string,
  options: UrlSafetyOptions,
): Promise<string | null> {
  const literals = extractUrlLiterals(expression);
  for (const literal of literals) {
    if (literal.startsWith('/') || literal.startsWith('\\')) {
      // Scheme-relative literal (`//169.254.169.254/...`): evaluate statically without DNS so comments
      // like `//TODO` never trigger DNS lookups.
      const candidate = `http://${literal.replace(/^[/\\]+/, '').replace(/\\/g, '/')}`;
      let parsed: URL;
      try {
        parsed = new URL(candidate);
      } catch {
        continue;
      }
      const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
      if (METADATA_HOSTNAMES.has(host) || (parseIp(host) !== null && isAlwaysBlockedIp(host))) {
        return 'Blocked: expression references a cloud metadata endpoint.';
      }
      const allowPrivate = options.sites === null && options.allowPrivateUrls === true;
      if (!allowPrivate && (isPrivateHostname(host) || (parseIp(host) !== null && isNonPublicIp(host)))) {
        return 'Blocked: expression references a private or internal address.';
      }
      continue;
    }
    const refused = await checkUrlSafety(literal, options);
    if (refused) return refused;
  }
  return null;
}
