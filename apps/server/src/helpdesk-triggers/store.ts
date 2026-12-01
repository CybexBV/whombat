/**
 * What the help desk poller keeps (docs/decisions/freshworks.md): which connections live automations listen to and
 * how, its cursors (bookkeeping, written outside the commit pipeline), the items it signs (through it), and their
 * clean-up. `HelpdeskStore` is what the poller needs, so its tests can hand it one of their own.
 */
import { HELPDESK_CATALOG_IDS, HelpdeskTrigger } from '@whombat/core';
import { and, eq, inArray, isNull, lt, notInArray, sql } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import type { Db, Tx } from '../db/client';
import {
  automations,
  automationVersions,
  catalogConnections,
  helpdeskCursors,
  helpdeskItems,
} from '../db/schema/index';
import { dbWrite } from '../db/writes';
import type { Services } from '../services';
import { HELPDESK_ITEMS_PER_COMMIT, type HelpdeskNewItem, noteHelpdeskItems } from './commands';
import { helpdeskPrincipal } from './principal';

/** A connection a live automation listens to, with the triggers that do. */
export interface Listened {
  row: CatalogConnectionRow;
  triggers: HelpdeskTrigger[];
  /** When the first of them began listening, by the box's clock (null when none says). */
  since: Date | null;
}

export type HelpdeskCursor = typeof helpdeskCursors.$inferSelect;
export type HelpdeskCursorWrite = Omit<HelpdeskCursor, 'connectionId' | 'burrowId' | 'updatedAt'>;

export interface HelpdeskStore {
  /** The help desk connections live automations listen to now, by id. */
  listened(): Promise<Map<string, Listened>>;
  /** Forgets the cursors of every connection but these: the next listener starts with a new baseline. */
  forgetOthers(keep: readonly string[]): Promise<void>;
  cursor(connectionId: string): Promise<HelpdeskCursor | null>;
  saveCursor(row: Pick<CatalogConnectionRow, 'id' | 'burrowId'>, cursor: HelpdeskCursorWrite): Promise<void>;
  /** Which of these item keys were signed before on the connection. */
  known(connectionId: string, keys: readonly string[]): Promise<Set<string>>;
  /** Signs new items; answers how many were new (an item recorded before signs nothing again). */
  record(
    row: Pick<CatalogConnectionRow, 'id' | 'burrowId'>,
    items: readonly HelpdeskNewItem[],
  ): Promise<number>;
  /** Clears what customers wrote on items older than `textBefore`, and forgets items older than `before`. */
  prune(textBefore: Date, before: Date): Promise<void>;
}

/** What live automations listen to on one connection: their triggers, and since when the first of them listens. */
export interface ListenedTriggers {
  triggers: HelpdeskTrigger[];
  since: Date | null;
}

/**
 * The live (published, switched on, not deleted) definitions' help desk triggers, by connection id, each with when its
 * automation began listening (pure).
 */
export function helpdeskTriggersOf(
  live: readonly { definition: unknown; since: Date | null }[],
): Map<string, ListenedTriggers> {
  const out = new Map<string, ListenedTriggers>();
  for (const { definition, since } of live) {
    const triggers = (definition as { triggers?: unknown } | null)?.triggers;
    if (!Array.isArray(triggers)) continue;
    for (const raw of triggers) {
      const parsed = HelpdeskTrigger.safeParse(raw);
      if (!parsed.success) continue;
      const listened = out.get(parsed.data.connectionId) ?? { triggers: [], since: null };
      listened.triggers.push(parsed.data);
      if (since && (!listened.since || since < listened.since)) listened.since = since;
      out.set(parsed.data.connectionId, listened);
    }
  }
  return out;
}

async function listenedTriggers(db: Db | Tx): Promise<Map<string, ListenedTriggers>> {
  const rows = await db
    .select({
      definition: automationVersions.definition,
      activeAt: automations.helpdeskActiveAt,
      publishedAt: automationVersions.publishedAt,
    })
    .from(automations)
    .innerJoin(
      automationVersions,
      and(
        eq(automationVersions.automationId, automations.id),
        eq(automationVersions.n, automations.currentVersion),
      ),
    )
    .where(
      and(
        eq(automations.status, 'published'),
        isNull(automations.deletedAt),
        sql`exists (select 1 from jsonb_array_elements(${automationVersions.definition} -> 'triggers') as t
          where t ->> 'kind' = 'helpdesk')`,
      ),
    );
  // As the automations' scan counts it: since its help desk trigger was switched on, else since it was published.
  return helpdeskTriggersOf(
    rows.map((r) => ({ definition: r.definition, since: r.activeAt ?? r.publishedAt })),
  );
}

/** The store on the box's database. */
export function dbHelpdeskStore(services: Services): HelpdeskStore {
  const db = services.db;
  return {
    async listened() {
      const triggers = await listenedTriggers(db);
      const ids = [...triggers.keys()];
      if (!ids.length) return new Map();
      const rows = await db
        .select()
        .from(catalogConnections)
        .where(
          and(
            inArray(catalogConnections.id, ids),
            inArray(catalogConnections.catalogId, [...HELPDESK_CATALOG_IDS]),
          ),
        );
      return new Map(
        rows.map((row) => {
          const listened = triggers.get(row.id);
          return [row.id, { row, triggers: listened?.triggers ?? [], since: listened?.since ?? null }];
        }),
      );
    },
    async forgetOthers(keep) {
      await dbWrite(db, (w) =>
        w
          .delete(helpdeskCursors)
          .where(keep.length ? notInArray(helpdeskCursors.connectionId, [...keep]) : undefined),
      );
    },
    async cursor(connectionId) {
      const [row] = await db
        .select()
        .from(helpdeskCursors)
        .where(eq(helpdeskCursors.connectionId, connectionId));
      return row ?? null;
    },
    async saveCursor(row, cursor) {
      const values = { ...cursor, updatedAt: services.clock() };
      await dbWrite(db, (w) =>
        w
          .insert(helpdeskCursors)
          .values({ connectionId: row.id, burrowId: row.burrowId as string, ...values })
          .onConflictDoUpdate({ target: helpdeskCursors.connectionId, set: values }),
      );
    },
    async known(connectionId, keys) {
      if (!keys.length) return new Set();
      const rows = await db
        .select({ key: helpdeskItems.key })
        .from(helpdeskItems)
        .where(and(eq(helpdeskItems.connectionId, connectionId), inArray(helpdeskItems.key, [...keys])));
      return new Set(rows.map((r) => r.key));
    },
    async record(row, items) {
      if (!items.length) return 0;
      const burrowId = row.burrowId as string;
      const actorId = await helpdeskPrincipal.ensure(services, burrowId);
      let signed = 0;
      // A busy ticket's answers can be more than one command takes.
      for (let i = 0; i < items.length; i += HELPDESK_ITEMS_PER_COMMIT) {
        const res = await services.pipeline.commit(
          noteHelpdeskItems,
          { connectionId: row.id, items: items.slice(i, i + HELPDESK_ITEMS_PER_COMMIT) },
          { burrowId, actorId },
        );
        if (res.status !== 'ok') break;
        signed += res.result.signed;
      }
      return signed;
    },
    async prune(textBefore, before) {
      await dbWrite(db, (w) =>
        w
          .update(helpdeskItems)
          .set({ excerpt: '' })
          .where(and(lt(helpdeskItems.mirroredAt, textBefore), sql`${helpdeskItems.excerpt} <> ''`)),
      );
      await dbWrite(db, (w) => w.delete(helpdeskItems).where(lt(helpdeskItems.mirroredAt, before)));
    },
  };
}
