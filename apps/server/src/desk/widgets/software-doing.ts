/**
 * What each coding thread on the Software page is busy with (software-page.md): T3 Code's latest items of the thread
 * read as one of a few things it does (reading the code, thinking, editing, testing, fixing what a test found, building,
 * shipping, working with its helpers, another command), since when, which test, build or step of shipping, and what it
 * did over the last half hour. The page reads each thread at work only when T3 Code's list says it moved, and keeps its
 * items for a little longer than the trail is long.
 */

import {
  DESK_FLOW_THREADS_MAX,
  DESK_FLOW_TRAIL_MAX,
  DESK_FLOW_TRAIL_S,
  type DeskFlowDoing,
  type DeskFlowThread,
  type DeskFlowTrailPart,
} from '@whombat/core';
import { tServer } from '../../i18n/catalog';
import { commandOf, shellWriteOf } from '../../t3code/progress';
import { AT_WORK } from '../../t3code/status';
import { list, rec, str } from '../../things/words';
import { flowKey } from './software-sources';

/** Which test, build or step of shipping a thread runs: the step's words on its card. */
export type DoingWhat =
  | 'checks'
  | 'screens'
  | 'browser'
  | 'types'
  | 'lint'
  | 'tests'
  | 'fullCheck'
  | 'ci'
  | 'build'
  | 'install'
  | 'apps'
  | 'join'
  | 'push'
  | 'pullRequest'
  | 'release';

interface Kind {
  doing: DeskFlowDoing;
  what?: DoingWhat | undefined;
}

/** One of T3 Code's items of a thread as the page keeps it. */
export interface Step {
  position: number;
  run: string | null;
  /** What it says the thread does; null for what says nothing (a message, a note, a wait on a background task). */
  doing: DeskFlowDoing | null;
  what: DoingWhat | null;
  /** A command's own words for what it does, where its agent gave it some. */
  say?: string | undefined;
  failed: boolean;
  running: boolean;
  /** When it started, where the page saw it running; else unknown. */
  start: number | null;
  /** When T3 Code last changed it: its end once it is done. */
  at: number;
}

/** Which matter most when two things happen at once (a test running while the agent reads). */
const WEIGHT: Record<DeskFlowDoing, number> = {
  shipping: 9,
  testing: 8,
  building: 7,
  helpers: 6,
  editing: 5,
  fixing: 4,
  command: 3,
  reading: 2,
  thinking: 1,
};
const heavier = (a: Kind | null, b: Kind | null) =>
  !a ? b : !b ? a : WEIGHT[b.doing] > WEIGHT[a.doing] ? b : a;

/* A command ------------------------------------------------------------------------------------------------------- */

/** T3 Code's own lines after a command (Gemini's agent adds them; Claude's and Codex's put the output right after it). */
const OUTPUT_MARK =
  /^(?:Command (?:exited|running|output|failed|was)|Duration:|\[Earlier output truncated\]|Exit code|Process exited)/;
/** A line that only sets things up for the command after it. */
const SETUP = /^(?:export\s|cd\s|set\s|source\s|\.\s|ulimit\s|unset\s|[A-Za-z_][A-Za-z0-9_]*=\S*\s*$)/;

/**
 * The command of a command item: its lines up to the mark T3 Code puts after it, else its first line and the lines after
 * it while those only set things up (`export PATH=…` on a line of its own). The output never counts.
 */
export function commandLines(text: string): string {
  return splitCommand(text).command.map(commandOf).join('\n');
}

/**
 * The lines of a command item past what `commandLines` reads: lines of a longer command it leaves out, or (without T3
 * Code's mark) its output, which can't be told from more lines of the command.
 */
export function linesPastCommand(text: string): string[] {
  return splitCommand(text).rest;
}

/** A command item's lines `commandLines` reads, and the rest before the output T3 Code marked (all of it, unmarked). */
function splitCommand(text: string): { command: string[]; rest: string[] } {
  const lines = text.replace(/^\$\s*/, '').split('\n');
  const marked = lines.findIndex((l) => OUTPUT_MARK.test(l.trim()));
  if (marked > 0) {
    const read = Math.min(marked, 12);
    return { command: lines.slice(0, read), rest: lines.slice(read, marked) };
  }
  const command: string[] = [];
  for (const line of lines.slice(0, 6)) {
    command.push(line);
    if (!SETUP.test(line.trim())) break;
  }
  return { command, rest: lines.slice(command.length) };
}

/** What comes before a program on its line and says nothing of it. */
const PREFIX = new Set(['sudo', 'time', 'nice', 'exec', 'command', 'env', 'nohup', 'stdbuf', 'xargs']);
const READERS = new Set([
  'rg',
  'grep',
  'egrep',
  'find',
  'fd',
  'ls',
  'cat',
  'sed',
  'head',
  'tail',
  'wc',
  'tree',
  'jq',
  'less',
  'stat',
  'file',
  'diff',
  'du',
  'df',
  'awk',
  'sort',
  'uniq',
  'cut',
  'pwd',
  'which',
  'realpath',
  'readlink',
  'date',
  'nl',
  'column',
  'base64',
  'sha256sum',
  'journalctl',
  'systemctl',
  'ps',
  'free',
]);
const CHANGERS = new Set(['rm', 'mv', 'cp', 'mkdir', 'touch', 'chmod', 'ln', 'apply_patch', 'patch']);
const QUIET = new Set([
  'cd',
  'export',
  'source',
  '.',
  'set',
  'true',
  'false',
  ':',
  'echo',
  'printf',
  'sleep',
  'wait',
]);

/** A package runner's script or command, after its own flags (`pnpm --filter x exec vitest` → `vitest`). */
function scriptOf(args: readonly string[]): { name: string; rest: string[] } {
  const rest = [...args];
  while (rest.length) {
    const a = rest[0] ?? '';
    if (a === '--filter' || a === '-F' || a === '-C' || a === '--dir' || a === '--prefix' || a === '-w') {
      rest.splice(0, a === '-w' ? 1 : 2);
    } else if (a.startsWith('-') || a === 'exec' || a === 'run' || a === 'dlx' || a === 'x') rest.shift();
    else break;
  }
  return { name: rest[0] ?? '', rest: rest.slice(1) };
}

function scriptKind(name: string, rest: readonly string[]): Kind | null {
  const s = name.toLowerCase();
  if (/^(visual|visual:.*|ref:shot|shots)$/.test(s)) return { doing: 'testing', what: 'screens' };
  if (/^(e2e|e2e:.*|playwright)$/.test(s)) return { doing: 'testing', what: 'browser' };
  if (/^(typecheck|tsc|check-types|types)$/.test(s)) return { doing: 'testing', what: 'types' };
  if (/^(lint|lint:.*|biome|eslint|format|format:.*|prettier)$/.test(s))
    return { doing: 'testing', what: 'lint' };
  if (/^(test|test:.*|tests|vitest|jest|mocha|contracts:gen:check|contracts:test:go)$/.test(s))
    return { doing: 'testing', what: 'tests' };
  if (s === 'check') return { doing: 'testing', what: 'fullCheck' };
  if (/^publish:/.test(s)) return { doing: 'building', what: 'apps' };
  if (s === 'contracts:release') return { doing: 'shipping', what: 'release' };
  if (/^(build|build:.*|tsup|esbuild)$/.test(s) || (s === 'vite' && rest[0] === 'build'))
    return { doing: 'building', what: 'build' };
  if (/^(install|i|add|remove|update|up|ci)$/.test(s)) return { doing: 'building', what: 'install' };
  return s ? { doing: 'command' } : null;
}

/** git's own options before its command that take the next word (`git -C <dir> commit`, `git -c k=v push`). */
const GIT_OPTION_WITH_WORD = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env']);

/** git's command after its own options (`git -C x --no-pager commit` → `commit`). */
export function gitCommandOf(args: readonly string[]): string {
  let at = 0;
  while (at < args.length) {
    const a = args[at] ?? '';
    if (GIT_OPTION_WITH_WORD.has(a)) at += 2;
    else if (a.startsWith('-')) at += 1;
    else break;
  }
  return args[at] ?? '';
}

/** One program and its arguments, as a command line runs it. */
function programKind(words: readonly string[]): Kind | null {
  let at = 0;
  while (at < words.length) {
    const w = words[at] ?? '';
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || PREFIX.has(w)) at += 1;
    else if (w === 'timeout') at += 2;
    else break;
  }
  const program = (words[at] ?? '').split('/').at(-1)?.toLowerCase() ?? '';
  const args = words.slice(at + 1);
  const sub = args[0] ?? '';
  if (!program || QUIET.has(program)) return null;
  switch (program) {
    case 'land':
      return sub === 'status' || sub === 'overlap'
        ? { doing: 'reading' }
        : { doing: 'shipping', what: 'join' };
    case 'candidate':
    case 'promote':
    case 'app-publish':
      return { doing: 'shipping', what: 'release' };
    case 'fast-test': {
      if (sub === 'history' || sub === 'status' || args.includes('--dry-run')) return { doing: 'reading' };
      const inner = args.indexOf('--');
      const ran = sub === 'run' && inner >= 0 ? programKind(args.slice(inner + 1)) : null;
      return ran && ran.doing !== 'command' ? ran : { doing: 'testing', what: 'checks' };
    }
    case 'ci-platform':
      return sub === 'run' ? { doing: 'testing', what: 'ci' } : { doing: 'reading' };
    case 'git': {
      const command = gitCommandOf(args);
      if (command === 'push') return { doing: 'shipping', what: 'push' };
      if (
        /^(commit|add|merge|rebase|cherry-pick|revert|stash|checkout|switch|reset|restore|apply|am|mv|rm)$/.test(
          command,
        )
      )
        return { doing: 'editing' };
      return { doing: 'reading' };
    }
    case 'gh':
      return (sub === 'pr' && /^(create|merge|ready)$/.test(args[1] ?? '')) ||
        (sub === 'release' && args[1] === 'create')
        ? { doing: 'shipping', what: 'pullRequest' }
        : { doing: 'reading' };
    case 'pnpm':
    case 'npm':
    case 'yarn':
    case 'bun':
    case 'npx':
    case 'pnpx':
    case 'bunx': {
      const { name, rest } = scriptOf(args);
      return scriptKind(name, rest);
    }
    case 'vitest':
    case 'jest':
    case 'pytest':
    case 'mocha':
      return { doing: 'testing', what: 'tests' };
    case 'tsc':
      return { doing: 'testing', what: 'types' };
    case 'biome':
    case 'eslint':
    case 'prettier':
    case 'gofmt':
    case 'golangci-lint':
    case 'shellcheck':
    case 'ruff':
      return { doing: 'testing', what: 'lint' };
    case 'playwright':
      return { doing: 'testing', what: 'browser' };
    case 'go':
      return sub === 'test'
        ? { doing: 'testing', what: 'tests' }
        : sub === 'vet'
          ? { doing: 'testing', what: 'lint' }
          : sub === 'build'
            ? { doing: 'building', what: 'build' }
            : sub === 'mod'
              ? { doing: 'building', what: 'install' }
              : { doing: 'command' };
    case 'cargo':
      return sub === 'test' || sub === 'nextest'
        ? { doing: 'testing', what: 'tests' }
        : sub === 'clippy' || sub === 'fmt'
          ? { doing: 'testing', what: 'lint' }
          : sub === 'build'
            ? { doing: 'building', what: 'build' }
            : { doing: 'command' };
    case 'nix':
      return sub === 'build'
        ? { doing: 'building', what: 'build' }
        : sub === 'flake' && args[1] === 'check'
          ? { doing: 'testing', what: 'tests' }
          : { doing: 'command' };
    case 'nix-build':
    case 'make':
      return { doing: 'building', what: 'build' };
    case 'docker':
      return sub === 'build' ? { doing: 'building', what: 'build' } : { doing: 'command' };
    default:
      if (READERS.has(program)) return { doing: 'reading' };
      if (CHANGERS.has(program)) return { doing: 'editing' };
      // A word that isn't a program (a part of a quoted pattern split at its `|`) says nothing.
      return /^[a-z][a-z0-9._+-]*$/.test(program) ? { doing: 'command' } : null;
  }
}

/** Each program a command line runs (between `&&`, `||`, `;`, `|`, lines and `$(…)`), with what it does; null: nothing. */
export function commandParts(command: string): { words: string[]; kind: Kind | null }[] {
  // `"$(git config whombat.ops)"/bin/land` → `S/bin/land`: one word, its program after the last slash. What is quoted
  // (a pattern with `|` in it, a commit's message) is one word too.
  const line = command
    .replace(/"?\$\([^()]*\)"?/g, 'S')
    .replace(/"(?:[^"\\]|\\.)*"|'[^']*'|`[^`]*`/g, 'Q')
    .replace(/["'`]/g, '');
  return line
    .split(/\s*(?:&&|\|\||;|\||\n|\$\(|\))\s*/)
    .map((part) => part.trim().split(/\s+/).filter(Boolean))
    .filter((words) => words.length > 0)
    .map((words) => ({ words, kind: programKind(words) }));
}

/** What a command line does: the one of its programs that matters most, or an edit when it writes a file of the code. */
export function commandKind(command: string): Kind {
  let kind: Kind | null = null;
  for (const part of commandParts(command)) kind = heavier(kind, part.kind);
  for (const first of command.split('\n'))
    if (shellWriteOf(first.trim()) !== null) kind = heavier(kind, { doing: 'editing' });
  return kind ?? { doing: 'command' };
}

/* A tool ---------------------------------------------------------------------------------------------------------- */

const EDIT_TOOL =
  /^(edit|write|multiedit|notebookedit|apply_patch|str_replace\w*|replace_file_content|multi_replace_file_content|write_to_file|write_file|create_file|edit_file|delete_file)$/;
const READ_TOOL =
  /^(read|read_file|view_file|view|grep|grep_search|glob|ls|list_dir|find_by_name|codebase_search|search|notebookread|webfetch|websearch|web_search|read_url_content|search_web|toolsearch|tool_search|skill|t3_thread_read|t3_thread_list|t3_thread_search|task_status|ci_logs|pull_request_read)$/;
const PLAN_TOOL = /^(todowrite|todo_write|update_plan|write_todos|exitplanmode|enterplanmode)$/;
const HELPER_TOOL =
  /^(task|agent|subagent|spawn_agent|delegate_task|t3_thread_wait|t3_thread_send|wait_agent|sendmessage|send_message)$/;
const BROWSER_TOOL = /^(preview_\w+|html_render|html_preview|browser_\w+|device_screenshot)$/;
const SHIP_TOOL = /^(link_pull_request|pull_request_create|pull_request_merge)$/;

/** A tool's own name: without its server (`mcp__t3-code__…`, `t3-code.…`) or Gemini's “Run ” before it. */
export function toolName(text: string): string {
  const name = (/"toolName"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? '').trim().toLowerCase();
  return (
    name
      .replace(/^run\s+/, '')
      .split(/__|\./)
      .at(-1) ?? ''
  );
}

export function toolKind(name: string): Kind | null {
  if (EDIT_TOOL.test(name)) return { doing: 'editing' };
  if (READ_TOOL.test(name)) return { doing: 'reading' };
  if (PLAN_TOOL.test(name)) return { doing: 'thinking' };
  if (HELPER_TOOL.test(name)) return { doing: 'helpers' };
  if (BROWSER_TOOL.test(name)) return { doing: 'testing', what: 'browser' };
  if (SHIP_TOOL.test(name)) return { doing: 'shipping', what: 'pullRequest' };
  if (name === 'ci_rerun') return { doing: 'testing', what: 'ci' };
  return null;
}

/* An item --------------------------------------------------------------------------------------------------------- */

/** The items that do something while they run; a plan stays “running” while its steps are open. */
const ACTIONS = new Set([
  'command_execution',
  'dynamic_tool',
  'mcp_tool_call',
  'file_change',
  'subagent',
  'web_search',
]);
const FAILED = new Set(['failed', 'error', 'declined']);

/** What one of T3 Code's items says the thread does. */
export function itemKind(item: Record<string, unknown>): Kind | null {
  const text = str(item.text) ?? '';
  switch (str(item.type)) {
    case 'command_execution': {
      const command = commandLines(text);
      return /^preparing workspace$/i.test(command.trim()) ? null : commandKind(command);
    }
    case 'dynamic_tool':
    case 'mcp_tool_call':
      return toolKind(toolName(text));
    case 'file_change':
      return { doing: 'editing' };
    case 'reasoning':
    case 'plan':
    case 'todo_list':
    case 'proposed_plan':
      return { doing: 'thinking' };
    case 'web_search':
      return { doing: 'reading' };
    case 'subagent':
      return { doing: 'helpers' };
    default:
      return null;
  }
}

/**
 * A command's description as a line people can read (“Compare the two readings”): one short line that isn't itself a
 * command; nothing otherwise. Agents describe most of the commands they run, and the ones they leave running.
 */
export function saidOf(description: unknown): string | undefined {
  const said = (str(description) ?? '').trim();
  if (said.length < 4 || said.length > 120 || !/^\p{L}[^\n]*\s/u.test(said)) return undefined;
  if (/[`$|;<>{}\\=]|&&|\s--?[a-z]|(?:^|\s)[~.]?\//i.test(said)) return undefined;
  return said.charAt(0).toUpperCase() + said.slice(1).replace(/[.…]+$/, '');
}

/** One item as the page keeps it; null without a place in the thread or a time. */
export function stepOf(item: Record<string, unknown>): Step | null {
  const position = item.position;
  const at = Date.parse(str(item.updatedAt) ?? '');
  if (typeof position !== 'number' || !Number.isFinite(position) || !Number.isFinite(at)) return null;
  const kind = itemKind(item);
  const status = str(item.status) ?? '';
  const say = saidOf(item.commandDescription);
  return {
    position,
    run: str(item.runId),
    doing: kind?.doing ?? null,
    what: kind?.what ?? null,
    ...(say ? { say } : {}),
    failed: FAILED.has(status),
    running: status === 'running' && ACTIONS.has(str(item.type) ?? ''),
    start: null,
    at,
  };
}

/* What it does now and what it did -------------------------------------------------------------------------------- */

/** How the thread is as T3 Code's page of it says: its status, its turn, and the background work it waits for. */
export interface Live {
  status: string;
  activeRun: string | null;
  /** Helpers it waits for (delegates, sub-agents, a thread it waits on). */
  helpers: number;
  /** Background commands it waits for, as T3 Code describes them. */
  commands: string[];
}

export function liveOf(body: unknown): Live {
  const thread = rec(rec(body).thread);
  const tasks = list(thread.pendingBackgroundTasks).map(rec);
  const helper = (t: Record<string, unknown>) => str(t.kind) === 'subagent' || !!str(t.childThreadId);
  return {
    status: str(thread.status) ?? '',
    activeRun: str(thread.activeRunId),
    helpers: tasks.filter(helper).length + (thread.blockedOnThreadWait === true ? 1 : 0),
    commands: tasks.filter((t) => !helper(t)).flatMap((t) => str(t.description) ?? str(t.title) ?? []),
  };
}

/** The steps in their order, each step after a failed test until the next test counted as fixing what it found. */
export function withFixing(steps: readonly Step[]): Step[] {
  let broken: Step | null = null;
  return steps.map((s) => {
    if (s.doing === 'testing' && !s.running) broken = s.failed ? s : null;
    else if (
      broken &&
      (s.doing === 'reading' || s.doing === 'thinking' || s.doing === 'editing' || s.doing === 'command')
    )
      return { ...s, doing: 'fixing', what: broken.what };
    return s;
  });
}

/** What a thread does now, since when (ms), and which test, build or step of shipping. */
export interface Doing {
  doing: DeskFlowDoing;
  since: number;
  what: DoingWhat | null;
  /** The command's own words for it. */
  say?: string | undefined;
  /** Its turn waits for a command it left running. */
  held?: boolean | undefined;
}

/** An action older than this, with nothing but thinking after it, no longer says what the thread does. */
const FRESH_MS = 3 * 60_000;

/** Where the thing a step does began: the first of the steps doing the same just before it, thinking in between. */
function sinceOf(steps: readonly Step[], index: number): number {
  const doing = steps[index]?.doing;
  let first = index;
  for (let j = index - 1; j >= 0; j--) {
    const s = steps[j];
    if (!s?.doing || (s.doing === 'thinking' && doing !== 'thinking')) continue;
    if (s.doing !== doing) break;
    first = j;
  }
  const step = steps[first];
  if (!step) return 0;
  const before = steps[first - 1]?.at;
  return step.start ?? (before !== undefined && before < step.at ? before : step.at);
}

/**
 * What the thread does now: the background work T3 Code holds it for, else its newest action still running in its turn,
 * else its newest action of the last three minutes, else thinking while its turn goes on. `steps` in their order, as
 * `withFixing` gives them.
 */
export function doingNow(steps: readonly Step[], live: Live, now: number): Doing | null {
  const last = steps.at(-1)?.at ?? now;
  if (live.status === 'waiting') {
    const command = live.commands[0];
    if (command !== undefined) {
      const kind = commandKind(command);
      const say = saidOf(command);
      return { doing: kind.doing, what: kind.what ?? null, since: last, held: true, ...(say ? { say } : {}) };
    }
    if (live.helpers > 0) return { doing: 'helpers', what: null, since: last };
  }
  let action = -1;
  let latest = -1;
  let running = -1;
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (!s?.doing) continue;
    if (latest < 0) latest = i;
    if (action < 0 && s.doing !== 'thinking') action = i;
    if (running < 0 && s.running && s.doing !== 'thinking' && (!live.activeRun || s.run === live.activeRun))
      running = i;
  }
  const at = (i: number) => steps[i]?.at ?? 0;
  const pick =
    running >= 0
      ? running
      : action >= 0 && now - at(action) <= FRESH_MS
        ? action
        : latest >= 0 && now - at(latest) <= FRESH_MS
          ? latest
          : -1;
  const step = steps[pick];
  const told = (s: Step, i: number): Doing => ({
    doing: s.doing ?? 'command',
    what: s.what,
    since: sinceOf(steps, i),
    ...(s.say ? { say: s.say } : {}),
  });
  if (step?.doing) return told(step, pick);
  // A long answer being written leaves no item until it is done.
  if (live.status === 'running') return { doing: 'thinking', what: null, since: last };
  const stale = steps[action];
  return stale?.doing ? told(stale, action) : null;
}

const TRAIL_MS = DESK_FLOW_TRAIL_S * 1000;
const BUCKETS = DESK_FLOW_TRAIL_MAX;
const BUCKET_MS = TRAIL_MS / BUCKETS;
/** How long a step seen only when done may have taken: a command long, a thought or a read not. */
const LONG_MS = 30 * 60_000;
const SHORT_MS = 3 * 60_000;
const LONG = new Set<DeskFlowDoing>(['testing', 'building', 'shipping', 'command', 'helpers']);

/**
 * What the thread did over the last half hour, oldest first, in parts of whole 20-second slices: each slice is what
 * the heaviest of the steps in it did (a test over a read), a test that failed marked; slices with nothing are a part
 * without `doing`. `now` (what it does now, since when) fills the time since its last step. Nothing when it did nothing.
 */
export function trailOf(
  steps: readonly Step[],
  now: number,
  current: Doing | null,
): DeskFlowTrailPart[] | undefined {
  const from = now - TRAIL_MS;
  const slices: (Step | null)[] = Array.from({ length: BUCKETS }, () => null);
  const paint = (s: Step, start: number, end: number) => {
    if (end < from || !s.doing) return;
    const first = Math.max(0, Math.floor((start - from) / BUCKET_MS));
    const lastSlice = Math.min(BUCKETS - 1, Math.floor((end - from) / BUCKET_MS));
    for (let b = first; b <= lastSlice; b++) {
      const was = slices[b];
      if (!was?.doing || WEIGHT[s.doing] > WEIGHT[was.doing]) slices[b] = s;
    }
  };
  steps.forEach((s, i) => {
    if (!s.doing) return;
    const end = s.running ? now : s.at;
    const before = steps[i - 1]?.at;
    const cap = LONG.has(s.doing) ? LONG_MS : SHORT_MS;
    const start = s.start ?? Math.max(end - cap, before !== undefined && before < end ? before : end - 1000);
    paint(s, start, end);
  });
  if (current) {
    const last = steps.at(-1)?.at ?? current.since;
    paint(
      {
        position: -1,
        run: null,
        doing: current.doing,
        what: current.what,
        failed: false,
        running: true,
        start: null,
        at: now,
      },
      Math.max(last, current.since),
      now,
    );
  }
  if (!slices.some((s) => s?.doing)) return undefined;
  const parts: DeskFlowTrailPart[] = [];
  for (const s of slices) {
    const doing = s?.doing ?? undefined;
    const failed = doing === 'testing' && s?.failed ? true : undefined;
    const prev = parts.at(-1);
    if (prev && prev.doing === doing && prev.failed === failed) prev.s += BUCKET_MS / 1000;
    else parts.push({ ...(doing ? { doing } : {}), s: BUCKET_MS / 1000, ...(failed ? { failed } : {}) });
  }
  return parts;
}

/* Reading the threads ------------------------------------------------------------------------------------------- */

/** A thread as the page keeps it: its items of the last while, and what T3 Code's list said when it was read. */
interface Kept {
  steps: Map<number, Step>;
  live: Live | null;
  /** The list's item count and time of last change at the last read; a read is due when either moved. */
  seen: string | null;
  /** A read is going (or failed then): when it started. */
  reading: number | null;
}

/** Each T3 Code's threads, by T3 Code's id. */
const KEPT = new Map<string, Map<string, Kept>>();
/** Items kept: a little longer than the trail, at most this many. */
const KEEP_MS = TRAIL_MS + 5 * 60_000;
const KEEP_MAX = 400;
/** A read that hasn't answered may be tried again after this long. */
const RETRY_MS = 30_000;
/** Items asked for the first time a thread is read, and on each read after; and their text, enough for a command. */
export const DOING_FIRST_ITEMS = 30;
export const DOING_NEXT_ITEMS = 15;
export const DOING_ITEM_CHARS = 240;
const DOING_WAIT_MS = 2_500;

/** A thread as T3 Code's list shows it: its id, item count and time of last change. */
export interface ListedThread {
  id: string;
  items: number;
  updatedAt: string;
}

/** What each thread does now and did, for the page's thread cards. */
export interface ThreadDoing {
  doing: Doing | null;
  trail: DeskFlowTrailPart[] | undefined;
}

/** Each item of a read into the kept ones: one seen running keeps when it started; the old ones go. */
export function keepSteps(kept: Map<number, Step>, body: unknown, now: number): void {
  for (const item of list(rec(body).items).map(rec)) {
    const step = stepOf(item);
    if (!step) continue;
    const was = kept.get(step.position);
    kept.set(step.position, { ...step, start: was?.start ?? (step.running ? step.at : null) });
  }
  const positions = [...kept.keys()].sort((a, b) => a - b);
  for (const p of positions.slice(0, Math.max(0, positions.length - KEEP_MAX))) kept.delete(p);
  for (const [p, s] of kept) if (now - s.at > KEEP_MS && !s.running) kept.delete(p);
}

/**
 * What each of these threads does now and did over the last half hour. Each thread is read again only when the list
 * says it moved since its last read (its newest items only), at most this many at once, waited for at most 2.5 s; a
 * slower answer is kept for the next read. Threads no longer listed are let go.
 */
export async function threadDoings(
  connectionId: string,
  threads: readonly ListedThread[],
  read: (threadId: string, limit: number) => Promise<unknown>,
  now: number,
): Promise<Map<string, ThreadDoing>> {
  const all = KEPT.get(connectionId) ?? new Map<string, Kept>();
  KEPT.set(connectionId, all);
  const ids = new Set(threads.map((t) => t.id));
  for (const id of [...all.keys()]) if (!ids.has(id)) all.delete(id);
  const reads: Promise<void>[] = [];
  for (const t of threads) {
    const kept = all.get(t.id) ?? { steps: new Map(), live: null, seen: null, reading: null };
    all.set(t.id, kept);
    const seen = `${t.items}\n${t.updatedAt}`;
    if (kept.seen === seen || (kept.reading !== null && now - kept.reading < RETRY_MS)) continue;
    kept.reading = now;
    reads.push(
      read(t.id, kept.seen === null ? DOING_FIRST_ITEMS : DOING_NEXT_ITEMS).then(
        (body) => {
          keepSteps(kept.steps, body, now);
          kept.live = liveOf(body);
          kept.seen = seen;
          kept.reading = null;
        },
        () => undefined,
      ),
    );
  }
  if (reads.length) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(reads),
      new Promise<void>((done) => {
        timer = setTimeout(done, DOING_WAIT_MS);
      }),
    ]);
    if (timer) clearTimeout(timer);
  }
  const out = new Map<string, ThreadDoing>();
  for (const t of threads) {
    const kept = all.get(t.id);
    if (!kept?.live) continue;
    const steps = withFixing([...kept.steps.values()].sort((a, b) => a.position - b.position));
    const doing = doingNow(steps, kept.live, now);
    out.set(t.id, { doing, trail: trailOf(steps, now, doing) });
  }
  return out;
}

/** A thread as the page lists it: also its lead, if it is a helper, and its status. */
export interface CodeThread extends ListedThread {
  parent: string | null;
  status: string;
}

/**
 * What each top-level thread at work does now and did lately, by its card's key, through `read` (T3 Code's
 * `t3_thread_read` with these arguments). Those in `first` (the page keeps a
 * place for them) and then the newest, as many as the page shows and two more.
 */
export async function readDoings(
  code: { connectionId: string; threads: readonly CodeThread[] },
  read: (args: Record<string, unknown>) => Promise<unknown>,
  now: Date,
  first: ReadonlySet<string> = new Set(),
): Promise<Map<string, ThreadDoing>> {
  const top = code.threads
    .filter((t) => !t.parent && (AT_WORK as readonly string[]).includes(t.status))
    .sort(
      (a, b) => Number(first.has(b.id)) - Number(first.has(a.id)) || b.updatedAt.localeCompare(a.updatedAt),
    )
    .slice(0, DESK_FLOW_THREADS_MAX + 2);
  const found = await threadDoings(
    code.connectionId,
    top,
    (threadId, limit) =>
      read({ threadId, view: 'activity', limit, maxCharsPerItem: DOING_ITEM_CHARS, runLimit: 1 }),
    now.getTime(),
  );
  return new Map([...found].map(([id, d]) => [flowKey(code.connectionId, id), d]));
}

/**
 * The words on a thread's card for the test, build or step of shipping it runs, or the test it fixes; else the words the
 * command it runs came with.
 */
export function doingStep(locale: string | null | undefined, d: Doing | null): string | undefined {
  if (!d?.what) return d?.say;
  const what = tServer(locale, `desk.software.what.${d.what}`);
  return d.doing === 'fixing' ? tServer(locale, 'desk.software.failed', { what }) : what;
}

/** A thread's card with what it does now, since when and what it did; the step's words only where it has none. */
export function withDoing(
  t: DeskFlowThread,
  d: ThreadDoing | undefined,
  locale: string | null | undefined,
): DeskFlowThread {
  if (!d) return t;
  const step = t.state === 'working' && !t.step ? doingStep(locale, d.doing) : undefined;
  return {
    ...t,
    ...(step ? { step: step.slice(0, 120) } : {}),
    ...(d.doing ? { doing: d.doing.doing, doingSince: new Date(d.doing.since).toISOString() } : {}),
    ...(d.doing?.held && t.state === 'working' ? { held: true } : {}),
    ...(d.trail?.length ? { trail: d.trail } : {}),
  };
}

/** Forget every kept thread (tests). */
export function forgetThreadDoings(): void {
  KEPT.clear();
}
