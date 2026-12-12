/**
 * A milestone's pictures (docs/decisions/projects.md): what its lead sent of the screens it built or changed, so the
 * person sees the step in the project's thread. `project.shot` keeps a before or after picture of a screen (a design's
 * mockup is an after alone), `project.compare` the one picture Whombat drew of a before and after with its numbered
 * changes, `project.notes` the lead's plain-words note per number. They wait unsent until the step's next word to the
 * person: the agent's update carries them (`offerPictures`), else Whombat posts them itself (`postPictures`).
 */
import { COUNCIL_AREAS_MAX, COUNCIL_SHOT_NOTE_MAX } from '@whombat/core';
import { and, asc, eq, inArray, isNull, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import {
  attachments,
  PROJECT_STAGES,
  type ProjectMilestone,
  type ProjectRow,
  type ProjectShotRow,
  type ProjectStage,
  projectShots,
  projects,
} from '../db/schema/index';
import { postMessage } from '../domain/messages';
import { claimAttachments, linkAttachments } from '../files/commands';
import { agentContext } from '../guides/place';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { conflict, notFound } from '../lib/errors';
import { loadConversationRow } from '../read/conversations';
import { loadAgentRow } from '../read/principals';
import { milestoneOf } from './record';
import { asWhombat, isEnded, lockProject } from './save';
import { stepNumber } from './tell';

/** Most screens one stage of a milestone keeps pictures of: a design's mockups leave the frontend its own room. */
export const PROJECT_SHOTS_MAX = 12;

const Id = z.string().min(1).max(64);
const View = z.string().min(1).max(80);
const Stage = z.enum(PROJECT_STAGES);

/**
 * The name a stage's screen is kept under: its own name in the milestone's first stage, the name and the stage after a
 * line break in a later one, so a later stage using a name again keeps the earlier stage's pictures. A screen's name
 * never holds a line break (its spaces are folded), so the two never meet; the release before keys a screen by its name
 * alone, so a rollback still keeps pictures. Pure.
 */
export function screenKey(m: Pick<ProjectMilestone, 'stages'>, stage: ProjectStage, view: string): string {
  return stage === (m.stages[0] ?? stage) ? view : `${view}\n${stage}`;
}

/** The screen's own name, as the person and the agent read it. Pure. */
export const screenName = (key: string) => key.split('\n')[0] ?? key;

/**
 * Whether a stage may keep a picture of the screen kept under `key`: one it has already, or a new one while it has
 * fewer than `PROJECT_SHOTS_MAX`. A screen of the same name in another stage is that stage's own. Pure.
 */
export function roomFor(
  shots: readonly Pick<ProjectShotRow, 'stage' | 'view'>[],
  stage: ProjectStage,
  key: string,
): boolean {
  const mine = shots.filter((s) => s.stage === stage);
  // By the screen's name: a stage under way when the release came kept its pictures under the plain name.
  return mine.some((s) => screenName(s.view) === screenName(key)) || mine.length < PROJECT_SHOTS_MAX;
}

/** Where one screen of a stage is kept. */
const screenOf = (project: ProjectRow, stepId: string, stage: ProjectStage, view: string) =>
  and(
    eq(projectShots.projectId, project.id),
    eq(projectShots.milestoneId, stepId),
    eq(projectShots.view, screenKey(milestoneOf(project, stepId) ?? { stages: [] }, stage, view)),
  );

/** The project a picture is for, still open, and its milestone. */
async function projectFor(tx: Tx, ctx: ApplyContext, projectId: string, stepId: string): Promise<ProjectRow> {
  const project = await lockProject(tx, ctx, projectId);
  if (isEnded(project)) throw conflict('This project ended.');
  if (!project.milestones.some((m) => m.stepId === stepId)) throw notFound('Milestone');
  return project;
}

/** Marks attachments gone: the sweep takes them away. */
async function drop(tx: Tx, ids: readonly (string | null | undefined)[]): Promise<void> {
  const gone = ids.filter((id): id is string => !!id);
  if (gone.length)
    await tx.update(attachments).set({ state: 'deleted' }).where(inArray(attachments.id, gone));
}

/**
 * Keeps a before or after picture of one screen of a stage. A stage that has pictures of `PROJECT_SHOTS_MAX` screens
 * already keeps none of a new one: the picture goes, so a refusal leaves nothing behind.
 */
export const projectShot = defineCommand({
  name: 'project.shot',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    stage: Stage,
    view: View,
    when: z.enum(['before', 'after']),
    attachmentId: Id,
  }),
  async apply(tx, ctx, input): Promise<{ kept: boolean; beforeId: string | null; afterId: string | null }> {
    asWhombat(ctx);
    const project = await projectFor(tx, ctx, input.projectId, input.stepId);
    const shots = await tx
      .select()
      .from(projectShots)
      .where(and(eq(projectShots.projectId, project.id), eq(projectShots.milestoneId, input.stepId)));
    const key = screenKey(milestoneOf(project, input.stepId) ?? { stages: [] }, input.stage, input.view);
    if (!roomFor(shots, input.stage, key)) {
      await drop(tx, [input.attachmentId]);
      return { kept: false, beforeId: null, afterId: null };
    }
    const shot = shots.find((s) => s.view === key);
    const replaced = shot ? (input.when === 'before' ? shot.beforeId : shot.afterId) : null;
    const set = input.when === 'before' ? { beforeId: input.attachmentId } : { afterId: input.attachmentId };
    // A screen sent again after its pictures went out is news again: it waits for the next word to the person.
    const fresh = { ...set, stage: input.stage, offeredTo: null, toldAt: null, updatedAt: ctx.now };
    const [row] = await tx
      .insert(projectShots)
      .values({
        projectId: project.id,
        milestoneId: input.stepId,
        burrowId: project.burrowId,
        view: key,
        position: shot?.position ?? shots.length,
        ...fresh,
      })
      .onConflictDoUpdate({
        target: [projectShots.projectId, projectShots.milestoneId, projectShots.view],
        set: fresh,
      })
      .returning();
    if (replaced && replaced !== input.attachmentId) await drop(tx, [replaced]);
    return { kept: true, beforeId: row?.beforeId ?? null, afterId: row?.afterId ?? null };
  },
});

export const projectCompare = defineCommand({
  name: 'project.compare',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    stage: Stage,
    view: View,
    compareId: Id,
    /** The pictures it was drawn from: a newer one since makes it stale. */
    beforeId: Id,
    afterId: Id,
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    areas: z
      .array(
        z.object({
          n: z.number().int().min(1).max(COUNCIL_AREAS_MAX),
          x: z.number().int().min(0),
          y: z.number().int().min(0),
          w: z.number().int().positive(),
          h: z.number().int().positive(),
          where: z.string().min(1).max(60),
        }),
      )
      .max(COUNCIL_AREAS_MAX),
  }),
  async apply(tx, ctx, input): Promise<{ stale: boolean }> {
    asWhombat(ctx);
    const project = await projectFor(tx, ctx, input.projectId, input.stepId);
    const where = screenOf(project, input.stepId, input.stage, input.view);
    const [shot] = await tx.select().from(projectShots).where(where).for('update');
    if (!shot) throw notFound('Screen');
    if (shot.beforeId !== input.beforeId || shot.afterId !== input.afterId) {
      await drop(tx, [input.compareId]);
      return { stale: true };
    }
    await tx
      .update(projectShots)
      .set({
        compareId: input.compareId,
        width: input.width,
        height: input.height,
        areas: input.areas,
        // New areas, new numbers: the old notes no longer say where they are.
        notes: [],
        offeredTo: null,
        toldAt: null,
        updatedAt: ctx.now,
      })
      .where(where);
    if (shot.compareId && shot.compareId !== input.compareId) await drop(tx, [shot.compareId]);
    return { stale: false };
  },
});

export const projectNotes = defineCommand({
  name: 'project.notes',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    stage: Stage,
    view: View,
    notes: z
      .array(
        z.object({
          n: z.number().int().min(1).max(COUNCIL_AREAS_MAX),
          text: z.string().min(1).max(COUNCIL_SHOT_NOTE_MAX),
        }),
      )
      .max(COUNCIL_AREAS_MAX),
  }),
  async apply(tx, ctx, input): Promise<{ kept: number }> {
    asWhombat(ctx);
    const project = await projectFor(tx, ctx, input.projectId, input.stepId);
    const where = screenOf(project, input.stepId, input.stage, input.view);
    const [shot] = await tx.select().from(projectShots).where(where).for('update');
    if (!shot) throw notFound('Screen');
    const mine = input.notes.filter((n) => shot.areas.some((a) => a.n === n.n));
    if (!mine.length) return { kept: 0 };
    const notes = [
      ...shot.notes.filter((n) => !mine.some((m) => m.n === n.n)),
      ...mine.map((m) => ({ n: m.n, text: m.text })),
    ].sort((a, b) => a.n - b.n);
    await tx.update(projectShots).set({ notes, updatedAt: ctx.now }).where(where);
    return { kept: mine.length };
  },
});

/**
 * Posts a milestone's pictures that no word of the agent carried: the turn they were offered to ended without them,
 * or none came for them after the step landed.
 */
export const projectPicturesPosted = defineCommand({
  name: 'project.pictures_posted',
  schema: z.object({ projectId: Id, stepId: Id }),
  async apply(tx, ctx, input): Promise<{ posted: number }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    if (!project.milestones.some((m) => m.stepId === input.stepId)) return { posted: 0 };
    return { posted: await postPictures(ctx, project, input.stepId) };
  },
});

/** The picture a screen shows the person: the drawn one with its numbered changes, else the after alone. Pure. */
export const shownPicture = (s: Pick<ProjectShotRow, 'compareId' | 'afterId'>) => s.compareId ?? s.afterId;

/** Exactly these screens while not told yet: a screen of the same name in another stage is kept apart. */
const screensIn = (rows: readonly Pick<ProjectShotRow, 'view'>[]) =>
  and(
    isNull(projectShots.toldAt),
    inArray(
      projectShots.view,
      rows.map((r) => r.view),
    ),
  );

/** A milestone's pictures not told yet that have something to show, in the order they came in. */
async function untold(tx: Db | Tx, projectId: string, stepId: string): Promise<ProjectShotRow[]> {
  const rows = await tx
    .select()
    .from(projectShots)
    .where(
      and(
        eq(projectShots.projectId, projectId),
        eq(projectShots.milestoneId, stepId),
        isNull(projectShots.toldAt),
      ),
    )
    .orderBy(asc(projectShots.position));
  return rows.filter((r) => !!shownPicture(r));
}

/** Offers a milestone's untold pictures to the agent's turn woken for it: its update in the thread carries them. */
export async function offerPictures(
  tx: Tx,
  projectId: string,
  stepId: string,
  dispatchId: string,
): Promise<void> {
  const rows = await untold(tx, projectId, stepId);
  if (!rows.length) return;
  await tx
    .update(projectShots)
    .set({ offeredTo: dispatchId })
    .where(and(eq(projectShots.projectId, projectId), eq(projectShots.milestoneId, stepId), screensIn(rows)));
}

/** The line a wake turn reads for the pictures offered to it, with what to do with them; null without any. */
export async function picturesLine(db: Db, dispatchId: string): Promise<string | null> {
  const rows = await db
    .select()
    .from(projectShots)
    .where(and(eq(projectShots.offeredTo, dispatchId), isNull(projectShots.toldAt)))
    .orderBy(asc(projectShots.position));
  const shown = rows.filter((r) => !!shownPicture(r));
  if (!shown.length) return null;
  const items = shown.map((r) => {
    const notes = r.notes.map((n) => `${n.n} ${n.text}`).join('; ');
    const what = r.compareId ? 'numbered changes' : r.beforeId ? 'after' : 'new';
    return `${shownPicture(r)} (${screenName(r.view)}, ${what}${notes ? `: ${notes}` : ''})`;
  });
  return `Pictures of this step: ${items.join(', ')}. Put them on your update (attachmentIds) and say in a few plain words what they show.`;
}

/**
 * The turn a milestone's pictures were offered to ended: the ones its update carried are told; the rest Whombat posts
 * itself in one quiet line, so the person sees them all the same. Also for pictures of a step that landed without a
 * turn to carry them (`offeredTo` null, `force`). The pictures a drawn one was made from go.
 */
export async function postPictures(
  ctx: ApplyContext,
  project: Pick<ProjectRow, 'id' | 'burrowId' | 'conversationId' | 'threadRootId' | 'title' | 'milestones'>,
  stepId: string,
): Promise<number> {
  const rows = await untold(ctx.tx, project.id, stepId);
  if (!rows.length) return 0;
  const ids = rows.map((r) => shownPicture(r) as string);
  const onMessage = await ctx.tx
    .select({ id: attachments.id, messageId: attachments.messageId })
    .from(attachments)
    .where(inArray(attachments.id, ids));
  const unsent = ids.filter((id) => !onMessage.find((a) => a.id === id)?.messageId);
  if (unsent.length) {
    const conversation = await loadConversationRow(ctx.tx, project.conversationId);
    const agent = await loadAgentRow(ctx.tx, project.burrowId);
    if (conversation && agent) {
      const actx = agentContext(ctx, agent);
      // Kept as the agent's uploads, so they are its to put on its message.
      const files = await claimAttachments(ctx.tx, actx, conversation.id, unsent).catch(() => []);
      if (files.length) {
        const locale = await burrowLocale(ctx.services, project.burrowId);
        const posted = await postMessage(actx, {
          conversation,
          threadRootId: project.threadRootId,
          text: tServer(locale, 'project.pictures', {
            title: project.title,
            step: stepNumber(project, stepId),
          }),
          attachmentIds: files.map((f) => f.id),
          dispatch: false,
          notify: false,
        });
        await linkAttachments(ctx.tx, actx, posted.id, files);
      }
    }
  }
  // What the shown pictures were drawn from isn't news any more.
  const raw = rows.flatMap((r) => [r.beforeId, ...(r.compareId ? [r.afterId] : [])]);
  await drop(ctx.tx, raw);
  await ctx.tx
    .update(projectShots)
    .set({ toldAt: ctx.now, beforeId: null })
    .where(
      and(eq(projectShots.projectId, project.id), eq(projectShots.milestoneId, stepId), screensIn(rows)),
    );
  return rows.length;
}

/**
 * SQL predicate that holds while an attachment is still retained by an open or recently ended project's pictures.
 */
export function projectShotRetainsAttachment(attachmentId: SQLWrapper, endedAfter: Date): SQL {
  return sql`exists (
    select 1 from ${projectShots} s
    join ${projects} p on p.id = s.project_id
    where ${attachmentId} in (s.before_id, s.after_id, s.compare_id)
      and (p.ended_at is null or p.ended_at > ${endedAfter.toISOString()}::timestamptz)
  )`;
}
