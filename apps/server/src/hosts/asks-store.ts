/**
 * “Asks you first” as stored (docs/decisions/server-asks.md SA-01, SA-04): one row per server that someone set, in lower
 * case (server-asks-server.md SA-S01); no row is `never`, the default. Reads only; changes go through `servers.setAsks`
 * (`asks.ts`).
 */
import { HOST_ASKS_FIRST_DEFAULT, type HostAsksFirst } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { serverAsks } from '../db/schema/index';

export type ServerAskRow = typeof serverAsks.$inferSelect;

/** The key a server's row has: the hosts service's id in lower case. */
export const asksKey = (serverId: string): string => serverId.trim().toLowerCase();

/** Every server's setting in a burrow, by `asksKey`. */
export async function loadServerAsks(db: Db | Tx, burrowId: string): Promise<Map<string, HostAsksFirst>> {
  const rows = await db
    .select({ serverId: serverAsks.serverId, asksFirst: serverAsks.asksFirst })
    .from(serverAsks)
    .where(eq(serverAsks.burrowId, burrowId));
  return new Map(rows.map((r) => [r.serverId, r.asksFirst]));
}

/** Every stored `server_asks` row of a burrow, for backups. */
export async function listServerAskRows(db: Db | Tx, burrowId: string): Promise<ServerAskRow[]> {
  return db.select().from(serverAsks).where(eq(serverAsks.burrowId, burrowId));
}

/** One server's stored choice row, or null when unset. */
export async function serverAskRow(
  db: Db | Tx,
  burrowId: string,
  serverId: string,
): Promise<{ asksFirst: HostAsksFirst } | null> {
  const [row] = await db
    .select({ asksFirst: serverAsks.asksFirst })
    .from(serverAsks)
    .where(and(eq(serverAsks.burrowId, burrowId), eq(serverAsks.serverId, asksKey(serverId))));
  return row ?? null;
}

/** Inserts or updates one server's “Asks you first” row inside an owning transaction (e.g., backup restore). */
export async function upsertServerAskRow(
  tx: Tx,
  row: {
    burrowId: string;
    serverId: string;
    asksFirst: HostAsksFirst;
    changedById: string;
    changedAt: Date;
    updateChangedById: string;
    updateChangedAt: Date;
  },
): Promise<void> {
  await tx
    .insert(serverAsks)
    .values({
      burrowId: row.burrowId,
      serverId: asksKey(row.serverId),
      asksFirst: row.asksFirst,
      changedById: row.changedById,
      changedAt: row.changedAt,
    })
    .onConflictDoUpdate({
      target: [serverAsks.burrowId, serverAsks.serverId],
      set: {
        asksFirst: row.asksFirst,
        changedById: row.updateChangedById,
        changedAt: row.updateChangedAt,
      },
    });
}

/** One server's setting (`never` without a row). */
export async function serverAsksOf(db: Db | Tx, burrowId: string, serverId: string): Promise<HostAsksFirst> {
  const row = await serverAskRow(db, burrowId, serverId);
  return row?.asksFirst ?? HOST_ASKS_FIRST_DEFAULT;
}

/** A server's setting from a loaded map. */
export function asksIn(map: ReadonlyMap<string, HostAsksFirst>, serverId: string): HostAsksFirst {
  return map.get(asksKey(serverId)) ?? HOST_ASKS_FIRST_DEFAULT;
}
