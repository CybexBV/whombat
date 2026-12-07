/**
 * Live active-viewer enhancements for watched T3 Code hand-overs: fast polling while someone has the thread open,
 * cached project-title resolution, and active subagent helper step/model/URL enrichment.
 */
import { topics } from '@whombat/core';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections, type T3WatchRow, t3WatchColumns, t3Watches } from '../db/schema/index';
import type { Services } from '../services';
import { rarelyRead } from '../things/kinds/business/common';
import { callT3, projectsOf } from '../things/kinds/business/t3code';
import { rec, str } from '../things/words';
import { mergeSteps, shownSteps } from './handoff';
import { type T3Progress, upsertHelper } from './progress';

/** Fast poll cadence for active hand-overs in conversations with a live viewer subscribed. */
export const T3_ACTIVE_WATCH_EVERY_MS = 2_500;
/** Max concurrent active subagent helpers enriched with live step/model per poll. */
const HELPER_STEPS_MAX = 4;

/**
 * Refreshes active hand-overs in conversations that currently have a live viewer subscribed to their topic, so the
 * thread's live card updates within a couple of seconds without increasing idle background traffic.
 */
export async function pollViewedWatches(
  services: Services,
  check: (row: { watch: T3WatchRow; connection: CatalogConnectionRow }) => Promise<void>,
): Promise<void> {
  const rows = await services.db
    .select({ watch: t3WatchColumns, connection: catalogConnections })
    .from(t3Watches)
    .innerJoin(catalogConnections, eq(catalogConnections.id, t3Watches.connectionId))
    .where(
      and(
        eq(t3Watches.state, 'watching'),
        isNull(t3Watches.councilId),
        isNull(t3Watches.delegationTaskId),
        eq(catalogConnections.status, 'active'),
      ),
    )
    .orderBy(sql`${t3Watches.checkedAt} asc nulls first`)
    .limit(12)
    .catch(() => []);
  const viewed = (rows as { watch: T3WatchRow; connection: CatalogConnectionRow }[]).filter((r) =>
    services.bus.hasTopicSubscribers(topics.conversation(r.watch.conversationId)),
  );
  if (!viewed.length) return;
  await Promise.all(
    viewed.slice(0, 3).map((row) =>
      check(row).catch(() => {
        // Next tick or background pass will retry.
      }),
    ),
  );
}

/** Resolves a T3 Code project id to its title via a cached `t3_project_list` read. */
export async function resolveProjectTitle(
  services: Services,
  connection: CatalogConnectionRow,
  projectId: string,
): Promise<string | null> {
  const raw = await rarelyRead(
    services,
    `t3code-projects:${connection.id}`,
    connection,
    () => callT3(services, connection, 't3_project_list', { limit: 100 }),
    { optional: true },
  );
  return projectsOf(raw).find((p) => p.id === projectId)?.title ?? null;
}

/** Enriches active subagent helpers with their current plain-English step, model and T3 Code URL. */
export async function enrichHelpers(
  services: Services,
  connection: CatalogConnectionRow,
  p: T3Progress,
  urlOf: (connection: CatalogConnectionRow, threadId: string) => Promise<string | null>,
): Promise<T3Progress> {
  const active = p.helpers
    .filter((h) => h.kind === 'subagent' && h.state === 'working' && h.id.startsWith('thread:'))
    .slice(0, HELPER_STEPS_MAX);
  if (!active.length) return p;
  let helpers = p.helpers;
  await Promise.all(
    active.map(async (h) => {
      const [childBody, url] = await Promise.all([
        callT3(services, connection, 't3_thread_read', {
          threadId: h.id,
          view: 'activity',
          limit: 3,
          runLimit: 1,
          maxCharsPerItem: 200,
        }).catch(() => null),
        h.url ? Promise.resolve(h.url) : urlOf(connection, h.id).catch(() => null),
      ]);
      if (!childBody && !url) return;
      const thread = rec(rec(childBody).thread);
      const step = childBody ? (shownSteps(mergeSteps(null, childBody)).at(-1)?.text ?? null) : null;
      helpers = upsertHelper(helpers, {
        ...h,
        provider: str(thread.providerInstanceId)?.slice(0, 40) ?? h.provider,
        model: str(thread.model)?.slice(0, 80) ?? h.model,
        step: step ?? h.step,
        url: url ?? h.url,
      });
    }),
  );
  return { ...p, helpers };
}
