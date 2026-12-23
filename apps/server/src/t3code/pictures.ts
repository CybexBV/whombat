/**
 * The before and after pictures of a job handed to T3 Code (docs/decisions/t3code.md). A thread whose end the person is
 * told gets a link of its own with its first message: it POSTs a screenshot of each screen it changes to
 * `/job-pictures/<launch>/<key>?name=…&when=before|after` on the box's direct listener, the only POST taken there. The
 * key is Whombat's own signature of the launch's request id, so nothing secret is kept beside it, and it works only
 * while that thread's job is watched, or just ended. The pictures wait on the launch, as files of the conversation on no
 * message, until the job's next result takes them (`takePictures`).
 */
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  ARTIFACT_MAX_BYTES,
  JOB_PICTURE_NAME_MAX,
  JOB_PICTURES_MAX,
  type JobPicture,
  type JobResult,
} from '@whombat/core';
import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Db } from '../db/client';
import {
  attachments,
  type PendingJobPicture,
  type T3LaunchRow,
  type T3WatchRow,
  t3Launches,
  t3WatchColumns,
  t3Watches,
} from '../db/schema/index';
import { publishArtifact } from '../files/commands';
import type { AttachmentRow } from '../files/service';
import { sniffBuffer } from '../files/sniff';
import { makeThumbnail } from '../files/thumbnails';
import { forbidden, notFound } from '../lib/errors';
import type { Services } from '../services';

const PATH = /^\/job-pictures\/(wb-[0-9a-f]{40})\/([A-Za-z0-9_-]{20,100})$/;
/** How long after a job's run ended its thread may still send what it took last. */
const AFTER_END_MS = 30 * 60_000;
/** Pictures one link takes per hour: four screens, before and after, sent again a few times. */
const PER_HOUR = 60;

/** The key of a launch's picture link. */
const keyOf = (services: Pick<Services, 'custody'>, requestId: string) =>
  services.custody.mac('job-pictures', requestId).slice(0, 43);

/** The line a brief carries once it was given its picture link: never twice. */
export const PICTURES_MARK = 'Pictures of what you change:';

/** What a thread is told about its pictures, with the box's addresses it may reach. Pure. */
export function pictureLines(bases: readonly string[], path: string): string[] {
  const [base] = bases;
  if (!base) return [];
  return [
    PICTURES_MARK,
    `- When your work changes how something looks, the person sees it as pictures with your result. Before you change a screen, take a screenshot of it (PNG or JPEG, at most 10 MB); take the same one again, same size and state, when the work is done. A new screen has only an after. At most ${JOB_PICTURES_MAX} screens, the ones the person will notice, at the size people use them. Never one with a password, a key or someone’s private data in it.`,
    `- Send each: curl -sS --data-binary @shot.png '${base}${path}?name=Cockpit%20on%20a%20phone&when=before' (then when=after with the same name). The name is what the person reads above it: a few plain words.`,
    ...(bases.length > 1 ? [`- If that address doesn’t answer, try ${bases.slice(1).join(' or ')}.`] : []),
    '- Nothing changed on screen, or the pictures don’t arrive: go on without them, they never hold the work up. Don’t put the link in your report or in the repository.',
  ];
}

/** A launch's picture link as its brief gives it; no lines when the box has no address to give. */
export const pictureLinkLines = (
  services: Pick<Services, 'custody'>,
  bases: readonly string[],
  requestId: string,
): string[] => pictureLines(bases, `/job-pictures/${requestId}/${keyOf(services, requestId)}`);

/** The launch that started a thread, while its row is kept. */
export async function launchOfThread(db: Db, connectionId: string, threadId: string): Promise<string | null> {
  const [row] = await db
    .select({ requestId: t3Launches.requestId })
    .from(t3Launches)
    .where(and(eq(t3Launches.connectionId, connectionId), eq(t3Launches.threadId, threadId)))
    .orderBy(desc(t3Launches.sentAt))
    .limit(1);
  return row?.requestId ?? null;
}

/** Marks files gone: the sweep takes them away. */
async function drop(ctx: ApplyContext, ids: readonly (string | null | undefined)[]): Promise<void> {
  const gone = ids.filter((id): id is string => !!id);
  if (gone.length)
    await ctx.tx.update(attachments).set({ state: 'deleted' }).where(inArray(attachments.id, gone));
}

const Id = z.string().min(1).max(64);

/** Keeps one picture until the job's result takes it; a screen over the most a result shows is refused and gone. */
export const jobPictureSent = defineCommand({
  name: 't3code.job_picture',
  schema: z.object({
    connectionId: Id,
    requestId: Id,
    name: z.string().min(1).max(JOB_PICTURE_NAME_MAX),
    when: z.enum(['before', 'after']),
    attachmentId: Id,
  }),
  async apply(tx, ctx, input): Promise<{ kept: boolean }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only a job’s own link sends its pictures.');
    const [launch] = await tx
      .select()
      .from(t3Launches)
      .where(and(eq(t3Launches.connectionId, input.connectionId), eq(t3Launches.requestId, input.requestId)))
      .for('update');
    if (!launch || launch.burrowId !== ctx.burrow.id || launch.agentId !== ctx.actor.id)
      throw notFound('Job');
    const pictures = [...(launch.pictures ?? [])];
    const key = input.name.toLowerCase();
    let at = pictures.findIndex((p) => p.name.toLowerCase() === key);
    if (at < 0) {
      if (pictures.length >= JOB_PICTURES_MAX) {
        await drop(ctx, [input.attachmentId]);
        return { kept: false };
      }
      at = pictures.push({ name: input.name, beforeId: null, afterId: null }) - 1;
    }
    const was = pictures[at] as PendingJobPicture;
    const replaced = input.when === 'before' ? was.beforeId : was.afterId;
    pictures[at] =
      input.when === 'before'
        ? { ...was, beforeId: input.attachmentId }
        : { ...was, afterId: input.attachmentId };
    await tx
      .update(t3Launches)
      .set({ pictures })
      .where(and(eq(t3Launches.connectionId, input.connectionId), eq(t3Launches.requestId, input.requestId)));
    if (replaced !== input.attachmentId) await drop(ctx, [replaced]);
    return { kept: true };
  },
});

/**
 * The finished pictures a job's thread sent since its last result, taken off its launch: each with an after, whose files
 * are still there. One that has only a before waits for the next result.
 */
export async function takePictures(
  ctx: ApplyContext,
  watch: Pick<T3WatchRow, 'connectionId' | 'threadId' | 'conversationId'>,
): Promise<{ pictures: JobPicture[]; files: AttachmentRow[] }> {
  const none = { pictures: [], files: [] };
  const [launch] = await ctx.tx
    .select()
    .from(t3Launches)
    .where(
      and(
        eq(t3Launches.burrowId, ctx.burrow.id),
        eq(t3Launches.connectionId, watch.connectionId),
        eq(t3Launches.threadId, watch.threadId),
        isNotNull(t3Launches.pictures),
      ),
    )
    .orderBy(desc(t3Launches.sentAt))
    .limit(1)
    .for('update');
  const sent = launch?.pictures ?? [];
  const done = sent.filter((p) => p.afterId);
  if (!launch || !done.length) return none;
  const ids = done.flatMap((p) => [p.beforeId, p.afterId]).filter((id): id is string => !!id);
  const rows = await ctx.tx
    .select()
    .from(attachments)
    .where(
      and(
        inArray(attachments.id, ids),
        eq(attachments.conversationId, watch.conversationId),
        eq(attachments.uploadedById, ctx.actor.id),
        eq(attachments.state, 'ready'),
        isNull(attachments.messageId),
      ),
    )
    .for('update');
  const there = new Map(rows.map((r) => [r.id, r]));
  const pictures = done.flatMap((p) =>
    p.afterId && there.has(p.afterId)
      ? [
          {
            name: p.name,
            beforeId: p.beforeId && there.has(p.beforeId) ? p.beforeId : null,
            afterId: p.afterId,
          },
        ]
      : [],
  ) as JobPicture[];
  const waiting = sent.filter((p) => !p.afterId);
  await ctx.tx
    .update(t3Launches)
    .set({ pictures: waiting.length ? waiting : null })
    .where(and(eq(t3Launches.connectionId, launch.connectionId), eq(t3Launches.requestId, launch.requestId)));
  const used = pictures.flatMap((p) => [p.beforeId, p.afterId]);
  return { pictures, files: used.flatMap((id) => (id ? (there.get(id) ?? []) : [])) };
}

/**
 * A result's pictures once its next run sent more: the same screen's are replaced (it keeps the earlier before when the
 * new one has none), and the newest stay when there are more than a result shows. `gone`: files no longer shown. Pure.
 */
export function mergePictures(
  was: NonNullable<JobResult['pictures']>,
  now: NonNullable<JobResult['pictures']>,
): { pictures: JobPicture[]; gone: string[] } {
  const same = (a: JobPicture, b: JobPicture) => a.name.toLowerCase() === b.name.toLowerCase();
  const fresh = now.map((p) => ({
    ...p,
    beforeId: p.beforeId ?? was.find((w) => same(w, p))?.beforeId ?? null,
  }));
  const pictures = [...was.filter((w) => !fresh.some((p) => same(w, p))), ...fresh].slice(-JOB_PICTURES_MAX);
  const shown = new Set(pictures.flatMap((p) => [p.beforeId, p.afterId]));
  const gone = [...was, ...now].flatMap((p) => [p.beforeId, p.afterId]);
  return {
    pictures,
    gone: [...new Set(gone)].filter((id): id is NonNullable<typeof id> => !!id && !shown.has(id)),
  };
}

/* The link ----------------------------------------------------------------------------------------------------------- */

const recent = new Map<string, number[]>();

function tooOften(id: string, now: number): boolean {
  const times = (recent.get(id) ?? []).filter((at) => now - at < 3_600_000);
  times.push(now);
  recent.delete(id);
  recent.set(id, times);
  if (recent.size > 500) recent.delete(recent.keys().next().value as string);
  return times.length > PER_HOUR;
}

function answer(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': String(Buffer.byteLength(text)),
  });
  res.end(text);
}
const fail = (res: ServerResponse, status: number, error: string) => answer(res, status, { error });

/** The request's body, at most `max` bytes (null: larger). */
function bodyOf(req: IncomingMessage, max: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > max) {
      req.resume();
      resolve(null);
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= max) chunks.push(chunk);
      else {
        chunks.length = 0;
        resolve(null);
        req.destroy();
      }
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function keysEqual(a: string, b: string): boolean {
  const [ab, bb] = [Buffer.from(a), Buffer.from(b)];
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** The job a link belongs to, while it is at work or just ended. */
async function jobOf(
  services: Services,
  requestId: string,
  key: string,
): Promise<{ launch: T3LaunchRow; watch: T3WatchRow } | null> {
  if (!keysEqual(key, keyOf(services, requestId))) return null;
  const [row] = await services.db
    .select({ launch: t3Launches, watch: t3WatchColumns })
    .from(t3Launches)
    .innerJoin(
      t3Watches,
      and(eq(t3Watches.connectionId, t3Launches.connectionId), eq(t3Watches.threadId, t3Launches.threadId)),
    )
    .where(eq(t3Launches.requestId, requestId))
    .limit(1);
  if (!row?.watch.wakes) return null;
  const ended = row.watch.runEndedAt?.getTime() ?? 0;
  const live = row.watch.state === 'watching' || services.clock().getTime() - ended < AFTER_END_MS;
  return live ? row : null;
}

async function keep(
  services: Services,
  watch: T3WatchRow,
  name: string,
  bytes: Buffer,
): Promise<AttachmentRow | null> {
  const sniffed = sniffBuffer(bytes, name);
  if (!sniffed.ok || !/^image\/(png|jpeg)$/.test(sniffed.value.contentType)) return null;
  const { files } = services;
  const staged = await files.store.stage([bytes], { maxBytes: Math.min(ARTIFACT_MAX_BYTES, files.maxBytes) });
  try {
    const res = await services.pipeline.commit(
      publishArtifact,
      {
        conversationId: watch.conversationId,
        name,
        declaredType: sniffed.value.contentType,
        staged: { token: staged.token, size: staged.size, sha256: staged.sha256 },
        sniffed: sniffed.value,
      },
      { burrowId: watch.burrowId, actorId: watch.agentId },
    );
    if (res.status !== 'ok') throw new Error('the picture was not kept');
    return await makeThumbnail(services, res.result);
  } catch (err) {
    await files.store.discard(staged).catch(() => {});
    throw err;
  }
}

async function take(services: Services, req: IncomingMessage, res: ServerResponse, id: string, key: string) {
  const job = await jobOf(services, id, key);
  if (!job) return fail(res, 404, 'This link doesn’t work: its job is over, or it is not this Whombat’s.');
  if (tooOften(id, services.clock().getTime()))
    return fail(res, 429, 'Too many pictures for now. Go on without more.');
  const url = new URL(req.url ?? '/', 'http://box.invalid');
  const name = (url.searchParams.get('name') ?? '').trim().replace(/\s+/g, ' ');
  const when = url.searchParams.get('when');
  if (!name || name.length > JOB_PICTURE_NAME_MAX)
    return fail(
      res,
      400,
      `Name the screen in a few words (name=…, at most ${JOB_PICTURE_NAME_MAX} characters).`,
    );
  if (when !== 'before' && when !== 'after') return fail(res, 400, 'Say when=before or when=after.');
  const bytes = await bodyOf(req, ARTIFACT_MAX_BYTES);
  if (!bytes) return fail(res, 413, 'A picture is at most 10 MB.');
  const ext = bytes[0] === 0xff ? 'jpg' : 'png';
  const file = await keep(services, job.watch, `${name} (${when}).${ext}`, bytes);
  if (!file) return fail(res, 415, 'Send a PNG or JPEG picture as the body.');
  const kept = await services.pipeline.commit(
    jobPictureSent,
    { connectionId: job.launch.connectionId, requestId: id, name, when, attachmentId: file.id },
    { burrowId: job.watch.burrowId, actorId: job.watch.agentId },
  );
  if (kept.status !== 'ok') return fail(res, 409, 'The picture wasn’t kept.');
  if (!kept.result.kept)
    return fail(
      res,
      409,
      `A result shows at most ${JOB_PICTURES_MAX} screens. Send only those, by the same names.`,
    );
  return answer(res, 200, { kept: when, name });
}

/**
 * Answers a POST on the direct listener when it is for a job's picture link; false for any other path, which the
 * listener refuses as before.
 */
export function jobPictureUploads(services: Services) {
  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    const m = PATH.exec(path);
    if (!m?.[1] || !m[2]) return false;
    // A browser page never sends here: refuse one that says where it is from.
    if (req.headers.origin) {
      fail(res, 403, 'Not from a page.');
      return true;
    }
    take(services, req, res, m[1], m[2]).catch((err: unknown) => {
      services.log.warn({ err: err instanceof Error ? err.name : 'error' }, 'job pictures: one failed');
      if (!res.headersSent) fail(res, 500, 'Whombat couldn’t take that picture. Go on without it.');
    });
    return true;
  };
}
