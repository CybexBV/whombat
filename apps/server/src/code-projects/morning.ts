/**
 * Opt-in daily Projects morning briefing: owner-only settings (`codeProjects.morning`), overview reader
 * (`projectMorning`), and bounded scheduled delivery into private owner Chat through the commit pipeline.
 * Uses stored database rows only (no model calls, no external network) and never advances `project_visits`.
 */
import { CodeProjectId, ProjectMorning, projectsOn } from '@whombat/core';
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type BurrowRow, defineCommand } from '../commit/types';
import type { Db } from '../db/client';
import { burrows, projectMorningSettings } from '../db/schema/index';
import { postMessage } from '../domain/messages';
import { personalDmId } from '../domain/personal-dm';
import { isThePerson, thePerson } from '../domain/the-person';
import { type PlacedNeedsYou, placedNeedsYou } from '../home/overview';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { conflict, forbidden } from '../lib/errors';
import { type T3ProjectCard, t3ProjectCards } from '../projects/card';
import { asWhombat } from '../projects/save';
import { loadConversationRow } from '../read/conversations';
import { loadAgentRow, type PrincipalRow } from '../read/principals';
import type { Services } from '../services';
import { isOwnRepository } from '../t3code/finish';
import { threadHandoffs } from '../t3code/handoffs';
import { type BriefingProjectRow, briefingProjects, projectBriefingSnapshot } from './briefing';
import {
  DEFAULT_PROJECT_MORNING,
  evaluateMorningSchedule,
  formatMorningBriefing,
  type MorningDecisionInput,
  mergeMorningItems,
  nextMorningAt,
} from './morning-schedule';
import { whombatThreadsOf } from './origins';
import { betaBoxOf } from './view';
import { handoffNeedsYou } from './view-model';

/** At most this many burrows are processed in a single watcher pass. */
const MORNING_PASS_LIMIT = 50;
/** At most this many T3 Code connections are scanned per burrow for stored work decisions. */
const MORNING_CONNECTIONS_MAX = 10;
/** Match `view.ts`'s lookback for Chat handoffs attributed to a code project. */
const CHAT_WORK_DAYS = 14;
const DAY_MS = 86_400_000;

/** Current daily morning briefing settings for a burrow, defaulting to `{ enabled: false, hour: 8, revision: 0 }`. */
export async function projectMorning(db: Db, burrowId: string): Promise<ProjectMorning> {
  const [row] = await db
    .select({
      enabled: projectMorningSettings.enabled,
      hour: projectMorningSettings.hour,
      revision: projectMorningSettings.revision,
    })
    .from(projectMorningSettings)
    .where(eq(projectMorningSettings.burrowId, burrowId))
    .limit(1);
  return row
    ? { enabled: row.enabled, hour: row.hour, revision: row.revision }
    : { ...DEFAULT_PROJECT_MORNING };
}

/** Owner-only update of daily Projects morning briefing settings with optimistic revision check (409 on stale). */
export const saveProjectMorning = defineCommand({
  name: 'code_project.save_morning',
  schema: ProjectMorning,
  async apply(tx, ctx, input): Promise<ProjectMorning> {
    const burrowId = ctx.burrow.id;
    if (
      ctx.actor.kind !== 'person' ||
      !projectsOn(ctx.burrow) ||
      !(await isThePerson(tx, burrowId, ctx.actor.id))
    )
      throw forbidden();
    const [row] = await tx
      .select()
      .from(projectMorningSettings)
      .where(eq(projectMorningSettings.burrowId, burrowId))
      .for('update');
    const currentRevision = row?.revision ?? 0;
    if (currentRevision !== input.revision) {
      throw conflict(tServer(await burrowLocale(ctx.services, burrowId), 'codeProjects.morningChanged'));
    }
    const revision = currentRevision + 1;
    const rawTimeZone = ctx.burrow.timeZone;
    const lastDay = row?.lastDay ?? null;
    const nextAt = input.enabled ? nextMorningAt(ctx.now, input.hour, rawTimeZone, lastDay) : null;
    await tx
      .insert(projectMorningSettings)
      .values({
        burrowId,
        enabled: input.enabled,
        hour: input.hour,
        revision,
        timeZone: rawTimeZone,
        nextAt,
        lastDay,
        lastCheckedAt: row?.lastCheckedAt ?? null,
        lastSentAt: row?.lastSentAt ?? null,
        updatedAt: ctx.now,
      })
      .onConflictDoUpdate({
        target: projectMorningSettings.burrowId,
        set: {
          enabled: input.enabled,
          hour: input.hour,
          revision,
          timeZone: rawTimeZone,
          nextAt,
          updatedAt: ctx.now,
        },
      });
    await ctx.emit({
      type: 'code_project.morning_changed',
      kind: 'System',
      where: null,
      text: null,
      payload: { enabled: input.enabled, hour: input.hour, revision },
    });
    return { revision, enabled: input.enabled, hour: input.hour };
  },
});

const DeliverDecisionSchema = z.strictObject({
  codeProjectId: CodeProjectId,
  inboxCount: z.number().int().nonnegative(),
  inboxTitle: z.string().max(200).nullable(),
  extra: z
    .array(
      z.strictObject({
        title: z.string().max(200),
        pausedAt: z.string().max(64).nullable(),
      }),
    )
    .max(40),
});

const DeliverMorningSchema = z.strictObject({
  rescheduleOnly: z.boolean(),
  beta: z.boolean(),
  locale: z.string().max(64),
  personId: z.string().min(1).max(80).nullable(),
  decisions: z.array(DeliverDecisionSchema).max(200),
});

const deliverProjectMorning = defineCommand({
  name: 'code_project.deliver_morning',
  schema: DeliverMorningSchema,
  async apply(tx, ctx, input): Promise<{ status: 'wait' | 'rescheduled' | 'quiet' | 'sent' }> {
    asWhombat(ctx);
    const burrowId = ctx.burrow.id;
    if (!projectsOn(ctx.burrow)) return { status: 'wait' };
    const [row] = await tx
      .select()
      .from(projectMorningSettings)
      .where(eq(projectMorningSettings.burrowId, burrowId))
      .for('update');
    if (!row?.enabled) return { status: 'wait' };

    const decision = evaluateMorningSchedule(
      {
        enabled: row.enabled,
        hour: row.hour,
        timeZone: row.timeZone,
        nextAt: row.nextAt,
        lastDay: row.lastDay,
        lastCheckedAt: row.lastCheckedAt,
      },
      ctx.now,
      ctx.burrow.timeZone,
    );
    if (decision.action === 'wait') return { status: 'wait' };
    if (decision.action === 'reschedule') {
      await tx
        .update(projectMorningSettings)
        .set({
          timeZone: decision.rawTimeZone,
          nextAt: decision.nextAt,
          lastDay: decision.lastDay,
          updatedAt: ctx.now,
        })
        .where(eq(projectMorningSettings.burrowId, burrowId));
      return { status: 'rescheduled' };
    }
    if (input.rescheduleOnly) return { status: 'wait' };

    const person = await thePerson(tx, burrowId);
    const activeOwner = person && person.memberAccess === null && !person.revokedAt ? person : null;
    const dmId = activeOwner ? await personalDmId(tx, ctx.actor.id, activeOwner.id) : null;
    const dm = dmId ? await loadConversationRow(tx, dmId) : undefined;
    const ownerChat =
      dm &&
      activeOwner &&
      dm.burrowId === burrowId &&
      dm.kind === 'dm' &&
      dm.taskKey === null &&
      dm.dmAgentId === ctx.actor.id &&
      dm.dmPersonId === activeOwner.id
        ? dm
        : null;

    if (!activeOwner || !ownerChat) {
      await tx
        .update(projectMorningSettings)
        .set({
          timeZone: decision.rawTimeZone,
          nextAt: decision.nextAt,
          lastDay: decision.day,
          lastCheckedAt: ctx.now,
          updatedAt: ctx.now,
        })
        .where(eq(projectMorningSettings.burrowId, burrowId));
      return { status: 'quiet' };
    }

    const snapshot = await projectBriefingSnapshot(
      tx,
      burrowId,
      activeOwner.id,
      decision.since,
      ctx.now,
      input.beta,
    );
    const decisions = input.personId === activeOwner.id ? input.decisions : [];
    const items = mergeMorningItems(snapshot.projects, snapshot.updates, decisions, decision.since, ctx.now);
    const text = formatMorningBriefing(items, input.locale);

    if (!text) {
      await tx
        .update(projectMorningSettings)
        .set({
          timeZone: decision.rawTimeZone,
          nextAt: decision.nextAt,
          lastDay: decision.day,
          lastCheckedAt: ctx.now,
          updatedAt: ctx.now,
        })
        .where(eq(projectMorningSettings.burrowId, burrowId));
      return { status: 'quiet' };
    }

    await postMessage(ctx, {
      conversation: ownerChat,
      threadRootId: null,
      text,
      clientId: `project-morning:${decision.day}`,
      dispatch: false,
      notifyDmPerson: true,
      asks: false,
      mentions: [],
    });

    await tx
      .update(projectMorningSettings)
      .set({
        timeZone: decision.rawTimeZone,
        nextAt: decision.nextAt,
        lastDay: decision.day,
        lastCheckedAt: ctx.now,
        lastSentAt: ctx.now,
        updatedAt: ctx.now,
      })
      .where(eq(projectMorningSettings.burrowId, burrowId));
    return { status: 'sent' };
  },
});

const placeKey = (conversationId: string, rootId: string | null) => `${conversationId}\0${rootId ?? ''}`;

/** Collects open project decisions from stored Postgres tables only (no T3 Code, GitHub or model calls). */
async function collectMorningDecisions(
  services: Services,
  burrow: BurrowRow,
  person: PrincipalRow,
  rows: readonly BriefingProjectRow[],
  now: Date,
): Promise<MorningDecisionInput[]> {
  if (!rows.length) return [];
  const byConnection = new Map<string, BriefingProjectRow[]>();
  for (const row of rows) {
    const group = byConnection.get(row.connection);
    if (group) group.push(row);
    else if (byConnection.size < MORNING_CONNECTIONS_MAX) byConnection.set(row.connection, [row]);
  }

  const placed: PlacedNeedsYou[] = await placedNeedsYou(services, { burrow, principal: person }, now);
  const cardsByConnection = new Map<string, T3ProjectCard[]>();
  const handoffsByConnection = new Map<
    string,
    Array<{
      title: string;
      conversationId: string;
      rootId: string | null;
      needsYou: boolean;
      t3: string | null;
    }>
  >();

  // Run per connection sequentially so the sweep stays gentle on shared database connection pools.
  for (const [connectionId, group] of byConnection) {
    const t3Ids = group.map((r) => r.t3);
    const cards = await t3ProjectCards(services, burrow.id, connectionId, t3Ids, { pages: false });
    cardsByConnection.set(connectionId, cards);
    const shownThreads = new Set(cards.flatMap((c) => (c.threadId ? [c.threadId] : [])));
    const whombats = await whombatThreadsOf(
      services.db,
      burrow.id,
      connectionId,
      t3Ids,
      new Date(now.getTime() - CHAT_WORK_DAYS * DAY_MS),
    );
    const projectOf = new Map(whombats.map((w) => [w.threadId, w.t3ProjectId]));
    const handoffs = await threadHandoffs(
      services.db,
      burrow.id,
      connectionId,
      whombats.map((w) => w.threadId).filter((id) => !shownThreads.has(id)),
      now,
    );
    handoffsByConnection.set(
      connectionId,
      handoffs.map((h) => ({
        title: h.title.slice(0, 200),
        conversationId: h.conversationId,
        rootId: h.rootId,
        needsYou: handoffNeedsYou(h),
        t3: projectOf.get(h.id) ?? null,
      })),
    );
  }

  // Assign each Inbox item to at most one code project (starred/priority order) so multi-repo work never duplicates.
  const seenPlaced = new Set<string>();
  const out: MorningDecisionInput[] = [];
  for (const row of rows) {
    const cards = (cardsByConnection.get(row.connection) ?? []).filter((c) =>
      c.t3ProjectIds.includes(row.t3),
    );
    const handoffs = (handoffsByConnection.get(row.connection) ?? []).filter((h) => h.t3 === row.t3);
    const workPlaces = new Set<string>([
      ...cards.map((c) => placeKey(c.conversationId, c.rootId)),
      ...handoffs.map((h) => placeKey(h.conversationId, h.rootId)),
    ]);
    const inbox = placed.filter((p) => {
      if (seenPlaced.has(p.item.id)) return false;
      return p.conversationId === row.chat || workPlaces.has(placeKey(p.conversationId, p.rootId));
    });
    for (const p of inbox) seenPlaced.add(p.item.id);

    const coveredThreads = new Set(inbox.map((p) => placeKey(p.conversationId, p.rootId)));
    const extra: Array<{ title: string; pausedAt: string | null }> = [];
    for (const card of cards) {
      if (!card.work.needsYou) continue;
      const key = placeKey(card.conversationId, card.rootId);
      if (coveredThreads.has(key)) continue;
      coveredThreads.add(key);
      extra.push({
        title: card.work.title.slice(0, 200),
        pausedAt: card.work.state === 'paused' ? (card.work.pausedAt ?? null) : null,
      });
    }
    for (const h of handoffs) {
      if (!h.needsYou) continue;
      const key = placeKey(h.conversationId, h.rootId);
      if (coveredThreads.has(key)) continue;
      coveredThreads.add(key);
      extra.push({ title: h.title.slice(0, 200), pausedAt: null });
    }
    if (!inbox.length && !extra.length) continue;
    out.push({
      codeProjectId: row.id,
      inboxCount: inbox.length,
      inboxTitle: inbox[0]?.item.title.slice(0, 200) ?? null,
      extra: extra.slice(0, 40),
    });
  }
  return out;
}

/**
 * Scheduled pass for opt-in daily Projects morning briefings. Bounded to due/rescheduling burrows where
 * Projects is on, never calls models or external networks, and skips during maintenance holds.
 */
export async function projectMorningPass(services: Services, on: ReadonlySet<string>): Promise<void> {
  if (!on.size) return;
  if (services.maintenance.held || services.maintenance.draining) return;
  const now = services.clock();
  const candidates = await services.db
    .select({
      burrow: burrows,
      morning: projectMorningSettings,
    })
    .from(projectMorningSettings)
    .innerJoin(burrows, eq(burrows.id, projectMorningSettings.burrowId))
    .where(
      and(
        eq(projectMorningSettings.enabled, true),
        inArray(projectMorningSettings.burrowId, [...on]),
        or(
          isNull(projectMorningSettings.nextAt),
          lte(projectMorningSettings.nextAt, now),
          sql`${projectMorningSettings.timeZone} is distinct from ${burrows.timeZone}`,
        ),
      ),
    )
    .orderBy(asc(projectMorningSettings.nextAt), asc(projectMorningSettings.burrowId))
    .limit(MORNING_PASS_LIMIT);

  for (const { burrow, morning } of candidates) {
    try {
      const decision = evaluateMorningSchedule(
        {
          enabled: morning.enabled,
          hour: morning.hour,
          timeZone: morning.timeZone,
          nextAt: morning.nextAt,
          lastDay: morning.lastDay,
          lastCheckedAt: morning.lastCheckedAt,
        },
        now,
        burrow.timeZone,
      );
      if (decision.action === 'wait') continue;
      const agent = await loadAgentRow(services.db, burrow.id);
      if (!agent) continue;

      let beta = false;
      let locale = 'en-GB';
      let personId: string | null = null;
      let decisions: MorningDecisionInput[] = [];

      if (decision.action === 'run') {
        const [person, rows, loc] = await Promise.all([
          thePerson(services.db, burrow.id),
          briefingProjects(services.db, burrow.id),
          burrowLocale(services, burrow.id),
        ]);
        locale = loc;
        const activeOwner = person && person.memberAccess === null && !person.revokedAt ? person : null;
        if (activeOwner && rows.length) {
          personId = activeOwner.id;
          beta = rows.some((r) => isOwnRepository(r.repo)) ? await betaBoxOf(services) : false;
          decisions = await collectMorningDecisions(services, burrow, activeOwner, rows, now);
        }
      }

      await services.pipeline.commit(
        deliverProjectMorning,
        { rescheduleOnly: decision.action === 'reschedule', beta, locale, personId, decisions },
        { burrowId: burrow.id, actorId: agent.id },
      );
    } catch (err: unknown) {
      services.log.warn(
        { burrowId: burrow.id, err: err instanceof Error ? err.name : 'error' },
        'project: morning briefing could not run',
      );
    }
  }
}
