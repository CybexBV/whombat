/**
 * A job the agent hands to T3 Code while software development is on (docs/decisions/software-development.md): the
 * launch names its kind of work (`workKind`, Whombat's own argument, never sent on), Whombat picks the AI that builds
 * it, keeps the standing rules (pull first, full access) and gives a change without a finish line its repository's
 * usual one. The code project the work is in may have its own choices over Settings (docs/decisions/projects-place.md):
 * a kind of work, the finish line. The agent reads who builds in the call's answer and names it in its line.
 */
import {
  kindSetupOf,
  resolveFinishLine,
  type SoftwareSetup,
  type T3FinishLine,
  WorkKind,
} from '@whombat/core';
import { softwareForPlace } from '../code-projects/settings-overrides';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import { isOwnRepository } from '../t3code/finish';
import { repoOfProject } from '../t3code/project-repo';
import { handoverWatch } from '../t3code/reads';
import { choiceLine, chooseBuilder, KIND_WORDS, modelWords, t3Caps } from './choose';
import { requiredReviewsFor, reviewLines, withReviewers } from './review';

/** Whombat's own arguments to `t3_thread_launch`, taken out before T3 Code sees the call. */
const OWN_ARGS = ['workKind', 'defaultModel', 'oneOff'] as const;

/** The line a launch's message carries once, when every job starts from the latest code. */
export const PULL_FIRST_MARK = 'Start from the latest code:';
const PULL_FIRST_LINE = `${PULL_FIRST_MARK} pull the default branch (or start from origin’s) before you change or judge anything.`;

export type SoftwareHandover =
  | {
      ok: true;
      args: Record<string, unknown>;
      finishLine: T3FinishLine | undefined;
      note: string | null;
      configure?: Record<string, unknown>;
      requiredReviews?: string[];
    }
  | { ok: false; message: string };

/** The kinds' ids as the agent writes them, for its refusal. */
const KINDS_TEXT = WorkKind.options.map((k) => `"${k}"`).join(', ');

/** `args` without Whombat's own arguments. */
export function withoutOwnArgs(args: Record<string, unknown>): Record<string, unknown> {
  if (!OWN_ARGS.some((k) => Object.hasOwn(args, k))) return args;
  const out = { ...args };
  for (const k of OWN_ARGS) delete out[k];
  return out;
}

/** The standing rules on a launch's arguments: full access, and a worktree from origin with a line to pull first. */
export function withRules(
  args: Record<string, unknown>,
  rules: SoftwareSetup['rules'],
  /** A worktree starts from origin; false where the caller picks its own base (a delegation's places). */
  origin = true,
) {
  const out = { ...args };
  if (rules.fullAccess) out.runtimeMode = 'full-access';
  if (rules.pullFirst) {
    const ws = out.workspaceStrategy;
    if (origin && ws && typeof ws === 'object' && (ws as Record<string, unknown>).type === 'worktree')
      out.workspaceStrategy = { ...(ws as Record<string, unknown>), startFromOrigin: true };
    if (typeof out.message === 'string' && out.message.trim() && !out.message.includes(PULL_FIRST_MARK))
      out.message = `${out.message.trimEnd()}\n\n${PULL_FIRST_LINE}`;
  }
  return out;
}

/**
 * New work, on a fresh thread or a finished one, follows Software development settings.
 * A message steering a running job keeps the builder it started with.
 */
export async function softwareHandover(
  services: Services,
  call: { burrowId: string; connection: CatalogConnectionRow; reportTurn: boolean; prompt?: boolean },
  tool: string,
  raw: Record<string, unknown>,
  finishLine: T3FinishLine | undefined,
): Promise<SoftwareHandover> {
  const args = withoutOwnArgs(raw);
  const send = tool === 't3_thread_send';
  const skip = { ok: true as const, args, finishLine, note: null };
  if (
    call.reportTurn ||
    (!send && tool !== 't3_thread_launch') ||
    (send && !finishLine && raw.workKind === undefined)
  )
    return skip;
  const watch =
    send && typeof args.threadId === 'string'
      ? await handoverWatch(services.db, call.burrowId, call.connection.id, args.threadId)
      : undefined;
  if (send && (watch?.state !== 'idle' || watch.goAheadSince))
    return watch?.merge?.state === 'wanted' && finishLine ? { ...skip, finishLine: 'pr' } : skip;
  // Settings, with the own choices of the code project the work is in (a launch's project, a thread's recorded one).
  const place = await softwareForPlace(services, call.burrowId, {
    connectionId: call.connection.id,
    t3ProjectId: !send && typeof args.projectId === 'string' ? args.projectId : null,
    threadId: send && typeof args.threadId === 'string' ? args.threadId : null,
  });
  if (!place) return skip;
  const { setup, overrides } = place;
  const kind = WorkKind.safeParse(raw.workKind);
  if (!kind.success)
    return {
      ok: false,
      message: `Name the kind of work with workKind: one of ${KINDS_TEXT}. Nothing ran and nobody was asked.`,
    };
  let out = withRules(args, setup.rules);
  if (send) delete out.runtimeMode;
  let note: string | null = null;
  const k = kindSetupOf(setup, kind.data);
  const caps =
    k.builder || k.reviewers.length
      ? await t3Caps(services, call.burrowId, [
          ...k.reviewers,
          ...(k.builder ? [k.builder] : []),
          ...(k.fallback ? [k.fallback] : []),
        ])
      : null;
  // The person named the AI for this job, or chose T3 Code's own: theirs stands.
  const named = !!out.modelSelection || raw.defaultModel === true;
  if (!named) {
    const choice = chooseBuilder(setup, kind.data, caps);
    if (choice.use === 'wait') {
      const where = overrides?.kinds[kind.data]
        ? `the project ${place.projectName}’s own settings`
        : 'Settings → Software development';
      return {
        ok: false,
        message: `${modelWords(choice.builder)}, the ${KIND_WORDS[kind.data]} builder in ${where}, can’t run in T3 Code now and has no fallback. Ask the person: wait, use another AI this time (launch again with it as modelSelection), or T3 Code’s own choice (defaultModel: true). Nothing ran.`,
      };
    }
    if (choice.use === 'model') out = { ...out, modelSelection: choice.selection };
    note = choiceLine(kind.data, choice);
  }
  // Its reviewers check the change before it goes further, whoever builds it.
  out.message = withReviewers(out.message, reviewLines(k, caps, 'job'));
  // A change without a finish line takes its repository's usual one; a look changes nothing, so it has none.
  let line = finishLine;
  if (!line && !call.prompt && kind.data !== 'research') {
    let repo = watch?.repo;
    if (typeof out.projectId === 'string') {
      const lookup = () => repoOfProject(services, call.connection, String(out.projectId));
      repo = await lookup()
        .catch(lookup)
        .catch(() => null);
    }
    if (repo === null)
      return {
        ok: false,
        message:
          'T3 Code couldn’t confirm the repository’s finish setting. Try again or specify finishLine. Nothing ran.',
      };
    if (repo) line = resolveFinishLine(setup, overrides, repo) ?? (isOwnRepository(repo) ? 'beta' : 'landed');
  }
  let configure: Record<string, unknown> | undefined;
  if (send && out.modelSelection) {
    configure = { threadId: out.threadId, modelSelection: out.modelSelection };
    delete out.modelSelection;
  }
  return {
    ok: true,
    args: out,
    ...(configure ? { configure } : {}),
    requiredReviews: requiredReviewsFor(setup, [{ workKind: kind.data }]),
    finishLine: line,
    note: note ? `${note} Say which AI builds it in your one line.` : null,
  };
}
