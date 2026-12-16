import { changeTitle, type ProjectBriefing, projectsOn } from '@whombat/core';
import { and, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { codeProjects, projectVisits, repoChanges } from '../db/schema/index';
import { isThePerson } from '../domain/the-person';
import { forbidden } from '../lib/errors';
import { briefingJobs } from '../projects/board-reads';
import { isOwnRepository } from '../t3code/finish';

type Update = ProjectBriefing['updates'][number];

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
    const rows = await tx
      .select({
        id: codeProjects.id,
        repo: codeProjects.repo,
        githubRepoId: codeProjects.githubRepoId,
        connection: codeProjects.connectionId,
        t3: codeProjects.t3ProjectId,
        chat: codeProjects.chatConversationId,
      })
      .from(codeProjects)
      .where(and(eq(codeProjects.burrowId, burrowId), isNull(codeProjects.hiddenAt)))
      .orderBy(sql`${codeProjects.favoriteAt} desc nulls last`, codeProjects.id);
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
    const updates = new Map<string, Update>();
    const get = (codeProjectId: string): Update => {
      const value = updates.get(codeProjectId) ?? {
        codeProjectId,
        landed: 0,
        beta: 0,
        finished: 0,
        failed: 0,
        title: null,
      };
      updates.set(codeProjectId, value);
      return value;
    };
    // Report failed work ahead of successful work, with the most recent title in each group.
    const jobs = await briefingJobs(tx, burrowId, ctx.actor.id, since, now);
    for (const job of jobs) {
      const id = byChat.get(job.chat) ?? byT3.get(`${job.connection}\0${job.t3}`);
      if (!id) continue;
      const update = get(id);
      if (job.state === 'paused') {
        if (!update.failed) update.title = job.title.slice(0, 300);
        update.failed++;
      } else {
        update.finished++;
        update.title ??= job.title.slice(0, 300);
      }
    }
    if (byRepo.size) {
      const landed = and(gt(repoChanges.landedAt, since), lte(repoChanges.landedAt, now));
      const reached = and(gt(repoChanges.betaAt, since), lte(repoChanges.betaAt, now));
      const changes = await tx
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
        if (!id || (!change.landed && !inBeta.has(id))) continue;
        const update = get(id);
        update.landed = change.landed;
        update.beta = inBeta.has(id) ? change.beta : 0;
        update.title ??= changeTitle(null, change.title).slice(0, 300);
      }
    }
    await tx
      .insert(projectVisits)
      .values({ burrowId, visitedAt: now })
      .onConflictDoUpdate({ target: projectVisits.burrowId, set: { visitedAt: now } });
    return {
      since: since.toISOString(),
      at: now.toISOString(),
      updates: [...updates.values()]
        .sort((a, b) => b.failed - a.failed || b.beta - a.beta || b.landed - a.landed)
        .slice(0, 100),
    };
  },
});
