/**
 * Frozen pre-optimization Path 10 baseline (exact behavior at commit `813c9ef153`, before
 * Aho-Corasick multi-pattern candidate filtering in `BrowserRedactor`, `hasSecretInUrl`, and
 * guarded summary secret redaction in `redactSummarySecrets`).
 *
 * Used by `scripts/perf/paths/10-digger-redaction.ts` and `scripts/perf/tests/10-digger-redaction.test.ts`
 * so reproducible before/after benchmarks and equivalence checks compare the actual integrated
 * `@whombat/digger` implementation against the original baseline.
 */
import { VAULT_SCRUBBED, vaultSecretForms } from '@whombat/core';
import { REDACTED_MARKER, REDACTION_UNAVAILABLE } from '@whombat/digger/browser/redaction';

const MAX_REGISTERED_SECRETS = 128;
const DEFAULT_WALK_MAX_DEPTH = 32;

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

export class BrowserRedactorBaseline {
  readonly #entries = new Map<string, SecretEntry>();
  #cachedForms: string[] | null = null;
  #cachedUrlForms: string[] | null = null;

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
      for (const f of vaultSecretForms(v, options.username)) {
        if (f) formSet.add(f);
      }
      for (const f of extraJsonForms(v)) {
        if (f) formSet.add(f);
      }
    };
    addForms(value);
    if (normalized && normalized !== value) addForms(normalized);
    const compact = normalized.replace(/[\s-]+/g, '');
    if (compact && compact !== normalized && compact.length >= 4) {
      formSet.add(compact);
    }

    const forms = [...formSet].sort((a, b) => b.length - a.length);
    const blockInUrls = options.blockInUrls ?? value.length >= 6;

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

  redactText(text: string): string {
    if (typeof text !== 'string' || !text) return text;
    try {
      let out = text;
      for (const form of this.#allForms()) {
        if (out.includes(form)) {
          out = out.split(form).join(VAULT_SCRUBBED);
        }
      }
      for (const pattern of VENDOR_PREFIX_PATTERNS) {
        pattern.lastIndex = 0;
        out = out.replace(pattern, REDACTED_MARKER);
      }
      for (const [pattern, replacement] of STRUCTURAL_PATTERNS) {
        pattern.lastIndex = 0;
        out = out.replace(pattern, replacement);
      }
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

  redactError(err: unknown, fallback: string): string {
    const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    const message = raw.trim() || fallback;
    return this.redactText(message);
  }
}

export function hasSecretInUrlBaseline(url: string, redactor?: BrowserRedactorBaseline): boolean {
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

const SUMMARY_REDACTED = '[REDACTED]';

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

const SUMMARY_AUTH_HEADER_RE =
  /\b((?:proxy-)?authorization\\?["']?\s*[:=]\s*\\?["']?\s*(?:(?:bearer|basic|token|digest|bot|apikey|key)\s+)?)([^\s"'`,;\\]+)/gi;
const SUMMARY_COOKIE_HEADER_RE = /\b((?:set-)?cookie\\?["']?\s*:\s*\\?["']?\s*)([\w.-]+=[^\n"'`\\]*)/gi;
const SUMMARY_AUTH_SCHEME_RE = /\b(bearer|basic)(\s+)([A-Za-z0-9._~+/=:-]{6,})/gi;
const SUMMARY_SECRET_WORDS =
  'password|passwd|passphrase|pwd|secret|token|api[ _-]?key|apikey|access[ _-]?key|private[ _-]?key|wachtwoord';
const SUMMARY_SECRET_STATEMENT_RE = new RegExp(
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

const URL_IN_TEXT_RE_BASELINE = /\b[a-z][a-z0-9+.-]{1,30}:\/\/[^\s<>"'`]+/gi;
const SECRET_URL_PARAM_RE_BASELINE =
  /^(?:x-amz-[\w-]*|x-goog-[\w-]*|[\w.-]*token|[\w.-]*secret|[\w.-]*signature|sig|[\w.-]*passw(?:or)?d|pwd|pass|(?:x-)?api[_-]?key|(?:access|secret|private|client|subscription)[_-]?key|key|code|auth|credentials?|jwt|session|sessionid|sessid|phpsessid|jsessionid|sid)$/i;
const URL_PARAM_RE_BASELINE = /([?&#;])([^=&#;?\s]+)=([^&#;\s]*)/g;
const TRAILING_PUNCTUATION_RE_BASELINE = /[.,:!?)\]}>]+$/;
const SECRET_PATH_KEY_RE_BASELINE =
  /^(?:reset|reset[-_]?password|password[-_]?reset|forgot[-_]?password|set[-_]?password|recover|recovery|verify|verification|verify[-_]?email|confirm|confirmation|confirm[-_]?email|activate|activation|invite|invites|invitation|invitations|accept[-_]?invite|join|magic|magic[-_]?link|magic[-_]?login|login|signin|sign[-_]?in|unsubscribe|token|tokens|claim)$/i;
const SHORT_CODE_PATH_KEY_RE_BASELINE =
  /^(?:reset|reset[-_]?password|password[-_]?reset|forgot[-_]?password|set[-_]?password|verify|verification|verify[-_]?email|confirm|confirmation|confirm[-_]?email|activate|activation|invite|invites|invitation|invitations|accept[-_]?invite|magic|magic[-_]?link|magic[-_]?login|unsubscribe)$/i;
const WEBHOOK_PATH_KEY_RE_BASELINE = /^(?:webhook|webhooks|hook|hooks)$/i;
const PLAIN_PATH_WORDS_BASELINE = new Set(
  (
    'accept accepted decline declined cancel confirm confirmed confirmation verify verified reset password ' +
    'passwords email emails account accounts request requests resend success sent complete completed expired ' +
    'invalid error failed pending status start update change new create settings profile members member people ' +
    'users teams group groups organization organisation workspace project projects callback redirect continue ' +
    'mobile device phone link links manage preferences landing index details review'
  ).split(' '),
);

function isTokenSegmentBaseline(segment: string): boolean {
  return (
    segment.length >= 16 &&
    /^[A-Za-z0-9._~%=-]+$/.test(segment) &&
    /\d/.test(segment) &&
    /[A-Za-z]/.test(segment) &&
    !/\.[A-Za-z]{2,5}$/.test(segment)
  );
}

function isShortCodeSegmentBaseline(segment: string): boolean {
  if (segment.length < 6 || !/^[A-Za-z0-9_~%=-]+$/.test(segment)) return false;
  if (/\d/.test(segment) || /[A-Z]/.test(segment.slice(1))) return true;
  return /^[a-z]+$/i.test(segment) && !PLAIN_PATH_WORDS_BASELINE.has(segment.toLowerCase());
}

function isWebhookSecretSegmentBaseline(segment: string): boolean {
  if (!/^[A-Za-z0-9_~%=-]+$/.test(segment) || /^\d+$/.test(segment)) return false;
  if (segment.length >= 24 && /^[A-Za-z0-9]+$/.test(segment)) return true;
  return (
    segment.length >= 6 &&
    /[A-Za-z]/.test(segment) &&
    (/\d/.test(segment) || /[A-Z]/.test(segment.slice(1))) &&
    !/^[a-z]+(?:-[a-z]+)+$/i.test(segment)
  );
}

function redactUrlPathBaseline(host: string, path: string): string {
  if (path.length <= 1) return path;
  const segments = path.split('/');
  const hostName = host.toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  let afterKey = false;
  let afterShortCodeKey = false;
  let afterWebhookKey = false;
  for (let i = 1; i < segments.length; i += 1) {
    const segment = segments[i] as string;
    if (SECRET_PATH_KEY_RE_BASELINE.test(segment)) {
      afterKey = true;
      if (SHORT_CODE_PATH_KEY_RE_BASELINE.test(segment)) afterShortCodeKey = true;
    } else if (WEBHOOK_PATH_KEY_RE_BASELINE.test(segment)) {
      afterWebhookKey = true;
    } else if (
      (afterKey && isTokenSegmentBaseline(segment)) ||
      (afterShortCodeKey && isShortCodeSegmentBaseline(segment)) ||
      (afterWebhookKey && isWebhookSecretSegmentBaseline(segment))
    ) {
      segments[i] = SUMMARY_REDACTED;
    }
  }
  if (/^hooks\.slack(?:-gov)?\.com$/.test(hostName)) {
    const last = segments.length - 1;
    if (last > 1 && /^(?!\d+$)[A-Za-z0-9]{8,}$/.test(segments[last] as string))
      segments[last] = SUMMARY_REDACTED;
  }
  if (/^(?:canary\.|ptb\.|www\.)?discord(?:app)?\.com$/.test(hostName)) {
    const hooks = segments.indexOf('webhooks');
    if (hooks > 0 && /^\d+$/.test(segments[hooks + 1] ?? '') && (segments[hooks + 2] ?? '').length >= 8) {
      segments[hooks + 2] = SUMMARY_REDACTED;
    }
  }
  if (hostName === 'api.telegram.org') {
    for (let i = 1; i < segments.length; i += 1) {
      segments[i] = (segments[i] as string).replace(
        /^bot(\d+):(?!\[REDACTED)\S+$/,
        `bot$1:${SUMMARY_REDACTED}`,
      );
    }
  }
  return segments.join('/');
}

function decodedParamNameBaseline(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function splitTrailingPunctuationBaseline(url: string): [string, string] {
  let end = url.length;
  while (
    end > 0 &&
    !url.endsWith(SUMMARY_REDACTED, end) &&
    TRAILING_PUNCTUATION_RE_BASELINE.test(url.charAt(end - 1))
  ) {
    end -= 1;
  }
  return [url.slice(0, end), url.slice(end)];
}

function redactUrlBaseline(link: string): string {
  const [url, trailingText] = splitTrailingPunctuationBaseline(link);
  const schemeEnd = url.indexOf('://') + 3;
  const rest = url.slice(schemeEnd);
  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd >= 0 ? rest.slice(0, authorityEnd) : rest;
  let afterAuthority = authorityEnd >= 0 ? rest.slice(authorityEnd) : '';

  const at = authority.lastIndexOf('@');
  const host = at >= 0 ? authority.slice(at + 1) : authority;
  const userinfo = at >= 0 ? authority.slice(0, at) : '';
  const safeAuthority = at >= 0 && userinfo !== SUMMARY_REDACTED ? `${SUMMARY_REDACTED}@${host}` : authority;

  const queryStart = afterAuthority.search(/[?#]/);
  const path = queryStart >= 0 ? afterAuthority.slice(0, queryStart) : afterAuthority;
  if (queryStart >= 0) {
    const query = afterAuthority
      .slice(queryStart)
      .replace(
        /#(!?)(\/[^?#&]*)/,
        (_match, bang: string, route: string) => `#${bang}${redactUrlPathBaseline(host, route)}`,
      )
      .replace(URL_PARAM_RE_BASELINE, (match, sep, name, value) => {
        if (
          !value ||
          value.startsWith(SUMMARY_REDACTED) ||
          !SECRET_URL_PARAM_RE_BASELINE.test(decodedParamNameBaseline(name))
        ) {
          return match;
        }
        const trailing = TRAILING_PUNCTUATION_RE_BASELINE.exec(value)?.[0] ?? '';
        if (trailing.length === value.length) return match;
        return `${sep}${name}=${SUMMARY_REDACTED}${trailing}`;
      });
    afterAuthority = `${redactUrlPathBaseline(host, path)}${query}`;
  } else {
    afterAuthority = redactUrlPathBaseline(host, path);
  }
  return `${url.slice(0, schemeEnd)}${safeAuthority}${afterAuthority}${trailingText}`;
}

export function redactUrlCredentialsBaseline(text: string): string {
  if (!text.includes('://')) return text;
  return text.replace(URL_IN_TEXT_RE_BASELINE, redactUrlBaseline);
}

export function redactSummarySecretsBaseline(text: string): string {
  let out = redactUrlCredentialsBaseline(text);
  out = out.replace(SUMMARY_AUTH_HEADER_RE, (match, prefix: string, value: string) =>
    value.startsWith('[REDACTED') ? match : `${prefix}${SUMMARY_REDACTED}`,
  );
  out = out.replace(SUMMARY_COOKIE_HEADER_RE, (_match, prefix: string) => `${prefix}${SUMMARY_REDACTED}`);
  out = out.replace(SUMMARY_AUTH_SCHEME_RE, (match, scheme: string, space: string, value: string) =>
    looksLikeCredential(value) ? `${scheme}${space}${SUMMARY_REDACTED}` : match,
  );
  for (const pattern of SUMMARY_SECRET_PATTERNS) out = out.replace(pattern, SUMMARY_REDACTED);
  return out.replace(SUMMARY_SECRET_STATEMENT_RE, (match, ...groups: unknown[]) => {
    const quoted = groups.slice(0, 4).find((g): g is string => typeof g === 'string');
    const value = quoted ?? (typeof groups[4] === 'string' ? groups[4].replace(/[.,]$/, '') : '');
    if (!value || isPlaceholderValue(value)) return match;
    const at = match.lastIndexOf(value);
    return `${match.slice(0, at)}${SUMMARY_REDACTED}${match.slice(at + value.length)}`;
  });
}
