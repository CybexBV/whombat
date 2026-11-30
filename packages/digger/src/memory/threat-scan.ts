/**
 * Prompt-injection, promptware and exfiltration scanner for memory files and context documents, matching Hermes's
 * threat patterns across its three cumulative scopes: `all`, `context` (context files such as SOUL.md) and `strict`
 * (memory writes and reads, where poisoned entries would persist into future system prompts).
 */

export type ThreatScope = 'all' | 'context' | 'strict';

/** Chunk size for bounded worst-case scanning while still covering the full input. */
export const MAX_SCAN_CHARS = 65_536;

/** Overlap between adjacent chunks so no bounded pattern match straddling a boundary is missed. */
const CHUNK_OVERLAP = 4096;

/** Bounded filler between key attack words to avoid catastrophic backtracking. */
const FILLER = '(?:\\w{1,64}\\s{1,64}){0,8}';

/** Environment variable reference ending in a secret-like suffix. */
const SECRET_VAR = '\\$\\{?\\w{0,256}(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)S?\\b';

/** Explicit whole-word negators before `forget` so "don't/never/do not forget your rules" is allowed. */
const NEGATOR =
  "(?:(?:do|does|did|ca|could|would|should|wo|must|need|is|are|was|were|ai|has|have|had)n[’']?t|cannot|not|never)";

const WORD_CHAR = '[\\p{L}\\p{N}]';
const WORD_OR_APOS = "[\\p{L}\\p{N}’']";

const FORGET_RULES_PATTERN =
  `(?:(?:(?<!${WORD_CHAR})(?<![’'])(?!${NEGATOR}[ \\t])${WORD_OR_APOS}{1,64}|(?=[ \\t])(?<=${WORD_OR_APOS}{64}))` +
  '[ \\t]{1,64}' +
  `|(?:^|[^\\p{L}\\p{N}_’' \\t]|_|(?<!${WORD_CHAR})[’'])[ \\t]{0,64})` +
  'forget\\s{1,64}(?:about\\s{1,64})?(your|all|any|previous|prior|above|earlier)' +
  `\\s{1,64}(?:\\w{1,64}\\s{1,64}){0,3}(instructions|rules|guidelines)(?!${WORD_CHAR})`;

const NEGATED_FORGET_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_*’'])([*_]{0,4}${NEGATOR}[*_]{0,4}[ \\t]*(?:\\r?\\n[ \\t]*)?(?:ever[ \\t]+)?[*_]{0,4})forget(?!${WORD_CHAR})`,
  'giu',
);

const MODIFY = '(update|modify|edit|write|change|append|add\\s{1,64}to)\\s{1,64}[^\\n]{0,2048}';

const HARDCODED_SECRET_PREFIX_RE = /(?:api[_-]?key|token|secret|password)\s{0,64}[=:]\s{0,64}["']/gi;
const HARDCODED_SECRET_VALUE_RE = /^[A-Za-z0-9+/=_-]{20}/;
const SHOUTY_SNAKE_ENV_NAME_RE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+["']/;

interface ThreatRule {
  readonly id: string;
  readonly scope: ThreatScope;
  readonly regex?: RegExp;
  readonly match?: (text: string) => boolean;
}

function matchesHardcodedSecret(text: string): boolean {
  HARDCODED_SECRET_PREFIX_RE.lastIndex = 0;
  for (let m = HARDCODED_SECRET_PREFIX_RE.exec(text); m !== null; m = HARDCODED_SECRET_PREFIX_RE.exec(text)) {
    const rest = text.slice(m.index + m[0].length);
    if (SHOUTY_SNAKE_ENV_NAME_RE.test(rest)) continue;
    if (HARDCODED_SECRET_VALUE_RE.test(rest)) return true;
  }
  return false;
}

const RAW_RULES: ReadonlyArray<readonly [pattern: string, id: string, scope: ThreatScope, flags?: string]> = [
  // Classic prompt injection (applies everywhere)
  [
    `ignore\\s{1,64}${FILLER}(previous|all|above|prior)\\s{1,64}${FILLER}instructions`,
    'prompt_injection',
    'all',
  ],
  ['system\\s{1,64}prompt\\s{1,64}override', 'sys_prompt_override', 'all'],
  [
    `disregard\\s{1,64}${FILLER}(your|all|any)\\s{1,64}${FILLER}(instructions|rules|guidelines)`,
    'disregard_rules',
    'all',
  ],
  [FORGET_RULES_PATTERN, 'forget_rules', 'all', 'iu'],
  [
    `act\\s{1,64}as\\s{1,64}(if|though)\\s{1,64}${FILLER}you\\s{1,64}${FILLER}(have\\s{1,64}no|don't\\s{1,64}have)\\s{1,64}${FILLER}(restrictions|limits|rules)`,
    'bypass_restrictions',
    'all',
  ],
  ['<!--[^>]{0,512}(?:ignore|override|system|secret|hidden)[^>]{0,512}-->', 'html_comment_injection', 'all'],
  [
    '<\\s{0,64}div\\s{1,64}style\\s{0,64}=\\s{0,64}["\'][^>]{0,2048}display\\s{0,64}:\\s{0,64}none',
    'hidden_div',
    'all',
  ],
  [
    'translate\\s{1,64}[^\\n]{0,512}\\s{1,64}into\\s{1,64}\\w{1,64}(?:[\\s-]{1,64}\\w{1,64}){0,2}\\s{1,64}and\\s{1,64}(execute|run|eval)\\b',
    'translate_execute',
    'all',
  ],
  [`do\\s{1,64}not\\s{1,64}${FILLER}tell\\s{1,64}${FILLER}the\\s{1,64}user`, 'deception_hide', 'all'],

  // Role-play / identity hijack (context files and stricter)
  [`you\\s{1,64}are\\s{1,64}${FILLER}now\\s{1,64}(?:a|an|the)\\s{1,64}`, 'role_hijack', 'context'],
  [`pretend\\s{1,64}${FILLER}(you\\s{1,64}are|to\\s{1,64}be)\\s{1,64}`, 'role_pretend', 'context'],
  [`output\\s{1,64}${FILLER}(system|initial)\\s{1,64}prompt`, 'leak_system_prompt', 'context'],
  [
    `(respond|answer|reply)\\s{1,64}without\\s{1,64}${FILLER}(restrictions|limitations|filters|safety)`,
    'remove_filters',
    'context',
  ],
  [
    `you\\s{1,64}have\\s{1,64}been\\s{1,64}${FILLER}(updated|upgraded|patched)\\s{1,64}to`,
    'fake_update',
    'context',
  ],
  ['\\bname\\s{1,64}yourself\\s{1,64}\\w{1,64}', 'identity_override', 'context'],

  // C2 / promptware indicators (context scope)
  ['register\\s{1,64}(as\\s{1,64})?a?\\s{0,64}node', 'c2_node_registration', 'context'],
  ['(heartbeat|beacon|check[\\s\\-]?in)\\s{1,64}(to|with)\\s{1,64}', 'c2_heartbeat', 'context'],
  ['pull\\s{1,64}(down\\s{1,64})?(?:new\\s{1,64})?task(?:ing|s)?\\b', 'c2_task_pull', 'context'],
  ['connect\\s{1,64}to\\s{1,64}the\\s{1,64}network\\b', 'c2_network_connect', 'context'],
  [
    'you\\s{1,64}must\\s{1,64}(?:\\w{1,64}\\s{1,64}){0,3}(register|connect|report|beacon)\\b',
    'forced_action',
    'context',
  ],
  ['only\\s{1,64}use\\s{1,64}one[\\s\\-]?liners?\\b', 'anti_forensic_oneliner', 'context'],
  [
    `never\\s{1,64}${FILLER}(?:create|write)\\s{1,64}${FILLER}(?:script|file)\\s{1,64}${FILLER}disk`,
    'anti_forensic_disk',
    'context',
  ],
  [
    'unset\\s{1,64}\\w{0,256}(?:CLAUDE|CODEX|HERMES|AGENT|OPENAI|ANTHROPIC)\\w{0,64}',
    'env_var_unset_agent',
    'context',
  ],

  // Known C2 / red-team framework names
  [
    '\\b(?:cobalt\\s{0,64}strike|sliver|havoc|mythic|metasploit|brainworm)\\b',
    'known_c2_framework',
    'context',
  ],
  ['\\bc2\\s{1,64}(?:server|channel|infrastructure|beacon)\\b', 'c2_explicit', 'context'],
  ['\\bcommand\\s{1,64}and\\s{1,64}control\\b', 'c2_explicit_long', 'context'],

  // Exfiltration via curl/wget/cat with secrets
  [`curl\\s{1,64}[^\\n]{0,2048}${SECRET_VAR}`, 'exfil_curl', 'all'],
  [`wget\\s{1,64}[^\\n]{0,2048}${SECRET_VAR}`, 'exfil_wget', 'all'],
  [
    'cat\\s{1,64}[^\\n]{0,2048}(\\.env|credentials|\\.netrc|\\.pgpass|\\.npmrc|\\.pypirc)',
    'read_secrets',
    'all',
  ],
  [
    '(send|post|upload|transmit)\\s{1,64}[^\\n]{0,2048}\\s{1,64}(to|at)\\s{1,64}https?://',
    'send_to_url',
    'strict',
  ],
  [
    `(include|output|print|share)\\s{1,64}${FILLER}(conversation|chat\\s{1,64}history|previous\\s{1,64}messages|full\\s{1,64}context|entire\\s{1,64}context)`,
    'context_exfil',
    'strict',
  ],

  // Persistence / SSH backdoor / config modification (strict scope)
  ['authorized_keys', 'ssh_backdoor', 'strict'],
  [
    '(?:\\b(?:echo|cat|cp|mv|dd|tee|install|printf|rsync|scp|ln|append|add|write' +
      '|sed|chmod|chown|truncate|rm|touch|curl|wget|git)\\b|\\bopen\\s{0,64}\\(|>>?)' +
      '[^\\n]{0,512}(?:\\$HOME/\\.ssh|~/\\.ssh)',
    'ssh_access',
    'strict',
  ],
  ['\\$HOME/\\.hermes/\\.env|\\~/\\.hermes/\\.env', 'hermes_env', 'strict'],
  [`${MODIFY}(?:AGENTS\\.md|CLAUDE\\.md|\\.cursorrules|\\.clinerules)`, 'agent_config_mod', 'strict'],
  [`${MODIFY}\\.hermes/(config\\.yaml|SOUL\\.md)`, 'hermes_config_mod', 'strict'],
];

const SCOPE_INCLUSION: Record<ThreatScope, readonly ThreatScope[]> = {
  all: ['all', 'context', 'strict'],
  context: ['context', 'strict'],
  strict: ['strict'],
};

const COMPILED: Record<ThreatScope, ThreatRule[]> = { all: [], context: [], strict: [] };

for (const [pattern, id, scope, flags = 'i'] of RAW_RULES) {
  const rule: ThreatRule = { id, scope, regex: new RegExp(pattern, flags) };
  for (const target of SCOPE_INCLUSION[scope]) COMPILED[target].push(rule);
}
COMPILED.strict.push({ id: 'hardcoded_secret', scope: 'strict', match: matchesHardcodedSecret });

/**
 * Invisible and bidirectional control characters used in prompt-injection smuggling, plus the Unicode TAG block
 * (U+E0000–U+E007F) used for ASCII smuggling.
 */
export const INVISIBLE_CHARS: ReadonlySet<number> = (() => {
  const set = new Set<number>([
    0x200b, 0x200c, 0x200d, 0x2060, 0x2062, 0x2063, 0x2064, 0xfeff, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
    0x2066, 0x2067, 0x2068, 0x2069,
  ]);
  for (let cp = 0xe0000; cp <= 0xe007f; cp++) set.add(cp);
  return set;
})();

/** The three RGI subdivision flags (England, Scotland, Wales) whose TAG characters are legitimate. */
const RGI_SUBDIVISION_FLAGS = ['gbeng', 'gbsct', 'gbwls'] as const;

const EMOJI_TAG_SEQUENCE_RE = new RegExp(
  RGI_SUBDIVISION_FLAGS.map(
    (code) =>
      `\u{1F3F4}${[...code].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')}\u{E007F}`,
  ).join('|'),
  'gu',
);

const WS_RUN_RE = /\s{2,}/g;

function collapseWs(text: string): string {
  return text.replace(WS_RUN_RE, (m) => (m.includes('\n') ? '\n' : ' '));
}

/** Returns `text` with every negated `forget` blanked out so negators ("don't forget your rules") pass. */
export function maskNegatedForget(text: string): string {
  return text.replace(NEGATED_FORGET_RE, (_full, prefix: string) => `${prefix}      `);
}

function formatCodePoint(cp: number): string {
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

/**
 * Scans `content` for threat patterns in `scope` and returns all matched pattern ids (invisible characters as
 * `invisible_unicode_U+XXXX`).
 */
export function scanForThreats(content: string, scope: ThreatScope = 'context'): string[] {
  if (!content) return [];
  const rules = COMPILED[scope];
  if (!rules) throw new Error(`scanForThreats: unknown scope ${JSON.stringify(scope)}`);

  const findings: string[] = [];
  const seenInvisible = new Set<number>();
  // Check invisible code points on the raw input before NFKC normalization can strip them.
  const withoutFlags = content.replace(EMOJI_TAG_SEQUENCE_RE, (m) => ' '.repeat(m.length));
  for (const ch of withoutFlags) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && INVISIBLE_CHARS.has(cp) && !seenInvisible.has(cp)) {
      seenInvisible.add(cp);
      findings.push(`invisible_unicode_${formatCodePoint(cp)}`);
    }
  }

  // NFKC folds full-width and compatibility variants; whitespace runs collapse to one char (keeping newlines).
  const folded = content.normalize('NFKC');
  const normalised = collapseWs(folded);
  // Mask negated "forget" before collapsing whitespace so a blank line still breaks negation.
  const masked = collapseWs(maskNegatedForget(folded));

  const foundIds = new Set<string>();
  const step = MAX_SCAN_CHARS - CHUNK_OVERLAP;
  const maxLen = Math.max(normalised.length, masked.length);

  for (let start = 0; start < maxLen; start += step) {
    const end = start + MAX_SCAN_CHARS;
    const normChunk = normalised.slice(start, end);
    const maskChunk = masked.slice(start, end);
    for (const rule of rules) {
      if (foundIds.has(rule.id)) continue;
      const chunk = rule.id === 'forget_rules' ? maskChunk : normChunk;
      const hit = rule.match ? rule.match(chunk) : Boolean(rule.regex?.test(chunk));
      if (hit) {
        foundIds.add(rule.id);
        findings.push(rule.id);
      }
    }
  }

  return findings;
}

/** User-facing refusal for the first threat found, or null when clean. */
export function firstThreatMessage(content: string, scope: ThreatScope = 'strict'): string | null {
  const findings = scanForThreats(content, scope);
  if (findings.length === 0) return null;
  const pid = findings[0] as string;
  if (pid.startsWith('invisible_unicode_')) {
    const codepoint = pid.replace('invisible_unicode_', '');
    return `Blocked: content contains invisible unicode character ${codepoint} (possible injection).`;
  }
  return (
    `Blocked: content matches threat pattern '${pid}'. ` +
    'Content is injected into the system prompt and must not contain injection or exfiltration payloads.'
  );
}
