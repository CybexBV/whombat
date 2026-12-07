/**
 * What the person sees of work the agent handed to T3 Code (docs/decisions/t3code.md T3-24…T3-28): a watch's thread
 * as a `Handoff` for the Whombat thread it was handed over from, and T3 Code's latest items as steps in plain words.
 * Pure: T3 Code's answers and the watch's row in, words out.
 */
import {
  HANDOFF_COUNCIL_STEP,
  HANDOFF_STEPS_MAX,
  type Handoff,
  type HandoffActivityItem,
  type HandoffFinishLine,
  type HandoffStep,
} from '@whombat/core';
import { list, rec, str } from '../things/words';
import { commandOf, progressOf, progressParts, shellWriteOf } from './progress';
import { AT_WORK, FINISHED, outcomeOf, type T3Status } from './status';

/** Ended work shows this long at most, until the agent answered after it. */
export const HANDOFF_ENDED_SHOWN_MS = 30 * 60_000;
/** A job that ended with a receipt is listed this long, so its job view keeps it (t3code.md T3-40). */
export const HANDOFF_RECEIPT_SHOWN_MS = 7 * 86_400_000;

const TEXT_MAX = 120;
const DETAIL_MAX = 200;

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const baseName = (path: string) => path.trim().split(/[\\/]/).filter(Boolean).at(-1) ?? path.trim();

/** A step's words, each saying only what kind of work it is: all a step says but a changed file's name. */
const WORDS = {
  pr: 'Opening a pull request',
  push: 'Pushing the changes to GitHub',
  commit: 'Saving the changes',
  tests: 'Running the tests',
  check: 'Checking the code',
  build: 'Building it',
  install: 'Installing what it needs',
  read: 'Reading the code',
  command: 'Running a command',
  ask: 'Asking a question',
  helper: 'Handing part of it to a helper',
  web: 'Looking on the web',
  plan: 'Planning the work',
  change: 'Changing the code',
  tool: 'Using a tool',
  workspace: 'Getting the workspace ready',
  file: 'Changing a file',
  think: 'Thinking it through',
  answer: 'Writing its answer',
  image: 'Looking at an image',
  tidy: 'Tidying up its notes',
} as const;

const KIND_WORDS = new Set<string>([...Object.values(WORDS), HANDOFF_COUNCIL_STEP]);

/**
 * A step's words as a member the owner invited reads them: what kind of work it is, never the name of a file it changes
 * (“Changing handoff.ts” reads “Changing a file”).
 */
export const memberStepWords = (text: string): string => (KIND_WORDS.has(text) ? text : WORDS.file);

/** A command's plain words, from what it runs. */
function commandWords(command: string): string {
  const c = command.toLowerCase();
  if (/\bgh\s+pr\s+create\b/.test(c)) return WORDS.pr;
  if (/\bgit\s+push\b/.test(c)) return WORDS.push;
  if (/\bgit\s+commit\b/.test(c)) return WORDS.commit;
  if (/\b(vitest|jest|pytest|playwright|mocha)\b|\b(test|tests|e2e)\b|\bcargo\s+test\b|\bgo\s+test\b/.test(c))
    return WORDS.tests;
  if (/\b(tsc|typecheck|biome|eslint|lint|check)\b/.test(c)) return WORDS.check;
  if (/\b(build|compile|make)\b/.test(c)) return WORDS.build;
  if (/\b(install|add)\b/.test(c) && /\b(pnpm|npm|yarn|pip|cargo|bun|apt)\b/.test(c)) return WORDS.install;
  if (
    /^(\s*(cd\s+\S+\s*&&\s*)?)(rg|grep|find|ls|cat|sed|head|tail|wc|git\s+(log|show|diff|status|grep))\b/.test(
      c,
    )
  )
    return WORDS.read;
  return WORDS.command;
}

/** A tool's plain words, from T3 Code's `dynamic_tool` item (its text is the call as JSON). */
function toolWords(text: string): string {
  const name = /"toolName"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? '';
  if (/question/i.test(name)) return WORDS.ask;
  if (/^(task|agent|subagent)/i.test(name)) return WORDS.helper;
  if (/web|fetch|search/i.test(name)) return WORDS.web;
  if (/todo|plan/i.test(name)) return WORDS.plan;
  if (/^(read|grep|glob|ls|view)/i.test(name)) return WORDS.read;
  if (/^(edit|write|multiedit|patch)/i.test(name)) return WORDS.change;
  return WORDS.tool;
}

/** A step as the watch keeps it: with T3 Code's item id, so the next read updates it in place. */
export interface StoredStep extends HandoffStep {
  id: string;
}

/** One of T3 Code's items as a step; null for what isn't one (the person's message, a question it waits on). */
function stepOf(item: Record<string, unknown>): StoredStep | null {
  const type = str(item.type);
  const text = str(item.text)?.trim() ?? '';
  const title = str(item.title)?.trim() || null;
  const id = str(item.itemId) ?? (typeof item.position === 'number' ? `#${item.position}` : null);
  if (!id) return null;
  const done = str(item.status) !== 'running' && str(item.status) !== 'waiting';
  const step = (words: string, detail: string | null): StoredStep => ({
    id: id.slice(0, 400),
    text: cut(words, TEXT_MAX),
    detail: detail ? cut(detail, DETAIL_MAX) : null,
    done,
  });
  switch (type) {
    case 'command_execution': {
      const command =
        text
          .split('\n')[0]
          ?.replace(/^\$\s*/, '')
          .trim() ?? '';
      if (/^preparing workspace$/i.test(command) || /^workspace ready$/i.test(title ?? ''))
        return step(WORDS.workspace, null);
      // What runs, without the shell Codex wraps it in; a file written from the shell is a change like any other.
      const run = commandOf(text);
      const file = shellWriteOf(run);
      if (file !== null)
        return step(file ? `Changing ${cut(baseName(file), 80)}` : WORDS.change, command || title);
      return step(commandWords(run), command || title);
    }
    case 'file_change': {
      const file = text.split('\n')[0]?.trim();
      return step(file ? `Changing ${cut(baseName(file), 80)}` : WORDS.file, null);
    }
    case 'dynamic_tool':
    case 'mcp_tool_call':
      return step(toolWords(text), title);
    case 'reasoning':
      return step(WORDS.think, null);
    case 'plan':
    case 'todo_list':
      return step(WORDS.plan, null);
    case 'web_search':
      return step(WORDS.web, title);
    case 'subagent':
      return step(WORDS.helper, title);
    case 'assistant_message':
      return step(WORDS.answer, null);
    case 'image_view':
      return step(WORDS.image, null);
    case 'context_compaction':
      return step(WORDS.tidy, null);
    default:
      return null;
  }
}

/** How many steps a watch keeps. */
const KEPT_STEPS = 12;

/**
 * The watch's steps after a `t3_thread_read` (activity view): the items it read update the steps it had (by T3 Code's
 * item id) or follow them, the latest `KEPT_STEPS` kept.
 */
export function mergeSteps(kept: unknown, body: unknown): StoredStep[] {
  const steps = keptSteps(kept);
  for (const s of list(rec(body).items).map(rec).map(stepOf)) {
    if (!s) continue;
    const at = steps.findIndex((k) => k.id === s.id);
    if (at >= 0) steps[at] = s;
    else steps.push(s);
  }
  return steps.slice(-KEPT_STEPS);
}

function keptSteps(v: unknown): StoredStep[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((s): StoredStep[] => {
    const r = rec(s);
    const id = str(r.id);
    const text = str(r.text);
    return id && text ? [{ id, text, detail: str(r.detail) ?? null, done: r.done === true }] : [];
  });
}

/** The steps shown: the same words in a row once (five reads are one “Reading the code”), the latest few. */
export function shownSteps(kept: unknown): HandoffStep[] {
  const steps: HandoffStep[] = [];
  for (const { text, detail, done } of keptSteps(kept)) {
    const last = steps.at(-1);
    const step = { text, detail, done };
    if (last && last.text === text) steps[steps.length - 1] = step;
    else steps.push(step);
  }
  return steps.slice(-HANDOFF_STEPS_MAX);
}

/** `Codex · gpt-5.5` from the thread's AI program and model. */
export function programOf(body: unknown): string | null {
  const t = rec(rec(body).thread);
  const instance = str(t.providerInstanceId);
  const model = str(t.model);
  const names: Record<string, string> = {
    claudeAgent: 'Claude',
    codex: 'Codex',
    cursor: 'Cursor',
    opencode: 'OpenCode',
  };
  const program = instance ? (names[instance] ?? instance) : null;
  return [program, model].filter(Boolean).join(' · ').slice(0, 80) || null;
}

/** When the thread's latest run ended, as T3 Code says. */
export function runEndedOf(body: unknown): Date | null {
  const v = str(rec(list(rec(body).recentRuns)[0]).completedAt);
  const d = v ? new Date(v) : null;
  return d && Number.isFinite(d.getTime()) ? d : null;
}

/** The parts of a watch's row a hand-over is made of. */
export interface HandoffRow {
  threadId: string;
  title: string;
  conversationId: string;
  threadRootId: string | null;
  agentId: string;
  state: 'watching' | 'idle';
  armedAt: Date;
  status: string | null;
  pending: string | null;
  asks: string | null;
  steps: unknown;
  program: string | null;
  url: string | null;
  prs: unknown;
  runStartedAt: Date | null;
  runEndedAt: Date | null;
  /** The job's progress (`progress.ts`); null on a row from before it. */
  progress?: unknown;
  /** The job's result message in the thread, once Whombat posted one. */
  resultMessageId?: string | null;
  /** Timeline item count kept on the watch. */
  items?: number;
  /** How far the job goes (`pr`, `landed`, `beta`). */
  finishLine?: HandoffFinishLine | null;
  /** When the job stopped with a plan waiting for the person's go-ahead. */
  goAheadSince?: Date | null;
  /** Repository (`owner/name`) when known. */
  repo?: string | null;
}

/**
 * Turns a `t3_thread_read` (`view: 'activity'`) response into structured live activity entries for
 * `conversations.handoffActivity` (readable from web and mobile away from LAN).
 */
export function activityItemsOf(body: unknown, memberOnly = false): HandoffActivityItem[] {
  const out: HandoffActivityItem[] = [];
  for (const item of list(rec(body).items).map(rec)) {
    const type = str(item.type);
    const id = str(item.itemId) ?? (typeof item.position === 'number' ? `#${item.position}` : null);
    if (!type || !id) continue;
    const position =
      typeof item.position === 'number' && Number.isInteger(item.position) && item.position >= 0
        ? item.position
        : out.length;
    const rawStatus = str(item.status);
    const status: HandoffActivityItem['status'] =
      rawStatus === 'running'
        ? 'running'
        : rawStatus === 'waiting'
          ? 'waiting'
          : rawStatus === 'failed' || rawStatus === 'error' || rawStatus === 'declined'
            ? 'failed'
            : 'done';
    const rawAt = str(item.updatedAt);
    const at = rawAt && Number.isFinite(Date.parse(rawAt)) ? new Date(Date.parse(rawAt)).toISOString() : null;
    const rawBy = str(item.createdBy);
    const by: HandoffActivityItem['by'] =
      rawBy === 'user' ? 'user' : rawBy === 'agent' ? 'agent' : rawBy ? 'system' : null;
    const text = str(item.text)?.trim() ?? '';
    const title = str(item.title)?.trim() || null;
    if (type === 'user_message' || type === 'assistant_message') {
      if (!text) continue;
      out.push({
        id: id.slice(0, 300),
        position,
        kind: 'message',
        text: cut(memberOnly ? (type === 'user_message' ? 'Sent a message' : 'Wrote an update') : text, 2000),
        detail: null,
        status,
        at,
        by: by ?? (type === 'user_message' ? 'user' : 'agent'),
      });
      continue;
    }
    if (type === 'user_input_request') {
      out.push({
        id: id.slice(0, 300),
        position,
        kind: 'question',
        text: cut(title ?? WORDS.ask, 2000),
        detail: memberOnly ? null : text ? cut(text, 1000) : null,
        status,
        at,
        by: 'agent',
      });
      continue;
    }
    if (type === 'approval_request') {
      out.push({
        id: id.slice(0, 300),
        position,
        kind: 'approval',
        text: 'Needs approval in T3 Code',
        detail: memberOnly ? null : text ? cut(text, 1000) : null,
        status,
        at,
        by: 'system',
      });
      continue;
    }
    const step = stepOf(item);
    if (!step) continue;
    const kind: HandoffActivityItem['kind'] =
      type === 'command_execution'
        ? 'command'
        : type === 'file_change'
          ? 'file'
          : type === 'subagent'
            ? 'helper'
            : type === 'plan' || type === 'todo_list' || type === 'proposed_plan'
              ? 'plan'
              : type === 'reasoning'
                ? 'thinking'
                : type === 'dynamic_tool' || type === 'mcp_tool_call'
                  ? 'tool'
                  : 'other';
    out.push({
      id: id.slice(0, 300),
      position,
      kind,
      text: cut(memberOnly ? memberStepWords(step.text) : step.text, 2000),
      detail: memberOnly ? null : step.detail ? cut(step.detail, 1000) : null,
      status,
      at,
      by,
    });
  }
  return out.slice(-60);
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.length > 0) : [];

/**
 * A watch as the person sees it, or null when there is nothing to show: a watched thread is at work (`working`,
 * `finishing`), asks the agent (`asked`), waits for the person's OK (`needs_ok`), waits for a pull request's checks
 * (`checks`) or has just ended (`ended`, also once the watch went quiet, for `HANDOFF_ENDED_SHOWN_MS`). A watch that went
 * quiet any other way (the agent stopped it, a week without work) shows nothing.
 */
export function handoffOf(row: HandoffRow, now: Date): Handoff | null {
  const status = row.status as T3Status | null;
  const finished = !!status && (FINISHED.includes(status) || status === 'idle');
  const prs = strings(row.prs).slice(0, 5);
  const progress = progressOf(row.progress);
  const parts = progressParts(progress, null);
  const project = parts.project ?? (row.repo ? (row.repo.split('/').at(-1)?.slice(0, 80) ?? null) : null);
  const planWaiting = row.goAheadSince != null;
  const base = {
    id: row.threadId,
    to: 't3code' as const,
    conversationId: row.conversationId,
    rootId: row.threadRootId,
    agentId: row.agentId,
    title: row.title.slice(0, 160) || 'A T3 Code thread',
    since: (row.runStartedAt ?? row.armedAt).toISOString(),
    endedAt: null,
    outcome: null,
    steps: shownSteps(row.steps),
    asks: row.asks?.slice(0, 300) ?? null,
    pullRequests: [] as string[],
    program: row.program,
    url: row.url,
    ...parts,
    project,
    finishLine: row.finishLine ?? null,
    planWaiting,
    ...(typeof row.items === 'number' && row.items >= 0 ? { itemCount: row.items } : {}),
    // The question shows only while T3 Code waits on it.
    question: row.pending === 'question' ? progress.question : null,
    questions: row.pending === 'question' ? parts.questions : [],
    resultMessageId: row.resultMessageId ?? null,
  };
  const ended = (): Handoff | null =>
    status && finished
      ? {
          ...base,
          ...progressParts(progress, outcomeOf(status)),
          project,
          finishLine: row.finishLine ?? null,
          planWaiting,
          question: null,
          questions: [],
          state: 'ended',
          endedAt: (row.runEndedAt ?? now).toISOString(),
          outcome: outcomeOf(status),
          asks: null,
        }
      : null;
  if (row.state === 'idle') {
    const at = row.runEndedAt?.getTime();
    const shown = progress.receipt ? HANDOFF_RECEIPT_SHOWN_MS : HANDOFF_ENDED_SHOWN_MS;
    if (at === undefined || now.getTime() - at > shown) return null;
    return ended();
  }
  // Just handed over, not read yet: at work.
  if (!status) return { ...base, state: 'working', asks: null };
  if (finished) {
    // Its run ended, but work it waits for still goes on (delegated work, a command it waits for): not over yet.
    if (progress.held) return { ...base, state: 'finishing', asks: null };
    if (prs.length)
      return {
        ...base,
        state: 'checks',
        endedAt: row.runEndedAt?.toISOString() ?? null,
        pullRequests: prs,
        asks: null,
      };
    return ended();
  }
  if (row.pending === 'approval') return { ...base, state: 'needs_ok' };
  if (row.pending === 'question') return { ...base, state: 'asked' };
  if (status === 'waiting') return { ...base, state: 'finishing', asks: null };
  return AT_WORK.includes(status) ? { ...base, state: 'working', asks: null } : null;
}
