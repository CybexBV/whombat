/**
 * Run notices (docs/decisions/bp-automations.md BP-C28): a run that failed, was stopped or needs a person says so in
 * the thread it started from, with a link to the run. Posted by the automation's principal in the transition's own
 * commit, so once per such change and never without it.
 */

import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { appLinkUrl } from '../commands/burrows';
import type { ApplyContext } from '../commit/types';
import { automationRunSteps, automationRuns } from '../db/schema/index';
import { postMessage } from '../domain/messages';
import { loadConversationRow } from '../read/conversations';
import { shortName } from '../read/principals';
import { publisherCheck } from './authority';
import { outsidersRun } from './runs';
import { startsRunThread } from './steps/thread';

/** At most `max` characters, cut at a word with “…”. */
function clipWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max / 2)).trimEnd()}…`;
}

/** Where people read about a run: its page in the web app. */
export function automationRunUrl(ctx: Pick<ApplyContext, 'services' | 'burrow'>, number: number): string {
  return appLinkUrl(ctx.services, `/${ctx.burrow.slug}/automation-runs/${number}`);
}

/**
 * Whether a quiet step of the run asked its agent: its request may be gone from Chat since (`removeQuietRequest`), with
 * the run's thread, so the run had one all the same.
 */
async function askedQuietly(tx: ApplyContext['tx'], runId: string): Promise<boolean> {
  const [run] = await tx
    .select({ definition: automationRuns.definition })
    .from(automationRuns)
    .where(eq(automationRuns.id, runId));
  const quiet = (run?.definition.steps ?? []).flatMap((s, idx) =>
    s.kind === 'dispatch_agent' && s.quiet ? [idx] : [],
  );
  if (!quiet.length) return false;
  const [asked] = await tx
    .select({ idx: automationRunSteps.idx })
    .from(automationRunSteps)
    .where(
      and(
        eq(automationRunSteps.runId, runId),
        inArray(automationRunSteps.idx, quiet),
        isNotNull(automationRunSteps.promptMessageId),
      ),
    )
    .limit(1);
  return !!asked;
}

/**
 * Posts the notice when the automation may post there: the run has a thread — or was started by a message, whose run
 * posts in its publisher's own room and starts its thread there with the notice (one-agent.md OA-S100) — and its
 * publisher is still allowed and in the room. `ctx.actor` must be the automation's principal. Returns the notice's id,
 * or null when none was posted.
 */
export async function postRunNotice(
  ctx: ApplyContext,
  run: {
    id: string;
    number: number;
    burrowId: string;
    publishedById: string;
    conversationId: string;
    threadRootId: string | null;
    trigger: { kind: string; messageId?: string | null };
  },
  name: string,
  status: 'failed' | 'cancelled' | 'needs_review',
  error: string | null,
): Promise<string | null> {
  // A run whose quiet step asked had a thread, though its request may be gone: what went wrong starts one (quiet-runs.md).
  if (!run.threadRootId && !run.trigger.messageId && !(await askedQuietly(ctx.tx, run.id))) return null;
  const who = await publisherCheck(ctx.tx, run.burrowId, run.publishedById);
  if (!who.ok) return null;
  const conversation = await loadConversationRow(ctx.tx, run.conversationId);
  if (!conversation || conversation.burrowId !== run.burrowId) return null;
  // Said like a colleague would: what happened to which automation, Whombat's own reason in a sentence or two, and the
  // run's page behind a link for whoever wants the steps (no run number, no bare address).
  const reason = error ? ` ${clipWords(error.replace(/\s+/g, ' ').trim(), 240)}` : '';
  // In a channel everyone reads it and the owner hears only what mentions them: it names and mentions the publisher.
  // A failure notice also mentions the publisher in any room so a room set to Mentions still tells them.
  const owner = conversation.kind === 'channel' ? `@${shortName(who.publisher)}` : null;
  const head =
    status === 'needs_review'
      ? `“${name}” is waiting for ${owner ?? 'you'} to check a step.`
      : `${owner ? `${owner} ` : ''}“${name}” ${status === 'cancelled' ? 'was stopped' : 'didn’t finish'}.`;
  const posted = await postMessage(ctx, {
    conversation,
    text: `${head}${reason} [See what happened](${automationRunUrl(ctx, run.number)})`,
    threadRootId: run.threadRootId,
    mentions: owner || status === 'failed' ? [who.publisher.id] : [],
    dispatch: false,
    outsidersRun: outsidersRun(run.trigger),
  });
  if (!run.threadRootId) await startsRunThread(ctx.tx, run.id, posted.id);
  return posted.id;
}
