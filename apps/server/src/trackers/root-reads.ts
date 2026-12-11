/**
 * Tracker reads and projections for the runtime's root socket (`managed/root-socket.ts`): verifies a tracker catalog
 * connection through Connections and reads its findings cursor and mirrored findings newest-number first, keeping all
 * `tracker_*` table queries inside Trackers.
 */
import { and, desc, eq } from 'drizzle-orm';
import { connectionRow } from '../connections/store';
import type { Db, Tx } from '../db/client';
import { trackerCursors, trackerItems } from '../db/schema/index';
import { TRACKER_CATALOG_ID } from './connection';

export interface RootTrackerCursor {
  since: string | null;
  after: string | null;
  checkedAt: string | null;
  succeededAt: string | null;
  problemCode: string | null;
  problem: string | null;
}

export interface RootTrackerFinding {
  id: string;
  externalId: string;
  number: number;
  title: string;
  summary: string;
  organization: string | null;
  organizationId: string | null;
  environment: string | null;
  version: string | null;
  severity: string | null;
  source: string | null;
  state: string;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  occurrences: number | null;
  reopened: number;
  mirroredAt: string;
}

export interface RootTrackerFindings {
  connectionId: string;
  cursor: RootTrackerCursor;
  findings: RootTrackerFinding[];
}

/**
 * Mirrored monitoring findings and findings cursor for a tracker connection, or null when the connection does not
 * exist or is not a tracker connection.
 */
export async function trackerFindingsForRoot(
  db: Db | Tx,
  connectionId: string,
): Promise<RootTrackerFindings | null> {
  const conn = await connectionRow(db, connectionId);
  if (!conn || conn.catalogId !== TRACKER_CATALOG_ID) return null;
  const [cursor] = await db
    .select()
    .from(trackerCursors)
    .where(eq(trackerCursors.connectionId, connectionId));
  const rows = await db
    .select()
    .from(trackerItems)
    .where(and(eq(trackerItems.connectionId, connectionId), eq(trackerItems.kind, 'finding')))
    .orderBy(desc(trackerItems.number));
  return {
    connectionId,
    cursor: {
      since: cursor?.findingsSince ? cursor.findingsSince.toISOString() : null,
      after: cursor?.findingsAfter ?? null,
      checkedAt: cursor?.checkedAt ? cursor.checkedAt.toISOString() : null,
      succeededAt: cursor?.succeededAt ? cursor.succeededAt.toISOString() : null,
      problemCode: cursor?.problemCode ?? null,
      problem: cursor?.problem ?? null,
    },
    findings: rows.map((r) => ({
      id: r.id,
      externalId: r.externalId,
      number: r.number,
      title: r.title,
      summary: r.description,
      organization: r.organization,
      organizationId: r.organizationId,
      environment: r.environment,
      version: r.version,
      severity: r.findingSeverity,
      source: r.findingSource,
      state: r.findingState ?? r.seenStatus ?? r.status,
      firstSeenAt: r.findingFirstSeenAt?.toISOString() ?? r.reportedAt?.toISOString() ?? null,
      lastSeenAt: r.findingLastSeenAt?.toISOString() ?? r.seenUpdatedAt?.toISOString() ?? null,
      occurrences: r.findingOccurrences,
      reopened: r.findingReopened ?? 0,
      mirroredAt: r.mirroredAt.toISOString(),
    })),
  };
}
