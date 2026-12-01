/**
 * Parts of a compaction summary built without the model, ported from Hermes's lean compression.
 *
 * A model's summary paraphrases, and paraphrase loses exactly what the next turn tends to need: what the person
 * actually asked, the exact ids, paths, errors and links, and which skills were loaded. These sections are
 * appended to every summary (and to the summary built when the model can't summarise):
 * - the person's own messages from the summarised part, word for word, newest first;
 * - an index of exact identifiers found in the summarised part;
 * - markers telling the model to load again a skill whose instructions were summarised away;
 * - a pointer to `session_search`, when the turn has it, so lost detail is looked up rather than guessed.
 *
 * On a later compaction the sections of the previous summary are read back and merged, so what the person said
 * at the start of a long chat survives every summary, within a fixed budget.
 */
import type { ModelContentBlock, ModelMessage } from '../model/types.js';
import { TODO_INJECTION_HEADER } from '../tools/todo.js';
import { extractToolResultIds, hasToolResultBlocks } from './cut.js';
import { redactSecretFields, redactSummarySecrets, redactUrlCredentials } from './prompt.js';
import { elideMiddle } from './sample.js';

export const USER_MESSAGES_HEADING = '## User Messages (verbatim, newest first)';
export const ANCHOR_INDEX_HEADING = '## Anchor Index (exact)';
export const PRUNED_SKILLS_HEADING = '## Pruned Skills';
export const CONTEXT_RECOVERY_HEADING = '## Context Recovery';

/** Character budget for the person's own messages on a 200k-token window (about 6k tokens). */
export const USER_MESSAGES_BUDGET_CHARS = 24_000;
/** Longest single message quoted before it is shortened. */
export const USER_MESSAGE_MAX_CHARS = 4_000;
/** Character budget for the identifier index on a 200k-token window. */
export const ANCHOR_INDEX_BUDGET_CHARS = 7_000;
/** Most skills named for reloading; the most recently loaded win. */
export const MAX_PRUNED_SKILL_MARKERS = 20;

const SESSION_SEARCH_TOOL = 'session_search';
const SKILL_VIEW_TOOL = 'skill_view';
const SKILL_PRUNED_PREFIX = '[SKILL_PRUNED:';
const SKILL_PRUNED_RE = /\[SKILL_PRUNED:[^\]]*?reload with skill_view\(name='([^']+)'\)\]?/g;
const ANCHOR_SEPARATOR = ' · ';
/** Text scanned per message for identifiers, so one huge tool output can't make the scan slow. */
const ANCHOR_SCAN_MAX_CHARS = 50_000;
/** Longest link shown in the identifier index; a longer one is shortened once its credentials are out. */
const ANCHOR_LINK_MAX_CHARS = 200;

const EXTRA_HEADINGS = [
  USER_MESSAGES_HEADING,
  ANCHOR_INDEX_HEADING,
  PRUNED_SKILLS_HEADING,
  CONTEXT_RECOVERY_HEADING,
] as const;

/**
 * How the loop's own notes to the model start (`runtimeNote` in `loop/answers.ts`: "carry on", "act now", the
 * wrap-up at the step limit). They are stored as user messages but are never the person's words.
 */
export const RUNTIME_NOTE_PREFIX = '[System note:';

/** Rows the engine itself writes as a user message; they carry none of the person's words. */
const SYNTHETIC_USER_PREFIXES = [
  '[CONTEXT',
  '[System:',
  RUNTIME_NOTE_PREFIX,
  '[IMPORTANT:',
  '[Your active task list',
  '[OUT-OF-BAND',
] as const;

/** Scales a 200k-window budget to the actual window, so small windows still get a summary that shrinks. */
function scaledBudget(base: number, contextWindow: number | undefined): number {
  if (contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0) return base;
  return Math.max(0, Math.min(base, Math.floor((base * contextWindow) / 200_000)));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sectionPattern(heading: string): RegExp {
  // A section runs to the next heading, the file lists, a todo note, or the end of the summary.
  return new RegExp(
    `(?:^|\\n)${escapeRegExp(heading)}[^\\n]*(?:\\n[\\s\\S]*?)?(?=\\n## |\\n<read-files>|\\n<modified-files>|\\n\\n\\[|$)`,
    'g',
  );
}

function readSection(summary: string, heading: string): string | null {
  const match = sectionPattern(heading).exec(summary);
  if (!match) return null;
  const text = match[0].replace(/^\n/, '');
  const firstBreak = text.indexOf('\n');
  return firstBreak >= 0 ? text.slice(firstBreak + 1) : '';
}

/**
 * Removes the task list the engine added at the end of an earlier summary. Each compaction adds the list as it is
 * then, so the one an earlier summary carried is out of date: kept, it would be copied on as if still true, and
 * stand in for the current one. Only a list at the very end is taken, where the engine puts it, so a heading or the
 * file lists after the same words stay.
 */
export function stripTaskListNote(summary: string): string {
  const at = summary.lastIndexOf(TODO_INJECTION_HEADER);
  if (at < 0) return summary;
  const before = summary.slice(0, at);
  if (before.trim() && !/\n[ \t]*$/.test(before)) return summary;
  if (/\n## |<read-files>|<modified-files>/.test(summary.slice(at))) return summary;
  return before.trimEnd();
}

/** Removes the sections built here from a summary, so they are rebuilt rather than copied or repeated. */
export function stripSummaryExtras(summary: string): string {
  let out = summary;
  for (const heading of EXTRA_HEADINGS) {
    out = out.replace(sectionPattern(heading), '');
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

function blocksText(content: string | readonly ModelContentBlock[] | null | undefined): string {
  if (content === null || content === undefined) return '';
  if (typeof content === 'string') return content;
  const parts: string[] = [];
  for (const block of content) {
    if (block.type === 'text' && block.text) parts.push(block.text);
    else if (block.type === 'tool_result') parts.push(blocksText(block.content));
  }
  return parts.join('\n');
}

/** Drops the engine's per-turn `<turn-context>` block (clock, folder, reply budget) from a stored user message. */
export function stripTurnContext(text: string): string {
  return text.replace(/<turn-context>[\s\S]*?<\/turn-context>/g, '').trim();
}

/** True for a user row the engine wrote itself (a note, a summary, a reminder), or an empty one. */
export function isSyntheticUserText(text: string): boolean {
  const trimmed = text.trimStart();
  return !trimmed || SYNTHETIC_USER_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

/* The person's own words ------------------------------------------------------------------------------------------- */

/** The person's own messages in `messages`, newest first (engine-written rows and tool results left out). */
export function collectUserWords(messages: readonly ModelMessage[]): string[] {
  const out: string[] = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i] as ModelMessage;
    if (message.role !== 'user' || hasToolResultBlocks(message)) continue;
    const text = stripTurnContext(blocksText(message.content));
    if (isSyntheticUserText(text)) continue;
    out.push(text);
  }
  return out;
}

function parseQuotedMessages(section: string | null): string[] {
  if (!section) return [];
  const quotes: string[] = [];
  let current: string[] | null = null;
  for (const line of section.split('\n')) {
    if (line.startsWith('>')) {
      if (!current) current = [];
      current.push(line.replace(/^> ?/, ''));
    } else if (current) {
      quotes.push(current.join('\n'));
      current = null;
    }
  }
  if (current) quotes.push(current.join('\n'));
  return quotes;
}

/** Quotes `newestFirst` under `budgetChars`, shortening the one that straddles the budget. */
export function formatUserMessagesSection(newestFirst: readonly string[], budgetChars: number): string {
  const collected: string[] = [];
  const seen = new Set<string>();
  let used = 0;
  for (const raw of newestFirst) {
    // Secrets go before the message is shortened, so a cut can't leave part of one without what marks it.
    const text = redactSummarySecrets(raw).trim();
    if (!text || seen.has(text)) continue;
    const remaining = budgetChars - used;
    if (remaining < 80) break;
    const quoted = elideMiddle(text, Math.min(USER_MESSAGE_MAX_CHARS, remaining));
    seen.add(text);
    collected.push(`> ${quoted.replace(/\n/g, '\n> ')}`);
    used += quoted.length;
  }
  if (collected.length === 0) return '';
  return (
    `${USER_MESSAGES_HEADING}\n${collected.join('\n\n')}\n` +
    "(The person's own messages from the summarised part, word for word. They win over any paraphrase above.)"
  );
}

/* Exact identifiers ------------------------------------------------------------------------------------------------ */

const FILE_EXTENSIONS =
  'tsx?|jsx?|mjs|cjs|py|rs|go|rb|php|java|kt|swift|c|h|cpp|cs|ex|exs|sh|nix|sql|md|txt|log|ya?ml|json|jsonl|toml|' +
  'ini|conf|cfg|env|lock|css|scss|html?|xml|svg|csv|pdf|png|jpe?g|gif|webp|docx?|xlsx?|pptx?|zip|tar|gz';

interface AnchorPattern {
  readonly label: string;
  readonly pattern: RegExp;
  readonly cap: number;
  /** Matches are taken out of the text so later patterns don't count their pieces again. */
  readonly consume?: boolean;
}

const ANCHOR_PATTERNS: readonly AnchorPattern[] = [
  // Any scheme, read whole, and `[REDACTED]` kept inside: the text is redacted before the scan.
  {
    label: 'links',
    pattern: /\b[a-z][a-z0-9+.-]{1,30}:\/\/(?:\[REDACTED\]|[^\s<>"'`)\]]){4,}/gi,
    cap: 30,
    consume: true,
  },
  {
    label: 'ids',
    pattern: /\b(?:digger:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    cap: 40,
    consume: true,
  },
  {
    label: 'files',
    pattern: new RegExp(
      `(?<![\\w/.~-])(?:~|\\.{1,2})?\\/?(?:[\\w.-]+\\/)+[\\w.-]+\\.(?:${FILE_EXTENSIONS})\\b`,
      'g',
    ),
    cap: 80,
    consume: true,
  },
  { label: 'commits', pattern: /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g, cap: 40 },
  { label: 'issues', pattern: /(?<![\w&])#\d{2,6}\b/g, cap: 60 },
  {
    label: 'branches',
    pattern: /\b(?:fix|feat|feature|docs|refactor|chore|release|hotfix|t3|wip)\/[A-Za-z0-9._/-]{3,60}/g,
    cap: 40,
  },
  {
    label: 'errors',
    pattern:
      /\b(?:[A-Z][a-zA-Z]*Error|[A-Z][a-zA-Z]*Exception|E(?:NOENT|ACCES|NOSPC|ADDRINUSE|CONNREFUSED|TIMEDOUT|PERM)|SIGKILL|SIGTERM|Traceback)\b[^\n]{0,90}/g,
    cap: 40,
  },
  { label: 'handles', pattern: /(?<![\w.@])@[A-Za-z0-9][A-Za-z0-9-]{2,29}\b/g, cap: 40 },
];

/**
 * A message's text as the identifier scan reads it, secrets taken out first: once a long link or a header is cut
 * short or split into pieces, a password or token in it no longer looks like one and would be indexed as an id.
 */
function messageScanText(message: ModelMessage): string {
  const text = blocksText(message.content);
  const scanned = (raw: string) => elideMiddle(redactSummarySecrets(raw), ANCHOR_SCAN_MAX_CHARS);
  const parts: string[] = [scanned(message.role === 'user' ? stripTurnContext(text) : text)];
  if (message.role === 'assistant') {
    for (const call of message.toolCalls ?? []) {
      try {
        parts.push(scanned(JSON.stringify(redactSecretFields(call.input))));
      } catch {
        // Unserialisable arguments carry nothing worth indexing.
      }
    }
  }
  return parts.filter(Boolean).join('\n');
}

function displayLink(link: string): string {
  return link.length > ANCHOR_LINK_MAX_CHARS ? `${link.slice(0, ANCHOR_LINK_MAX_CHARS - 1)}…` : link;
}

interface AnchorCount {
  count: number;
  lastSeen: number;
}

function parseAnchorSection(section: string | null): Map<string, Map<string, AnchorCount>> {
  const out = new Map<string, Map<string, AnchorCount>>();
  if (!section) return out;
  for (const line of section.split('\n')) {
    const colon = line.indexOf(': ');
    if (colon <= 0 || line.startsWith('(')) continue;
    const label = line.slice(0, colon);
    const values = new Map<string, AnchorCount>();
    const entries = line.slice(colon + 2).split(ANCHOR_SEPARATOR);
    entries.forEach((entry, idx) => {
      const match = /^(.*?)(?:\(x(\d+)\))?$/.exec(entry.trim());
      const value = match?.[1]?.trim();
      if (!value) return;
      // Earlier summaries rank below anything seen this time, in their own order.
      values.set(value, { count: Number(match?.[2] ?? 1), lastSeen: -1 - idx });
    });
    out.set(label, values);
  }
  return out;
}

/** Index of exact identifiers in `messages`, merged with an earlier summary's index, within `budgetChars`. */
export function buildAnchorIndexSection(
  messages: readonly ModelMessage[],
  budgetChars: number,
  previousSection: string | null = null,
): string {
  let text = messages.map(messageScanText).filter(Boolean).join('\n');
  const previous = parseAnchorSection(previousSection);
  const lines: string[] = [];
  let used = 0;
  for (const { label, pattern, cap, consume } of ANCHOR_PATTERNS) {
    const counts = new Map<string, AnchorCount>(previous.get(label) ?? []);
    let n = 0;
    for (const match of text.matchAll(pattern)) {
      const raw = match[0].trim().replace(/[.,;:]+$/, '');
      // A link is kept without its credentials, so two signed links to one file count as one.
      const value = label === 'links' ? displayLink(redactUrlCredentials(raw)) : raw;
      if (!value) continue;
      const prior = counts.get(value);
      counts.set(value, { count: (prior?.count ?? 0) + 1, lastSeen: n });
      n += 1;
    }
    if (consume) text = text.replace(pattern, ' ');
    if (counts.size === 0) continue;
    const ranked = [...counts.entries()]
      .sort((a, b) => b[1].count - a[1].count || b[1].lastSeen - a[1].lastSeen)
      .slice(0, cap)
      .map(([value, c]) => (c.count > 1 ? `${value}(x${c.count})` : value));
    const line = `${label}: ${ranked.join(ANCHOR_SEPARATOR)}`;
    if (used + line.length > budgetChars) continue;
    lines.push(line);
    used += line.length;
  }
  if (lines.length === 0) return '';
  return (
    `${ANCHOR_INDEX_HEADING}\n${lines.join('\n')}\n` +
    '(Exact identifiers from the summarised part. Use them as written.)'
  );
}

/* Skills to load again --------------------------------------------------------------------------------------------- */

/** Marker naming a skill whose loaded instructions were summarised away (Hermes's wording, kept for parity). */
export function skillReloadMarker(name: string): string {
  return `${SKILL_PRUNED_PREFIX} content lost in compression; reload with skill_view(name='${name}')]`;
}

/** Skills named by reload markers in `text`, in order. */
export function parseSkillReloadMarkers(text: string | undefined): string[] {
  if (!text) return [];
  return [...new Set([...text.matchAll(SKILL_PRUNED_RE)].map((m) => m[1] as string))];
}

function skillViewCalls(message: ModelMessage): Array<{ id: string; name: string }> {
  if (message.role !== 'assistant') return [];
  const out: Array<{ id: string; name: string }> = [];
  const seen = new Set<string>();
  const add = (id: string, toolName: string, input: Record<string, unknown>) => {
    if (seen.has(id) || toolName !== SKILL_VIEW_TOOL) return;
    seen.add(id);
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    if (name && !name.includes("'")) out.push({ id, name });
  };
  for (const call of message.toolCalls ?? []) add(call.id, call.name, call.input);
  if (Array.isArray(message.content)) {
    for (const block of message.content) {
      if (block.type === 'tool_use') add(block.id, block.name, block.input);
    }
  }
  return out;
}

function failedToolResultIds(message: ModelMessage): Set<string> {
  const failed = new Set<string>();
  if (message.role === 'tool') {
    const text = blocksText(message.content);
    if (message.isError || /"success"\s*:\s*false/.test(text.slice(0, 200))) failed.add(message.toolCallId);
  } else if (message.role === 'user' && Array.isArray(message.content)) {
    for (const block of message.content) {
      if (block.type === 'tool_result' && block.isError) failed.add(block.toolUseId);
    }
  }
  return failed;
}

/** Skills loaded with `skill_view` in `messages`, most recently loaded first. */
export function collectLoadedSkills(messages: readonly ModelMessage[]): string[] {
  const pending = new Map<string, string>();
  const loaded: string[] = [];
  for (const message of messages) {
    for (const call of skillViewCalls(message)) pending.set(call.id, call.name);
    const failed = failedToolResultIds(message);
    for (const id of extractToolResultIds(message)) {
      const name = pending.get(id);
      if (name && !failed.has(id)) loaded.push(name);
    }
  }
  return [...new Set(loaded.reverse())];
}

export function formatPrunedSkillsSection(names: readonly string[]): string {
  if (names.length === 0) return '';
  return (
    `${PRUNED_SKILLS_HEADING}\n` +
    'These skills were loaded earlier, but their instructions were summarised away. Load one again before following it.\n' +
    names.map(skillReloadMarker).join('\n')
  );
}

/* Looking up lost detail ------------------------------------------------------------------------------------------- */

/** True when the turn offers the `session_search` tool. */
export function hasSessionSearch(tools: readonly { name: string }[] | undefined): boolean {
  return Boolean(tools?.some((tool) => tool.name === SESSION_SEARCH_TOOL));
}

export function formatContextRecoverySection(sessionId: string): string {
  return (
    `${CONTEXT_RECOVERY_HEADING}\n` +
    "The messages summarised here are still kept in this conversation's history. When you need a detail this " +
    'summary does not carry (exact output, file contents, error text, what was said), look it up with ' +
    `session_search(query='<keywords>', session_id='${sessionId}', role_filter='user,assistant,tool') ` +
    'instead of guessing.'
  );
}

/* Putting it together ---------------------------------------------------------------------------------------------- */

export interface SummaryExtrasParams {
  /** Messages being summarised this time. */
  summarized: readonly ModelMessage[];
  /** Messages kept as they are after the summary (a skill loaded again there needs no marker). */
  kept?: readonly ModelMessage[];
  /** The previous summary's body, when this compaction updates one. */
  previousSummary?: string;
  /** Context window in tokens; budgets shrink below 200k so a small window still gains room. */
  contextWindow?: number;
  /** The conversation's session id, for the `session_search` pointer. */
  sessionId?: string;
  /** Whether the turn offers `session_search`; the pointer is added only then. */
  sessionSearchAvailable?: boolean;
}

/** Builds the sections appended to a summary (each starting with a blank line), or '' when there are none. */
export function buildSummaryExtras(params: SummaryExtrasParams): string {
  const previous = params.previousSummary;
  const keptSkills = new Set(collectLoadedSkills(params.kept ?? []));
  const skills = [
    ...new Set([...collectLoadedSkills(params.summarized), ...parseSkillReloadMarkers(previous)]),
  ]
    .filter((name) => !keptSkills.has(name))
    .slice(0, MAX_PRUNED_SKILL_MARKERS);

  const userWords = [
    ...collectUserWords(params.summarized),
    ...parseQuotedMessages(previous ? readSection(previous, USER_MESSAGES_HEADING) : null),
  ];

  const sections = [
    formatPrunedSkillsSection(skills),
    buildAnchorIndexSection(
      params.summarized,
      scaledBudget(ANCHOR_INDEX_BUDGET_CHARS, params.contextWindow),
      previous ? readSection(previous, ANCHOR_INDEX_HEADING) : null,
    ),
    formatUserMessagesSection(userWords, scaledBudget(USER_MESSAGES_BUDGET_CHARS, params.contextWindow)),
    params.sessionSearchAvailable && params.sessionId ? formatContextRecoverySection(params.sessionId) : '',
  ].filter(Boolean);
  // The person's quoted words and an earlier summary's index can hold a token or a link with a password in it.
  return sections.length > 0 ? redactSummarySecrets(`\n\n${sections.join('\n\n')}`) : '';
}
