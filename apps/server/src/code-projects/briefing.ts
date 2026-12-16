import { changeTitle, type ProjectBriefing, projectsOn } from '@whombat/core';
import { and, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import type { Db } from '../db/client';
import { codeProjects, projectVisits, repoChanges } from '../db/schema/index';
import { isThePerson } from '../domain/the-person';
import { forbidden } from '../lib/errors';
import { briefingJobs } from '../projects/board-reads';
import { isOwnRepository } from '../t3code/finish';

type Update = ProjectBriefing['updates'][number];

/** Maximum visible code projects loaded for a briefing snapshot. */
export const BRIEFING_PROJECTS_MAX = 200;

export interface BriefingProjectRow {
  id: string;
  name: string;
  repo: string | null;
  githubRepoId: number | null;
  connection: string;
  t3: string;
  chat: string | null;
  favoriteAt: Date | null;
}

export interface ProjectBriefingEntry extends Update {
  failedTitle: string | null;
  failedTitles: string[];
  shippedTitle: string | null;
}

export interface ProjectBriefingSnapshot {
  projects: BriefingProjectRow[];
  updates: ProjectBriefingEntry[];
}

/** Visible code projects for a burrow in priority order (starred first, bounded). */
export async function briefingProjects(db: Db, burrowId: string): Promise<BriefingProjectRow[]> {
  return db
    .select({
      id: codeProjects.id,
      name: codeProjects.name,
      repo: codeProjects.repo,
      githubRepoId: codeProjects.githubRepoId,
      connection: codeProjects.connectionId,
      t3: codeProjects.t3ProjectId,
      chat: codeProjects.chatConversationId,
      favoriteAt: codeProjects.favoriteAt,
    })
    .from(codeProjects)
    .where(and(eq(codeProjects.burrowId, burrowId), isNull(codeProjects.hiddenAt)))
    .orderBy(sql`${codeProjects.favoriteAt} desc nulls last`, codeProjects.id)
    .limit(BRIEFING_PROJECTS_MAX);
}

/**
 * What shipped, finished or failed per code project in `(since, now]` from stored database rows only.
 * Shared by the explicit overview visit and the opt-in daily morning briefing without advancing `project_visits`.
 */
export async function projectBriefingSnapshot(
  db: Db,
  burrowId: string,
  personId: string,
  since: Date,
  now: Date,
  beta: boolean,
  preloaded?: readonly BriefingProjectRow[],
): Promise<ProjectBriefingSnapshot> {
  const rows = preloaded ? [...preloaded] : await briefingProjects(db, burrowId);
  if (!rows.length) return { projects: [], updates: [] };
  const byRepo = new Map<number, string>();
  const byChat = new Map<string, string>();
  const byT3 = new Map<string, string>();
  const inBeta = new Set<string>();
  for (const row of rows) {
    if (row.githubRepoId !== null && !byRepo.has(row.githubRepoId)) byRepo.set(row.githubRepoId, row.id);
    if (row.chat) byChat.set(row.chat, row.id);
    byT3.set(`${row.connection}\0${row.t3}`, row.id);
    if (beta && isOwnRepository(row.repo)) inBeta.add(row.id);
  }
  const updates = new Map<string, ProjectBriefingEntry>();
  const get = (codeProjectId: string): ProjectBriefingEntry => {
    const value = updates.get(codeProjectId) ?? {
      codeProjectId,
      landed: 0,
      beta: 0,
      finished: 0,
      failed: 0,
      title: null,
      failedTitle: null,
      failedTitles: [],
      shippedTitle: null,
    };
    updates.set(codeProjectId, value);
    return value;
  };
  // Report failed work ahead of successful work, with the most recent title in each group.
  const jobs = await briefingJobs(db, burrowId, personId, since, now);
  for (const job of jobs) {
    const id = byChat.get(job.chat) ?? byT3.get(`${job.connection}\0${job.t3}`);
    if (!id) continue;
    const update = get(id);
    const trimmed = job.title.trim().slice(0, 300);
    if (job.state === 'paused') {
      if (!update.failed) {
        update.title = job.title.slice(0, 300);
        update.failedTitle = trimmed || null;
      }
      if (trimmed) update.failedTitles.push(trimmed.slice(0, 160));
      update.failed++;
    } else {
      update.finished++;
      update.title ??= job.title.slice(0, 300);
      update.shippedTitle ??= trimmed || null;
    }
  }
  if (byRepo.size) {
    const landed = and(gt(repoChanges.landedAt, since), lte(repoChanges.landedAt, now));
    const reached = and(gt(repoChanges.betaAt, since), lte(repoChanges.betaAt, now));
    const changes = await db
      .select({
        repo: repoChanges.githubRepoId,
        landed: sql<number>`count(*) filter (where ${landed})`.mapWith(Number),
        beta: sql<number>`count(*) filter (where ${reached})`.mapWith(Number),
        title: sql<string>`(array_agg(left(coalesce(${repoChanges.whatsNew}, ${repoChanges.prTitle}, ${repoChanges.title}),300)
          order by greatest(${repoChanges.landedAt}, ${repoChanges.betaAt}) desc))[1]`,
      })
      .from(repoChanges)
      .where(
        and(
          eq(repoChanges.burrowId, burrowId),
          inArray(repoChanges.githubRepoId, [...byRepo.keys()]),
          or(landed, beta ? reached : undefined),
        ),
      )
      .groupBy(repoChanges.githubRepoId);
    for (const change of changes) {
      const id = byRepo.get(change.repo);
      const betaCount = id && inBeta.has(id) ? change.beta : 0;
      if (!id || (!change.landed && !betaCount)) continue;
      const update = get(id);
      update.landed = change.landed;
      update.beta = betaCount;
      const clean = changeTitle(null, change.title).slice(0, 300);
      update.title ??= clean;
      update.shippedTitle ??= clean.trim() || null;
    }
  }
  return {
    projects: rows,
    updates: [...updates.values()]
      .sort((a, b) => b.failed - a.failed || b.beta - a.beta || b.landed - a.landed)
      .slice(0, 100),
  };
}

/** This read marker is shared across devices. A background refresh must never advance it. */
export const visitProjects = defineCommand({
  name: 'code_project.visit',
  schema: z.strictObject({ beta: z.boolean() }),
  async apply(tx, ctx, { beta }): Promise<ProjectBriefing> {
    const burrowId = ctx.burrow.id;
    if (
      ctx.actor.kind !== 'person' ||
      !projectsOn(ctx.burrow) ||
      !(await isThePerson(tx, burrowId, ctx.actor.id))
    )
      throw forbidden();
    const [last] = await tx
      .select()
      .from(projectVisits)
      .where(eq(projectVisits.burrowId, burrowId))
      .for('update');
    const now = ctx.now;
    const since = last && last.visitedAt <= now ? last.visitedAt : new Date(now.getTime() - 86400000);
    const { updates } = await projectBriefingSnapshot(tx, burrowId, ctx.actor.id, since, now, beta);
    await tx
      .insert(projectVisits)
      .values({ burrowId, visitedAt: now })
      .onConflictDoUpdate({ target: projectVisits.burrowId, set: { visitedAt: now } });
    return {
      since: since.toISOString(),
      at: now.toISOString(),
      updates: updates.map(({ codeProjectId, landed, beta: reached, finished, failed, title }) => ({
        codeProjectId,
        landed,
        beta: reached,
        finished,
        failed,
        title,
      })),
    };
  },
});
