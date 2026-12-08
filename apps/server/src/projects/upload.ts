/**
 * A project lead's picture link on the box's direct listener (docs/decisions/projects.md), as a delegation task's is
 * (delegate.md DLG-27): the lead, a coding agent on the person's computer, POSTs a before or after screenshot of each
 * screen it builds or changes, and a design's mockups as after pictures, to `/project-shots/<launch>/<key>/shot`, and
 * its notes to `…/notes`. The key is Whombat's own signature of the launch's request id, so the launch's call (which
 * carries the link and is sent again as it was after a restart) needs no secret kept beside it. It works while that
 * lead's launch is live, or ended within the last half hour, and its project is open.
 */
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ARTIFACT_MAX_BYTES, projectsOn } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { ShotJobError, shotRunnerFor } from '../council/shots-pool';
import {
  burrows,
  type ProjectLaunchRow,
  type ProjectStage,
  projectLaunches,
  projectShots,
} from '../db/schema/index';
import {
  answer,
  bodyOf,
  bytesOf,
  fail,
  keepPicture,
  ShotProblem,
  shotRefused,
  tooOften,
  typeOf,
} from '../delegate/upload';
import type { Services } from '../services';
import { projectCommit } from './launch';
import { loadProject, milestoneOf } from './record';
import { isEnded } from './save';
import { PROJECT_SHOTS_MAX, projectCompare, projectNotes, projectShot, roomFor, screenKey } from './shots';

const PATH = /^\/project-shots\/(wbp-[0-9a-f]{40})\/([A-Za-z0-9_-]{20,100})\/(shot|notes)$/;
const NOTES_MAX_BYTES = 32 * 1024;
/** How long after its launch ended a lead may still send what it took last. */
const AFTER_END_MS = 30 * 60_000;

/** The key of a lead launch's picture link: Whombat's signature of its request id. */
export const pictureKey = (services: Pick<Services, 'custody'>, requestId: string) =>
  services.custody.mac('project-shots', requestId).slice(0, 43);

/** The picture link's path of a lead launch, for its brief. */
export const picturePath = (services: Pick<Services, 'custody'>, requestId: string) =>
  `/project-shots/${requestId}/${pictureKey(services, requestId)}`;

interface Owner {
  launch: ProjectLaunchRow;
  /**
   * The stage its pictures are of: the milestone's stage at work, as one builder may go on from the design to the
   * frontend under the same launch; the launch's own when the milestone has none.
   */
  stage: ProjectStage;
  /** The milestone's stages: a later stage keeps its screens under names of its own. */
  stages: ProjectStage[];
  projectId: string;
  burrowId: string;
  agentId: string;
  conversationId: string;
}

function keysEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

async function ownerOf(services: Services, requestId: string, key: string): Promise<Owner | null> {
  if (!keysEqual(key, pictureKey(services, requestId))) return null;
  const [launch] = await services.db
    .select()
    .from(projectLaunches)
    .where(eq(projectLaunches.requestId, requestId));
  if (launch?.kind !== 'lead') return null;
  const live =
    launch.state === 'sent' ||
    launch.state === 'started' ||
    (launch.state === 'ended' &&
      !!launch.endedAt &&
      services.clock().getTime() - launch.endedAt.getTime() < AFTER_END_MS);
  if (!live) return null;
  const project = await loadProject(services.db, launch.burrowId, launch.projectId);
  if (!project || isEnded(project)) return null;
  const [burrow] = await services.db
    .select({ projects: burrows.projects })
    .from(burrows)
    .where(eq(burrows.id, project.burrowId));
  if (!projectsOn(burrow)) return null;
  return {
    launch,
    stage: milestoneOf(project, launch.milestoneId)?.stage ?? launch.stage,
    stages: milestoneOf(project, launch.milestoneId)?.stages ?? [],
    projectId: project.id,
    burrowId: project.burrowId,
    agentId: project.agentId,
    conversationId: project.conversationId,
  };
}

const commitOpts = (o: Owner) => projectCommit({ burrowId: o.burrowId, agentId: o.agentId });

async function shot(services: Services, o: Owner, url: URL, req: IncomingMessage, res: ServerResponse) {
  const view = (url.searchParams.get('view') ?? '').trim().replace(/\s+/g, ' ');
  const when = url.searchParams.get('when');
  if (!view || view.length > 80)
    return fail(res, 400, 'Name the screen in a few words (view=…, at most 80 characters).');
  if (when !== 'before' && when !== 'after') return fail(res, 400, 'Say when=before or when=after.');
  const bytes = await bodyOf(req, ARTIFACT_MAX_BYTES);
  if (!bytes) return fail(res, 413, 'A picture is at most 10 MB.');
  const type = typeOf(bytes);
  if (!type) return fail(res, 415, 'Send a PNG or JPEG picture as the body.');
  const shots = shotRunnerFor(services, (why, err) =>
    services.log.warn({ err: err instanceof Error ? err.message : String(err) }, `project shots: ${why}`),
  );
  // Read in the picture worker first: a picture Whombat can't read is never kept.
  try {
    await shots.check(bytes, type);
  } catch (err) {
    return shotRefused(res, err);
  }
  const full = () =>
    fail(
      res,
      409,
      `This stage already has pictures of ${PROJECT_SHOTS_MAX} screens, the most it keeps. Send pictures only of those screens (the same view name) and go on: pictures never hold a stage up.`,
    );
  // Asked before the picture is kept, so a refusal leaves no picture behind.
  const screens = await services.db
    .select({ stage: projectShots.stage, view: projectShots.view })
    .from(projectShots)
    .where(and(eq(projectShots.projectId, o.projectId), eq(projectShots.milestoneId, o.launch.milestoneId)));
  if (!roomFor(screens, o.stage, screenKey(o, o.stage, view))) return full();
  const place = { burrowId: o.burrowId, actorId: o.agentId, conversationId: o.conversationId };
  const name = `${view} · ${when}.${type === 'image/png' ? 'png' : 'jpg'}`;
  const attachmentId = await keepPicture(services, place, name, bytes, type);
  const kept = await services.pipeline.commit(
    projectShot,
    { projectId: o.projectId, stepId: o.launch.milestoneId, stage: o.stage, view, when, attachmentId },
    commitOpts(o),
  );
  if (kept.status !== 'ok') return fail(res, 409, 'The picture wasn’t kept.');
  if (!kept.result.kept) return full();
  const { beforeId, afterId } = kept.result;
  if (!beforeId || !afterId) return answer(res, 200, { view, kept: when, areas: [] });
  const other = await bytesOf(services, when === 'before' ? afterId : beforeId);
  const otherType = other ? typeOf(other) : null;
  if (!other || !otherType) return answer(res, 200, { view, kept: when, areas: [] });
  const mine = { bytes, type };
  const theirs = { bytes: other, type: otherType };
  let drawn: Awaited<ReturnType<typeof shots.compare>>;
  try {
    drawn = await shots.compare(when === 'before' ? mine : theirs, when === 'after' ? mine : theirs);
  } catch (err) {
    return shotRefused(res, err);
  }
  const compareId = await keepPicture(services, place, `${view}.png`, drawn.png, 'image/png');
  const compared = await services.pipeline.commit(
    projectCompare,
    {
      projectId: o.projectId,
      stepId: o.launch.milestoneId,
      stage: o.stage,
      view,
      compareId,
      beforeId,
      afterId,
      width: drawn.width,
      height: drawn.height,
      areas: drawn.areas.map((a) => ({
        n: a.n,
        x: Math.round(a.x),
        y: Math.round(a.y),
        w: Math.max(1, Math.round(a.w)),
        h: Math.max(1, Math.round(a.h)),
        where: a.where,
      })),
    },
    commitOpts(o),
  );
  if (compared.status === 'ok' && compared.result.stale)
    return answer(res, 200, { view, kept: when, areas: [], next: 'A newer picture of this screen came in.' });
  return answer(res, 200, {
    view,
    kept: when,
    areas: drawn.areas.map((a) => ({ n: a.n, where: a.where })),
    next: drawn.areas.length
      ? 'Send one plain-words note per number to …/notes.'
      : 'Nothing changed that Whombat can see on this screen.',
  });
}

async function notes(services: Services, o: Owner, req: IncomingMessage, res: ServerResponse) {
  const bytes = await bodyOf(req, NOTES_MAX_BYTES);
  if (!bytes) return fail(res, 413, 'Notes are at most 32 KB.');
  let body: unknown;
  try {
    body = JSON.parse(bytes.toString('utf8'));
  } catch {
    return fail(res, 400, 'Send JSON: {"view": "…", "notes": {"1": "…"}}.');
  }
  const b = (body ?? {}) as { view?: unknown; notes?: unknown };
  const view = typeof b.view === 'string' ? b.view.trim().replace(/\s+/g, ' ') : '';
  if (!view || view.length > 80 || !b.notes || typeof b.notes !== 'object')
    return fail(res, 400, 'Send JSON: {"view": "…", "notes": {"1": "…"}}.');
  const list = Object.entries(b.notes as Record<string, unknown>).flatMap(([k, v]) => {
    const n = Number(k);
    const text = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, 300) : '';
    return Number.isInteger(n) && n >= 1 && n <= 9 && text ? [{ n, text }] : [];
  });
  const [screen] = await services.db
    .select({ view: projectShots.view })
    .from(projectShots)
    .where(
      and(
        eq(projectShots.projectId, o.projectId),
        eq(projectShots.milestoneId, o.launch.milestoneId),
        eq(projectShots.view, screenKey(o, o.stage, view)),
      ),
    );
  if (!screen) return fail(res, 404, 'Send that screen’s pictures first.');
  const kept = await services.pipeline.commit(
    projectNotes,
    { projectId: o.projectId, stepId: o.launch.milestoneId, stage: o.stage, view, notes: list },
    commitOpts(o),
  );
  return answer(res, 200, { view, kept: kept.status === 'ok' ? kept.result.kept : 0 });
}

/**
 * Answers a POST on the direct listener when it is for a project lead's picture link; false for any other path (the
 * listener then tries the next, or refuses it as before).
 */
export function projectShotUploads(services: Services) {
  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    const m = PATH.exec(path);
    if (!m || req.method !== 'POST') return false;
    // A browser page never sends here: refuse one that says where it is from.
    if (req.headers.origin) {
      fail(res, 403, 'Not from a page.');
      return true;
    }
    const [, requestId, key, what] = m as unknown as [string, string, string, 'shot' | 'notes'];
    void (async () => {
      const owner = await ownerOf(services, requestId, key);
      if (!owner)
        return fail(res, 404, 'This link doesn’t work (its step moved on, or it is not this Whombat’s).');
      if (tooOften(`project:${requestId}`, services.clock().getTime()))
        return fail(res, 429, 'Too many pictures for now: wait a little.');
      const url = new URL(req.url ?? '/', 'http://box.invalid');
      if (what === 'shot') return shot(services, owner, url, req, res);
      return notes(services, owner, req, res);
    })().catch((err: unknown) => {
      if (err instanceof ShotProblem) return fail(res, 400, err.message);
      if (err instanceof ShotJobError) return shotRefused(res, err);
      services.log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'project shots: a picture failed',
      );
      if (!res.headersSent) fail(res, 500, 'Whombat couldn’t take that picture.');
    });
    return true;
  };
}
