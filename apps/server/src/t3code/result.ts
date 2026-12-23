/**
 * A job's result as a message (docs/decisions/t3code.md): when a job handed to T3 Code from a person's thread truly
 * ends, Whombat puts T3 Code's last answer in that thread itself, in the assistant's name, marked `Message.jobResult`.
 * The agent, woken right after, tells the person what came of it in its own words, which the apps show over the report's
 * chart, changes and choices, so the report itself notifies nobody (`t3ThreadMoved` tells the person of it only when
 * nobody was woken).
 *
 * A report is never lost to a later run's words. The next end of the same job takes the message's place only when it
 * goes on with the same work: the run that carried out the person's answers on it (T3 Code writes its whole report
 * again), or a run T3 Code started by itself when a command the thread left running ended, while the message is still
 * the thread's latest word. A run someone asked for since (the person in T3 Code, the agent) and a run that was stopped
 * or failed get a message of their own. Runs inside the wake's commit (`t3ThreadMoved`).
 */
import { JOB_REPORT_MAX, type JobResult, type JobResultSend, messageTextFits, topics } from '@whombat/core';
import { and, desc, eq, gt, isNotNull, isNull, or } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import { messageColumns, messages, type T3WatchRow } from '../db/schema/index';
import { unlinkLocalPaths } from '../domain/local-links';
import { refreshMessageNotifications } from '../domain/message-edits';
import { postMessage } from '../domain/messages';
import { indexMessage } from '../domain/search-index';
import { linkAttachments, putOnMessage } from '../files/commands';
import { loadConversationRow } from '../read/conversations';
import { loadMessageRow, loadMessages, type MessageRow } from '../read/messages';
import { onlyWaits, stripPlanWait } from './brief';
import { mergePictures, takePictures } from './pictures';
import { progressOf } from './progress';
import { withoutReviewEvidence } from './review-evidence';

/** What the watcher read of the run that ended: its report (null: it wrote none) and the facts beside it. */
export interface JobReport {
  text: string | null;
  jobResult: Omit<JobResult, 'sends'>;
}

/** The result message's words when the run left no report. A completed run without one gets no message. */
export const NO_REPORT_WORDS = {
  failed: 'T3 Code ran into a problem before it wrote a report.',
  stopped: 'T3 Code was stopped before it wrote a report.',
} as const;

/**
 * The report as a result message keeps it: its start, up to `JOB_REPORT_MAX`, without the plan-wait marker. An answer
 * that only says what the thread waits for is no report.
 */
export function reportOf(answer: string | null): { text: string | null; cut: boolean } {
  const said = stripPlanWait(withoutReviewEvidence(answer))?.trim();
  if (!said || onlyWaits(said)) return { text: null, cut: false };
  if (said.length <= JOB_REPORT_MAX) return { text: said, cut: false };
  return { text: said.slice(0, JOB_REPORT_MAX).trimEnd(), cut: true };
}

/** The person's answers on the message started the run that is ending: the last sending isn't done yet. */
export const sendPending = (result: JobResult | null | undefined) => result?.sends.at(-1)?.doneAt === null;

/** The sendings after the run ended: the one it carried out marked done, with how the run ended. */
function sendsAfter(result: JobResult, ended: Omit<JobResult, 'sends'>): JobResultSend[] {
  const last = result.sends.at(-1);
  if (!last || last.doneAt !== null) return result.sends;
  return [...result.sends.slice(0, -1), { ...last, doneAt: ended.endedAt, outcome: ended.outcome }];
}

/** Whether anything was written in the message's Whombat thread after it. */
async function writtenAfter(ctx: ApplyContext, m: MessageRow): Promise<boolean> {
  const [later] = await ctx.tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, m.conversationId),
        gt(messages.ord, m.ord),
        isNull(messages.deletedAt),
        m.threadRootId
          ? eq(messages.threadRootId, m.threadRootId)
          : or(isNull(messages.threadRootId), eq(messages.threadRootId, m.id)),
      ),
    )
    .limit(1);
  return !!later;
}

/**
 * Posts the job's result in the watch's thread, or updates the one it posted before (see the file's comment). Returns
 * the message's id, or null when there is nothing to post (a completed run that wrote no report).
 */
export async function postJobResult(
  ctx: ApplyContext,
  watch: T3WatchRow,
  report: JobReport,
): Promise<string | null> {
  const outcome = report.jobResult.outcome;
  const known = watch.resultMessageId ? await loadMessageRow(ctx.tx, watch.resultMessageId) : undefined;
  const was =
    known &&
    !known.deletedAt &&
    known.burrowId === ctx.burrow.id &&
    known.conversationId === watch.conversationId
      ? known.jobResult
      : null;
  if (known && was && sendPending(was)) {
    // The person's answers on the message started the run: its report is the whole one again. A run that didn't
    // complete wrote none, so the report stays as it was and only the sending says how it ended.
    if (outcome === 'completed') return updateInPlace(ctx, watch, known, was, report);
    return answersEnded(ctx, known, was, report.jobResult);
  }
  const goesOn =
    known &&
    was &&
    outcome === 'completed' &&
    !progressOf(watch.progress).asked &&
    !(await writtenAfter(ctx, known));
  if (known && was && goesOn) return updateInPlace(ctx, watch, known, was, report);

  // A stopped run's last words are where it was cut off, never its report.
  const said = outcome === 'stopped' ? null : report.text;
  const words = said ?? (outcome === 'completed' ? null : NO_REPORT_WORDS[outcome]);
  if (!words) return null;
  const conversation = await loadConversationRow(ctx.tx, watch.conversationId);
  if (!conversation) return null;
  // The thread it was handed over from, while it is there; else the top of the conversation.
  const root = watch.threadRootId ? await loadMessageRow(ctx.tx, watch.threadRootId) : undefined;
  // The pictures of a run that didn't complete show work that may not be there: they wait for one that does.
  const { pictures, files } =
    outcome === 'completed' ? await takePictures(ctx, watch) : { pictures: [], files: [] };
  const posted = await postMessage(ctx, {
    conversation,
    text: words,
    threadRootId: root && root.conversationId === conversation.id ? root.id : null,
    // Not a request for the agent: the wake that tells it is the watcher's. The agent's words are the news, so the
    // report itself makes no push or inbox row.
    dispatch: false,
    notify: false,
    attachmentIds: files.map((f) => f.id),
    jobResult: { ...report.jobResult, ...(pictures.length ? { pictures } : {}), sends: [] },
  });
  await linkAttachments(ctx.tx, ctx, posted.id, files);
  return posted.id;
}

/**
 * The job's results in this thread are live: a deploy the agent recorded there succeeded (`deployments/commands.ts`).
 * The newest result and the earlier ones of the same T3 Code thread that weren't live yet say so. Returns whether one
 * did, so the deploy needs no message of its own.
 */
export async function markResultsLive(
  ctx: ApplyContext,
  place: { conversationId: string; threadRootId: string },
  live: NonNullable<JobResult['live']>,
): Promise<boolean> {
  const rows = await ctx.tx
    .select(messageColumns)
    .from(messages)
    .where(
      and(
        eq(messages.burrowId, ctx.burrow.id),
        eq(messages.conversationId, place.conversationId),
        eq(messages.threadRootId, place.threadRootId),
        isNotNull(messages.jobResult),
        isNull(messages.deletedAt),
      ),
    )
    .orderBy(desc(messages.ord));
  const newest = rows[0]?.jobResult;
  if (!newest) return false;
  const same = rows.filter(
    (r) =>
      r.jobResult?.handoffId === newest.handoffId && r.jobResult.outcome === 'completed' && !r.jobResult.live,
  );
  for (const row of same) {
    const [updated] = await ctx.tx
      .update(messages)
      .set({ jobResult: { ...(row.jobResult as JobResult), live } })
      .where(eq(messages.id, row.id))
      .returning(messageColumns);
    if (!updated) continue;
    for (const message of await loadMessages(ctx.tx, [updated], null))
      ctx.publish(topics.conversation(message.conversationId), { type: 'message.updated', message });
  }
  return same.length > 0;
}

/**
 * The sending the run carried out marked done with how it ended, the report and its facts as they were. Sent as
 * `message.updated`; nobody is notified, as the report didn't change.
 */
async function answersEnded(
  ctx: ApplyContext,
  row: MessageRow,
  was: JobResult,
  ended: Omit<JobResult, 'sends'>,
): Promise<string> {
  const jobResult: JobResult = { ...was, sends: sendsAfter(was, ended) };
  const [updated] = await ctx.tx
    .update(messages)
    .set({ jobResult })
    .where(eq(messages.id, row.id))
    .returning(messageColumns);
  if (!updated) return row.id;
  for (const message of await loadMessages(ctx.tx, [updated], null))
    ctx.publish(topics.conversation(message.conversationId), { type: 'message.updated', message });
  return row.id;
}

/**
 * The same message with the new run's report and facts: its earlier text when the run wrote none, the sending the run
 * carried out marked done. Sent as `message.updated`; `editedAt` stays, as nobody edited it. Nobody is notified here:
 * the agent tells the person what the new run came to.
 */
async function updateInPlace(
  ctx: ApplyContext,
  watch: T3WatchRow,
  row: MessageRow,
  was: JobResult,
  report: JobReport,
): Promise<string> {
  const typed = report.text ? unlinkLocalPaths(report.text) : row.text;
  const text = messageTextFits(typed) ? typed : row.text;
  // Its earlier pictures stay, the same screen's newer ones in their place.
  const taken = await takePictures(ctx, watch);
  const { pictures, gone } = mergePictures(was.pictures ?? [], taken.pictures);
  await putOnMessage(
    ctx.tx,
    ctx,
    row,
    taken.files.map((f) => f.id),
    gone,
  );
  const jobResult: JobResult = {
    ...report.jobResult,
    ...(pictures.length ? { pictures } : {}),
    sends: sendsAfter(was, report.jobResult),
  };
  const [updated] = await ctx.tx
    .update(messages)
    .set({ text, jobResult })
    .where(eq(messages.id, row.id))
    .returning(messageColumns);
  if (!updated) return row.id;
  if (text !== row.text) await refreshMessageNotifications(ctx.tx, row.id, text);
  for (const message of await loadMessages(ctx.tx, [updated], null))
    ctx.publish(topics.conversation(message.conversationId), { type: 'message.updated', message });
  const { services } = ctx;
  ctx.after(async () => {
    await indexMessage(services.db, row.id);
    if (row.threadRootId) await indexMessage(services.db, row.threadRootId);
  });
  return row.id;
}
