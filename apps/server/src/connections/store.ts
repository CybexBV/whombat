/**
 * Catalog connection rows as the person sees and changes them (docs/decisions/connections-catalog.md CX-05, CX-25;
 * one-person.md OP-S50): every connection is the person's, in their Whombat's burrow; one in another burrow reads as
 * missing. Handles are unique in the burrow.
 */
import { CONNECTIONS_MAX, type SignInKind } from '@whombat/core';
import { and, asc, count, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { catalogConnections, connectionTools } from '../db/schema/index';
import { notFound } from '../lib/errors';
import type { PrincipalRow } from '../read/principals';
import { connectionError } from './errors';
import type { CatalogConnectionRow, ConnectionToolRow } from './types';

/** Who is looking: the signed-in account and its person in the burrow of the request. */
export interface ConnectionViewer {
  accountId: string;
  burrowId: string;
  principal: PrincipalRow;
  /** Only for a direct action which will attach a stream on this same connection. */
  sessionId?: string;
}

/** The burrow's connections (CX-25), by label. */
export async function visibleConnections(
  db: Db | Tx,
  viewer: Pick<ConnectionViewer, 'burrowId'>,
): Promise<CatalogConnectionRow[]> {
  return db
    .select()
    .from(catalogConnections)
    .where(eq(catalogConnections.burrowId, viewer.burrowId))
    .orderBy(asc(sql`lower(${catalogConnections.label})`), asc(catalogConnections.createdAt));
}

/** One connection of the viewer's burrow, or 404. */
export async function visibleConnection(
  db: Db | Tx,
  viewer: Pick<ConnectionViewer, 'burrowId'>,
  id: string,
): Promise<CatalogConnectionRow> {
  const [row] = await db.select().from(catalogConnections).where(eq(catalogConnections.id, id));
  if (!row || !isVisibleTo(row, viewer)) throw notFound('Connection');
  return row;
}

export function isVisibleTo(
  row: Pick<CatalogConnectionRow, 'burrowId'>,
  viewer: Pick<ConnectionViewer, 'burrowId'>,
): boolean {
  return row.burrowId === viewer.burrowId;
}

export async function connectionRow(db: Db | Tx, id: string): Promise<CatalogConnectionRow | null> {
  const [row] = await db.select().from(catalogConnections).where(eq(catalogConnections.id, id));
  return row ?? null;
}

export async function toolRowsOf(db: Db | Tx, connectionId: string): Promise<ConnectionToolRow[]> {
  return db
    .select()
    .from(connectionTools)
    .where(eq(connectionTools.connectionId, connectionId))
    .orderBy(asc(connectionTools.position), asc(connectionTools.name));
}

/** How many connections the burrow has (CX-05). */
export async function connectionCount(db: Db | Tx, burrowId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(catalogConnections)
    .where(eq(catalogConnections.burrowId, burrowId));
  return Number(row?.n ?? 0);
}

/** Refuses a new connection beyond the limit (CX-05). */
export async function requireRoom(db: Db | Tx, burrowId: string): Promise<void> {
  if ((await connectionCount(db, burrowId)) >= CONNECTIONS_MAX)
    throw connectionError('limit_reached', { max: CONNECTIONS_MAX });
}

/** The burrow's connections by handle and service: what a new one's handle and label must not repeat (CX-D03). */
export async function connectionsSeenWith(
  db: Db | Tx,
  burrowId: string,
): Promise<{ handle: string; catalogId: string }[]> {
  return db
    .select({ handle: catalogConnections.handle, catalogId: catalogConnections.catalogId })
    .from(catalogConnections)
    .where(eq(catalogConnections.burrowId, burrowId));
}

/** The handles a new connection must not take: every handle of the burrow's connections. */
export async function takenHandles(db: Db | Tx, burrowId: string): Promise<string[]> {
  return (await connectionsSeenWith(db, burrowId)).map((r) => r.handle);
}

/** Connections matching optional burrow, catalog, status, and access filters, oldest first. */
export async function connectionsByCatalog(
  db: Db | Tx,
  filter: {
    burrowId?: string;
    catalogId?: string;
    catalogIds?: readonly string[];
    status?: CatalogConnectionRow['status'];
    access?: CatalogConnectionRow['access'];
  } = {},
): Promise<CatalogConnectionRow[]> {
  if (filter.catalogIds && filter.catalogIds.length === 0) return [];
  const clauses = [
    filter.burrowId ? eq(catalogConnections.burrowId, filter.burrowId) : undefined,
    filter.catalogId ? eq(catalogConnections.catalogId, filter.catalogId) : undefined,
    filter.catalogIds ? inArray(catalogConnections.catalogId, [...filter.catalogIds]) : undefined,
    filter.status ? eq(catalogConnections.status, filter.status) : undefined,
    filter.access ? eq(catalogConnections.access, filter.access) : undefined,
  ].filter((c): c is NonNullable<typeof c> => c !== undefined);
  return db
    .select()
    .from(catalogConnections)
    .where(clauses.length ? and(...clauses) : undefined)
    .orderBy(asc(catalogConnections.createdAt));
}

/** One connection of a burrow for a singleton catalog id (e.g. `whombat_servers`), or null. */
export async function connectionByCatalog(
  db: Db | Tx,
  burrowId: string,
  catalogId: string,
): Promise<CatalogConnectionRow | null> {
  const [row] = await db
    .select()
    .from(catalogConnections)
    .where(and(eq(catalogConnections.burrowId, burrowId), eq(catalogConnections.catalogId, catalogId)));
  return row ?? null;
}

/** One connection of a burrow by id and catalog id, or null. */
export async function connectionByBurrowCatalog(
  db: Db | Tx,
  burrowId: string,
  connectionId: string,
  catalogId: string,
): Promise<CatalogConnectionRow | null> {
  const [row] = await db
    .select()
    .from(catalogConnections)
    .where(
      and(
        eq(catalogConnections.id, connectionId),
        eq(catalogConnections.burrowId, burrowId),
        eq(catalogConnections.catalogId, catalogId),
      ),
    );
  return row ?? null;
}

/** One tool of a connection by name, or null. */
export async function toolRowByName(
  db: Db | Tx,
  connectionId: string,
  name: string,
): Promise<ConnectionToolRow | null> {
  const [row] = await db
    .select()
    .from(connectionTools)
    .where(and(eq(connectionTools.connectionId, connectionId), eq(connectionTools.name, name)));
  return row ?? null;
}

/** Hub check ids owned by connections of a catalog id (e.g. `uptime`). */
export async function hubCheckIdsForCatalog(db: Db | Tx, catalogId: string): Promise<Set<string>> {
  const rows = await db
    .select({ id: catalogConnections.hubCheckId })
    .from(catalogConnections)
    .where(and(eq(catalogConnections.catalogId, catalogId), isNotNull(catalogConnections.hubCheckId)));
  return new Set(rows.map((r) => r.id).filter((id): id is string => id !== null));
}

/** Updates a builtin connection's status and sign-in kind inside a transaction. */
export async function updateBuiltinConnection(
  tx: Tx,
  id: string,
  change: { status: CatalogConnectionRow['status']; signIn: SignInKind; updatedAt: Date },
): Promise<void> {
  await tx.update(catalogConnections).set(change).where(eq(catalogConnections.id, id));
}

/**
 * Inserts a builtin connection inside a locked burrow transaction if none exists for `(burrowId, catalogId)` yet,
 * allocating a unique handle; returns the existing or newly inserted id.
 */
export async function insertBuiltinConnection(
  tx: Tx,
  input: {
    id: string;
    burrowId: string;
    catalogId: string;
    label: string;
    handleBase: string;
    signIn: SignInKind;
    baseUrl: string;
    status: CatalogConnectionRow['status'];
    access: CatalogConnectionRow['access'];
    now: Date;
  },
): Promise<string> {
  const [again] = await tx
    .select({ id: catalogConnections.id })
    .from(catalogConnections)
    .where(
      and(eq(catalogConnections.burrowId, input.burrowId), eq(catalogConnections.catalogId, input.catalogId)),
    );
  if (again) return again.id;
  const taken = new Set(await takenHandles(tx, input.burrowId));
  let handle = input.handleBase;
  for (let n = 2; taken.has(handle); n++) handle = `${input.handleBase}-${n}`;
  await tx.insert(catalogConnections).values({
    id: input.id,
    catalogId: input.catalogId,
    burrowId: input.burrowId,
    connectedById: null,
    label: input.label,
    handle,
    transport: 'builtin',
    signIn: input.signIn,
    baseUrl: input.baseUrl,
    fields: {},
    status: input.status,
    access: input.access,
    createdAt: input.now,
    updatedAt: input.now,
  });
  return input.id;
}
