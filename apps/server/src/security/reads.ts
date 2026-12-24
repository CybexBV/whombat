import { and, eq, isNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { type SecurityFindingRow, securityFindings } from '../db/schema/index';

/** The findings still there. */
export function liveFindings(db: Db | Tx, burrowId: string): Promise<SecurityFindingRow[]> {
  return db
    .select()
    .from(securityFindings)
    .where(and(eq(securityFindings.burrowId, burrowId), isNull(securityFindings.goneAt)));
}
