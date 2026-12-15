/**
 * High-speed Digger Browser & Summary Redaction prototypes.
 *
 * Variant 10a (`BrowserRedactorFast`):
 * - Compact Aho-Corasick multi-pattern DFA for registered secrets (with exact marker-overlap
 *   candidate inclusion so replacements emerging around `VAULT_SCRUBBED` are never missed) and
 *   exact mandatory literal prefix triggers for all built-in vendor, structural, and assignment
 *   patterns (zero punctuation heuristics — catches zero-punctuation keys like `AIza`, `AKIA`,
 *   `gAAAA`, `GR1348941`).
 * - Feeds each AX node string directly into the AC walker starting at `state = 0` (zero `\0`
 *   concatenation, zero cross-node false matches).
 * - Preserves longest-first + registration-order tie-breaking, encoded variants, 128-secret
 *   eviction, `clear()`, object-key redaction, depth cap, fail-closed `REDACTION_UNAVAILABLE`,
 *   and `containsSecretInUrl` (`blockInUrls` & length >= 6).
 *
 * Variant 10b (`redactSummarySecretsFast`):
 * - Strict stage-ordered summary redaction with sound per-stage AC / literal triggers and
 *   single-pass jump-to-hit builders preserving 100% byte-for-byte parity and `[REDACTED]`
 *   idempotency.
 */

import { VAULT_SCRUBBED, vaultSecretForms } from '@whombat/core';
import { REDACTED_MARKER, REDACTION_UNAVAILABLE } from '@whombat/digger/browser/redaction';
import { redactUrlCredentials } from '@whombat/digger/compress/prompt';

const MAX_REGISTERED_SECRETS = 128;
const DEFAULT_WALK_MAX_DEPTH = 32;
const SUMMARY_REDACTED = '[REDACTED]';

/* Compact Aho-Corasick DFA ---------------------------------------------------------------------- */

interface AcPatternMeta {
  readonly id: number;
  readonly length: number;
}

class AcAutomaton {
  readonly #asciiNext: Int32Array;
  readonly #unicodeNext: (Map<number, number> | undefined)[];
  readonly #fail: Int32Array;
  readonly #outputs: (readonly AcPatternMeta[] | undefined)[];
  readonly #ci: boolean;

  constructor(patterns: readonly { text: string; id: number }[], caseInsensitiveAscii = false) {
    this.#ci = caseInsensitiveAscii;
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
          if (code < 128) (asciiRows[state] as Int32Array)[code] = next;
          else {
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
    if (unicodeRows[0]) for (const nxt of unicodeRows[0].values()) queue.push(nxt);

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
          if (fOut?.length)
            rawOutputs[nxt] = rawOutputs[nxt]
              ? [...(rawOutputs[nxt] as AcPatternMeta[]), ...fOut]
              : [...fOut];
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
          if (fOut?.length)
            rawOutputs[nxt] = rawOutputs[nxt]
              ? [...(rawOutputs[nxt] as AcPatternMeta[]), ...fOut]
              : [...fOut];
          queue.push(nxt);
        }
      }
    }

    const flat = new Int32Array(numStates * 128);
    for (let s = 0; s < numStates; s++) flat.set(asciiRows[s] as Int32Array, s * 128);
    this.#asciiNext = flat;
    this.#unicodeNext = unicodeRows;
    this.#fail = fail;
    this.#outputs = rawOutputs;
  }

  scan(text: string, onMatch: (id: number, endExclusive: number, length: number) => void): void {
    const ascii = this.#asciiNext;
    const unicode = this.#unicodeNext;
    const fail = this.#fail;
    const outputs = this.#outputs;
    const ci = this.#ci;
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

  hasAny(text: string, predicate?: (id: number) => boolean): boolean {
    const ascii = this.#asciiNext;
    const unicode = this.#unicodeNext;
    const fail = this.#fail;
    const outputs = this.#outputs;
    const ci = this.#ci;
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
        if (!predicate) return true;
        for (let k = 0; k < outs.length; k++) if (predicate((outs[k] as AcPatternMeta).id)) return true;
      }
    }
    return false;
  }
}

/* Built-in BrowserRedactor patterns & exact literal triggers ------------------------------------ */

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
  [
    /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^:\s/]*:)([^@\s]+)(@)/gi,
    `$1${REDACTED_MARKER}$3`,
  ],
  [/((?:https?|wss?|git|ssh|ftp|ftps|sftp):\/\/)([^\s:@/"']{8,})(@[^\s]+)/gi, `$1${REDACTED_MARKER}$3`],
  [
    /((?:https?|wss?|git|ssh|ftp|ftps|sftp):\/\/[^:\s/@"']+:)([^@\s/"']+)(@[^\s]+)/gi,
    `$1${REDACTED_MARKER}$3`,
  ],
  [/(?<![A-Za-z0-9_])(bot)?(\d{8,}):([-A-Za-z0-9_]{30,})/g, `$1$2:${REDACTED_MARKER}`],
];

const ASSIGNMENT_CONFIG_LITERALS = new Set(['true', 'false', 'yes', 'no', 'on', 'off', 'null', 'none']);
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

function overlapsMarker(form: string, marker: string): boolean {
  if (marker.includes(form) || form.includes(marker)) return true;
  const maxOverlap = Math.min(form.length, marker.length) - 1;
  for (let k = 1; k <= maxOverlap; k++) {
    if (form.endsWith(marker.slice(0, k)) || marker.endsWith(form.slice(0, k))) return true;
  }
  return false;
}

interface SecretEntry {
  readonly raw: string;
  readonly forms: readonly string[];
  readonly blockInUrls: boolean;
}

interface CompiledSecretIndex {
  readonly forms: readonly string[];
  readonly ac: AcAutomaton;
  readonly markerOverlapIndices: readonly number[];
  readonly urlBlockedFlags: Uint8Array;
  readonly hasAnyUrlForm: boolean;
}

/** Drop-in high-speed replacement for `BrowserRedactor` (Variant 10a). */
export class BrowserRedactorFast {
  readonly #entries = new Map<string, SecretEntry>();
  #compiled: CompiledSecretIndex | null = null;

  constructor(turnSecrets?: readonly string[]) {
    if (turnSecrets) this.registerTurnSecrets(turnSecrets);
  }

  registerSecret(value: string, options: { username?: string | null; blockInUrls?: boolean } = {}): void {
    if (typeof value !== 'string' || !value) return;
    const normalized = value.replace(/[\r\n]/g, '');
    const formSet = new Set<string>();
    const addForms = (v: string) => {
      if (!v) return;
      formSet.add(v);
      for (const f of vaultSecretForms(v, options.username)) if (f) formSet.add(f);
      for (const f of extraJsonForms(v)) if (f) formSet.add(f);
    };
    addForms(value);
    if (normalized && normalized !== value) addForms(normalized);
    const compact = normalized.replace(/[\s-]+/g, '');
    if (compact && compact !== normalized && compact.length >= 4) formSet.add(compact);

    const forms = [...formSet].sort((a, b) => b.length - a.length);
    const blockInUrls = options.blockInUrls ?? value.length >= 6;
    this.#entries.delete(value);
    this.#entries.set(value, { raw: value, forms, blockInUrls });
    while (this.#entries.size > MAX_REGISTERED_SECRETS) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
    this.#compiled = null;
  }

  registerTurnSecrets(secrets: readonly string[]): void {
    for (const secret of secrets) {
      if (typeof secret === 'string' && secret.length > 0) {
        this.registerSecret(secret, { blockInUrls: secret.length >= 6 });
      }
    }
  }

  get size(): number {
    return this.#entries.size;
  }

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
    const urlBlockedFlags = new Uint8Array(forms.length);
    const markerOverlapIndices: number[] = [];
    const acEntries: { text: string; id: number }[] = new Array(forms.length);
    let hasAnyUrlForm = false;

    for (let i = 0; i < forms.length; i++) {
      const f = forms[i] as string;
      acEntries[i] = { text: f, id: i };
      if (formMap.get(f)) {
        urlBlockedFlags[i] = 1;
        hasAnyUrlForm = true;
      }
      if (overlapsMarker(f, VAULT_SCRUBBED)) markerOverlapIndices.push(i);
    }

    this.#compiled = {
      forms,
      ac: new AcAutomaton(acEntries, false),
      markerOverlapIndices,
      urlBlockedFlags,
      hasAnyUrlForm,
    };
    return this.#compiled;
  }

  containsSecretInUrl(url: string): boolean {
    const idx = this.#index();
    if (!idx?.hasAnyUrlForm) return false;
    const flags = idx.urlBlockedFlags;
    const pred = (id: number) => flags[id] === 1;
    if (idx.ac.hasAny(url, pred)) return true;
    try {
      const decoded = decodeURIComponent(url);
      if (decoded !== url && idx.ac.hasAny(decoded, pred)) return true;
    } catch {
      // Malformed percent escape: raw check already performed.
    }
    return false;
  }

  redactText(text: string): string {
    if (typeof text !== 'string' || !text) return text;
    try {
      let out = text;

      // Stage 1: Registered Vault & turn secrets via AC discovery + marker-overlap replay.
      const idx = this.#index();
      if (idx !== null) {
        let hitSet: Set<number> | null = null;
        idx.ac.scan(out, (id) => {
          hitSet ??= new Set<number>();
          hitSet.add(id);
        });
        if (hitSet !== null) {
          const candidates = hitSet as Set<number>;
          for (const m of idx.markerOverlapIndices) candidates.add(m);
          const ordered = [...candidates].sort((a, b) => a - b);
          for (const id of ordered) {
            const form = idx.forms[id] as string;
            if (out.includes(form)) out = out.split(form).join(VAULT_SCRUBBED);
          }
        }
      }

      // Single-pass trigger scan for Stages 2, 3, and 4 on `out`.
      let vendorLo = 0;
      let vendorHi = 0;
      let structMask = 0;
      let hasAssignKeyword = false;
      BUILTIN_AC.scan(out, (id) => {
        if (id < 32) vendorLo |= 1 << id;
        else if (id < 64) vendorHi |= 1 << (id - 32);
        else if (id < ASSIGN_KEYWORD_ID) structMask |= 1 << (id - STRUCT_ID_BASE);
        else hasAssignKeyword = true;
      });

      let hasDigitColon = false;
      let hasQuote = false;
      let hasColon = false;
      let hasEq = false;
      for (let i = 0; i < out.length; i++) {
        const c = out.charCodeAt(i);
        if (c === 58) {
          hasColon = true;
          if (!hasDigitColon && i > 0) {
            const prev = out.charCodeAt(i - 1);
            if (prev >= 48 && prev <= 57) hasDigitColon = true;
          }
        } else if (c === 34) hasQuote = true;
        else if (c === 61) hasEq = true;
      }
      if (hasDigitColon) structMask |= 1 << 10;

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

  redactError(err: unknown, fallback: string): string {
    const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    return this.redactText(raw.trim() || fallback);
  }
}

/* Variant 10b: Ordered per-stage guarded redactSummarySecrets ----------------------------------- */

const SUMMARY_SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|(?:[A-Za-z0-9+/=\s]|\\[nr])*)/g,
  /\bsk-(?:ant|proj|live|test)-[A-Za-z0-9_-]{12,}/g,
  /\bsk-(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g,
  /\bBSA[A-Za-z0-9_-]{16,}\b/g,
];

const SUMMARY_AUTH_HEADER_G =
  /\b((?:proxy-)?authorization\\?["']?\s*[:=]\s*\\?["']?\s*(?:(?:bearer|basic|token|digest|bot|apikey|key)\s+)?)([^\s"'`,;\\]+)/gi;
const SUMMARY_COOKIE_HEADER_G = /\b((?:set-)?cookie\\?["']?\s*:\s*\\?["']?\s*)([\w.-]+=[^\n"'`\\]*)/gi;
const SUMMARY_AUTH_SCHEME_G = /\b(bearer|basic)(\s+)([A-Za-z0-9._~+/=:-]{6,})/gi;
const SUMMARY_SECRET_WORDS =
  'password|passwd|passphrase|pwd|secret|token|api[ _-]?key|apikey|access[ _-]?key|private[ _-]?key|wachtwoord';
const SUMMARY_SECRET_STATEMENT_G = new RegExp(
  String.raw`(?<![A-Za-z0-9])(?:${SUMMARY_SECRET_WORDS})(?:_[A-Za-z0-9]+)?(?![A-Za-z0-9])(?:\\?["'])?` +
    String.raw`(?:\s+(?:for|of|on|van|voor|op)(?:\s+[^\s:=]{1,40}){1,3}?)?` +
    String.raw`(?:\s*[:=]\s*|\s+(?:is|was)(?:\s+(?:now|still|nu|nog))?:?\s+)` +
    String.raw`(?:"([^"\n]{1,4000})"|'([^'\n]{1,4000})'|` +
    '`([^`\\n]{1,4000})`' +
    String.raw`|\\"([^"\\\n]{1,4000})\\"|([^\s"'` +
    '`' +
    String.raw`,;&<>\\]{3,}))`,
  'gi',
);

const NOT_A_SECRET_VALUE = new Set(
  (
    'a an the in on at of for from to by with and or not no none null nil undefined true false yes ' +
    'empty blank missing required optional invalid valid wrong correct incorrect expired revoked set unset ' +
    'changed updated stored saved kept used needed ready gone working accepted rejected same different ' +
    'new old weak strong here there below above ok okay fine also still now unknown hidden masked redacted ' +
    'bearer basic oauth jwt ' +
    'het de een niet geen nog nu leeg fout goed verlopen ingesteld gewijzigd opgeslagen hier daar ook nieuw oud'
  ).split(' '),
);

function isPlaceholderValue(value: string): boolean {
  if (value.startsWith('[REDACTED') || /^[$%{<(*•]/.test(value) || /\*{3,}|•{3,}|^x{3,}$/i.test(value))
    return true;
  return NOT_A_SECRET_VALUE.has(value.toLowerCase().replace(/[.,:!?]+$/, ''));
}

function looksLikeCredential(value: string): boolean {
  if (value.length >= 20 || /[\d=+/]/.test(value)) return true;
  return /[a-z]/.test(value) && /[A-Z]/.test(value.slice(1));
}

/** Single native C++ prefix probe covering all 9 `SUMMARY_SECRET_PATTERNS` + header/scheme keywords. */
const SUMMARY_FAST_PROBE_RE =
  /-----BEGIN |\b(?:sk-(?:ant|proj|live|test)-|sk-|gh[pousr]_|github_pat_|AKIA|ASIA|AIza|xox[abeprs]-|BSA)|\b(?:authorization|cookie|bearer|basic)\b/gi;

const MASK_AUTH_HDR = 1 << 9;
const MASK_COOKIE_HDR = 1 << 10;
const MASK_AUTH_SCHEME = 1 << 11;

function probeSummaryStages(text: string): number {
  let mask = 0;
  SUMMARY_FAST_PROBE_RE.lastIndex = 0;
  for (let m = SUMMARY_FAST_PROBE_RE.exec(text); m !== null; m = SUMMARY_FAST_PROBE_RE.exec(text)) {
    const hit = m[0];
    const c0 = hit.charCodeAt(0);
    if (c0 === 45) {
      if (hit === '-----BEGIN ') mask |= 1 << 0;
    } else if (c0 === 115 && hit.startsWith('sk-')) {
      if (hit.length > 3) mask |= (1 << 1) | (1 << 2);
      else mask |= 1 << 2;
    } else if (c0 === 103) {
      if (hit === 'github_pat_') mask |= 1 << 4;
      else if (hit.length === 4 && hit.charCodeAt(3) === 95) mask |= 1 << 3;
    } else if (c0 === 65) {
      if (hit === 'AKIA' || hit === 'ASIA') mask |= 1 << 5;
      else if (hit === 'AIza') mask |= 1 << 6;
      else mask |= MASK_AUTH_HDR;
    } else if (c0 === 120 && hit.startsWith('xox')) {
      mask |= 1 << 7;
    } else if (c0 === 66 && hit === 'BSA') {
      mask |= 1 << 8;
    } else {
      const low = hit.toLowerCase();
      if (low === 'authorization') mask |= MASK_AUTH_HDR;
      else if (low === 'cookie') mask |= MASK_COOKIE_HDR;
      else if (low === 'bearer' || low === 'basic') mask |= MASK_AUTH_SCHEME;
    }
  }
  return mask;
}

/** Drop-in high-speed replacement for `redactSummarySecrets` (Variant 10b). */
export function redactSummarySecretsFast(text: string): string {
  if (!text) return text;
  let out = text.includes('://') ? redactUrlCredentials(text) : text;

  const mask = probeSummaryStages(out);

  if ((mask & MASK_AUTH_HDR) !== 0) {
    out = out.replace(SUMMARY_AUTH_HEADER_G, (match, prefix: string, value: string) =>
      value.startsWith('[REDACTED') ? match : `${prefix}${SUMMARY_REDACTED}`,
    );
  }
  if ((mask & MASK_COOKIE_HDR) !== 0) {
    out = out.replace(SUMMARY_COOKIE_HEADER_G, (_match, prefix: string) => `${prefix}${SUMMARY_REDACTED}`);
  }
  if ((mask & MASK_AUTH_SCHEME) !== 0) {
    out = out.replace(SUMMARY_AUTH_SCHEME_G, (match, scheme: string, space: string, value: string) =>
      looksLikeCredential(value) ? `${scheme}${space}${SUMMARY_REDACTED}` : match,
    );
  }
  const secretMask = mask & 0x1ff;
  if (secretMask !== 0) {
    for (let i = 0; i < SUMMARY_SECRET_PATTERNS.length; i++) {
      if ((secretMask & (1 << i)) !== 0) {
        out = out.replace(SUMMARY_SECRET_PATTERNS[i] as RegExp, SUMMARY_REDACTED);
      }
    }
  }
  return out.replace(
    SUMMARY_SECRET_STATEMENT_G,
    (match, g1?: string, g2?: string, g3?: string, g4?: string, g5?: string) => {
      const quoted = g1 ?? g2 ?? g3 ?? g4;
      const value = quoted ?? (typeof g5 === 'string' ? g5.replace(/[.,]$/, '') : '');
      if (!value || isPlaceholderValue(value)) return match;
      const at = match.lastIndexOf(value);
      return `${match.slice(0, at)}${SUMMARY_REDACTED}${match.slice(at + value.length)}`;
    },
  );
}
