/**
 * Secret redaction boundary for Digger's browser tools.
 *
 * Combines:
 * 1. Exact-value scrubbing of every filled Vault secret (password, one-time code) and every secret
 *    held by the turn, covering raw, CR/LF-stripped, URL-encoded, JSON-escaped (`\/`, `\uXXXX`),
 *    and base64 (including `username:password`) encodings.
 * 2. Pattern-based redaction of vendor API keys, private key blocks, authorization headers, JWTs,
 *    database connection strings, URL credentials, and sensitive key/value assignments.
 *
 * Fails closed: if any redaction pass raises unexpectedly, raw text is never returned to the model.
 */
import { VAULT_SCRUBBED, vaultSecretForms } from '@whombat/core';

export const REDACTION_UNAVAILABLE = '[hidden: redaction unavailable]';
export const REDACTED_MARKER = '[redacted]';
const MAX_REGISTERED_SECRETS = 128;
const DEFAULT_WALK_MAX_DEPTH = 32;

/** Known vendor API key and token prefixes (never allowed in URLs and always masked in output). */
const VENDOR_PREFIX_PATTERNS: readonly RegExp[] = [
  /(?<![A-Za-z0-9_])sk-[A-Za-z0-9_-](?:\.?[A-Za-z0-9_-]){9,}/g,
  /(?<![A-Za-z0-9_])ctx7sk-[A-Za-z0-9_-]{10,}/g,
  /(?<![A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{10,}/g,
  /(?<![A-Za-z0-9_])xapp-\d+-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9_])xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9_])AIza[A-Za-z0-9_-]{30,}/g,
  /(?<![A-Za-z0-9_])GOCSPX-[A-Za-z0-9_-]{8,}/g,
  /(?<![A-Za-z0-9_])ya29\.(?:[a-z]\.)?[A-Za-z0-9_-]{20,}/g,
  /(?<![A-Za-z0-9_])AQ\.[A-Za-z0-9_-]{40,}/g,
  /(?<![A-Za-z0-9_])1\/\/0[A-Za-z0-9_-]{20,}/g,
  /(?<![A-Za-z0-9_])pplx-[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])fal_[A-Za-z0-9_-]{10,}/g,
  /(?<![A-Za-z0-9_])fc-[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])bb_live_[A-Za-z0-9_-]{10,}/g,
  /(?<![A-Za-z0-9_])gAAAA[A-Za-z0-9_=-]{20,}/g,
  /(?<![A-Za-z0-9_])(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA)[A-Z0-9]{16}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9_])(?:sk_live|sk_test|rk_live)_[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])SG\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]{10,})?/g,
  /(?<![A-Za-z0-9_])hf_[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])r8_[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])npm_[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])pypi-[A-Za-z0-9_-]{10,}/g,
  /(?<![A-Za-z0-9_])do[po]_v1_[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])am_(?:org_)?[A-Za-z0-9]{20,}/g,
  /(?<![A-Za-z0-9_])sk_[A-Za-z0-9_]{10,}/g,
  /(?<![A-Za-z0-9_])tvly-(?:(?:dev|prod)-)?[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])exa_[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])gsk_[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])syt_[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])retaindb_[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])hsk-[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])mem0_[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])brv_[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])xai-[A-Za-z0-9]{30,}/g,
  /(?<![A-Za-z0-9_])ntn_[A-Za-z0-9]{10,}/g,
  /(?<![A-Za-z0-9_])(?:fw-|fw_|fpk_)[A-Za-z0-9]{30,}/g,
  /(?<![A-Za-z0-9_])gl(?:pat|oas|dt|rt|rtr|cbt|ptt|ft|imt|agent|soat|ffct|wt)-[A-Za-z0-9_.-]{10,}/g,
  /(?<![A-Za-z0-9_])GR1348941[A-Za-z0-9_-]{10,}/g,
  /(?<![A-Za-z0-9_])glsa_[A-Za-z0-9]{10,}(?:_[A-Fa-f0-9]{8})?/g,
  /(?<![A-Za-z0-9_])glc_eyJ[A-Za-z0-9+/]{29,}={0,3}/g,
  /(?<![A-Za-z0-9_])pk-lf-[A-Za-z0-9-]{8,}/g,
  /(?<![A-Za-z0-9_])(?:wat|wt|ws|whk|ml)_[A-Za-z0-9_-]{24,}/g,
];

/** Structural secret patterns scrubbed from tool output and errors. */
const STRUCTURAL_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    REDACTED_MARKER,
  ],
  [
    /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?(?:-----END PGP PRIVATE KEY BLOCK-----|$)/g,
    REDACTED_MARKER,
  ],
  [/\bAGE-SECRET-KEY-1[0-9A-Z]{20,}\b/g, REDACTED_MARKER],
  [/LS0tLS1CRUdJTi[A-Za-z0-9+/=]{60,}/g, REDACTED_MARKER],
  [
    /(^|[^A-Za-z0-9_-])((?:Proxy-)?Authorization\s*:\s*)([A-Za-z][\w.+-]*\s+)?([^\s"'`,;]+)/gi,
    `$1$2$3${REDACTED_MARKER}`,
  ],
  [/(?<![A-Za-z0-9_])(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, `$1 ${REDACTED_MARKER}`],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, REDACTED_MARKER],
  // Database DSNs: scheme://user:PASSWORD@host
  [
    /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^:\s/]*:)([^@\s]+)(@)/gi,
    `$1${REDACTED_MARKER}$3`,
  ],
  // Web/git/ssh URL credentials: scheme://user:password@host or scheme://TOKEN@host
  [/((?:https?|wss?|git|ssh|ftp|ftps|sftp):\/\/)([^\s:@/"']{8,})(@[^\s]+)/gi, `$1${REDACTED_MARKER}$3`],
  [
    /((?:https?|wss?|git|ssh|ftp|ftps|sftp):\/\/[^:\s/@"']+:)([^@\s/"']+)(@[^\s]+)/gi,
    `$1${REDACTED_MARKER}$3`,
  ],
  // Telegram bot tokens: [bot]12345678:ABC...
  [/(?<![A-Za-z0-9_])(bot)?(\d{8,}):([-A-Za-z0-9_]{30,})/g, `$1$2:${REDACTED_MARKER}`],
];

const ASSIGNMENT_CONFIG_LITERALS = new Set(['true', 'false', 'yes', 'no', 'on', 'off', 'null', 'none']);

/**
 * Matches JSON, YAML, or ENV assignments whose key carries a credential keyword at a word boundary
 * (so ordinary prose like `Secretary: Alice` or `tokenizer: cl100k` stays intact).
 */
const JSON_SECRET_FIELD_RE = /("([A-Za-z0-9_.-]{1,128})")\s*:\s*"((?:[^"\\\n]|\\.)+)"/g;
const ENV_SECRET_ASSIGN_RE = /(?<![A-Za-z0-9_])([A-Za-z0-9_.-]{1,128})\s*=\s*(['"]?)([^\s"'&;,]+)\2/g;
const KEY_WORD_RE =
  /(?:^|[_.-]|(?<=[a-z])(?=[A-Z]))(?:api[_.-]?key|access[_.-]?key|private[_.-]?key|secret[_.-]?key|signing[_.-]?key|auth[_.-]?token|access[_.-]?token|refresh[_.-]?token|session[_.-]?token|client[_.-]?secret|password|passwd|passphrase|secret|credential|bearer|pgpassword|mysql_pwd|sshpass)(?:s)?(?:$|[_.-]|(?=[A-Z]))/i;

function shouldRedactAssignment(key: string, value: string): boolean {
  if (!value || value === '***' || value === REDACTED_MARKER || value === VAULT_SCRUBBED) return false;
  if (ASSIGNMENT_CONFIG_LITERALS.has(value.toLowerCase())) return false;
  if (/^(?:os\.(?:getenv|environ)|process\.env|\$ENV\{)/.test(value)) return false;
  return KEY_WORD_RE.test(key);
}

function hexEscape(code: number, upper: boolean): string {
  const h = code.toString(16).padStart(4, '0');
  return `\\u${upper ? h.toUpperCase() : h}`;
}

function extraJsonForms(value: string): string[] {
  const json = JSON.stringify(value).slice(1, -1);
  const out: string[] = [json.replace(/\//g, '\\/')];
  for (const upper of [false, true]) {
    const ascii = json.replace(/[\u007f-\uffff]/g, (c) => hexEscape(c.charCodeAt(0), upper));
    const html = json.replace(/[<>&\u2028\u2029]/g, (c) => hexEscape(c.charCodeAt(0), upper));
    const both = ascii.replace(/[<>&]/g, (c) => hexEscape(c.charCodeAt(0), upper));
    out.push(ascii, ascii.replace(/\//g, '\\/'), html, both, both.replace(/\//g, '\\/'));
  }
  return out;
}

interface SecretEntry {
  readonly raw: string;
  readonly forms: readonly string[];
  readonly blockInUrls: boolean;
}

/**
 * Per-turn secret redactor: tracks exact Vault secrets (passwords, one-time codes) and turn
 * secrets in memory, scrubs every encoded form of them, and applies pattern-based redaction.
 */
export class BrowserRedactor {
  readonly #entries = new Map<string, SecretEntry>();
  #cachedForms: string[] | null = null;
  #cachedUrlForms: string[] | null = null;

  constructor(turnSecrets?: readonly string[]) {
    if (turnSecrets) this.registerTurnSecrets(turnSecrets);
  }

  /**
   * Registers an exact secret value before it touches the page or can appear in any browser result.
   * Covers raw, CR/LF-stripped, URL-encoded, JSON-escaped, and base64 encodings.
   */
  registerSecret(value: string, options: { username?: string | null; blockInUrls?: boolean } = {}): void {
    if (typeof value !== 'string' || !value) return;
    const normalized = value.replace(/[\r\n]/g, '');
    const formSet = new Set<string>();
    const addForms = (v: string) => {
      if (!v) return;
      formSet.add(v);
      for (const f of vaultSecretForms(v, options.username)) {
        if (f) formSet.add(f);
      }
      for (const f of extraJsonForms(v)) {
        if (f) formSet.add(f);
      }
    };
    addForms(value);
    if (normalized && normalized !== value) addForms(normalized);
    // Also register digits-only OTP form if a user typed a spaced or dashed code (e.g. "482 913").
    const compact = normalized.replace(/[\s-]+/g, '');
    if (compact && compact !== normalized && compact.length >= 4) {
      formSet.add(compact);
    }

    const forms = [...formSet].sort((a, b) => b.length - a.length);
    const blockInUrls = options.blockInUrls ?? value.length >= 6;

    // Refresh insertion order so the oldest entries are evicted first if the cap is reached.
    this.#entries.delete(value);
    this.#entries.set(value, { raw: value, forms, blockInUrls });
    while (this.#entries.size > MAX_REGISTERED_SECRETS) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
    this.#cachedForms = null;
    this.#cachedUrlForms = null;
  }

  /** Registers non-empty secrets owned by the turn (tokens, API keys, attempt ref). */
  registerTurnSecrets(secrets: readonly string[]): void {
    for (const secret of secrets) {
      if (typeof secret === 'string' && secret.length > 0) {
        this.registerSecret(secret, { blockInUrls: secret.length >= 6 });
      }
    }
  }

  /** Number of distinct secrets currently registered in memory. */
  get size(): number {
    return this.#entries.size;
  }

  /** Clears all registered secrets from memory (called when the browser session closes). */
  clear(): void {
    this.#entries.clear();
    this.#cachedForms = null;
    this.#cachedUrlForms = null;
  }

  #allForms(): readonly string[] {
    if (this.#cachedForms) return this.#cachedForms;
    const set = new Set<string>();
    for (const entry of this.#entries.values()) {
      for (const form of entry.forms) set.add(form);
    }
    this.#cachedForms = [...set].sort((a, b) => b.length - a.length);
    return this.#cachedForms;
  }

  #urlCheckForms(): readonly string[] {
    if (this.#cachedUrlForms) return this.#cachedUrlForms;
    const set = new Set<string>();
    for (const entry of this.#entries.values()) {
      if (!entry.blockInUrls) continue;
      for (const form of entry.forms) {
        if (form.length >= 6) set.add(form);
      }
    }
    this.#cachedUrlForms = [...set].sort((a, b) => b.length - a.length);
    return this.#cachedUrlForms;
  }

  /** True when `url` (raw or percent-decoded) embeds any registered secret. */
  containsSecretInUrl(url: string): boolean {
    const forms = this.#urlCheckForms();
    if (forms.length === 0) return false;
    const candidates = [url];
    try {
      const decoded = decodeURIComponent(url);
      if (decoded !== url) candidates.push(decoded);
    } catch {
      // Partial or malformed percent escapes: check raw string only.
    }
    for (const candidate of candidates) {
      for (const form of forms) {
        if (candidate.includes(form)) return true;
      }
    }
    return false;
  }

  /** Scrubs registered secrets and pattern-matched credentials from text. Fails closed on error. */
  redactText(text: string): string {
    if (typeof text !== 'string' || !text) return text;
    try {
      let out = text;
      // 1. Registered Vault and turn secrets first (longest first so substrings never shadow).
      for (const form of this.#allForms()) {
        if (out.includes(form)) {
          out = out.split(form).join(VAULT_SCRUBBED);
        }
      }
      // 2. Vendor API key prefixes.
      for (const pattern of VENDOR_PREFIX_PATTERNS) {
        pattern.lastIndex = 0;
        out = out.replace(pattern, REDACTED_MARKER);
      }
      // 3. Structural secrets (private keys, auth headers, JWTs, DSNs, URL creds, bot tokens).
      for (const [pattern, replacement] of STRUCTURAL_PATTERNS) {
        pattern.lastIndex = 0;
        out = out.replace(pattern, replacement);
      }
      // 4. Sensitive JSON and ENV key/value assignments.
      JSON_SECRET_FIELD_RE.lastIndex = 0;
      out = out.replace(JSON_SECRET_FIELD_RE, (full, quotedKey: string, key: string, value: string) =>
        shouldRedactAssignment(key, value) ? `${quotedKey}: "${REDACTED_MARKER}"` : full,
      );
      ENV_SECRET_ASSIGN_RE.lastIndex = 0;
      out = out.replace(ENV_SECRET_ASSIGN_RE, (full, key: string, quote: string, value: string) =>
        shouldRedactAssignment(key, value) ? `${key}=${quote}${REDACTED_MARKER}${quote}` : full,
      );
      return out;
    } catch {
      return REDACTION_UNAVAILABLE;
    }
  }

  /** Deeply redacts every string (including object keys) up to `maxDepth`, failing closed. */
  redactValue<T>(value: T, maxDepth: number = DEFAULT_WALK_MAX_DEPTH): T {
    const walk = (node: unknown, depth: number): unknown => {
      if (depth > maxDepth) return '[…]';
      if (typeof node === 'string') return this.redactText(node);
      if (Array.isArray(node)) return node.map((item) => walk(item, depth + 1));
      if (node !== null && typeof node === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          out[this.redactText(k)] = walk(v, depth + 1);
        }
        return out;
      }
      return node;
    };
    try {
      return walk(value, 0) as T;
    } catch {
      return REDACTION_UNAVAILABLE as T;
    }
  }

  /** Extracts and redacts an error message safely. */
  redactError(err: unknown, fallback: string): string {
    const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    const message = raw.trim() || fallback;
    return this.redactText(message);
  }
}

/**
 * True when `url` (raw or percent-decoded) appears to contain a known API key/token prefix or a
 * registered turn/vault secret.
 */
export function hasSecretInUrl(url: string, redactor?: BrowserRedactor): boolean {
  if (redactor?.containsSecretInUrl(url)) return true;
  const candidates = [url];
  try {
    const decoded = decodeURIComponent(url);
    if (decoded !== url) candidates.push(decoded);
  } catch {
    // Ignore malformed percent-escapes and inspect the raw string.
  }
  for (const candidate of candidates) {
    for (const pattern of VENDOR_PREFIX_PATTERNS) {
      pattern.lastIndex = 0;
      if (pattern.test(candidate)) return true;
    }
  }
  return false;
}
