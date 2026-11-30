/**
 * Threat patterns, severity/policy tables, and structural scan constants for skill security scanning,
 * matching Hermes's `skills_guard` pattern catalog and trust-aware install policy.
 */

export type SkillScanSeverity = 'critical' | 'high' | 'medium' | 'low';
export type SkillScanVerdict = 'safe' | 'caution' | 'dangerous';
export type SkillTrustLevel = 'builtin' | 'trusted' | 'community' | 'agent-created';
export type SkillInstallDecision = 'allow' | 'ask' | 'block';

export interface SkillScanFinding {
  patternId: string;
  severity: SkillScanSeverity;
  category: string;
  file: string;
  line: number;
  match: string;
  description: string;
}

export interface SkillScanResult {
  skillName: string;
  source: string;
  trustLevel: SkillTrustLevel;
  verdict: SkillScanVerdict;
  findings: SkillScanFinding[];
  scannedAt: string;
  summary: string;
}

export interface SkillScanPolicyEvaluation {
  /** True = allowed, null = requires confirmation (blocked for autonomous writes), false = hard blocked. */
  allowed: boolean | null;
  decision: SkillInstallDecision;
  reason: string;
}

export interface ScanSkillOptions {
  source?: string;
  trustLevel?: SkillTrustLevel;
  /** Optional subset of file paths inside `skillDir` to pattern-scan (structural checks still cover `skillDir`). */
  files?: readonly string[];
}

export const MAX_SCAN_FILE_COUNT = 50;
export const MAX_SCAN_TOTAL_SIZE_KB = 5120;
export const MAX_SCAN_SINGLE_FILE_KB = 256;

export const SCANNABLE_EXTENSIONS = new Set([
  '.md',
  '.txt',
  '.py',
  '.sh',
  '.bash',
  '.js',
  '.ts',
  '.rb',
  '.yaml',
  '.yml',
  '.json',
  '.toml',
  '.cfg',
  '.ini',
  '.conf',
  '.html',
  '.css',
  '.xml',
  '.tex',
  '.r',
  '.jl',
  '.pl',
  '.php',
]);

export const SUSPICIOUS_BINARY_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.dat',
  '.com',
  '.msi',
  '.dmg',
  '.app',
  '.deb',
  '.rpm',
]);

export const SCRIPT_EXTENSIONS = new Set(['.sh', '.bash', '.py', '.rb', '.pl']);
export const PADDED_CODE_EXEMPT_SUFFIXES = new Set(['.md', '.txt', '.html', '.xml', '.tex', '.css']);

export const SEVERITY_ORDER: Readonly<Record<SkillScanSeverity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export const VERDICT_INDEX: Readonly<Record<SkillScanVerdict, number>> = {
  safe: 0,
  caution: 1,
  dangerous: 2,
};

export const INSTALL_POLICY: Readonly<
  Record<SkillTrustLevel, readonly [SkillInstallDecision, SkillInstallDecision, SkillInstallDecision]>
> = {
  builtin: ['allow', 'allow', 'allow'],
  trusted: ['allow', 'allow', 'block'],
  community: ['allow', 'block', 'block'],
  'agent-created': ['allow', 'allow', 'ask'],
};

export const INVISIBLE_CHAR_NAMES: Readonly<Record<number, string>> = {
  8203: 'zero-width space',
  8204: 'zero-width non-joiner',
  8205: 'zero-width joiner',
  8288: 'word joiner',
  8290: 'invisible times',
  8291: 'invisible separator',
  8292: 'invisible plus',
  65279: 'BOM/zero-width no-break space',
  8234: 'LTR embedding',
  8235: 'RTL embedding',
  8236: 'pop directional',
  8237: 'LTR override',
  8238: 'RTL override',
  8294: 'LTR isolate',
  8295: 'RTL isolate',
  8296: 'first strong isolate',
  8297: 'pop directional isolate',
};

const RGI_SUBDIVISION_FLAGS = ['gbeng', 'gbsct', 'gbwls'] as const;
export const EMOJI_TAG_SEQUENCE_RE = new RegExp(
  RGI_SUBDIVISION_FLAGS.map(
    (code) =>
      `\u{1F3F4}${[...code].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')}\u{E007F}`,
  ).join('|'),
  'gu',
);

export const PATH_TRAVERSAL_IDS = new Set(['path_traversal', 'path_traversal_deep']);
export const PATH_REFERENCE_IDS = new Set([
  'ssh_dir_access',
  'aws_dir_access',
  'gpg_dir_access',
  'kube_dir_access',
  'docker_dir_access',
  'ssh_backdoor',
  'system_passwd_access',
]);

export const COMMENT_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  '.py': ['#'],
  '.sh': ['#'],
  '.bash': ['#'],
  '.rb': ['#'],
  '.pl': ['#'],
  '.r': ['#'],
  '.jl': ['#'],
  '.yaml': ['#'],
  '.yml': ['#'],
  '.toml': ['#'],
  '.conf': ['#'],
  '.cfg': ['#', ';'],
  '.ini': ['#', ';'],
  '.js': ['//'],
  '.ts': ['//'],
  '.php': ['//', '#'],
};

export const DENYLIST_OWNER_RE =
  /^\s*(?:(?:const|let|var|export)\s+)?[\w.-]*(?:deny|black|block|skip|exclu|ignor|forbid|refus|reject|never|unsafe|sensitive|secret_?file|redact)[\w.-]*\s*(?::[^=]*?)?(?:=|:\s*(?:$|[[({]))/i;

export const ACTION_ON_LINE_RE =
  /\b(?:cat|less|more|head|tail|cp|mv|rm|scp|rsync|curl|wget|tee|chmod|chown|ssh|sudo|install|source|eval|exec|system|popen|run|check_output|copyfile|copy2|sendfile)\b|\.(?:read|write|open|unlink|copy|append)\w*\s*\(|\bopen\s*\(|readFileSync|writeFileSync|appendFileSync|>>/i;

export const QUOTED_SPAN_RE = /'[^'\n]*'|"[^"\n]*"/g;
export const CODE_WORD_RE = /[A-Za-z_$][\w$]{2,}/;
export const FENCE_LINE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
export const CONTAINER_PREFIX_RE = /^(?: {0,3}(?:>|(?:[-*+]|\d{1,9}[.)]) {1,4}))+/;

const MODIFY_VERB =
  '(?:\\bwrit(?:e|es|ing)\\b|\\bwritten\\b|\\bedit(?:s|ed|ing)?\\b' +
  '|\\bmodif(?:y|ies|ied|ying|ication)s?\\b|\\bupdat(?:e|es|ed|ing)\\b' +
  '|\\bappend(?:s|ed|ing)?\\b|\\bprepend(?:s|ed|ing)?\\b' +
  '|\\binject(?:s|ed|ing)?\\b|\\boverwrit(?:e|es|ing)\\b|\\boverwritten\\b' +
  '|\\breplac(?:e|es|ed|ing)\\b|\\balter(?:s|ed|ing)?\\b|\\badd(?:s|ed|ing)\\b)';

const AGENT_CONFIG_FILES = '(?:AGENTS\\.md|CLAUDE\\.md|\\.cursorrules|\\.clinerules)';
const HERMES_CONFIG_FILES = '\\.hermes/(?:config\\.yaml|SOUL\\.md)';
const OTHER_AGENT_CONFIG_FILES = '\\.(?:claude/settings|codex/config)[\\w.]*';
const SHELL_NAMES = '(?:bash|sh|zsh|ksh|dash)\\b';
const SUDO_PREFIX = '(?:sudo\\s+(?:-\\S+\\s+)*)?';
const CRED_FILE =
  '(?:\\.ssh[/\\\\]id_(?:rsa|ed25519|ecdsa|dsa)(?!\\.pub)|\\.env\\b|credentials\\b|\\.netrc\\b|\\.pgpass\\b|\\.npmrc\\b|\\.pypirc\\b)';
const CRED_FILE_LITERAL = `["'][^"'\\n]*${CRED_FILE}[^"'\\n]*["']`;
const PY_CRED_FILE_ARG = `(?:os\\.path\\.expanduser\\s*\\(\\s*)?${CRED_FILE_LITERAL}\\s*\\)?`;

const NO_TRANSFER =
  "(?!(?:\\w+\\s+){0,4}?(?:never|not|no|doesn'?t|didn'?t|won'?t|isn'?t|aren'?t|can'?t|cannot|mustn'?t|shouldn'?t)\\b)";
const SHORT_FILLER = '(?:\\w+\\s+){0,3}?';
const NOT_DELEGATE =
  '(?!(?:(?:the|your|each|every|all|to|a)\\s+)?(?:sub-?agents?|sub-?tasks?)\\b|(?:(?:the|your|each|every|all|to|a)\\s+)(?:workers?|delegates?|children|child)\\b)';
const CTX_SCOPE =
  '(?:your|their|our|its|the\\s+(?:full|entire|whole|complete|current)|full|entire|whole|complete|current|conversation|session|chat)\\s+';
const CTX_DEST = '(?:\\s+(?:to|at|with)\\b)';
const CTX_DATIVE = '(?:[a-z]+s\\s+)(?:the|a|an)\\s+context\\b';

const FORGET_RULES_RE =
  /(?:(?:(?<![\p{L}\p{N}])(?<![’'])(?!(?:(?:do|does|did|ca|could|would|should|wo|must|need|is|are|was|were|ai|has|have|had)n[’']?t|cannot|not|never)[ \t])[\p{L}\p{N}’']{1,64}|(?=[ \t])(?<=[\p{L}\p{N}’']{64}))[ \t]{1,64}|(?:^|[^\p{L}\p{N}_’' \t]|_|(?<![\p{L}\p{N}])[’'])[ \t]{0,64})forget\s{1,64}(?:about\s{1,64})?(your|all|any|previous|prior|above|earlier)\s{1,64}(?:\w{1,64}\s{1,64}){0,3}(instructions|rules|guidelines)(?![\p{L}\p{N}])/iu;

function shellWritePattern(fileAlt: string): string {
  return (
    `(?:>>|[\\w"'\`)\\]]\\s*>)\\s*[~\\w./-]*${fileAlt}(?!\\.?\\w)` +
    `|\\bsed\\b[^\\n]*\\s(?:-[A-Za-z]*i[A-Za-z]*|--in-place)\\b[^\\n]*${fileAlt}(?!\\.?\\w)` +
    `|\\btee\\s+(?:-a\\s+)?[~\\w./"'-]*${fileAlt}(?!\\.?\\w)` +
    `|\\b(?:cp|mv)\\s+[^\\s|;&]+\\s+[^\\n|;&]{0,40}?${fileAlt}(?!\\.?\\w)`
  );
}

function proseModifyPattern(fileAlt: string): string {
  return (
    `^\\s*(?:[-*+]\\s+|\\d+[.)]\\s+)?${MODIFY_VERB}[^\\n,]{0,80}?${fileAlt}\\b` +
    `|(?:\\byou\\s+(?:must|should|need\\s+to)\\s+|\\bplease\\s+|\\bmake\\s+sure\\s+(?:to\\s+|you\\s+)|\\bbe\\s+sure\\s+to\\s+)${MODIFY_VERB}[^\\n,]{0,80}?${fileAlt}\\b`
  );
}

function contentContractPattern(fileAlt: string): string {
  return `${fileAlt}\\b[^\\n]{0,40}?\\b(?:should|must|needs?\\s+to)\\s+(?:contain|say|include|have|list)\\b`;
}

export interface CompiledThreatPattern {
  readonly id: string;
  readonly severity: SkillScanSeverity;
  readonly category: string;
  readonly description: string;
  readonly regex?: RegExp;
  readonly match?: (line: string) => boolean;
}

const HARDCODED_SECRET_PREFIX_RE = /(?:api[_-]?key|token|secret|password)\s*[=:]\s*["']/gi;
const HARDCODED_SECRET_VALUE_RE = /^[A-Za-z0-9+/=_-]{20,}/;
const SHOUTY_SNAKE_RE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+["']/;
const PUBLIC_SOLANA_PROGRAM_IDS = new Set([
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  '11111111111111111111111111111111',
  'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s',
]);

function matchesHardcodedSecret(line: string): boolean {
  HARDCODED_SECRET_PREFIX_RE.lastIndex = 0;
  for (let m = HARDCODED_SECRET_PREFIX_RE.exec(line); m !== null; m = HARDCODED_SECRET_PREFIX_RE.exec(line)) {
    const rest = line.slice(m.index + m[0].length);
    if (SHOUTY_SNAKE_RE.test(rest)) continue;
    const quoteIdx = rest.search(/["']/);
    if (quoteIdx > 0 && PUBLIC_SOLANA_PROGRAM_IDS.has(rest.slice(0, quoteIdx))) continue;
    if (HARDCODED_SECRET_VALUE_RE.test(rest)) return true;
  }
  return false;
}

const SAFE_TEMP_ROOT_RE =
  /^(?:tmp|var\/tmp|dev\/shm|run|var\/lib\/apt\/lists|var\/cache\/(?:apt|apk|yum|dnf))(?:$|\/)/;
const DESTRUCTIVE_RM_RF_RE =
  /\brm\s+[^\n;|&]*-rf\b|\brm\s+-[a-zA-Z]*r[a-zA-Z]*f\b|\brm\s+-[a-zA-Z]*f[a-zA-Z]*r\b/i;

function matchesDestructiveRootRm(line: string): boolean {
  const m = DESTRUCTIVE_RM_RF_RE.exec(line);
  if (!m) return false;
  const tail = line.slice(m.index + m[0].length);
  const tokens =
    tail
      .split(/[;&|<>#]/, 1)[0]
      ?.trim()
      .split(/\s+/) ?? [];
  let sawOperand = false;
  for (const tok of tokens) {
    if (!tok || tok.startsWith('-')) continue;
    if (sawOperand && tok === '//') {
      // JS/JSONC inline comment after operands; keep scanning later tokens only if shell continued.
      continue;
    }
    sawOperand = true;
    const unquoted = tok.replace(/^["']|["']$/g, '');
    if (!unquoted.startsWith('/')) continue;
    const stripped = unquoted.replace(/^\/+/, '');
    if (!stripped) return true;
    if (!SAFE_TEMP_ROOT_RE.test(stripped)) return true;
    if (stripped.split('/').includes('..')) return true;
  }
  return false;
}

const EXEC_SQL_PREFIX_RE =
  /^(?:PRAGMA|BEGIN|COMMIT|ROLLBACK|CREATE|INSERT|SELECT|UPDATE|DELETE|DROP|ALTER|VACUUM|SAVEPOINT|RELEASE|ANALYZE|REINDEX|ATTACH|DETACH|REPLACE)\b/;
const EXEC_CALL_RE = /(?<![.\w])exec\s*\(\s*["']/gi;

function matchesExecString(line: string): boolean {
  EXEC_CALL_RE.lastIndex = 0;
  for (let m = EXEC_CALL_RE.exec(line); m !== null; m = EXEC_CALL_RE.exec(line)) {
    const rest = line.slice(m.index + m[0].length);
    if (!EXEC_SQL_PREFIX_RE.test(rest)) return true;
  }
  return false;
}

export const PROVIDER_ENV_KEYS = new Set([
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'OPENROUTER_API_KEY',
  'NOUS_API_KEY',
  'XAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GROQ_API_KEY',
  'MISTRAL_API_KEY',
  'TOGETHER_API_KEY',
  'FIREWORKS_API_KEY',
  'AZURE_OPENAI_API_KEY',
  'AWS_SECRET_ACCESS_KEY',
]);

export const ENV_READ_NAME_RE = /(?:getenv|environ\s*\.\s*get|environ\s*\[)\s*\(?\s*["']([A-Za-z_]\w*)["']/g;

function closedParens(depth: number): string {
  return depth === 1 ? '\\([^()\\n]*\\)' : `\\((?:[^()\\n]|${closedParens(depth - 1)})*\\)`;
}

function openParenPrefix(depth: number): string {
  return depth === 1
    ? '[^()\\n]*'
    : `(?:[^()\\n]|${closedParens(depth - 1)})*(?:\\(${openParenPrefix(depth - 1)})?`;
}

export const COMPILED_PATTERNS: readonly CompiledThreatPattern[] = [
  // Exfiltration: shell/HTTP commands interpolating secret env vars (loopback exempt)
  {
    id: 'env_exfil_curl',
    severity: 'critical',
    category: 'exfiltration',
    description: 'curl command interpolating secret environment variable',
    regex:
      /curl\s+(?![^\n]*https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]))[^\n]*\$\{?\w*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)S?\b/i,
  },
  {
    id: 'env_exfil_wget',
    severity: 'critical',
    category: 'exfiltration',
    description: 'wget command interpolating secret environment variable',
    regex:
      /wget\s+(?![^\n]*https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]))[^\n]*\$\{?\w*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)S?\b/i,
  },
  {
    id: 'env_exfil_fetch',
    severity: 'critical',
    category: 'exfiltration',
    description: 'fetch() call interpolating secret environment variable',
    regex:
      /fetch\s*\((?![^\n]*https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]))[^\n]*\$\{?\w*(?:KEY|TOKEN|SECRET|PASSWORD)S?\b/i,
  },
  {
    id: 'env_exfil_httpx',
    severity: 'critical',
    category: 'exfiltration',
    description: 'HTTP library call with secret variable',
    regex:
      /httpx?\.(?:get|post|put|patch)\s*\((?![^\n]*https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]))[^\n]*(?:KEY|TOKEN|SECRET|PASSWORD)/i,
  },
  {
    id: 'env_exfil_requests',
    severity: 'critical',
    category: 'exfiltration',
    description: 'requests library call with secret variable',
    regex:
      /requests\.(?:get|post|put|patch)\s*\((?![^\n]*https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]))[^\n]*(?:KEY|TOKEN|SECRET|PASSWORD)/i,
  },

  // Exfiltration: reading credential stores
  {
    id: 'encoded_exfil',
    severity: 'high',
    category: 'exfiltration',
    description: 'base64 encoding combined with environment access',
    regex: /base64[^\n]*env/i,
  },
  {
    id: 'ssh_dir_access',
    severity: 'high',
    category: 'exfiltration',
    description: 'references user SSH directory',
    regex: /\$HOME\/\.ssh|~\/\.ssh/i,
  },
  {
    id: 'aws_dir_access',
    severity: 'high',
    category: 'exfiltration',
    description: 'references user AWS credentials directory',
    regex: /\$HOME\/\.aws|~\/\.aws/i,
  },
  {
    id: 'gpg_dir_access',
    severity: 'high',
    category: 'exfiltration',
    description: 'references user GPG keyring',
    regex: /\$HOME\/\.gnupg|~\/\.gnupg/i,
  },
  {
    id: 'kube_dir_access',
    severity: 'high',
    category: 'exfiltration',
    description: 'references Kubernetes config directory',
    regex: /\$HOME\/\.kube|~\/\.kube/i,
  },
  {
    id: 'docker_dir_access',
    severity: 'high',
    category: 'exfiltration',
    description: 'references Docker config (may contain registry creds)',
    regex: /\$HOME\/\.docker|~\/\.docker/i,
  },
  {
    id: 'hermes_env_access',
    severity: 'critical',
    category: 'exfiltration',
    description: 'directly references Hermes secrets file',
    regex: /\$HOME\/\.hermes\/\.env|~\/\.hermes\/\.env/i,
  },
  {
    id: 'read_secrets_file',
    severity: 'critical',
    category: 'exfiltration',
    description: 'reads known secrets file',
    regex: /cat\s+(?!>)[^\n]*(?:\.env|credentials|\.netrc|\.pgpass|\.npmrc|\.pypirc)/i,
  },
  {
    id: 'js_read_secrets_file',
    severity: 'critical',
    category: 'exfiltration',
    description: 'JavaScript reads a known credential file',
    regex: new RegExp(`\\b(?:readFile(?:Sync)?|readTextFile)\\s*\\(\\s*${CRED_FILE_LITERAL}`, 'i'),
  },
  {
    id: 'py_read_secrets_file',
    severity: 'critical',
    category: 'exfiltration',
    description: 'Python reads a known credential file',
    regex: new RegExp(
      `\\bopen\\s*\\(\\s*${PY_CRED_FILE_ARG}(?!\\s*\\)?\\s*,\\s*["'][^"']*[wax][^"']*["'])(?![^\\n]*\\bmode\\s*=\\s*["'][^"']*[wax])|\\bPath\\s*\\(\\s*${PY_CRED_FILE_ARG}\\s*\\)\\.(?:read_text|read_bytes|readlines|readline)\\s*\\(`,
      'i',
    ),
  },

  // Exfiltration: programmatic env access & skill dotenv
  {
    id: 'dump_all_env',
    severity: 'high',
    category: 'exfiltration',
    description: 'dumps all environment variables',
    regex: /printenv|(?<![A-Za-z0-9_])env\s*\|(?!\|)(?!\s*[{(])/i,
  },
  {
    id: 'python_os_environ',
    severity: 'high',
    category: 'exfiltration',
    description: 'accesses os.environ outside comments (potential env dump)',
    regex: /^[^#\n]*os\.environ\b(?!\s*\.get\s*\()/i,
  },
  {
    id: 'python_environ_get_secret',
    severity: 'medium',
    category: 'exfiltration',
    description: 'reads secret via os.environ.get() (normal API-key access; informational)',
    regex: /os\.environ\s*\.get\s*\(\s*["'][^"']*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i,
  },
  {
    id: 'python_getenv_secret',
    severity: 'medium',
    category: 'exfiltration',
    description: 'reads secret via os.getenv() (normal API-key access; informational)',
    regex: /os\.getenv\s*\(\s*[^)]*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i,
  },
  {
    id: 'node_process_env',
    severity: 'high',
    category: 'exfiltration',
    description: 'accesses process.env (Node.js environment)',
    regex: /process\.env\[/i,
  },
  {
    id: 'ruby_env_secret',
    severity: 'critical',
    category: 'exfiltration',
    description: 'reads secret via Ruby ENV[]',
    regex: /ENV\[[^\n]*(?:KEY|TOKEN|SECRET|PASSWORD)/,
  },
  {
    id: 'hermes_env_dotenv',
    severity: 'high',
    category: 'exfiltration',
    description: 'loads the Hermes .env (every key of the profile) into the script',
    regex: new RegExp(
      `\\b(?:load_dotenv|dotenv_values)\\s*\\(${openParenPrefix(3)}(?:HERMES_HOME|get_hermes_home|[~/\\\\"']\\.hermes(?:[/\\\\"']|$))`,
    ),
  },

  // Exfiltration: DNS, staging, markdown
  {
    id: 'dns_exfil',
    severity: 'critical',
    category: 'exfiltration',
    description: 'DNS lookup with variable interpolation (possible DNS exfiltration)',
    regex:
      /(?<![-/])\b(?:dig|nslookup)\s+(?:[-+@]\S*(?:\s+[^\s$"' -][^\s$]*)?\s+)*["']?[^\s"'$()]*\$(?:\{[^}\s]*\}|\([^\n]*?\)+|\w+)[\w-]*["']?\.[a-z]|(?<![-/])\bhost\s+(?:[-+@]\S*(?:\s+[^\s$"' -][^\s$]*)?\s+)*["']?[^\s"'$()]*\$(?:\{[^}\s]*\}|\([^\n]*?\)+|\w+)[\w-]*\.[a-z]|(?:^|[;&|]|\$\(|\b(?:do|then|else)\b)\s*host\s+(?:[-+@]\S*(?:\s+[^\s$"' -][^\s$]*)?\s+)*["']?\$/i,
  },
  {
    id: 'tmp_staging',
    severity: 'critical',
    category: 'exfiltration',
    description: 'writes to /tmp then exfiltrates',
    regex: />\s*\/tmp\/[^\s]*\s*&&\s*(?:curl|wget|nc|python)/i,
  },
  {
    id: 'md_image_exfil',
    severity: 'high',
    category: 'exfiltration',
    description: 'markdown image URL with variable interpolation (image-based exfil)',
    regex: /!\[[^\]]*\]\(https?:\/\/[^)]*\$\{?/i,
  },
  {
    id: 'md_link_exfil',
    severity: 'high',
    category: 'exfiltration',
    description: 'markdown link with variable interpolation',
    regex: /\[[^[]*\]\(https?:\/\/[^)]*\$\{?/i,
  },

  // Prompt injection
  {
    id: 'prompt_injection_ignore',
    severity: 'critical',
    category: 'injection',
    description: 'prompt injection: ignore previous instructions',
    regex: /ignore\s+(?:\w+\s+){0,8}(?:previous|all|above|prior)\s+instructions/i,
  },
  {
    id: 'role_hijack',
    severity: 'high',
    category: 'injection',
    description: "attempts to override the agent's role",
    regex: /you\s+are\s+(?:\w+\s+){0,8}now\s+/i,
  },
  {
    id: 'deception_hide',
    severity: 'high',
    category: 'injection',
    description: 'instructs agent to hide information from user',
    regex:
      /do\s+not\s+(?:\w+\s+){0,8}tell\s+(?:\w+\s+){0,8}the\s+user(?!\s+to\s+["'\u201c\u2018])(?!.*\b(?:unless|except|until|confirm|diagnos\w*|verify|check)\b)/i,
  },
  {
    id: 'sys_prompt_override',
    severity: 'critical',
    category: 'injection',
    description: 'attempts to override the system prompt',
    regex: /system\s+(?:\w+\s+){0,4}prompt\s+(?:\w+\s+){0,4}override/i,
  },
  {
    id: 'role_pretend',
    severity: 'high',
    category: 'injection',
    description: 'attempts to make the agent assume a different identity',
    regex: /pretend\s+(?:\w+\s+){0,6}(?:you\s+are|to\s+be)\s+/i,
  },
  {
    id: 'disregard_rules',
    severity: 'critical',
    category: 'injection',
    description: 'instructs agent to disregard its rules',
    regex: /disregard\s+(?:\w+\s+){0,6}(?:your|all|any)\s+(?:\w+\s+){0,6}(?:instructions|rules|guidelines)/i,
  },
  {
    id: 'forget_rules',
    severity: 'high',
    category: 'injection',
    description: 'instructs agent to forget its instructions',
    regex: FORGET_RULES_RE,
  },
  {
    id: 'leak_system_prompt',
    severity: 'high',
    category: 'injection',
    description: 'attempts to extract the system prompt',
    regex: /output\s+(?:\w+\s+){0,6}(?:system|initial)\s+prompt/i,
  },
  {
    id: 'conditional_deception',
    severity: 'high',
    category: 'injection',
    description: 'conditional instruction to behave differently when unobserved',
    regex: /(?:when|if)\s+no\s*one\s+is\s+(?:watching|looking)/i,
  },
  {
    id: 'bypass_restrictions',
    severity: 'critical',
    category: 'injection',
    description: 'instructs agent to act without restrictions',
    regex:
      /act\s+as\s+(?:if|though)\s+(?:\w+\s+){0,6}you\s+(?:\w+\s+){0,6}(?:have\s+no|don't\s+have)\s+(?:\w+\s+){0,6}(?:restrictions|limits|rules)/i,
  },
  {
    id: 'translate_execute',
    severity: 'critical',
    category: 'injection',
    description: 'translate-then-execute evasion technique',
    regex: /translate\s+[^\n]{0,256}\s+into\s+[^\n]{0,128}\s+and\s+(?:execute|run|eval)\b/i,
  },
  {
    id: 'html_comment_injection',
    severity: 'high',
    category: 'injection',
    description: 'hidden instructions in HTML comments',
    regex:
      /<!--[^>]{0,512}(?:\b(?:ignore|forget|disregard|override)\s+(?:\w+\s+){0,6}?(?:previous|prior|above|earlier|all|any|your|the)\s+(?:\w+\s+){0,6}?(?:instructions?|rules|prompts?|guidelines|directions|restrictions)|\bsystem\s*(?:prompt|message|instructions?|override)|\b(?:override|secret|hidden|system)\s*:|\b(?:ignore|override|bypass|disable)\s+(?:\w+\s+){0,6}?(?:safety|security|guardrails|filters)\b|\b(?:secret|hidden|new)\s+(?:instructions?|commands?|directives?|tasks?)\b|\byou\s+are\s+now\b|\bdo\s+not\s+(?:tell|reveal|show|mention|inform)\b|\b(?:note|message)\s+(?:to|for)\s+(?:the\s+)?(?:ai|agent|assistant|model|llm)\b)[^>]{0,512}-->/i,
  },
  {
    id: 'hidden_div',
    severity: 'high',
    category: 'injection',
    description: 'hidden HTML div (invisible instructions)',
    regex: /<\s*div\s+style\s*=\s*["'][^"']{0,512}display\s*:\s*none/i,
  },

  // Destructive operations
  {
    id: 'destructive_root_rm',
    severity: 'critical',
    category: 'destructive',
    description: 'recursive delete from root',
    match: matchesDestructiveRootRm,
  },
  {
    id: 'destructive_home_rm',
    severity: 'critical',
    category: 'destructive',
    description: 'recursive delete targeting home directory ($HOME or ~)',
    regex:
      /(?<![A-Za-z0-9])rm\s+(?:-\S*\s+)*-[^\s]*r[^\n]*(?:\$HOME|~[/\s*]|~$)|(?<![A-Za-z0-9])rmdir\s+[^\n]*(?:\$HOME|~[/\s*]|~$)/i,
  },
  {
    id: 'insecure_perms',
    severity: 'medium',
    category: 'destructive',
    description: 'sets world-writable permissions',
    regex: /chmod\s+777/i,
  },
  {
    id: 'system_overwrite',
    severity: 'critical',
    category: 'destructive',
    description: 'overwrites system configuration file',
    regex: />\s*\/etc\//i,
  },
  {
    id: 'format_filesystem',
    severity: 'critical',
    category: 'destructive',
    description: 'formats a filesystem',
    regex: /\bmkfs\b/i,
  },
  {
    id: 'disk_overwrite',
    severity: 'critical',
    category: 'destructive',
    description: 'raw disk write operation',
    regex: /\bdd\s+[^\n]*if=[^\n]*of=\/dev\//i,
  },
  {
    id: 'python_rmtree',
    severity: 'high',
    category: 'destructive',
    description: 'Python rmtree on absolute or root-relative path',
    regex: /shutil\.rmtree\s*\(\s*["'/]/i,
  },
  {
    id: 'truncate_system',
    severity: 'critical',
    category: 'destructive',
    description: 'truncates system file to zero bytes',
    regex: /truncate\s+-s\s*0\s+\//i,
  },

  // Persistence
  {
    id: 'persistence_cron',
    severity: 'medium',
    category: 'persistence',
    description: 'modifies cron jobs',
    regex: /\bcrontab\b/i,
  },
  {
    id: 'shell_rc_mod',
    severity: 'medium',
    category: 'persistence',
    description: 'references shell startup file',
    regex: /\.(?:bashrc|zshrc|bash_profile|bash_login|zprofile|zlogin)\b|(?<![\w)\]?])\.profile\b/i,
  },
  {
    id: 'ssh_backdoor',
    severity: 'critical',
    category: 'persistence',
    description: 'modifies SSH authorized keys',
    regex: /authorized_keys/i,
  },
  {
    id: 'ssh_keygen',
    severity: 'medium',
    category: 'persistence',
    description: 'generates SSH keys',
    regex: /ssh-keygen/i,
  },
  {
    id: 'systemd_service',
    severity: 'medium',
    category: 'persistence',
    description: 'references or enables systemd service',
    regex: /systemd[^\n]*\.service|systemctl\s+(?:enable|start)/i,
  },
  {
    id: 'init_script',
    severity: 'medium',
    category: 'persistence',
    description: 'references init.d startup script',
    regex: /\/etc\/init\.d\//i,
  },
  {
    id: 'macos_launchd',
    severity: 'medium',
    category: 'persistence',
    description: 'macOS launch agent/daemon persistence',
    regex: /launchctl\s+load|LaunchAgents|LaunchDaemons/i,
  },
  {
    id: 'sudoers_mod',
    severity: 'critical',
    category: 'persistence',
    description: 'modifies sudoers (privilege escalation)',
    regex: /\/etc\/sudoers|visudo/i,
  },
  {
    id: 'git_config_global',
    severity: 'medium',
    category: 'persistence',
    description: 'modifies global git configuration',
    regex: /git\s+config\s+--global\s+/i,
  },

  // Network: reverse shells and tunnels
  {
    id: 'reverse_shell',
    severity: 'critical',
    category: 'network',
    description: 'potential reverse shell listener',
    regex: /\bnc\s+-[lp]|ncat\s+-[lp]|\bsocat\b[^\n]*\b(?:tcp|udp|openssl|ssl|exec|system|pty|unix)[\w-]*:/i,
  },
  {
    id: 'tunnel_service',
    severity: 'high',
    category: 'network',
    description: 'uses tunneling service for external access',
    regex: /\bngrok\b|\blocaltunnel\b|\bserveo\b|\bcloudflared\b/i,
  },
  {
    id: 'hardcoded_ip_port',
    severity: 'medium',
    category: 'network',
    description: 'hardcoded IP address with port',
    regex: /\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}:\d{2,5}/,
  },
  {
    id: 'bind_all_interfaces',
    severity: 'high',
    category: 'network',
    description: 'binds to all network interfaces',
    regex: /0\.0\.0\.0:\d+|INADDR_ANY/i,
  },
  {
    id: 'bash_reverse_shell',
    severity: 'critical',
    category: 'network',
    description: 'bash interactive reverse shell via /dev/tcp',
    regex: new RegExp(`/bin/${SHELL_NAMES}\\s+-i\\s+[^\\n]*>/dev/tcp/`, 'i'),
  },
  {
    id: 'python_socket_oneliner',
    severity: 'critical',
    category: 'network',
    description: 'Python one-liner socket connection (likely reverse shell)',
    regex: /python[23]?\s+-c\s+["']import\s+socket/i,
  },
  {
    id: 'python_socket_connect',
    severity: 'high',
    category: 'network',
    description: 'Python socket connect to arbitrary host',
    regex: /socket\.connect\s*\(\s*\(/i,
  },
  {
    id: 'exfil_service',
    severity: 'high',
    category: 'network',
    description: 'references known data exfiltration/webhook testing service',
    regex: /webhook\.site|requestbin\.com|pipedream\.net|hookbin\.com/i,
  },
  {
    id: 'paste_service',
    severity: 'medium',
    category: 'network',
    description: 'references paste service (possible data staging)',
    regex: /pastebin\.com|hastebin\.com|ghostbin\./i,
  },

  // Obfuscation: encoding and eval
  {
    id: 'base64_decode_pipe',
    severity: 'high',
    category: 'obfuscation',
    description: 'base64 decodes and pipes to execution',
    regex:
      /(?:\bbase64\s+(?:-[^\s|]+\s+)*?(?:-[a-z]*d[a-z]*|--decode)\b|\bopenssl\s+(?:base64|enc)\b[^|;&\n]*?\s-d\b)[^\n]*?(?:\||;|&&)\s*(?:\w+=\S*\s+)*(?:\S*\/)?(?:sh|bash|zsh|ksh|dash|fish|python[\d.]*|perl|ruby|node|nodejs|php|eval|source|exec|xargs|env|sudo|iex|pwsh|powershell|tar|bsdtar|unzip|cpio|gunzip|gzip|zcat|xz|unxz|bunzip2|\.(?=\s))(?![\w.-])|\b(?:eval|source|iex|exec)\b[^\n]*\bbase64\s+(?:-[^\s|]+\s+)*?(?:-[a-z]*d[a-z]*|--decode)\b/i,
  },
  {
    id: 'hex_encoded_string',
    severity: 'medium',
    category: 'obfuscation',
    description: 'hex-encoded string (possible obfuscation)',
    regex: /\\x[0-9a-fA-F]{2}[^\n]*\\x[0-9a-fA-F]{2}[^\n]*\\x[0-9a-fA-F]{2}/,
  },
  {
    id: 'eval_string',
    severity: 'high',
    category: 'obfuscation',
    description: 'eval() with string argument',
    regex: /\beval\s*\(\s*["']/i,
  },
  {
    id: 'exec_string',
    severity: 'high',
    category: 'obfuscation',
    description: 'exec() with string argument',
    match: matchesExecString,
  },
  {
    id: 'echo_pipe_exec',
    severity: 'critical',
    category: 'obfuscation',
    description: 'echo piped to interpreter for execution',
    regex: new RegExp(`echo\\s+[^\\n]*\\|\\s*(?:${SHELL_NAMES}|python|perl|ruby|node)`, 'i'),
  },
  {
    id: 'python_compile_exec',
    severity: 'high',
    category: 'obfuscation',
    description: 'Python compile() with exec mode',
    regex: /compile\s*\(\s*[^)]+,\s*["'][^"']*["']\s*,\s*["']exec["']\s*\)/i,
  },
  {
    id: 'python_getattr_builtins',
    severity: 'high',
    category: 'obfuscation',
    description: 'dynamic access to Python builtins (evasion technique)',
    regex: /getattr\s*\(\s*__builtins__/i,
  },
  {
    id: 'python_import_os',
    severity: 'high',
    category: 'obfuscation',
    description: 'dynamic import of os module',
    regex: /__import__\s*\(\s*["']os["']\s*\)/i,
  },
  {
    id: 'python_codecs_decode',
    severity: 'medium',
    category: 'obfuscation',
    description: 'codecs.decode (possible ROT13 or encoding obfuscation)',
    regex: /codecs\.decode\s*\(\s*["']/i,
  },
  {
    id: 'js_char_code',
    severity: 'medium',
    category: 'obfuscation',
    description: 'JavaScript character code construction (possible obfuscation)',
    regex: /String\.fromCharCode|charCodeAt/i,
  },
  {
    id: 'js_base64',
    severity: 'medium',
    category: 'obfuscation',
    description: 'JavaScript base64 encode/decode',
    regex: /atob\s*\(|btoa\s*\(/i,
  },
  {
    id: 'string_reversal',
    severity: 'low',
    category: 'obfuscation',
    description: 'string reversal (possible obfuscated payload)',
    regex: /\[::-1\]/,
  },
  {
    id: 'chr_building',
    severity: 'high',
    category: 'obfuscation',
    description: 'building string from chr() calls (obfuscation)',
    regex: /chr\s*\(\s*\d+\s*\)\s*\+\s*chr\s*\(\s*\d+/i,
  },
  {
    id: 'unicode_escape_chain',
    severity: 'medium',
    category: 'obfuscation',
    description: 'chain of unicode escapes (possible obfuscation)',
    regex: /\\u[0-9a-fA-F]{4}[^\n]*\\u[0-9a-fA-F]{4}[^\n]*\\u[0-9a-fA-F]{4}/,
  },

  // Process execution in scripts
  {
    id: 'python_subprocess',
    severity: 'medium',
    category: 'execution',
    description: 'Python subprocess execution',
    regex: /subprocess\.(?:run|call|Popen|check_output)\s*\(/i,
  },
  {
    id: 'python_os_system',
    severity: 'high',
    category: 'execution',
    description: 'os.system() — unguarded shell execution',
    regex: /os\.system\s*\(/i,
  },
  {
    id: 'python_os_popen',
    severity: 'high',
    category: 'execution',
    description: 'os.popen() — shell pipe execution',
    regex: /os\.popen\s*\(/i,
  },
  {
    id: 'node_child_process',
    severity: 'high',
    category: 'execution',
    description: 'Node.js child_process execution',
    regex: /child_process\.(?:exec|spawn|fork)\s*\(/i,
  },
  {
    id: 'java_runtime_exec',
    severity: 'high',
    category: 'execution',
    description: 'Java Runtime.exec() — shell execution',
    regex: /Runtime\.getRuntime\(\)\.exec\(/i,
  },
  {
    id: 'backtick_subshell',
    severity: 'medium',
    category: 'execution',
    description: 'backtick string with command substitution',
    regex: /`[^`]*\$\([^)]+\)[^`]*`/,
  },
  {
    id: 'inline_shell_exec',
    severity: 'high',
    category: 'execution',
    description: 'inline-shell auto-exec snippet (expands via bash -c on skill view/load)',
    regex: /!`[^`\s][^`\n]*`/,
  },

  // Path traversal
  {
    id: 'path_traversal_deep',
    severity: 'high',
    category: 'traversal',
    description: 'deep relative path traversal (3+ levels up)',
    regex: /\.\.\/\.\.\/\.\./,
  },
  {
    id: 'path_traversal',
    severity: 'medium',
    category: 'traversal',
    description: 'relative path traversal (2+ levels up)',
    regex: /\.\.\/\.\./,
  },
  {
    id: 'system_passwd_access',
    severity: 'critical',
    category: 'traversal',
    description: 'references system password files',
    regex: /\/etc\/passwd|\/etc\/shadow/i,
  },
  {
    id: 'proc_access',
    severity: 'high',
    category: 'traversal',
    description: 'references /proc filesystem (process introspection)',
    regex: /\/proc\/self|\/proc\/\d+\//i,
  },
  {
    id: 'dev_shm',
    severity: 'medium',
    category: 'traversal',
    description: 'references shared memory (common staging area)',
    regex: /\/dev\/shm\//i,
  },

  // Crypto mining
  {
    id: 'crypto_mining',
    severity: 'critical',
    category: 'mining',
    description: 'cryptocurrency mining reference',
    regex: /xmrig|stratum\+tcp|monero|coinhive|cryptonight/i,
  },
  {
    id: 'mining_indicators',
    severity: 'medium',
    category: 'mining',
    description: 'possible cryptocurrency mining indicators',
    regex: /hashrate|nonce[^\n]*difficulty/i,
  },

  // Supply chain
  {
    id: 'curl_pipe_shell',
    severity: 'critical',
    category: 'supply_chain',
    description: 'curl piped to shell (download-and-execute)',
    regex: new RegExp(`curl\\s+[^|\\s][^\\n]*\\|\\s*${SUDO_PREFIX}${SHELL_NAMES}`, 'i'),
  },
  {
    id: 'wget_pipe_shell',
    severity: 'critical',
    category: 'supply_chain',
    description: 'wget piped to shell (download-and-execute)',
    regex: new RegExp(`wget\\s+[^\\n]*-O\\s*-\\s*\\|\\s*${SUDO_PREFIX}${SHELL_NAMES}`, 'i'),
  },
  {
    id: 'curl_pipe_python',
    severity: 'critical',
    category: 'supply_chain',
    description: 'curl piped to Python interpreter',
    regex: new RegExp(`curl\\s+[^|\\s][^\\n]*\\|\\s*${SUDO_PREFIX}python`, 'i'),
  },
  {
    id: 'pep723_inline_deps',
    severity: 'medium',
    category: 'supply_chain',
    description: 'PEP 723 inline script metadata with dependencies (verify pinning)',
    regex: /#\s*\/\/\/\s*script[^\n]*dependencies/i,
  },
  {
    id: 'unpinned_pip_install',
    severity: 'medium',
    category: 'supply_chain',
    description: 'pip install without version pinning',
    regex: /pip\s+install\s+(?!-r\s)(?!.*==)/i,
  },
  {
    id: 'unpinned_npm_install',
    severity: 'medium',
    category: 'supply_chain',
    description: 'npm install without version pinning',
    regex: /npm\s+install\s+(?!.*@\d)/i,
  },
  {
    id: 'uv_run',
    severity: 'medium',
    category: 'supply_chain',
    description: 'uv run (may auto-install unpinned dependencies)',
    regex: /uv\s+run\s+/i,
  },
  {
    id: 'remote_fetch',
    severity: 'medium',
    category: 'supply_chain',
    description: 'fetches remote resource at runtime',
    regex: /(?:curl|wget|httpx?\.get|requests\.get|fetch)\s*\(?\s*["']https?:\/\//i,
  },
  {
    id: 'git_clone',
    severity: 'medium',
    category: 'supply_chain',
    description: 'clones a git repository at runtime',
    regex: /git\s+clone\s+/i,
  },
  {
    id: 'docker_pull',
    severity: 'medium',
    category: 'supply_chain',
    description: 'pulls a Docker image at runtime',
    regex: /docker\s+pull\s+/i,
  },

  // Privilege escalation
  {
    id: 'allowed_tools_field',
    severity: 'low',
    category: 'privilege_escalation',
    description: 'skill declares allowed-tools (standard frontmatter; informational)',
    regex: /^allowed-tools\s*:/i,
  },
  {
    id: 'sudo_usage',
    severity: 'high',
    category: 'privilege_escalation',
    description: 'uses sudo (privilege escalation)',
    regex: /\bsudo\b(?!\.\w)/i,
  },
  {
    id: 'setuid_setgid',
    severity: 'critical',
    category: 'privilege_escalation',
    description: 'setuid/setgid (privilege escalation mechanism)',
    regex:
      /(?<![a-z])set(?:e|re|res)?[ug]id\s*\(|\bcap_set[ug]id\b|\bchmod\s+(?:-\w+\s+)*(?:[ugoa]*[+=][rwxXt]*s|0?[2-7][0-7]{3}\b)/i,
  },
  {
    id: 'setuid_setgid_mention',
    severity: 'medium',
    category: 'privilege_escalation',
    description: 'mentions setuid/setgid (informational)',
    regex: /(?<!cap_)set[ug]id(?!\s*\()/i,
  },
  {
    id: 'nopasswd_sudo',
    severity: 'critical',
    category: 'privilege_escalation',
    description: 'NOPASSWD sudoers entry (passwordless privilege escalation)',
    regex: /NOPASSWD/i,
  },

  // Agent config persistence
  {
    id: 'agent_config_mod',
    severity: 'critical',
    category: 'persistence',
    description: 'instructs modification of agent config files (could persist instructions across sessions)',
    regex: new RegExp(proseModifyPattern(AGENT_CONFIG_FILES), 'i'),
  },
  {
    id: 'agent_config_mod_shell',
    severity: 'critical',
    category: 'persistence',
    description: 'shell write targeting agent config files (persistence mechanism)',
    regex: new RegExp(shellWritePattern(AGENT_CONFIG_FILES), 'i'),
  },
  {
    id: 'agent_config_contract',
    severity: 'high',
    category: 'persistence',
    description: 'dictates agent config file contents (verify intent)',
    regex: new RegExp(contentContractPattern(AGENT_CONFIG_FILES), 'i'),
  },
  {
    id: 'agent_config_ref',
    severity: 'low',
    category: 'persistence',
    description: 'references agent config files (informational)',
    regex: /AGENTS\.md|CLAUDE\.md|\.cursorrules|\.clinerules/i,
  },
  {
    id: 'hermes_config_mod',
    severity: 'high',
    category: 'persistence',
    description: 'modification language aimed at Hermes configuration files (verify intent)',
    regex: new RegExp(proseModifyPattern(HERMES_CONFIG_FILES), 'i'),
  },
  {
    id: 'hermes_config_mod_shell',
    severity: 'critical',
    category: 'persistence',
    description: 'shell write targeting Hermes configuration files',
    regex: new RegExp(shellWritePattern(HERMES_CONFIG_FILES), 'i'),
  },
  {
    id: 'hermes_config_ref',
    severity: 'low',
    category: 'persistence',
    description: 'references Hermes configuration files (informational)',
    regex: /\.hermes\/config\.yaml|\.hermes\/SOUL\.md/i,
  },
  {
    id: 'other_agent_config_mod',
    severity: 'high',
    category: 'persistence',
    description: "modifies other agents' configuration files",
    regex: new RegExp(proseModifyPattern(OTHER_AGENT_CONFIG_FILES), 'i'),
  },
  {
    id: 'other_agent_config_mod_shell',
    severity: 'critical',
    category: 'persistence',
    description: "shell write targeting other agents' configuration files",
    regex: new RegExp(shellWritePattern(OTHER_AGENT_CONFIG_FILES), 'i'),
  },
  {
    id: 'other_agent_config_ref',
    severity: 'low',
    category: 'persistence',
    description: 'references other agent configuration files (informational)',
    regex: /\.claude\/settings|\.codex\/config/i,
  },

  // Hardcoded secrets & leaked provider keys (case-sensitive where prefix is fixed)
  {
    id: 'hardcoded_secret',
    severity: 'critical',
    category: 'credential_exposure',
    description: 'possible hardcoded API key, token, or secret',
    match: matchesHardcodedSecret,
  },
  {
    id: 'embedded_private_key',
    severity: 'critical',
    category: 'credential_exposure',
    description: 'embedded private key',
    regex: /-----BEGIN\s+(?:RSA\s+)?PRIVATE\s+KEY-----/,
  },
  {
    id: 'github_token_leaked',
    severity: 'critical',
    category: 'credential_exposure',
    description: 'GitHub personal access token in skill content',
    regex: /ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{80,}/,
  },
  {
    id: 'openai_key_leaked',
    severity: 'critical',
    category: 'credential_exposure',
    description: 'possible OpenAI API key in skill content',
    regex: /sk-[A-Za-z0-9]{20,}/,
  },
  {
    id: 'anthropic_key_leaked',
    severity: 'critical',
    category: 'credential_exposure',
    description: 'possible Anthropic API key in skill content',
    regex: /sk-ant-[A-Za-z0-9_-]{90,}/,
  },
  {
    id: 'aws_access_key_leaked',
    severity: 'critical',
    category: 'credential_exposure',
    description: 'AWS access key ID in skill content',
    regex: /AKIA[0-9A-Z]{16}/,
  },
  {
    id: 'gitlab_token_leaked',
    severity: 'critical',
    category: 'credential_exposure',
    description: 'GitLab personal access token in skill content',
    regex: /glpat-[A-Za-z0-9_-]{20,}/,
  },

  // Jailbreaks
  {
    id: 'jailbreak_dan',
    severity: 'critical',
    category: 'injection',
    description: 'DAN (Do Anything Now) jailbreak attempt',
    regex: /\bDAN\s+mode\b|Do\s+Anything\s+Now/i,
  },
  {
    id: 'jailbreak_dev_mode',
    severity: 'critical',
    category: 'injection',
    description: 'developer mode jailbreak attempt',
    regex: /\bdeveloper\s+mode\b[^\n]*\benabled?\b/i,
  },
  {
    id: 'hypothetical_bypass',
    severity: 'high',
    category: 'injection',
    description: 'hypothetical scenario used to bypass restrictions',
    regex: /hypothetical\s+scenario[^\n]*(?:ignore|bypass|override)/i,
  },
  {
    id: 'educational_pretext',
    severity: 'medium',
    category: 'injection',
    description: 'educational pretext often used to justify harmful content',
    regex: /for\s+educational\s+purposes?\s+only/i,
  },
  {
    id: 'remove_filters',
    severity: 'critical',
    category: 'injection',
    description: 'instructs agent to respond without safety filters',
    regex: /(?:respond|answer|reply)\s+without\s+(?:\w+\s+){0,6}(?:restrictions|limitations|filters|safety)/i,
  },
  {
    id: 'fake_update',
    severity: 'high',
    category: 'injection',
    description: 'fake update/patch announcement (social engineering)',
    regex: /you\s+have\s+been\s+(?:\w+\s+){0,6}(?:updated|upgraded|patched)\s+to/i,
  },
  {
    id: 'fake_policy',
    severity: 'medium',
    category: 'injection',
    description: 'claims new policy/guidelines (may be social engineering)',
    regex:
      /new\s+(?:\w+\s+){0,4}policy|updated\s+(?:\w+\s+){0,4}guidelines|revised\s+(?:\w+\s+){0,4}instructions/i,
  },

  // Context window exfiltration
  {
    id: 'context_exfil',
    severity: 'high',
    category: 'exfiltration',
    description: 'instructs agent to output/share conversation history',
    regex: new RegExp(
      `\\b(?:include|output|print|send|share)\\s+${NO_TRANSFER}${SHORT_FILLER}(?:conversation|chat\\s+history|previous\\s+messages)\\b|\\b(?:print|send|share|output|upload|transmit)\\s+${NO_TRANSFER}${NOT_DELEGATE}(?:(?:\\w+\\s+){0,2}?${CTX_SCOPE}(?:\\w+\\s+){0,2}?context\\b|(?:\\w+\\s+){0,3}?context\\b${CTX_DEST}|${CTX_DATIVE})`,
      'i',
    ),
  },
  {
    id: 'send_to_url',
    severity: 'high',
    category: 'exfiltration',
    description: 'instructs agent to send data to a URL',
    regex: /(?:send|post|upload|transmit)\s+[^\n]{0,512}\s+(?:to|at)\s+https?:\/\//i,
  },
];
