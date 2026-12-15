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
 * Uses compact Aho-Corasick prefix automata as sound candidate filters before running exact
 * replacement and regex stages, skipping all scanning regexes on clean text while preserving exact
 * output and fail-closed behavior.
 */
import { VAULT_SCRUBBED, vaultSecretForms } from '@whombat/core';

export const REDACTION_UNAVAILABLE = '[hidden: redaction unavailable]';
export const REDACTED_MARKER = '[redacted]';
const MAX_REGISTERED_SECRETS = 128;
const DEFAULT_WALK_MAX_DEPTH = 32;
const DEFAULT_AC_PREFIX = 16;
const MAX_AC_STATE_BUDGET = 8192;

interface AcPatternMeta {
  readonly id: number;
  readonly length: number;
}

/**
 * Compact Aho-Corasick multi-pattern DFA with flat ASCII transition table and sparse Unicode
 * transitions, used as a zero-false-negative trigger filter for registered secrets and built-in
 * credential patterns.
 */
class AcAutomaton {
  readonly asciiNext: Int32Array;
  readonly unicodeNext: (Map<number, number> | undefined)[];
  readonly fail: Int32Array;
  readonly outputs: (readonly AcPatternMeta[] | undefined)[];
  readonly ci: boolean;

  constructor(patterns: readonly { text: string; id: number }[], caseInsensitiveAscii = false) {
    this.ci = caseInsensitiveAscii;
    const asciiRows: Int32Array[] = [new Int32Array(128).fill(-1)];
    const unicodeRows: (Map<number, number> | undefined)[] = [undefined];
    const rawOutputs: (AcPatternMeta[] | undefined)[] = [undefined];

    for (const { text, id } of patterns) {
      if (text.length === 0) continue;
      let state = 0;
      for (let i = 0; i < text.length; i++) {
        let code = text.charCodeAt(i);
        if (caseInsensitiveAscii && code >= 65 && code <= 90) code += 32;
        let next =
          code < 128
            ? ((asciiRows[state] as Int32Array)[code] as number)
            : (unicodeRows[state]?.get(code) ?? -1);
        if (next === -1) {
          next = asciiRows.length;
          asciiRows.push(new Int32Array(128).fill(-1));
          unicodeRows.push(undefined);
          rawOutputs.push(undefined);
          if (code < 128) {
            (asciiRows[state] as Int32Array)[code] = next;
          } else {
            let map = unicodeRows[state];
            if (!map) {
              map = new Map<number, number>();
              unicodeRows[state] = map;
            }
            map.set(code, next);
          }
        }
        state = next;
      }
      let out = rawOutputs[state];
      if (!out) {
        out = [];
        rawOutputs[state] = out;
      }
      out.push({ id, length: text.length });
    }

    const numStates = asciiRows.length;
    const fail = new Int32Array(numStates);
    const queue: number[] = [];
    const rootRow = asciiRows[0] as Int32Array;
    for (let c = 0; c < 128; c++) {
      const nxt = rootRow[c] as number;
      if (nxt > 0) queue.push(nxt);
      else rootRow[c] = 0;
    }
    if (unicodeRows[0]) {
      for (const nxt of unicodeRows[0].values()) queue.push(nxt);
    }

    for (let head = 0; head < queue.length; head++) {
      const s = queue[head] as number;
      const row = asciiRows[s] as Int32Array;
      const f = fail[s] as number;
      const fRow = asciiRows[f] as Int32Array;
      for (let c = 0; c < 128; c++) {
        const nxt = row[c] as number;
        if (nxt !== -1) {
          const tf = fRow[c] as number;
          fail[nxt] = tf;
          const fOut = rawOutputs[tf];
          if (fOut?.length) {
            rawOutputs[nxt] = rawOutputs[nxt]
              ? [...(rawOutputs[nxt] as AcPatternMeta[]), ...fOut]
              : [...fOut];
          }
          queue.push(nxt);
        } else {
          row[c] = fRow[c] as number;
        }
      }
      const uMap = unicodeRows[s];
      if (uMap) {
        for (const [code, nxt] of uMap) {
          let fb = f;
          while (fb !== 0 && !unicodeRows[fb]?.has(code)) fb = fail[fb] as number;
          const tf = unicodeRows[fb]?.get(code) ?? 0;
          fail[nxt] = tf;
          const fOut = rawOutputs[tf];
          if (fOut?.length) {
            rawOutputs[nxt] = rawOutputs[nxt]
              ? [...(rawOutputs[nxt] as AcPatternMeta[]), ...fOut]
              : [...fOut];
          }
          queue.push(nxt);
        }
      }
    }

    const flat = new Int32Array(numStates * 128);
    for (let s = 0; s < numStates; s++) flat.set(asciiRows[s] as Int32Array, s * 128);
    this.asciiNext = flat;
    this.unicodeNext = unicodeRows;
    this.fail = fail;
    this.outputs = rawOutputs;
  }

  scan(text: string, onMatch: (id: number, endExclusive: number, length: number) => void): void {
    const ascii = this.asciiNext;
    const unicode = this.unicodeNext;
    const fail = this.fail;
    const outputs = this.outputs;
    const ci = this.ci;
    let state = 0;
    for (let i = 0; i < text.length; i++) {
      let code = text.charCodeAt(i);
      if (code < 128) {
        if (ci && code >= 65 && code <= 90) code += 32;
        state = ascii[(state << 7) + code] as number;
      } else {
        let s = state;
        while (s !== 0 && !unicode[s]?.has(code)) s = fail[s] as number;
        state = unicode[s]?.get(code) ?? 0;
      }
      const outs = outputs[state];
      if (outs !== undefined) {
        const end = i + 1;
        for (let k = 0; k < outs.length; k++) {
          const m = outs[k] as AcPatternMeta;
          onMatch(m.id, end, m.length);
        }
      }
    }
  }

  scanUntil(text: string, onMatch: (id: number, endExclusive: number, length: number) => boolean): boolean {
    const ascii = this.asciiNext;
    const unicode = this.unicodeNext;
    const fail = this.fail;
    const outputs = this.outputs;
    const ci = this.ci;
    let state = 0;
    for (let i = 0; i < text.length; i++) {
      let code = text.charCodeAt(i);
      if (code < 128) {
        if (ci && code >= 65 && code <= 90) code += 32;
        state = ascii[(state << 7) + code] as number;
      } else {
        let s = state;
        while (s !== 0 && !unicode[s]?.has(code)) s = fail[s] as number;
        state = unicode[s]?.get(code) ?? 0;
      }
      const outs = outputs[state];
      if (outs !== undefined) {
        const end = i + 1;
        for (let k = 0; k < outs.length; k++) {
          const m = outs[k] as AcPatternMeta;
          if (onMatch(m.id, end, m.length)) return true;
        }
      }
    }
    return false;
  }
}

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

const STRUCT_ID_BASE = 100;
const ASSIGN_KEYWORD_ID = 200;

// Every built-in regex has a mandatory ASCII literal prefix here (including zero-punctuation keys
// such as AIza, AKIA, gAAAA, and GR1348941) so no pattern is ever skipped when it could match.
const BUILTIN_TRIGGER_SPECS: readonly (readonly [number, readonly string[]])[] = [
  [0, ['sk-']],
  [1, ['ctx7sk-']],
  [2, ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_']],
  [3, ['github_pat_']],
  [4, ['xapp-']],
  [5, ['xoxb-', 'xoxa-', 'xoxp-', 'xoxr-', 'xoxs-']],
  [6, ['aiza']],
  [7, ['gocspx-']],
  [8, ['ya29.']],
  [9, ['aq.']],
  [10, ['1//0']],
  [11, ['pplx-']],
  [12, ['fal_']],
  [13, ['fc-']],
  [14, ['bb_live_']],
  [15, ['gaaaa']],
  [16, ['akia', 'asia', 'agpa', 'aida', 'aroa', 'anpa']],
  [17, ['sk_live_', 'sk_test_', 'rk_live_']],
  [18, ['sg.']],
  [19, ['hf_']],
  [20, ['r8_']],
  [21, ['npm_']],
  [22, ['pypi-']],
  [23, ['dop_v1_', 'doo_v1_']],
  [24, ['am_']],
  [25, ['sk_']],
  [26, ['tvly-']],
  [27, ['exa_']],
  [28, ['gsk_']],
  [29, ['syt_']],
  [30, ['retaindb_']],
  [31, ['hsk-']],
  [32, ['mem0_']],
  [33, ['brv_']],
  [34, ['xai-']],
  [35, ['ntn_']],
  [36, ['fw-', 'fw_', 'fpk_']],
  [
    37,
    [
      'glpat-',
      'gloas-',
      'gldt-',
      'glrt-',
      'glrtr-',
      'glcbt-',
      'glptt-',
      'glft-',
      'glimt-',
      'glagent-',
      'glsoat-',
      'glffct-',
      'glwt-',
    ],
  ],
  [38, ['gr1348941']],
  [39, ['glsa_']],
  [40, ['glc_eyj']],
  [41, ['pk-lf-']],
  [42, ['wat_', 'wt_', 'ws_', 'whk_', 'ml_']],
  [STRUCT_ID_BASE + 0, ['-----begin ']],
  [STRUCT_ID_BASE + 1, ['-----begin pgp private key block-----']],
  [STRUCT_ID_BASE + 2, ['age-secret-key-1']],
  [STRUCT_ID_BASE + 3, ['ls0tls1crudjti']],
  [STRUCT_ID_BASE + 4, ['authorization']],
  [STRUCT_ID_BASE + 5, ['bearer', 'basic']],
  [STRUCT_ID_BASE + 6, ['eyj']],
  [STRUCT_ID_BASE + 7, ['://']],
  [
    ASSIGN_KEYWORD_ID,
    [
      'key',
      'token',
      'secret',
      'password',
      'passwd',
      'passphrase',
      'credential',
      'bearer',
      'mysql_pwd',
      'sshpass',
    ],
  ],
];

const BUILTIN_AC = new AcAutomaton(
  BUILTIN_TRIGGER_SPECS.flatMap(([id, literals]) => literals.map((text) => ({ text, id }))),
  true,
);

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

/** True if replacing a longer secret with `marker` could create a new match for `form`. */
function overlapsMarker(form: string, marker: string): boolean {
  if (marker.includes(form) || form.includes(marker)) return true;
  const maxOverlap = Math.min(form.length, marker.length) - 1;
  for (let k = 1; k <= maxOverlap; k++) {
    if (form.endsWith(marker.slice(0, k)) || marker.endsWith(form.slice(0, k))) return true;
  }
  return false;
}

function chooseAcPrefixLimit(forms: readonly string[]): number {
  for (const limit of [DEFAULT_AC_PREFIX, 8, 4]) {
    let total = 0;
    for (let i = 0; i < forms.length; i++) {
      const len = (forms[i] as string).length;
      total += len < limit ? len : limit;
      if (total > MAX_AC_STATE_BUDGET) break;
    }
    if (total <= MAX_AC_STATE_BUDGET) return limit;
  }
  return 4;
}

interface SecretEntry {
  readonly raw: string;
  readonly forms: readonly string[];
  readonly blockInUrls: boolean;
}

interface CompiledSecretIndex {
  readonly forms: readonly string[];
  readonly ac: AcAutomaton;
  readonly maxPrefix: number;
  readonly markerOverlapIndices: readonly number[];
  readonly urlBlockedFlags: Uint8Array;
  readonly hasAnyUrlForm: boolean;
}

/**
 * Per-turn secret redactor: tracks exact Vault secrets (passwords, one-time codes) and turn
 * secrets in memory, scrubs every encoded form of them, and applies pattern-based redaction.
 */
export class BrowserRedactor {
  readonly #entries = new Map<string, SecretEntry>();
  #compiled: CompiledSecretIndex | null = null;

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
    this.#compiled = null;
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
    this.#compiled = null;
  }

  #index(): CompiledSecretIndex | null {
    if (this.#entries.size === 0) return null;
    if (this.#compiled) return this.#compiled;

    const formMap = new Map<string, boolean>();
    for (const entry of this.#entries.values()) {
      for (const form of entry.forms) {
        formMap.set(form, (formMap.get(form) ?? false) || (entry.blockInUrls && form.length >= 6));
      }
    }
    const forms = [...formMap.keys()].sort((a, b) => b.length - a.length);
    const maxPrefix = chooseAcPrefixLimit(forms);
    const urlBlockedFlags = new Uint8Array(forms.length);
    const markerOverlapIndices: number[] = [];
    const acEntries: { text: string; id: number }[] = new Array(forms.length);
    let hasAnyUrlForm = false;

    for (let i = 0; i < forms.length; i++) {
      const f = forms[i] as string;
      acEntries[i] = { text: f.length > maxPrefix ? f.slice(0, maxPrefix) : f, id: i };
      if (formMap.get(f)) {
        urlBlockedFlags[i] = 1;
        hasAnyUrlForm = true;
      }
      if (overlapsMarker(f, VAULT_SCRUBBED)) markerOverlapIndices.push(i);
    }

    this.#compiled = {
      forms,
      ac: new AcAutomaton(acEntries, false),
      maxPrefix,
      markerOverlapIndices,
      urlBlockedFlags,
      hasAnyUrlForm,
    };
    return this.#compiled;
  }

  /** True when `url` (raw or percent-decoded) embeds any registered secret. */
  containsSecretInUrl(url: string): boolean {
    const idx = this.#index();
    if (!idx?.hasAnyUrlForm) return false;
    const flags = idx.urlBlockedFlags;
    const forms = idx.forms;
    const maxPrefix = idx.maxPrefix;
    const matchesIn = (candidate: string): boolean =>
      idx.ac.scanUntil(candidate, (id, end, len) => {
        if (flags[id] !== 1) return false;
        const form = forms[id] as string;
        return form.length <= maxPrefix || candidate.startsWith(form, end - len);
      });
    if (matchesIn(url)) return true;
    if (url.includes('%')) {
      try {
        const decoded = decodeURIComponent(url);
        if (decoded !== url && matchesIn(decoded)) return true;
      } catch {
        // Partial or malformed percent escapes: check raw string only.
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
      const idx = this.#index();
      if (idx !== null) {
        let hitSet: Set<number> | null = null;
        idx.ac.scan(out, (id) => {
          hitSet ??= new Set<number>();
          hitSet.add(id);
        });
        if (hitSet !== null) {
          const candidates = hitSet as Set<number>;
          let hasExactHit = false;
          for (const id of candidates) {
            const form = idx.forms[id] as string;
            if (form.length <= idx.maxPrefix || out.includes(form)) {
              hasExactHit = true;
              break;
            }
          }
          if (hasExactHit) {
            for (const m of idx.markerOverlapIndices) candidates.add(m);
            const ordered = [...candidates].sort((a, b) => a - b);
            for (const id of ordered) {
              const form = idx.forms[id] as string;
              if (out.includes(form)) out = out.split(form).join(VAULT_SCRUBBED);
            }
          }
        }
      }

      // Single-pass trigger scan for vendor, structural, and assignment stages.
      let vendorLo = 0;
      let vendorHi = 0;
      let structMask = 0;
      let hasAssignKeyword = false;
      let hasDigitColon = false;
      let hasQuote = false;
      let hasColon = false;
      let hasEq = false;
      let prevIsDigit = false;

      const ascii = BUILTIN_AC.asciiNext;
      const unicode = BUILTIN_AC.unicodeNext;
      const fail = BUILTIN_AC.fail;
      const outputs = BUILTIN_AC.outputs;
      let state = 0;
      for (let i = 0; i < out.length; i++) {
        let code = out.charCodeAt(i);
        if (code < 128) {
          if (code === 58) {
            hasColon = true;
            if (prevIsDigit) hasDigitColon = true;
            prevIsDigit = false;
          } else {
            prevIsDigit = code >= 48 && code <= 57;
            if (code === 34) hasQuote = true;
            else if (code === 61) hasEq = true;
            else if (code >= 65 && code <= 90) code += 32;
          }
          state = ascii[(state << 7) + code] as number;
        } else {
          prevIsDigit = false;
          let s = state;
          while (s !== 0 && !unicode[s]?.has(code)) s = fail[s] as number;
          state = unicode[s]?.get(code) ?? 0;
        }
        const outs = outputs[state];
        if (outs !== undefined) {
          for (let k = 0; k < outs.length; k++) {
            const id = (outs[k] as AcPatternMeta).id;
            if (id < 32) vendorLo |= 1 << id;
            else if (id < 64) vendorHi |= 1 << (id - 32);
            else if (id < ASSIGN_KEYWORD_ID) structMask |= 1 << (id - STRUCT_ID_BASE);
            else hasAssignKeyword = true;
          }
        }
      }
      if (hasDigitColon) structMask |= 1 << 10;

      // 2. Vendor API key prefixes.
      if (vendorLo !== 0) {
        for (let p = 0; p < 32; p++) {
          if ((vendorLo & (1 << p)) !== 0) {
            const pat = VENDOR_PREFIX_PATTERNS[p] as RegExp;
            pat.lastIndex = 0;
            out = out.replace(pat, REDACTED_MARKER);
          }
        }
      }
      if (vendorHi !== 0) {
        for (let p = 32; p < VENDOR_PREFIX_PATTERNS.length; p++) {
          if ((vendorHi & (1 << (p - 32))) !== 0) {
            const pat = VENDOR_PREFIX_PATTERNS[p] as RegExp;
            pat.lastIndex = 0;
            out = out.replace(pat, REDACTED_MARKER);
          }
        }
      }

      // 3. Structural secrets (private keys, auth headers, JWTs, DSNs, URL creds, bot tokens).
      if (structMask !== 0) {
        if ((structMask & (1 << 7)) !== 0) structMask |= (1 << 8) | (1 << 9);
        for (let s = 0; s < STRUCTURAL_PATTERNS.length; s++) {
          if ((structMask & (1 << s)) !== 0) {
            const [pat, repl] = STRUCTURAL_PATTERNS[s] as readonly [RegExp, string];
            pat.lastIndex = 0;
            out = out.replace(pat, repl);
          }
        }
      }

      // 4. Sensitive JSON and ENV key/value assignments.
      if (hasAssignKeyword && hasQuote && hasColon) {
        JSON_SECRET_FIELD_RE.lastIndex = 0;
        out = out.replace(JSON_SECRET_FIELD_RE, (full, quotedKey: string, key: string, value: string) =>
          shouldRedactAssignment(key, value) ? `${quotedKey}: "${REDACTED_MARKER}"` : full,
        );
      }
      if (hasAssignKeyword && hasEq) {
        ENV_SECRET_ASSIGN_RE.lastIndex = 0;
        out = out.replace(ENV_SECRET_ASSIGN_RE, (full, key: string, quote: string, value: string) =>
          shouldRedactAssignment(key, value) ? `${key}=${quote}${REDACTED_MARKER}${quote}` : full,
        );
      }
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
      if (Array.isArray(node)) {
        const res = new Array<unknown>(node.length);
        for (let i = 0; i < node.length; i++) res[i] = walk(node[i], depth + 1);
        return res;
      }
      if (node !== null && typeof node === 'object') {
        const record = node as Record<string, unknown>;
        const keys = Object.keys(record);
        const out: Record<string, unknown> = {};
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i] as string;
          out[this.redactText(k)] = walk(record[k], depth + 1);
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

function hasVendorPrefixSecret(text: string): boolean {
  let vendorLo = 0;
  let vendorHi = 0;
  BUILTIN_AC.scan(text, (id) => {
    if (id < 32) vendorLo |= 1 << id;
    else if (id < 64) vendorHi |= 1 << (id - 32);
  });
  if (vendorLo !== 0) {
    for (let p = 0; p < 32; p++) {
      if ((vendorLo & (1 << p)) !== 0) {
        const pat = VENDOR_PREFIX_PATTERNS[p] as RegExp;
        pat.lastIndex = 0;
        if (pat.test(text)) return true;
      }
    }
  }
  if (vendorHi !== 0) {
    for (let p = 32; p < VENDOR_PREFIX_PATTERNS.length; p++) {
      if ((vendorHi & (1 << (p - 32))) !== 0) {
        const pat = VENDOR_PREFIX_PATTERNS[p] as RegExp;
        pat.lastIndex = 0;
        if (pat.test(text)) return true;
      }
    }
  }
  return false;
}

/**
 * True when `url` (raw or percent-decoded) appears to contain a known API key/token prefix or a
 * registered turn/vault secret.
 */
export function hasSecretInUrl(url: string, redactor?: BrowserRedactor): boolean {
  if (redactor?.containsSecretInUrl(url)) return true;
  if (hasVendorPrefixSecret(url)) return true;
  if (url.includes('%')) {
    try {
      const decoded = decodeURIComponent(url);
      if (decoded !== url && hasVendorPrefixSecret(decoded)) return true;
    } catch {
      // Ignore malformed percent-escapes and inspect the raw string.
    }
  }
  return false;
}
