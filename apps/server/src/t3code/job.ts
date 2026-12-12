/**
 * The person's actions on a job handed to T3 Code (docs/decisions/t3code.md): answering the question it waits on
 * (`t3_pending_request` respond), sending it a message or attachment (`t3_thread_send` / `t3_thread_send_attachments`),
 * stopping its active turn (`t3_thread_interrupt`), managing queued messages (`t3_queue`), switching its AI model
 * (`t3_thread_configure`), and reading live activity through the box (`t3_thread_read`). Each mutating call goes to
 * T3 Code first, then one commit signs it and updates the watch so the live card reflects it right away. A permission
 * request is never answered here: only T3 Code approves those.
 */
import { createHash } from 'node:crypto';
import {
  type ConversationHandoffs,
  HANDOFF_QUEUE_MAX,
  type HandoffActivityItem,
  type HandoffActivityResponse,
  type HandoffAnswerBody,
  type HandoffConfigureBody,
  type HandoffQueueBody,
  HandoffQueuedMessage,
  type HandoffQueueItem,
  HandoffQueueText,
  type HandoffSendBody,
  type HandoffStopBody,
  JOB_RESULT_SENDS_MAX,
  type JobAnswersBody,
  JobResultAnswer,
  jobAnswersMessage,
  type Message,
  topics,
} from '@whombat/core';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../commit/types';
import { signedConnectionFetch } from '../connections/http';
import { LinksOffError } from '../connections/t3code-links';
import type { CatalogConnectionRow } from '../connections/types';
import { chosenAi } from '../council/members';
import { t3Providers } from '../council/setups';
import {
  attachments,
  catalogConnections,
  messages,
  type T3WatchRow,
  t3WatchColumns,
  t3Watches,
} from '../db/schema/index';
import { readAll } from '../files/previews';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { memberReader } from '../members/approval-view';
import { loadMessageRow, loadMessages } from '../read/messages';
import { readableConversation, readableMessage } from '../read/views';
import type { Services } from '../services';
import { callT3, requestIdsOf, requestOf, T3Failure, type T3Request } from '../things/kinds/business/t3code';
import { buttonRefusal } from '../things/kinds/buttons';
import { list, rec, str } from '../things/words';
import { activityItemsOf, programOf, shownSteps } from './handoff';
import { conversationWork, publishHandoffs } from './handoffs';
import { closeStages, HANDOFF_QUESTION_ID_MAX, progressOf, queuedOf, queuePreview } from './progress';
import { sendPending } from './result';
import { replyTiming } from './timing';

/** Images T3 Code accepts as `type: 'image'` attachments; everything else goes as `type: 'file'`. */
const T3_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const T3_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const T3_FILE_MAX_BYTES = 50 * 1024 * 1024;

/** Who acts: the person, in their burrow. */
export interface JobViewer {
  burrowId: string;
  principal: { id: string; kind: string };
}

/** Loads a conversation's watch and its T3 Code connection, checking conversation readability. */
async function watchRowOf(
  services: Services,
  viewer: JobViewer,
  conversationId: string,
  handoffId: string,
  gone: () => Error = () => notFound('Job'),
): Promise<{ watch: T3WatchRow; connection: CatalogConnectionRow }> {
  const conversation = await readableConversation(services.db, viewer.burrowId, conversationId);
  const [row] = await services.db
    .select({ watch: t3WatchColumns, connection: catalogConnections })
    .from(t3Watches)
    .innerJoin(catalogConnections, eq(catalogConnections.id, t3Watches.connectionId))
    .where(
      and(
        eq(t3Watches.burrowId, viewer.burrowId),
        eq(t3Watches.conversationId, conversation.id),
        eq(t3Watches.threadId, handoffId),
        // A council's and a delegation's threads are their cards' (council.md, delegate.md).
        isNull(t3Watches.councilId),
        isNull(t3Watches.delegationTaskId),
      ),
    )
    .limit(1);
  if (!row) throw gone();
  return row;
}

/** The job, its watch and its connection, after the checks a page's button has. */
async function jobOf(
  services: Services,
  viewer: JobViewer,
  conversationId: string,
  handoffId: string,
  gone: () => Error = () => notFound('Job'),
): Promise<{ watch: T3WatchRow; connection: CatalogConnectionRow }> {
  if (viewer.principal.kind !== 'person') throw forbidden('Only you can answer or message a job.');
  const row = await watchRowOf(services, viewer, conversationId, handoffId, gone);
  const refusal = buttonRefusal({ row: row.connection });
  if (refusal) throw forbidden(refusal);
  if (row.connection.status !== 'active') throw conflict('T3 Code needs signing in again first.');
  return row;
}

/** T3 Code's refusal in words the person can act on. */
function refused(err: unknown): Error {
  if (err instanceof T3Failure) return conflict('T3 Code didn’t take it. Look at the job in T3 Code.');
  if (err instanceof LinksOffError) return conflict(err.message);
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Watches the thread again from where it was handed over, as the agent's own calls do: new work, so the run is read
 * again and the job's track goes on unless its job was over. Who it wakes and its result message stay.
 */
async function rearm(ctx: ApplyContext, connectionId: string, threadId: string, wakes?: true) {
  await replyTiming(
    ctx,
    and(
      eq(t3Watches.burrowId, ctx.burrow.id),
      eq(t3Watches.connectionId, connectionId),
      eq(t3Watches.threadId, threadId),
    ),
  );
  const sameJob = sql`${t3Watches.state} = 'watching' or ${t3Watches.goAheadSince} is not null`;
  return ctx.tx
    .update(t3Watches)
    .set({
      state: 'watching',
      armedAt: ctx.now,
      status: null,
      pending: null,
      asks: null,
      steps: null,
      prs: null,
      runStartedAt: null,
      runEndedAt: null,
      // The person's own message or answer from the job is their go-ahead on a plan that waited for it.
      goAheadSince: null,
      finish: null,
      // A new job on the same thread needs its own merge permission and reviews.
      merge: sql`case when ${sameJob} then ${t3Watches.merge} else null end`,
      reviews: sql`case when ${sameJob} then ${t3Watches.reviews} - 'proof' else null end`,
      progress: sql`case when ${t3Watches.state} = 'idle' then null else ${t3Watches.progress} end`,
      ...(wakes ? { wakes } : {}),
    })
    .where(
      and(
        eq(t3Watches.burrowId, ctx.burrow.id),
        eq(t3Watches.connectionId, connectionId),
        eq(t3Watches.threadId, threadId),
      ),
    )
    .returning({ conversationId: t3Watches.conversationId, progress: t3Watches.progress });
}

/** Signs the person's answer or message and watches the thread again from where it was handed over. */
export const jobMessaged = defineCommand({
  name: 't3code.job_message',
  schema: z.object({
    connectionId: z.string().min(1).max(64),
    threadId: z.string().min(1).max(300),
    what: z.enum(['answer', 'steer', 'queue', 'restart']),
    queued: z.array(HandoffQueuedMessage).max(HANDOFF_QUEUE_MAX).optional(),
  }),
  async apply(tx, ctx, input) {
    if (ctx.actor.kind !== 'person') throw forbidden('Only you can answer or message a job.');
    const pk = and(
      eq(t3Watches.burrowId, ctx.burrow.id),
      eq(t3Watches.connectionId, input.connectionId),
      eq(t3Watches.threadId, input.threadId),
    );
    let conversationId: string | undefined;
    if (input.what === 'queue') {
      const [existing] = await tx
        .select({
          conversationId: t3Watches.conversationId,
          state: t3Watches.state,
          progress: t3Watches.progress,
        })
        .from(t3Watches)
        .where(pk)
        .for('update');
      if (!existing) throw notFound('Job');
      conversationId = existing.conversationId;
      if (existing.state === 'watching') {
        const nextProgress =
          input.queued !== undefined
            ? { ...progressOf(existing.progress), queued: input.queued }
            : existing.progress;
        await tx
          .update(t3Watches)
          .set({ armedAt: ctx.now, goAheadSince: null, progress: nextProgress })
          .where(pk);
      } else {
        await rearm(ctx, input.connectionId, input.threadId);
        if (input.queued !== undefined) {
          await tx
            .update(t3Watches)
            .set({ progress: { ...progressOf(null), queued: input.queued } })
            .where(pk);
        }
      }
    } else {
      const rows = await rearm(ctx, input.connectionId, input.threadId);
      conversationId = rows[0]?.conversationId;
      if (!conversationId) throw notFound('Job');
      if (input.queued !== undefined) {
        const nextProgress = { ...progressOf(rows[0]?.progress), queued: input.queued };
        await tx.update(t3Watches).set({ progress: nextProgress }).where(pk);
      }
    }
    await ctx.emit({
      type: 'job.messaged',
      kind: 'System',
      text: null,
      where: null,
      payload: { connectionId: input.connectionId, what: input.what },
    });
    return { conversationId };
  },
});

/** Signs the person's stop of a running job and marks its watch interrupted right away. */
export const jobStopped = defineCommand({
  name: 't3code.job_stop',
  schema: z.object({
    connectionId: z.string().min(1).max(64),
    threadId: z.string().min(1).max(300),
  }),
  async apply(tx, ctx, input) {
    if (ctx.actor.kind !== 'person') throw forbidden('Only you can stop a job.');
    const pk = and(
      eq(t3Watches.burrowId, ctx.burrow.id),
      eq(t3Watches.connectionId, input.connectionId),
      eq(t3Watches.threadId, input.threadId),
    );
    const [existing] = await tx
      .select({ conversationId: t3Watches.conversationId, progress: t3Watches.progress })
      .from(t3Watches)
      .where(pk)
      .for('update');
    if (!existing) throw notFound('Job');
    const closed = closeStages(progressOf(existing.progress), ctx.now.toISOString());
    const progress = { ...closed, held: null, question: null, questions: [], queued: [] };
    await tx
      .update(t3Watches)
      .set({
        state: 'idle',
        status: 'interrupted',
        merge: null,
        pending: null,
        asks: null,
        goAheadSince: null,
        runEndedAt: ctx.now,
        checkedAt: ctx.now,
        progress,
      })
      .where(pk);
    await ctx.emit({
      type: 'job.stopped',
      kind: 'System',
      text: null,
      where: null,
      payload: { connectionId: input.connectionId },
    });
    return { conversationId: existing.conversationId };
  },
});

/** Signs an update to a job's queued follow-up messages (promote, edit or cancel). */
export const jobQueueChanged = defineCommand({
  name: 't3code.job_queue',
  schema: z.object({
    connectionId: z.string().min(1).max(64),
    threadId: z.string().min(1).max(300),
    action: z.enum(['promote', 'edit', 'cancel']),
    queuedRunId: z.string().min(1).max(300),
    preview: z.string().max(500).optional(),
    queued: z.array(HandoffQueuedMessage).max(HANDOFF_QUEUE_MAX).optional(),
  }),
  async apply(tx, ctx, input) {
    if (ctx.actor.kind !== 'person') throw forbidden('Only you can change queued messages.');
    const pk = and(
      eq(t3Watches.burrowId, ctx.burrow.id),
      eq(t3Watches.connectionId, input.connectionId),
      eq(t3Watches.threadId, input.threadId),
    );
    const [existing] = await tx
      .select({ conversationId: t3Watches.conversationId, progress: t3Watches.progress })
      .from(t3Watches)
      .where(pk)
      .for('update');
    if (!existing) throw notFound('Job');
    const prev = progressOf(existing.progress);
    const editedText = input.action === 'edit' ? input.preview : undefined;
    const nextQueued =
      input.queued !== undefined
        ? input.queued
        : editedText !== undefined
          ? prev.queued.map((q) => (q.id === input.queuedRunId ? { ...q, text: editedText } : q))
          : prev.queued.filter((q) => q.id !== input.queuedRunId);
    await tx
      .update(t3Watches)
      .set({ progress: { ...prev, queued: nextQueued } })
      .where(pk);
    await ctx.emit({
      type: 'job.queue_updated',
      kind: 'System',
      text: null,
      where: null,
      payload: { connectionId: input.connectionId, action: input.action },
    });
    return { conversationId: existing.conversationId };
  },
});

/** Signs a live AI model switch on a job and updates its displayed program immediately. */
export const jobConfigured = defineCommand({
  name: 't3code.job_configure',
  schema: z.object({
    connectionId: z.string().min(1).max(64),
    threadId: z.string().min(1).max(300),
    program: z.string().max(80).nullable(),
  }),
  async apply(tx, ctx, input) {
    if (ctx.actor.kind !== 'person') throw forbidden('Only you can switch a job’s model.');
    const pk = and(
      eq(t3Watches.burrowId, ctx.burrow.id),
      eq(t3Watches.connectionId, input.connectionId),
      eq(t3Watches.threadId, input.threadId),
    );
    const rows = await tx
      .update(t3Watches)
      .set({ program: input.program })
      .where(pk)
      .returning({ conversationId: t3Watches.conversationId });
    const conversationId = rows[0]?.conversationId;
    if (!conversationId) throw notFound('Job');
    await ctx.emit({
      type: 'job.configured',
      kind: 'System',
      text: null,
      where: null,
      payload: { connectionId: input.connectionId, program: input.program },
    });
    return { conversationId };
  },
});

/**
 * What answers the request: each question it names is one of the request's, an option's label where the question
 * offers options (several only where it allows many), else the person's own words. The apps name a question by the id
 * the job showed, cut to `HANDOFF_QUESTION_ID_MAX` (T3 Code often uses a long question's whole text as its id), so a
 * cut id names the one question it starts, and the answer goes to T3 Code under the whole id.
 */
export function checkedAnswers(
  request: T3Request,
  answers: HandoffAnswerBody['answers'],
): Record<string, string | string[]> | null {
  const out: Record<string, string | string[]> = {};
  for (const [id, value] of Object.entries(answers)) {
    const exact = request.questions.find((x) => x.id === id);
    const started =
      id.length === HANDOFF_QUESTION_ID_MAX
        ? request.questions.filter((x) => x.id.length > id.length && x.id.startsWith(id))
        : [];
    const q = exact ?? (started.length === 1 ? started[0] : undefined);
    if (!q) return null;
    const labels = q.options.map((o) => o.label);
    const picked = Array.isArray(value) ? value : [value];
    if (picked.length > 1 && !q.multiSelect) return null;
    if (labels.length && picked.some((v) => !labels.includes(v))) return null;
    out[q.id] = value;
  }
  return Object.keys(out).length ? out : null;
}

/** `conversations.handoffAnswer`: answers the question the job waits on, read again first. */
export async function answerJob(
  services: Services,
  viewer: JobViewer,
  conversationId: string,
  body: HandoffAnswerBody,
): Promise<ConversationHandoffs> {
  const { watch, connection } = await jobOf(services, viewer, conversationId, body.handoffId);
  const call = (tool: string, args: Record<string, unknown>, label?: 'things.action') =>
    callT3(services, connection, tool, args, label);
  try {
    // Someone may have answered in T3 Code meanwhile, or the agent may have.
    const ids = requestIdsOf(await call('t3_pending_request', { action: 'list', threadId: watch.threadId }));
    if (!ids.includes(body.requestId)) throw conflict('That question was answered already.');
    const request = requestOf(
      await call('t3_pending_request', {
        action: 'read',
        threadId: watch.threadId,
        requestId: body.requestId,
      }),
      watch.threadId,
    );
    const answers = request ? checkedAnswers(request, body.answers) : null;
    if (!answers) throw conflict('That question changed in T3 Code. Look again.');
    await call(
      't3_pending_request',
      { action: 'respond', threadId: watch.threadId, requestId: body.requestId, answers },
      'things.action',
    );
  } catch (err) {
    throw refused(err);
  }
  return signed(services, viewer, watch, 'answer');
}

/**
 * Loads ready Whombat uploads owned by this person in this conversation and pushes them into T3 Code via
 * `t3_attachment_prepare_upload` + authenticated HTTP POST, returning the descriptors `t3_thread_send_attachments` takes.
 */
async function uploadToT3(
  services: Services,
  viewer: JobViewer,
  connection: CatalogConnectionRow,
  conversationId: string,
  attachmentIds: readonly string[],
): Promise<{ type: 'image' | 'file'; id: string; name: string; mimeType: string; sizeBytes: number }[]> {
  const rows = await services.db
    .select()
    .from(attachments)
    .where(and(inArray(attachments.id, [...attachmentIds]), eq(attachments.burrowId, viewer.burrowId)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const prepared: {
    type: 'image' | 'file';
    id: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
  }[] = [];
  for (const id of attachmentIds) {
    const row = byId.get(id);
    if (!row || row.uploadedById !== viewer.principal.id || row.finance)
      throw badRequest('Unknown attachment.');
    if (row.conversationId !== conversationId)
      throw badRequest('That file was uploaded for another conversation.');
    if (row.state !== 'ready' || !row.blobKey) throw badRequest('That file hasn’t finished uploading.');
    const bytes = await readAll(services.files.store, row.blobKey);
    if (!bytes) throw badRequest('That file is no longer available.');
    const type: 'image' | 'file' = T3_IMAGE_TYPES.has(row.contentType) ? 'image' : 'file';
    const maxBytes = type === 'image' ? T3_IMAGE_MAX_BYTES : T3_FILE_MAX_BYTES;
    if (bytes.length === 0 || bytes.length > maxBytes) throw badRequest('That file is too big for T3 Code.');
    const prep = rec(
      await callT3(
        services,
        connection,
        't3_attachment_prepare_upload',
        { upload: { type, name: row.name, mimeType: row.contentType, sizeBytes: bytes.length } },
        'things.action',
      ),
    );
    const t3Id = str(prep.attachmentId) ?? str(prep.id);
    const rawUrl = str(prep.uploadUrl) ?? str(prep.relativeUrl);
    if (!t3Id || !rawUrl) throw conflict('T3 Code didn’t accept file uploads right now.');
    const targetUrl = /^https?:\/\//i.test(rawUrl)
      ? rawUrl
      : connection.baseUrl
        ? new URL(rawUrl, connection.baseUrl).toString()
        : null;
    if (!targetUrl) throw conflict('T3 Code didn’t accept file uploads right now.');
    const extraHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(rec(prep.headers))) if (typeof v === 'string') extraHeaders[k] = v;
    const res = await signedConnectionFetch(services, connection, {
      method: 'POST',
      url: targetUrl,
      headers: { 'content-type': row.contentType, ...extraHeaders },
      body: bytes,
    });
    if (res.status < 200 || res.status >= 300)
      throw conflict('T3 Code couldn’t receive that attachment. Try again or send it in T3 Code.');
    prepared.push({ type, id: t3Id, name: row.name, mimeType: row.contentType, sizeBytes: bytes.length });
  }
  return prepared;
}

/** `conversations.handoffSend`: the person's message (and optional attachments) to the job. */
export async function messageJob(
  services: Services,
  viewer: JobViewer,
  conversationId: string,
  body: HandoffSendBody,
): Promise<ConversationHandoffs> {
  const text = body.text.trim();
  const attachmentIds = [...new Set(body.attachmentIds ?? [])];
  if (!text && !attachmentIds.length) throw badRequest('Write something to send.');
  const { watch, connection } = await jobOf(services, viewer, conversationId, body.handoffId);
  let queued: HandoffQueuedMessage[] | undefined;
  try {
    // T3 Code would hold the message until its question is answered, and the job would look stuck. Asked live only
    // when the job shows a question: it may have had its answer since.
    const asks =
      watch.pending === 'question'
        ? requestIdsOf(
            await callT3(services, connection, 't3_pending_request', {
              action: 'list',
              threadId: watch.threadId,
            }).catch((err: unknown) => {
              if (err instanceof T3Failure) return null;
              throw err;
            }),
          )
        : [];
    if (asks.length) throw conflict('T3 Code is waiting for an answer to its question. Answer it first.');
    if (attachmentIds.length) {
      const uploaded = await uploadToT3(services, viewer, connection, watch.conversationId, attachmentIds);
      if (body.mode === 'restart') {
        await callT3(
          services,
          connection,
          't3_thread_interrupt',
          { threadId: watch.threadId, stop: true },
          'things.action',
        ).catch(() => null);
      }
      const sent = await callT3(
        services,
        connection,
        't3_thread_send_attachments',
        {
          threadId: watch.threadId,
          ...(text ? { message: text } : {}),
          attachments: uploaded,
        },
        'things.action',
      );
      if (str(rec(sent).status) === 'rejected')
        throw conflict('T3 Code didn’t take it. Look at the job in T3 Code.');
    } else {
      const t3Mode = body.mode === 'steer' ? 'auto' : body.mode === 'restart' ? 'restart' : 'queue';
      const sent = await callT3(
        services,
        connection,
        't3_thread_send',
        { threadId: watch.threadId, message: text, mode: t3Mode },
        'things.action',
      );
      if (str(rec(sent).status) === 'rejected')
        throw conflict('T3 Code didn’t take it. Look at the job in T3 Code.');
    }
    if (body.mode === 'queue') {
      const qBody = await callT3(services, connection, 't3_queue', {
        action: 'list',
        threadId: watch.threadId,
        limit: HANDOFF_QUEUE_MAX,
      }).catch(() => null);
      if (qBody !== null) queued = queuedOf(qBody);
    }
  } catch (err) {
    throw refused(err);
  }
  return signed(services, viewer, watch, body.mode, queued);
}

/** `conversations.handoffStop`: stops the job's running turn in T3 Code (`t3_thread_interrupt`). */
export async function stopJob(
  services: Services,
  viewer: JobViewer,
  conversationId: string,
  body: HandoffStopBody,
): Promise<ConversationHandoffs> {
  const { watch, connection } = await jobOf(services, viewer, conversationId, body.handoffId);
  try {
    const reason = body.reason?.trim();
    await callT3(
      services,
      connection,
      't3_thread_interrupt',
      { threadId: watch.threadId, stop: true, ...(reason ? { reason } : {}) },
      'things.action',
    );
  } catch (err) {
    throw refused(err);
  }
  await services.pipeline.commit(
    jobStopped,
    { connectionId: watch.connectionId, threadId: watch.threadId },
    { burrowId: viewer.burrowId, actorId: viewer.principal.id },
  );
  return currentHandoffs(services, viewer, watch.conversationId);
}

async function completeQueuedMessage(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
  queuedRunId: string,
): Promise<HandoffQueueItem> {
  const item = rec(await callT3(services, connection, 't3_queue', { action: 'read', threadId, queuedRunId }));
  const text = HandoffQueueText.safeParse(item.text);
  if (item.queuedRunId !== queuedRunId || item.truncated !== false || !text.success)
    throw conflict(tServer(await burrowLocale(services), 'chat.queue.incomplete'));
  return { queuedRunId, text: text.data, revision: createHash('sha256').update(text.data).digest('hex') };
}

/** Only the owner sees queue text, including during an edit. */
export async function readQueuedMessage(
  services: Services,
  viewer: JobViewer,
  conversationId: string,
  handoffId: string,
  queuedRunId: string,
): Promise<HandoffQueueItem> {
  const { watch, connection } = await jobOf(services, viewer, conversationId, handoffId);
  if (await memberReader(services.db, viewer.principal.id))
    throw forbidden(tServer(await burrowLocale(services), 'chat.queue.owner'));
  try {
    return await completeQueuedMessage(services, connection, watch.threadId, queuedRunId);
  } catch (err) {
    throw refused(err);
  }
}

/** `conversations.handoffQueue`: promotes, edits or cancels a queued message in T3 Code (`t3_queue`). */
export async function queueJob(
  services: Services,
  viewer: JobViewer,
  conversationId: string,
  body: HandoffQueueBody,
): Promise<ConversationHandoffs> {
  const { watch, connection } = await jobOf(services, viewer, conversationId, body.handoffId);
  let queued: HandoffQueuedMessage[] | undefined;
  try {
    if (body.action === 'promote') {
      const activity = rec(
        await callT3(services, connection, 't3_thread_read', {
          threadId: watch.threadId,
          view: 'activity',
          limit: 1,
          runLimit: 50,
          maxCharsPerItem: 1,
        }),
      );
      const thread = rec(activity.thread);
      const targetRunId = str(thread.activeRunId);
      const active = list(activity.recentRuns)
        .map(rec)
        .find((run) => run.runId === targetRunId);
      if (
        thread.threadId !== watch.threadId ||
        thread.status !== 'running' ||
        !targetRunId ||
        active?.status !== 'running'
      )
        throw conflict(tServer(await burrowLocale(services), 'chat.queue.idle'));
      await callT3(
        services,
        connection,
        't3_queue',
        {
          action: 'promote_to_steer',
          threadId: watch.threadId,
          queuedRunId: body.queuedRunId,
          targetRunId,
        },
        'things.action',
      );
    } else if (body.action === 'edit') {
      const text = body.text;
      if (!text?.trim()) throw badRequest('Write something to save.');
      const current = await completeQueuedMessage(services, connection, watch.threadId, body.queuedRunId);
      // Older apps edit the card's preview directly. Only accept that when it was the whole message.
      const unchanged =
        body.revision !== undefined
          ? body.revision === current.revision
          : current.text === queuePreview(current.text) &&
            progressOf(watch.progress).queued.find((item) => item.id === body.queuedRunId)?.text ===
              current.text;
      if (!unchanged) throw conflict(tServer(await burrowLocale(services), 'chat.queue.stale'));
      await callT3(
        services,
        connection,
        't3_queue',
        { action: 'edit', threadId: watch.threadId, queuedRunId: body.queuedRunId, text },
        'things.action',
      );
    } else {
      await callT3(
        services,
        connection,
        't3_queue',
        { action: 'cancel', threadId: watch.threadId, queuedRunId: body.queuedRunId },
        'things.action',
      );
    }
    const qBody = await callT3(services, connection, 't3_queue', {
      action: 'list',
      threadId: watch.threadId,
      limit: HANDOFF_QUEUE_MAX,
    }).catch(() => null);
    if (qBody !== null) queued = queuedOf(qBody);
  } catch (err) {
    throw refused(err);
  }
  await services.pipeline.commit(
    jobQueueChanged,
    {
      connectionId: watch.connectionId,
      threadId: watch.threadId,
      action: body.action,
      queuedRunId: body.queuedRunId,
      ...(body.action === 'edit' && body.text ? { preview: queuePreview(body.text) } : {}),
      ...(queued !== undefined ? { queued } : {}),
    },
    { burrowId: viewer.burrowId, actorId: viewer.principal.id },
  );
  return currentHandoffs(services, viewer, watch.conversationId);
}

/** `conversations.handoffConfigure`: switches the job's AI provider, model and options (`t3_thread_configure`). */
export async function configureJob(
  services: Services,
  viewer: JobViewer,
  conversationId: string,
  body: HandoffConfigureBody,
): Promise<ConversationHandoffs> {
  const { watch, connection } = await jobOf(services, viewer, conversationId, body.handoffId);
  const { providers } = await t3Providers(services, viewer.burrowId);
  const ai = providers ? chosenAi(providers, body.ai) : null;
  if (!ai) throw badRequest('T3 Code can’t run that model now. Pick another.');
  const options = Object.fromEntries(ai.options.map((o) => [o.id, o.value]));
  let program: string | null = programOf({ thread: { providerInstanceId: ai.provider, model: ai.model } });
  try {
    const configured = await callT3(
      services,
      connection,
      't3_thread_configure',
      {
        threadId: watch.threadId,
        modelSelection: { instanceId: ai.provider, model: ai.model, options },
      },
      'things.action',
    );
    program = programOf(configured) ?? program;
  } catch (err) {
    throw refused(err);
  }
  await services.pipeline.commit(
    jobConfigured,
    { connectionId: watch.connectionId, threadId: watch.threadId, program },
    { burrowId: viewer.burrowId, actorId: viewer.principal.id },
  );
  return currentHandoffs(services, viewer, watch.conversationId);
}

/** `conversations.handoffActivity`: reads live timeline activity and queue through the box (works away from LAN). */
export async function activityJob(
  services: Services,
  viewer: JobViewer,
  conversationId: string,
  handoffId: string,
): Promise<HandoffActivityResponse> {
  const { watch, connection } = await watchRowOf(services, viewer, conversationId, handoffId);
  const memberOnly = (await memberReader(services.db, viewer.principal.id)) !== null;
  const fallback = (): HandoffActivityResponse => {
    const steps = shownSteps(watch.steps);
    const items: HandoffActivityItem[] = steps.map((s, i) => ({
      id: `step-${i}`,
      position: i,
      kind: 'other',
      text: s.text,
      detail: memberOnly ? null : s.detail,
      status: s.done ? 'done' : 'running',
      at: null,
      by: null,
    }));
    return {
      handoffId: watch.threadId,
      title: watch.title.slice(0, 160) || 'A T3 Code thread',
      items,
      queued: memberOnly ? [] : progressOf(watch.progress).queued,
      total: watch.items || items.length,
    };
  };
  if (connection.status !== 'active') return fallback();
  try {
    const [actBody, qBody] = await Promise.all([
      callT3(services, connection, 't3_thread_read', {
        threadId: watch.threadId,
        view: 'activity',
        limit: 40,
        runLimit: 3,
        maxCharsPerItem: 1200,
      }),
      memberOnly
        ? Promise.resolve(null)
        : callT3(services, connection, 't3_queue', {
            action: 'list',
            threadId: watch.threadId,
            limit: HANDOFF_QUEUE_MAX,
          }).catch(() => null),
    ]);
    const items = activityItemsOf(actBody, memberOnly);
    const thread = rec(rec(actBody).thread);
    const total =
      typeof thread.itemCount === 'number' && Number.isInteger(thread.itemCount) && thread.itemCount >= 0
        ? thread.itemCount
        : Math.max(watch.items, items.length);
    const queued = memberOnly ? [] : qBody !== null ? queuedOf(qBody) : progressOf(watch.progress).queued;
    return {
      handoffId: watch.threadId,
      title: (str(thread.title) ?? watch.title).slice(0, 160) || 'A T3 Code thread',
      items,
      queued,
      total,
    };
  } catch (err) {
    if (err instanceof T3Failure || err instanceof LinksOffError) return fallback();
    throw err;
  }
}

async function currentHandoffs(
  services: Services,
  viewer: JobViewer,
  conversationId: string,
): Promise<ConversationHandoffs> {
  // Whoever else has the conversation open sees it at once (T3-25).
  await publishHandoffs(services, viewer.burrowId, conversationId);
  return conversationWork(services, viewer.burrowId, conversationId);
}

async function signed(
  services: Services,
  viewer: JobViewer,
  watch: T3WatchRow,
  what: 'answer' | 'steer' | 'queue' | 'restart',
  queued?: HandoffQueuedMessage[],
): Promise<ConversationHandoffs> {
  await services.pipeline.commit(
    jobMessaged,
    {
      connectionId: watch.connectionId,
      threadId: watch.threadId,
      what,
      ...(queued !== undefined ? { queued } : {}),
    },
    { burrowId: viewer.burrowId, actorId: viewer.principal.id },
  );
  return currentHandoffs(services, viewer, watch.conversationId);
}

/**
 * Records the person's answers to a result message's open points, sent to T3 Code together: a sending of the message
 * that waits for the run they started (its end updates the message, `result.ts`), and the thread watched again, waking
 * the agent when it ends.
 */
export const jobAnswered = defineCommand({
  name: 't3code.job_answers',
  schema: z.object({
    messageId: z.string().min(1).max(64),
    connectionId: z.string().min(1).max(64),
    threadId: z.string().min(1).max(300),
    answers: z.array(JobResultAnswer).min(1),
  }),
  async apply(tx, ctx, input) {
    if (ctx.actor.kind !== 'person') throw forbidden('Only you can answer a job’s report.');
    const [row] = await tx.select().from(messages).where(eq(messages.id, input.messageId)).for('update');
    if (!row || row.burrowId !== ctx.burrow.id || row.deletedAt || !row.jobResult) throw notFound('Message');
    const sends = [
      ...row.jobResult.sends,
      { at: ctx.now.toISOString(), answers: input.answers, doneAt: null, outcome: null },
    ].slice(-JOB_RESULT_SENDS_MAX);
    const [updated] = await tx
      .update(messages)
      .set({ jobResult: { ...row.jobResult, sends } })
      .where(eq(messages.id, row.id))
      .returning();
    const watched = await rearm(ctx, input.connectionId, input.threadId, true);
    if (!watched.length) throw conflict('This job is no longer followed. Open it in T3 Code.');
    for (const message of await loadMessages(tx, updated ? [updated] : [], null))
      ctx.publish(topics.conversation(message.conversationId), { type: 'message.updated', message });
    await ctx.emit({
      type: 'job.answered',
      kind: 'System',
      text: null,
      where: null,
      payload: { connectionId: input.connectionId, messageId: row.id, count: input.answers.length },
    });
    return { conversationId: row.conversationId };
  },
});

/**
 * `messages.jobAnswers`: the person's answers to what a job's result message left for them, sent to its T3 Code thread
 * in one message (starting a run when none is at work), then recorded on the message. One sending at a time.
 */
export async function answerJobReport(
  services: Services,
  viewer: JobViewer,
  messageId: string,
  body: JobAnswersBody,
): Promise<{ message: Message }> {
  if (viewer.principal.kind !== 'person') throw forbidden('Only you can answer a job’s report.');
  const row = await readableMessage(services.db, viewer.burrowId, messageId);
  // Only a conversation the person can read.
  await readableConversation(services.db, viewer.burrowId, row.conversationId);
  if (row.deletedAt || !row.jobResult) throw notFound('Message');
  if (sendPending(row.jobResult)) throw conflict('T3 Code is still working on your earlier answers.');
  const { watch, connection } = await jobOf(
    services,
    viewer,
    row.conversationId,
    row.jobResult.handoffId,
    () => conflict('This job is no longer followed. Open it in T3 Code.'),
  );
  try {
    const sent = await callT3(
      services,
      connection,
      't3_thread_send',
      { threadId: watch.threadId, message: jobAnswersMessage(body.answers), mode: 'auto' },
      'things.action',
    );
    if (str(rec(sent).status) === 'rejected')
      throw conflict('T3 Code didn’t take it. Look at the job in T3 Code.');
  } catch (err) {
    throw refused(err);
  }
  await services.pipeline.commit(
    jobAnswered,
    { messageId: row.id, connectionId: watch.connectionId, threadId: watch.threadId, answers: body.answers },
    { burrowId: viewer.burrowId, actorId: viewer.principal.id },
  );
  await publishHandoffs(services, viewer.burrowId, watch.conversationId);
  const now = await loadMessageRow(services.db, row.id);
  const [message] = await loadMessages(services.db, now ? [now] : [], viewer.principal.id);
  if (!message) throw notFound('Message');
  return { message };
}
