/**
 * Whombat's tool policy for a Hermes turn (docs/decisions/hermes-engine.md HE-17, HE-44, HE-S147…): the plugin's
 * `$HERMES_HOME/whombat-policy.json` (`whombat_hermes/policy.py`), written by the provider before every turn from the
 * agent's keys. Hermes's `pre_tool_call` hook reads it for every tool call — Hermes's own tools by their names, Claude
 * Code's by Claude's — and the first rule that matches decides:
 *
 * - Whombat's own tools run: the server's keys engine decides behind each of them (servers and connections keep
 *   “Asks you first” there).
 * - File tools never reach into the profile (memory, sessions, sign-ins, this very file) or the CLI's sign-in home:
 *   Claude Code's may read a skill's files; Hermes's own (`HERMES_FILE_TOOLS`, which run beside the profile) may read
 *   and change the skills in it (one-person.md OP-07, OP-08), never Whombat's bookkeeping there.
 * - The tools behind a key (`KEYED_TOOLS`): Allowed runs, Ask asks a person (`approve` with the key: Hermes's approval
 *   gate → ACP `session/request_permission` → the runner → a card for the person), Off blocks.
 * - Commands and files run (each command in its own sandbox, whose guard asks about consequential ones, OP-S107); the
 *   person's own memory, sessions, skills and task list run; sub-agents (under this same policy), Hermes's questions
 *   (whose cards are declined: the agent asks in the conversation) and looking at an image run.
 * - A Feedback assessment that may look at the reported website gets the browser's looking tools only (FB-28).
 * - Anything else is blocked: a Hermes tool no key covers (cron, kanban, messaging, connectors, the desktop)
 *   is Whombat's to do, or nobody's.
 * - A capped turn (a member who may only ask, Whombat members-channels.md) looks and reads but changes nothing itself: no
 *   file writes or code of its own (`write_file`, `patch`, Claude Code's editors, `execute_code`), no memory or skill
 *   writes, no helpers, no Vault MCP servers, no browser (`browser_*`: it holds the owner's sign-ins), and no
 *   post-answer review (`review: false`); its keys already ask (`DispatchContext.agent.keys`) and its commands are the
 *   runner's to refuse or ask about.
 * - A missing answer recovered from the work already done (`replyOnly`) runs no tools and has no post-answer review in
 *   any turn: the first run had its review, and what that run saw (a Finance answer whose mark ended with it) is in the
 *   session a second review would read.
 * - A turn a member asked for (`askedByMember`: an admin and a member who sees every channel too) doesn't search past
 *   sessions (`session_search`): the owner's profile keeps every thread's, with the approval cards the owner's turns
 *   read in full and the channels the member may not see.
 * - A turn the server keeps out of past sessions (`DispatchContext.pastSessions` false: Finance was ever on here)
 *   doesn't search them either: the owner's Finance turns left invoices and amounts in them, and what the search finds
 *   reaches the server too late to keep the reply private. Digger follows this policy too, so it neither offers nor runs
 *   `session_search` there.
 * - What a Finance tool gives back stays out of memory and skills, which go into every later prompt, members' turns
 *   included: once one of Finance's tools runs in a turn (`privateTools`, kept per call by the plugin and by Digger),
 *   `memory`, `skill_manage` and file writes under the profile's skills are refused for the rest of it and the
 *   post-answer review does nothing; a turn that has Finance's answers in view from its start
 *   (`DispatchContext.memoryWrites` false) has none of them at all.
 * - A turn with the owner's books open runs only Finance's short list: Whombat's `FINANCE_TURN_TOOL_NAMES` (the server
 *   refuses the rest of its own) and the engine's local reads and questions (`FINANCE_TURN_LOCAL_TOOLS`). Commands,
 *   file writes, the browser, the web, pictures, helpers, to-dos, past sessions and the Vault are refused with
 *   `FINANCE_TURN_REFUSED`: from its start when the server says so (`DispatchContext.financeTurn`), and from its first
 *   Finance call on otherwise (`privateTools.allow`, kept per call by the plugin and by Digger), or from the first answer
 *   of Whombat's that says the books came into view (a conversation read that showed a Finance answer:
 *   `FINANCE_TURN_META`, which Whombat's MCP bridge turns into the mark `privateTools.seen` names, and Digger reads).
 *
 * Pure; the file is JSON (`hermesPolicyJson`).
 */
import {
  type DispatchContext,
  FINANCE_TOOL_NAMES,
  FINANCE_TURN_REFUSED,
  FINANCE_TURN_TOOL_NAMES,
} from '@whombat/core/contracts';
import {
  AHEAD_TOOL_NAMES,
  FINANCE_ACCOUNTANT_READ_TOOL_NAMES,
  FINANCE_READ_TOOL_NAMES,
  homeConnectorCanOffer,
  SECURITY_REPORT_TOOL_NAMES,
  THREAD_TITLE_TOOL_NAMES,
  UPDATE_NOTE_TOOL_NAMES,
} from '@whombat/core/domain';
import { KEY_CATALOG, type KeyId } from '@whombat/core/keys';
import type { ToolAsk } from '../contract';
import { isOutsideTurn } from '../outside';
import { toolKeyAccess } from '../persona/access';
import { ASSESSOR_BROWSER_BLOCKED } from './assessment';
import { SKILLS_STATE_DIR } from './skills';

export const HERMES_POLICY_FILE = 'whombat-policy.json';

export type HermesPolicyAction = 'allow' | 'approve' | 'block';

export interface HermesPolicyRule {
  /** Tool name patterns (`fnmatch`). */
  tools: string[];
  action: HermesPolicyAction;
  /** What the agent reads when a `block` stops the call. */
  message?: string;
  /** The key an `approve` stands for: the runner asks a person for it. */
  key?: KeyId;
  /** Only calls whose path arguments lie inside these directories (`$HERMES_HOME`, `$NAME`, or absolute). */
  paths?: string[];
}

export interface HermesPolicy {
  rules: HermesPolicyRule[];
  default: HermesPolicyAction;
  /**
   * Hermes's post-answer memory and skill review runs after the turn; false for a Looks ahead check (Whombat
   * looks-ahead.md), which read strangers' text: the plugin gives it a review that does nothing. Absent: true.
   */
  review?: boolean;
  /**
   * Tools whose results stay out of memory (Finance's): once one is called in a turn, `memory` and `skill_manage` are
   * refused with `message` for the rest of it and the post-answer review does nothing; with `allow`, every tool none of
   * its patterns matches is refused with `refused` too (the rules still decide the rest). The plugin and Digger keep
   * this per call; absent: no such tools. `seen` names a file whose presence counts as such a call: Whombat's MCP bridge
   * leaves it when a Whombat answer says the turn has the owner's books in view (`FINANCE_TURN_META`), before Hermes
   * reads that answer.
   */
  privateTools?: { tools: string[]; message: string; allow?: string[]; refused?: string; seen?: string };
}

/**
 * Whombat's web search is search only (web-search.md): `web_extract` has no backend, and Hermes's own error would ask the
 * agent to configure one.
 */
export const WEB_EXTRACT_REFUSED =
  'Pages aren’t read with web_extract here: open them with the browser tools, or fetch them with curl in your commands.';

/** The tools each key turns, by Hermes's names (v0.22.5) and Claude Code's. */
export const KEYED_TOOLS = {
  'web.browse': ['web_search', 'web_extract', 'x_search', 'WebFetch', 'WebSearch'],
  // Hermes's browser on the agent's Chromium (HE-42, OP-S113): every `browser_*` tool, its credential vault included.
  'browser.use': ['browser_*'],
} as const satisfies Partial<Record<KeyId, readonly string[]>>;

export type ToolKeyId = keyof typeof KEYED_TOOLS;

/**
 * Whombat's MCP tools, as Claude Code (`mcp__whombat__…`) and Hermes (`mcp__editor_whombat_<tag>__…`) name them, and the
 * person's Vault MCP servers' (`mcp__vault_<entry key>__…`: the tools the person left on, HE-S154). In a pod a Vault
 * server is the session's own (`mcp__editor_vault_<entry key>_<tag>__…`, hermes-native.md HN-W07): allowed tool by tool
 * for the keys on in this turn (`HermesPolicyOptions.pod`), never as a whole.
 */
export const WHOMBAT_TOOL_PATTERNS = ['mcp__whombat__*', 'mcp__editor_whombat_*', 'mcp__vault_*'];

/** Whombat's own MCP tools without Vault MCP servers (used for outsider turns and Feedback assessments). */
const WHOMBAT_ONLY_TOOL_PATTERNS = ['mcp__whombat__*', 'mcp__editor_whombat_*'];

/** Personal memory, session search and skill tools kept off limits in turns started by outside input. */
const OUTSIDE_MEMORY_TOOLS = ['memory', 'session_search', 'skills_list', 'skill_view', 'skill_manage'];

export const FEEDBACK_ASSESSMENT_REFUSED =
  'While assessing a report you only use Whombat’s report tools and the assessor browser when allowed.';

export const OUTSIDE_MEMORY_REFUSED =
  'This turn started from outside input, so personal memory, sessions, skills and the Vault are off limits.';

export const OUTSIDE_BROWSER_REFUSED =
  'This turn started from outside input, so the person’s browser isn’t available here.';

/**
 * A tool of a session's own MCP server as Hermes names it (`gateway/session_local_mcp.py`): `mcp__editor_<server>_<8 hex
 * tag>__<tool>`, the names with every character outside `[A-Za-z0-9_]` as `_`. Exactly that server's, not one whose name
 * starts with it.
 */
export function editorToolPattern(server: string, tool: string): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9_]/g, '_');
  return `mcp__editor_${clean(server)}_${'[0-9a-f]'.repeat(8)}__${clean(tool)}`;
}

/** What the agent reads when a session's Vault server is no key of this turn's (switched off since it began, HN-W07). */
export const VAULT_KEY_OFF = 'That key isn’t on for you in this conversation now, so this didn’t run.';
/** What the agent reads when its browser tools are called in a turn without a browser (a pod's session has them). */
export const NO_BROWSER = 'There’s no browser in this turn, so this didn’t run.';

/**
 * Hermes's `browser_exec` runs the model's Python in Hermes's own process, beside the profile's sign-ins (HE-S300): never
 * here. Its toolset is off in the config too; this holds whatever toolset a Hermes puts it in.
 */
export const BROWSER_EXEC_REFUSED =
  'browser_exec isn’t available here: use browser_navigate, browser_snapshot, browser_click and the other browser tools.';

/** Commands and files: Hermes's run in the commands' sandboxes; Claude Code's shell does, its file tools in its folder. */
const WORK_TOOLS = [
  'terminal',
  'process_manage',
  'read_file',
  'write_file',
  'patch',
  'search_files',
  'execute_code',
  'Bash',
  'BashOutput',
  'KillShell',
  'KillBash',
  'Read',
  'Edit',
  'MultiEdit',
  'Write',
  'Glob',
  'Grep',
  'LS',
  'NotebookEdit',
];

/** The person's own things (their profile) and the turn's own ways of working. */
const OWN_TOOLS = [
  'memory',
  'session_search',
  'skills_list',
  'skill_view',
  'skill_manage',
  'todo_list',
  'TodoWrite',
  'delegate_task',
  'Agent',
  'Task',
  'clarify',
  'vision_analyze',
];

/** Claude Code's tools that read or write files. */
const FILE_TOOLS = ['Read', 'Edit', 'MultiEdit', 'Write', 'Glob', 'Grep', 'LS', 'NotebookEdit'];
const READ_TOOLS = ['Read', 'Glob', 'Grep', 'LS'];
/** Hermes's own file tools (v0.22.5 `tools/file_tools.py`): they run in Hermes's process, beside the profile. */
export const HERMES_FILE_TOOLS = ['read_file', 'write_file', 'patch', 'search_files'];

export const PROFILE_REFUSED =
  'That folder is Whombat’s own (your memory, sessions and sign-ins): use your memory and session tools instead.';
export const TOOL_REFUSED = 'Whombat doesn’t use this tool; do it through Whombat’s tools or your commands.';
/**
 * A look's turn finishes the look itself (Whombat look-research.md): a helper Hermes starts in the background runs
 * after the turn ended, without Whombat's tools, so nothing it found would ever be reported.
 */
export const LOOK_HELPERS_REFUSED =
  'Look into it yourself in this turn and end with look_report: a helper would run after the turn ends, without Whombat’s tools.';
/** Hermes's and Claude Code's ways of handing work to a helper. */
const HELPER_TOOLS = ['delegate_task', 'Agent', 'Task'];
export const ASSESSOR_BROWSER_REFUSED =
  'While assessing a report the browser only looks: open, read, click, scroll and go back.';

/**
 * What the agent reads when a capped turn tries to write to the owner's memory or skills: the member's request is
 * answered, nothing of it is kept.
 */
export const CAPPED_MEMORY_REFUSED =
  'Someone who may only ask started this turn, so nothing is saved to memory or skills now. Answer them without it.';

/** What the agent reads when a capped turn tries to change a file, run code of its own, use a helper or the Vault. */
export const CAPPED_CHANGE_REFUSED =
  'Someone who may only ask started this turn, so you only look and read now: files, code, helpers and the Vault stay as they are. Answer them, and say what the owner would have to do.';

/** What the agent reads when a capped turn calls a browser tool: the browser holds the owner's sign-ins. */
export const CAPPED_BROWSER_REFUSED =
  'Someone who may only ask started this turn, so there’s no browser now. Look with your reading tools instead.';

/**
 * What the agent reads when a turn asked by someone who doesn't see every channel searches past sessions: they hold
 * every thread's conversations, those channels' too.
 */
export const HIDDEN_CHANNELS_SESSIONS_REFUSED =
  'The person who asked doesn’t see every channel here, so your past conversations aren’t searched now. Answer from this conversation and Whombat’s tools.';

/**
 * What the agent reads when a turn a member asked for, who sees every channel, searches past sessions: they hold the
 * owner's conversations, with what only the owner reads.
 */
export const MEMBER_SESSIONS_REFUSED =
  'Someone other than the owner asked for this, so your past conversations aren’t searched now. Answer from this conversation and Whombat’s tools.';

/**
 * What the agent reads when a turn the server keeps out of past sessions searches them: Finance was on here, so they hold
 * the owner's books. Whombat's own search and conversation reads still look back, and keep Finance's answers private.
 */
export const FINANCE_SESSIONS_REFUSED =
  'Past conversations aren’t searched on this Whombat, because they may hold the owner’s books. Look back with Whombat’s search and read_conversation instead.';

/** Hermes's tools that change the profile's memory or skills. */
const MEMORY_WRITE_TOOLS = ['memory', 'skill_manage'];

/**
 * Turns nobody is talking in: the agent's own schedule and an automation's step. They repeat, so a look-back after each
 * would read the whole chat again to learn nothing (Hermes skips it after its scheduled jobs too). The agent can still
 * save memory or a skill in the turn itself.
 */
const UNATTENDED_TRIGGERS: ReadonlySet<string> = new Set(['schedule', 'automation']);

/**
 * What the agent reads when it writes to memory or skills after Finance's tools ran in this conversation: memory goes
 * into every later turn, members' too.
 */
export const FINANCE_MEMORY_REFUSED =
  'This conversation holds what Finance showed you, so nothing is saved to memory or skills now. Answer without it.';

/** The tools that change files or run the model's own code: Hermes's and Claude Code's. */
const FILE_CHANGE_TOOLS = [
  'write_file',
  'patch',
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'execute_code',
];

/**
 * Hermes's process tool: it writes to, submits to and kills the background processes of its sessions, the owner's
 * among them in a pod.
 */
const PROCESS_TOOLS = ['process_manage'];

/** The person's Vault MCP servers, as Claude Code and Hermes name them, and a pod session's own. */
const VAULT_MCP_PATTERNS = ['mcp__vault_*', 'mcp__editor_vault_*'];

/** Whether the turn was asked by a member who may only ask: its changes wait for the owner, its memory stays shut. */
export function cappedTurn(ctx: Pick<DispatchContext, 'askedBy'>): boolean {
  return ctx.askedBy?.capped === true;
}

/** Whether who asked for the turn doesn't see every channel (the prompt says so). */
export function askerMissesChannels(ctx: Pick<DispatchContext, 'askedBy'>): boolean {
  return ctx.askedBy?.channelsHidden === true;
}

/**
 * Whether a member asked for the turn, an admin too, or it is capped and can't tell who asked: the server sends `access`
 * for them and null only for the owner. Such a turn reads as the member would, so its search of past sessions is off.
 */
export function askedByMember(ctx: Pick<DispatchContext, 'askedBy'>): boolean {
  return askerMissesChannels(ctx) || (ctx.askedBy != null && ctx.askedBy.access !== null);
}

/** Whether the server keeps this turn out of past sessions (Finance was ever on here). */
export function pastSessionsClosed(ctx: Pick<DispatchContext, 'pastSessions'>): boolean {
  return ctx.pastSessions === false;
}

/** Whether the server keeps this turn out of memory and skills (its session already holds Finance's results). */
export function memoryWritesClosed(ctx: Pick<DispatchContext, 'memoryWrites'>): boolean {
  return ctx.memoryWrites === false;
}

/** Whether the turn has the owner's books open from its start: only Finance's short list runs. */
export function financeTurn(ctx: Pick<DispatchContext, 'financeTurn'>): boolean {
  return ctx.financeTurn === true;
}

/** What the agent reads when a key is off for a tool. */
export function keyOffText(keyId: ToolKeyId): string {
  return `“${KEY_CATALOG[keyId].label}” is off for you, so this didn’t run.`;
}

export interface HermesPolicyOptions {
  /** A missing answer is recovered from the work already done, without running any more tools. */
  replyOnly?: boolean;
  /** Directories besides the profile that file tools stay out of: the CLI's sign-in home. */
  privateDirs?: readonly string[];
  /**
   * A Feedback assessment with a look at the reported website (FB-28, HE-S140): its browser tools but the ones that do
   * more than look (`ASSESSOR_BROWSER_BLOCKED`), and typing only to fill a login of that website it has (FB-33).
   */
  assessorBrowser?: { logins: boolean } | null;
  /**
   * The turn runs in its person's pod (hermes-native.md HN-W07, HN-W09): a session's tools were fixed when it began, so
   * the policy is the gate — the browser's tools only when the turn has a browser, the Vault servers' tools only for the
   * keys on now (`vault`: each server's name, `vault_<entry key>`, and the tools the person left on).
   */
  pod?: { browser: boolean; vault: readonly { name: string; tools: readonly string[] }[] } | null;
  /**
   * The file Whombat's MCP bridge leaves when the turn's books came into view (`privateTools.seen`): the turn's own, in
   * the profile (`hermesFinanceMark`).
   */
  financeMark?: string;
}

/**
 * A Looks ahead check (Whombat looks-ahead.md) reads strangers' text — mail, web pages — while it holds the person's:
 * Whombat's own tools only (the server serves it just the calendar, the mail, its web tools and its report), nothing of
 * Hermes's: no memory, skills or sessions (the post-answer review inherits this, so nothing it read is remembered), no
 * commands, files, browser, web of its own, Vault or helpers; and no post-answer review at all (`review: false`).
 */
export const AHEAD_REFUSED =
  'While checking ahead you use only Whombat’s tools: search_web, read_web_page, mail, files, connected docs, weather_forecast, news_headlines and ahead_report.';

/**
 * A look through new mail (looks-ahead.md, the triage) sees the most strangers' words of any turn and only picks: its one
 * tool is `ahead_triage`.
 */
export const AHEAD_TRIAGE_REFUSED =
  'While looking through new mail you only pick: end with ahead_triage, the mails’ numbers and a matter’s ref where one fits.';

/** Whombat's tools as Claude Code and Hermes name them (`mcp__whombat__<tool>`, `mcp__editor_whombat_<tag>__<tool>`). */
const whombatToolPatterns = (tools: readonly string[]) =>
  tools.flatMap((tool) => [`mcp__whombat__${tool}`, `mcp__editor_whombat_*__${tool}`]);

/**
 * A Looks ahead turn's own tools, so this policy holds on its own as well as the server: a triage pass only
 * `ahead_triage`; every other check `AHEAD_TOOL_NAMES` but that one.
 */
const AHEAD_TRIAGE_PATTERNS = whombatToolPatterns(['ahead_triage']);
const AHEAD_TOOL_PATTERNS = whombatToolPatterns(AHEAD_TOOL_NAMES.filter((t) => t !== 'ahead_triage'));

/**
 * An update note (Whombat update-notes.md) only writes: its one tool is `update_note`, and nothing of Hermes's (no
 * memory, skills, sessions, commands, files, browser or web) and no post-answer review.
 */
export const UPDATE_NOTE_REFUSED = 'While writing the update note you only write it: end with update_note.';
const UPDATE_NOTE_PATTERNS = whombatToolPatterns(UPDATE_NOTE_TOOL_NAMES);

/** A check of known security problems (Whombat security-watch.md) reads strangers' words: it only judges, with one tool. */
export const SECURITY_REFUSED =
  'While judging security problems you only judge what Whombat gave you: end with security_report.';
const SECURITY_PATTERNS = whombatToolPatterns(SECURITY_REPORT_TOOL_NAMES);

/** A thread's title (Whombat thread-titles.md) only names it: its one tool is `thread_title`, and nothing of Hermes's. */
export const THREAD_TITLE_REFUSED = 'While naming the thread you only name it: end with thread_title.';
const THREAD_TITLE_PATTERNS = whombatToolPatterns(THREAD_TITLE_TOOL_NAMES);

/**
 * Quiet Finance document reading sees only its single attached document: its only tool is `finance_document_report`,
 * and nothing of Hermes's (no memory, skills, sessions, commands, files, browser, web, or other books) runs.
 */
export const FINANCE_READ_REFUSED =
  'While reading a Finance document you may only inspect this document and call finance_document_report once.';
const FINANCE_READ_PATTERNS = whombatToolPatterns(FINANCE_READ_TOOL_NAMES);

/** Reading one of the accountant's files is the same quiet read, whose only tool is its own report. */
export const FINANCE_ACCOUNTANT_READ_REFUSED =
  'While reading the accountant’s file you may only read it and call finance_accountant_report once.';
const FINANCE_ACCOUNTANT_READ_PATTERNS = whombatToolPatterns(FINANCE_ACCOUNTANT_READ_TOOL_NAMES);

/**
 * The engine's own tools a Finance turn may still use: reading files where it works (never the profile, whose rules
 * come first), reading skills, and asking the person. None of them sends anything out.
 */
export const FINANCE_TURN_LOCAL_TOOLS = [
  'read_file',
  'search_files',
  'Read',
  'Glob',
  'Grep',
  'LS',
  'skills_list',
  'skill_view',
  'clarify',
];

/** What a Finance turn may call: Whombat's short list and the engine's local reads. */
const FINANCE_TURN_PATTERNS = [...whombatToolPatterns(FINANCE_TURN_TOOL_NAMES), ...FINANCE_TURN_LOCAL_TOOLS];

/**
 * Finance's tools: what they give back never goes into memory or skills, and from the first one on the turn runs only
 * Finance's short list (`HermesPolicy.privateTools`).
 */
const FINANCE_PRIVATE_TOOLS = {
  tools: whombatToolPatterns(FINANCE_TOOL_NAMES),
  message: FINANCE_MEMORY_REFUSED,
  allow: FINANCE_TURN_PATTERNS,
  refused: FINANCE_TURN_REFUSED,
};

/**
 * Hermes's file tools that write a file: under the profile's skills they change a skill as `skill_manage` does, so they
 * close with memory (the plugin and Digger also close them once a private tool ran).
 */
export const SKILL_FILE_WRITE_TOOLS = ['write_file', 'patch'];

/** Finance's private tools for this turn, with the mark the bridge leaves when an answer showed the books. */
function financePrivateTools(options: HermesPolicyOptions): NonNullable<HermesPolicy['privateTools']> {
  return options.financeMark
    ? { ...FINANCE_PRIVATE_TOOLS, seen: options.financeMark }
    : FINANCE_PRIVATE_TOOLS;
}

/** The turn's policy from its context: see the file comment. */
export function hermesPolicy(ctx: DispatchContext, options: HermesPolicyOptions = {}): HermesPolicy {
  const card = ctx.thread?.root.card;
  if (ctx.conversation.kind === 'dm' && card?.kind === 'pill' && card.homeQuestion) {
    const help = card.homeQuestion === 'device' && card.homeConnectorRequest?.intent === 'help';
    const propose =
      !options.replyOnly &&
      !help &&
      (card.homeQuestion === 'control' ||
        card.homeQuestion === 'rule' ||
        (card.homeQuestion === 'device' &&
          card.homeConnectorRequest &&
          homeConnectorCanOffer(card.homeConnectorRequest)));
    return {
      default: 'block',
      review: false,
      rules: [
        ...(propose ? [{ tools: whombatToolPatterns(['post_card']), action: 'allow' as const }] : []),
        {
          tools: ['*'],
          action: 'block',
          message: help
            ? 'Answer in words from the connector details shared in this thread. Do not use any tools or post a card.'
            : 'Use only the Home details shared in this thread.',
        },
      ],
    };
  }
  if (ctx.dispatch.trigger === 'finance_read') {
    const accountant = !!ctx.financeRead?.accountant;
    return {
      default: 'block',
      review: false,
      rules: [
        { tools: accountant ? FINANCE_ACCOUNTANT_READ_PATTERNS : FINANCE_READ_PATTERNS, action: 'allow' },
        {
          tools: ['*'],
          action: 'block',
          message: accountant ? FINANCE_ACCOUNTANT_READ_REFUSED : FINANCE_READ_REFUSED,
        },
      ],
    };
  }
  if (ctx.dispatch.trigger === 'thread_title')
    return {
      default: 'block',
      review: false,
      rules: [
        { tools: THREAD_TITLE_PATTERNS, action: 'allow' },
        { tools: ['*'], action: 'block', message: THREAD_TITLE_REFUSED },
      ],
    };
  if (ctx.dispatch.trigger === 'update_note')
    return {
      default: 'block',
      review: false,
      rules: [
        { tools: UPDATE_NOTE_PATTERNS, action: 'allow' },
        { tools: ['*'], action: 'block', message: UPDATE_NOTE_REFUSED },
      ],
    };
  if (ctx.dispatch.trigger === 'security')
    return {
      default: 'block',
      review: false,
      rules: [
        { tools: SECURITY_PATTERNS, action: 'allow' },
        { tools: ['*'], action: 'block', message: SECURITY_REFUSED },
      ],
    };
  if (ctx.dispatch.trigger === 'ahead' && !options.replyOnly) {
    const triage = ctx.ahead?.source === 'triage';
    return {
      default: 'block',
      review: false,
      rules: [
        { tools: triage ? AHEAD_TRIAGE_PATTERNS : AHEAD_TOOL_PATTERNS, action: 'allow' },
        { tools: ['*'], action: 'block', message: triage ? AHEAD_TRIAGE_REFUSED : AHEAD_REFUSED },
      ],
    };
  }
  const outside = isOutsideTurn(ctx);
  const memoryClosed = memoryWritesClosed(ctx);
  if (options.replyOnly)
    return {
      default: 'block',
      // A recovery is a later run of a turn that already ran: what that run saw (a Finance answer read in a conversation,
      // whose mark ended with it) is in the session the review would read. The first run had its own review.
      review: false,
      privateTools: financePrivateTools(options),
      rules: [
        {
          tools: ['*'],
          action: 'block',
          message:
            'Give the person your answer from the findings already in this session. Do not run more tools.',
        },
      ],
    };
  const look = options.assessorBrowser;
  const assessor: HermesPolicyRule[] = look
    ? [
        {
          tools: [...ASSESSOR_BROWSER_BLOCKED, ...(look.logins ? [] : ['browser_type'])],
          action: 'block',
          message: ASSESSOR_BROWSER_REFUSED,
        },
        { tools: [...KEYED_TOOLS['browser.use']], action: 'allow' },
      ]
    : [];
  // A Feedback assessment is read-only and isolated: only Whombat's report tools and, when allowed, the read-only
  // assessor browser run; memory, sessions, skills, Vault, commands, files and web tools are all blocked.
  if (ctx.dispatch.trigger === 'feedback') {
    return {
      default: 'block',
      review: false,
      rules: [
        { tools: ['browser_exec'], action: 'block', message: BROWSER_EXEC_REFUSED },
        { tools: [...WHOMBAT_ONLY_TOOL_PATTERNS], action: 'allow' },
        ...assessor,
        { tools: ['*'], action: 'block', message: FEEDBACK_ASSESSMENT_REFUSED },
      ],
    };
  }
  // A turn with the owner's books open from its start: Finance's short list only, the profile still out of reach.
  if (financeTurn(ctx))
    return {
      review: false,
      privateTools: financePrivateTools(options),
      rules: [
        { tools: whombatToolPatterns(FINANCE_TURN_TOOL_NAMES), action: 'allow' },
        {
          tools: [...FILE_TOOLS, ...HERMES_FILE_TOOLS],
          paths: [`$HERMES_HOME/skills/${SKILLS_STATE_DIR}`],
          action: 'block',
          message: PROFILE_REFUSED,
        },
        {
          tools: ['read_file', 'search_files', ...READ_TOOLS],
          paths: ['$HERMES_HOME/skills'],
          action: 'allow',
        },
        {
          tools: [...FILE_TOOLS, ...HERMES_FILE_TOOLS],
          paths: ['$HERMES_HOME', ...(options.privateDirs ?? [])],
          action: 'block',
          message: PROFILE_REFUSED,
        },
        { tools: FINANCE_TURN_LOCAL_TOOLS, action: 'allow' },
        { tools: ['*'], action: 'block', message: FINANCE_TURN_REFUSED },
      ],
      default: 'block',
    };
  const keyed: HermesPolicyRule[] = (Object.keys(KEYED_TOOLS) as ToolKeyId[]).map((key) => {
    const tools = [...KEYED_TOOLS[key]];
    const access = toolKeyAccess(ctx, key);
    if (access === 'allow') return { tools, action: 'allow' };
    if (access === 'ask') return { tools, action: 'approve', key };
    return { tools, action: 'block', message: keyOffText(key) };
  });
  const capped = cappedTurn(ctx);
  // A capped turn changes nothing itself: the owner's memory and skills, files, the model's own code, running processes,
  // helpers (which would run under this policy but past the turn) and the Vault's servers stay as they are. Reading
  // stays. It has no browser either: the agent's browser is signed in as the owner on the sites it keeps.
  const cappedRules: HermesPolicyRule[] = capped
    ? [
        { tools: ['browser_*'], action: 'block', message: CAPPED_BROWSER_REFUSED },
        { tools: MEMORY_WRITE_TOOLS, action: 'block', message: CAPPED_MEMORY_REFUSED },
        {
          tools: [...FILE_CHANGE_TOOLS, ...PROCESS_TOOLS, ...HELPER_TOOLS, ...VAULT_MCP_PATTERNS],
          action: 'block',
          message: CAPPED_CHANGE_REFUSED,
        },
      ]
    : [];
  // Past sessions hold every thread the owner's assistant talked in, with approval cards read in full and channels this
  // asker may not see; the tools that read conversations leave those out server side, the engine's own search can't.
  // Once Finance was on they hold the owner's books too, so no turn searches them.
  const askerRules: HermesPolicyRule[] = askedByMember(ctx)
    ? [
        {
          tools: ['session_search'],
          action: 'block',
          message: askerMissesChannels(ctx) ? HIDDEN_CHANNELS_SESSIONS_REFUSED : MEMBER_SESSIONS_REFUSED,
        },
      ]
    : pastSessionsClosed(ctx)
      ? [{ tools: ['session_search'], action: 'block', message: FINANCE_SESSIONS_REFUSED }]
      : [];
  // A turn with Finance's results in view keeps them out of memory and skills from its start, skill files included.
  const memoryRules: HermesPolicyRule[] = memoryClosed
    ? [
        { tools: MEMORY_WRITE_TOOLS, action: 'block', message: FINANCE_MEMORY_REFUSED },
        {
          tools: SKILL_FILE_WRITE_TOOLS,
          paths: ['$HERMES_HOME/skills'],
          action: 'block',
          message: FINANCE_MEMORY_REFUSED,
        },
      ]
    : [];
  // Turns started from outside input stay out of personal memory, sessions, skills, Vault servers and the owner's browser.
  const outsideRules: HermesPolicyRule[] = outside
    ? [
        {
          tools: [...OUTSIDE_MEMORY_TOOLS, ...VAULT_MCP_PATTERNS],
          action: 'block',
          message: OUTSIDE_MEMORY_REFUSED,
        },
        ...(look
          ? []
          : [{ tools: ['browser_*'], action: 'block' as const, message: OUTSIDE_BROWSER_REFUSED }]),
      ]
    : [];
  const pod = options.pod;
  const podRules: HermesPolicyRule[] = pod
    ? [
        ...pod.vault.flatMap((server) =>
          server.tools.length
            ? [
                {
                  tools: server.tools.map((t) => editorToolPattern(server.name, t)),
                  action: 'allow' as const,
                },
              ]
            : [],
        ),
        { tools: ['mcp__editor_vault_*'], action: 'block', message: VAULT_KEY_OFF },
        ...(pod.browser ? [] : [{ tools: ['browser_*'], action: 'block' as const, message: NO_BROWSER }]),
      ]
    : [];
  const whombatPatterns = outside ? WHOMBAT_ONLY_TOOL_PATTERNS : WHOMBAT_TOOL_PATTERNS;
  const skillPathRules: HermesPolicyRule[] = outside
    ? []
    : [
        {
          tools: [...FILE_TOOLS, ...HERMES_FILE_TOOLS],
          paths: [`$HERMES_HOME/skills/${SKILLS_STATE_DIR}`],
          action: 'block',
          message: PROFILE_REFUSED,
        },
        { tools: [...HERMES_FILE_TOOLS, ...READ_TOOLS], paths: ['$HERMES_HOME/skills'], action: 'allow' },
      ];
  return {
    ...(capped || outside || memoryClosed || UNATTENDED_TRIGGERS.has(ctx.dispatch.trigger)
      ? { review: false }
      : {}),
    privateTools: financePrivateTools(options),
    rules: [
      { tools: ['browser_exec'], action: 'block', message: BROWSER_EXEC_REFUSED },
      ...outsideRules,
      ...cappedRules,
      ...memoryRules,
      ...askerRules,
      ...podRules,
      { tools: [...whombatPatterns], action: 'allow' },
      // The skills are the agent's to read and change (Hermes's tools; Claude Code's read), but not Whombat's
      // bookkeeping among them; the rest of the profile is Whombat's. An `allow` with paths holds only when every path
      // of the call is inside. Outside turns have no skill access at all.
      ...skillPathRules,
      {
        tools: [...FILE_TOOLS, ...HERMES_FILE_TOOLS],
        paths: ['$HERMES_HOME', ...(options.privateDirs ?? [])],
        action: 'block',
        message: PROFILE_REFUSED,
      },
      ...assessor,
      // While “Browse the web” is off its own rule below says so; otherwise web_extract is refused with the way that works.
      ...(toolKeyAccess(ctx, 'web.browse') === 'deny'
        ? []
        : [{ tools: ['web_extract'], action: 'block' as const, message: WEB_EXTRACT_REFUSED }]),
      ...keyed,
      ...(ctx.dispatch.trigger === 'look' || ctx.dispatch.trigger === 'look_fix'
        ? [{ tools: HELPER_TOOLS, action: 'block' as const, message: LOOK_HELPERS_REFUSED }]
        : []),
      { tools: [...WORK_TOOLS, ...OWN_TOOLS], action: 'allow' },
      { tools: ['*'], action: 'block', message: TOOL_REFUSED },
    ],
    default: 'block',
  };
}

/** The file's text. */
export function hermesPolicyJson(policy: HermesPolicy): string {
  return `${JSON.stringify(policy, null, 2)}\n`;
}

/** Hermes's display target of a plugin's approval (`tools.approval.request_tool_approval`): `<tool> (plugin approval rule)`. */
const PLUGIN_APPROVAL = /^<([^<>\s]{1,120})> \(plugin approval rule\)$/;
/** The plugin's kind of a keyed ask (`whombat_hermes/policy.py` `ASK_KIND`). */
export const ASK_KIND = 'whombat_ask';

/**
 * A permission request Hermes's approval gate sent for a plugin's `approve` (its `rawInput`: the display target as
 * `command`, the plugin's message as `description`): null when it isn't one; `ask` null when it isn't Whombat's keyed
 * ask (nobody is asked about anything else).
 */
export function pluginApproval(rawInput: unknown): { tool: string; ask: ToolAsk | null } | null {
  const raw = typeof rawInput === 'object' && rawInput !== null ? (rawInput as Record<string, unknown>) : {};
  const command = typeof raw.command === 'string' ? raw.command : '';
  const tool = PLUGIN_APPROVAL.exec(command)?.[1];
  if (!tool) return null;
  let said: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(typeof raw.description === 'string' ? raw.description : '');
    if (typeof parsed === 'object' && parsed !== null) said = parsed as Record<string, unknown>;
  } catch {
    return { tool, ask: null };
  }
  const keyId = said.key;
  if (said.kind !== ASK_KIND || said.tool !== tool || (keyId !== 'web.browse' && keyId !== 'browser.use'))
    return { tool, ask: null };
  const detail = typeof said.detail === 'string' ? said.detail.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  const id = typeof said.ask === 'string' && ASK_ID.test(said.ask) ? said.ask : undefined;
  return { tool, ask: { keyId, tool, detail, ...(id ? { id } : {}) } };
}

/** An ask's id as the plugin makes it (32 hex). */
const ASK_ID = /^[0-9a-f]{32}$/;
/** Where the agent's words for an ask that didn't run go, in the profile (`whombat_hermes/policy.py` reads them). */
export const ASK_ANSWERS_DIR = 'whombat-asks';
