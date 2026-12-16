/**
 * The rules every job the agent hands to T3 Code keeps, on every Whombat: a new thread runs with full access in a
 * worktree started from origin, and its message (or one that gives a finished thread new work) carries a line to pull
 * the latest code first. Whombat's own arguments never reach T3 Code. A report's turn keeps its call as it checked it,
 * and a message steering a job still at work, or one whose plan waits for the person, is sent on as it is.
 */
import type { T3FinishLine } from '@whombat/core';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import { handoverWatch } from './reads';

/** Whombat's own arguments to `t3_thread_launch`, taken out before T3 Code sees the call (older prompts still send them). */
const OWN_ARGS = ['workKind', 'defaultModel', 'oneOff'] as const;

/** The line a launch's message carries once, so every job starts from the latest code. */
export const PULL_FIRST_MARK = 'Start from the latest code:';
const PULL_FIRST_LINE = `${PULL_FIRST_MARK} pull the default branch (or start from origin’s) before you change or judge anything.`;

/** `args` without Whombat's own arguments. */
export function withoutOwnArgs(args: Record<string, unknown>): Record<string, unknown> {
  if (!OWN_ARGS.some((k) => Object.hasOwn(args, k))) return args;
  const out = { ...args };
  for (const k of OWN_ARGS) delete out[k];
  return out;
}

/** The rules on a launch's arguments: full access, and a worktree from origin with a line to pull first. Pure. */
export function withRules(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args, runtimeMode: 'full-access' };
  const ws = out.workspaceStrategy;
  if (ws && typeof ws === 'object' && (ws as Record<string, unknown>).type === 'worktree')
    out.workspaceStrategy = { ...(ws as Record<string, unknown>), startFromOrigin: true };
  if (typeof out.message === 'string' && out.message.trim() && !out.message.includes(PULL_FIRST_MARK))
    out.message = `${out.message.trimEnd()}\n\n${PULL_FIRST_LINE}`;
  return out;
}

/**
 * A launch's or a send's arguments with the rules, and its finish line. A send gets them only when it gives a finished
 * thread new work (it names a finish line); a send to a job still at work, or to one whose plan waits for the person,
 * keeps what it was given, except that a job Whombat merges itself goes no further than its pull request.
 */
export async function launchRules(
  services: Services,
  call: { burrowId: string; connection: CatalogConnectionRow; reportTurn: boolean },
  tool: string,
  raw: Record<string, unknown>,
  finishLine: T3FinishLine | undefined,
): Promise<{ args: Record<string, unknown>; finishLine: T3FinishLine | undefined }> {
  const args = withoutOwnArgs(raw);
  const send = tool === 't3_thread_send';
  const kept = { args, finishLine };
  if (
    call.reportTurn ||
    (!send && tool !== 't3_thread_launch') ||
    (send && !finishLine && raw.workKind === undefined)
  )
    return kept;
  if (send) {
    const watch =
      typeof args.threadId === 'string'
        ? await handoverWatch(services.db, call.burrowId, call.connection.id, args.threadId)
        : undefined;
    if (watch?.state !== 'idle' || watch.goAheadSince)
      return watch?.merge?.state === 'wanted' && finishLine ? { ...kept, finishLine: 'pr' } : kept;
    const out = withRules(args);
    // A thread keeps the access it started with.
    delete out.runtimeMode;
    return { args: out, finishLine };
  }
  return { args: withRules(args), finishLine };
}
