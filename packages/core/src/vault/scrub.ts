/**
 * Pure secret-form expansion and scrubbing helpers (decoupled from network validation and i18n copy so headless
 * browser/engine code can redact credentials without pulling translation catalogs).
 */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** RFC 3986 percent-encoding of a query component (spaces as `%20`). */
export function encodeQueryPart(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** UTF-8 bytes of a string (lone surrogates as U+FFFD). */
function utf8(text: string): number[] {
  const out: number[] = [];
  for (const ch of text) {
    let c = ch.codePointAt(0) as number;
    if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

/** Standard base64 (with padding) of a string's UTF-8. */
export function vaultBase64(text: string): string {
  const bytes = utf8(text);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] as number;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += B64[(n >> 18) & 63];
    out += B64[(n >> 12) & 63];
    out += b === undefined ? '=' : B64[(n >> 6) & 63];
    out += c === undefined ? '=' : B64[n & 63];
  }
  return out;
}

/** What a secret is replaced with. */
export const VAULT_SCRUBBED = '[secret]';

/**
 * Every form of a secret a remote side might echo: the value, its URL encodings (upper- and lowercase escapes, `+` for
 * spaces), its JSON-escaped form, standard and URL-safe base64 (with and without padding), and for a login the
 * `username:password` base64. Longest first.
 */
export function vaultSecretForms(secret: string, username?: string | null): string[] {
  const forms = new Set<string>();
  const add = (s: string) => {
    if (s) forms.add(s);
  };
  add(secret);
  const encoded = encodeQueryPart(secret);
  add(encoded);
  add(encoded.replace(/%[0-9A-F]{2}/g, (e) => e.toLowerCase()));
  add(encoded.replace(/%20/g, '+'));
  add(encodeURIComponent(secret));
  add(JSON.stringify(secret).slice(1, -1));
  const b64 = (text: string) => {
    const std = vaultBase64(text);
    add(std);
    add(std.replace(/=+$/, ''));
    const url = std.replace(/\+/g, '-').replace(/\//g, '_');
    add(url);
    add(url.replace(/=+$/, ''));
  };
  b64(secret);
  if (username) b64(`${username}:${secret}`);
  return [...forms].sort((a, b) => b.length - a.length);
}

/** Replaces every occurrence of the secret and its encoded forms with `[secret]`. */
export function scrubSecret(text: string, secret: string, username?: string | null): string {
  if (!secret) return text;
  let out = text;
  for (const form of vaultSecretForms(secret, username)) out = out.split(form).join(VAULT_SCRUBBED);
  return out;
}

/** `scrubSecret` over every string in a JSON value (keys too). */
export function scrubSecretDeep<T>(value: T, secret: string, username?: string | null): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return scrubSecret(v, secret, username);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, inner] of Object.entries(v)) out[scrubSecret(k, secret, username)] = walk(inner);
      return out;
    }
    return v;
  };
  return walk(value) as T;
}
