/**
 * Small helpers shared by `booking/look.ts` (kept apart so `look.ts` stays well below the 1,500-line cap).
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeBankStatements,
  financeDossierDocuments,
  financeDossiers,
  financeImports,
} from '../../db/schema/index';
import type { LookSettledItem, LookSnapshot } from './look-types';

type Reader = Db | Tx;

export function emptyLookSnapshot(settledItems: readonly LookSettledItem[]): LookSnapshot {
  return {
    baseCurrencyByAdmin: new Map(),
    accountRolesByAdmin: new Map(),
    bankLines: new Map(),
    bankAccounts: new Map(),
    ownIbansByAdmin: new Map(),
    journalItems: new Map(),
    reservations: { byItem: new Map(), takenByOlder: new Map() },
    settledItems,
    counterpartiesByIban: new Map(),
    counterpartiesById: new Map(),
    dossiers: new Map(),
    links: {
      knownCounterpartyIds: new Set(),
      itemAdminIds: new Map(),
      dossierDocumentIds: new Map(),
      businessDocumentIds: new Map(),
    },
  };
}

/** Loads business-owned document ids for person-made non-dossier drafts that reference `documentId`. */
export async function loadBusinessDocuments(
  db: Reader,
  byAdmin: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (byAdmin.size === 0) return out;
  const adminIds = [...byAdmin.keys()];
  const docIds = [...new Set([...byAdmin.values()].flatMap((s) => [...s]))];
  if (docIds.length === 0) return out;
  const [dossiers, statements, imports] = await Promise.all([
    db
      .select({ adminId: financeDossiers.adminId, id: financeDossierDocuments.documentId })
      .from(financeDossierDocuments)
      .innerJoin(financeDossiers, eq(financeDossiers.id, financeDossierDocuments.dossierId))
      .where(
        and(inArray(financeDossiers.adminId, adminIds), inArray(financeDossierDocuments.documentId, docIds)),
      ),
    db
      .select({ adminId: financeBankStatements.adminId, id: financeBankStatements.documentId })
      .from(financeBankStatements)
      .where(
        and(
          inArray(financeBankStatements.adminId, adminIds),
          inArray(financeBankStatements.documentId, docIds),
        ),
      ),
    db
      .select({ adminId: financeImports.adminId, id: financeImports.documentId })
      .from(financeImports)
      .where(and(inArray(financeImports.adminId, adminIds), inArray(financeImports.documentId, docIds))),
  ]);
  for (const r of [...dossiers, ...statements, ...imports]) {
    if (!r.adminId) continue;
    const set = out.get(r.adminId) ?? new Set<string>();
    set.add(r.id);
    out.set(r.adminId, set);
  }
  return out;
}

export function isStatementTimeout(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: unknown; cause?: unknown };
  if (e.code === '57014') return true;
  return Boolean(e.cause && typeof e.cause === 'object' && (e.cause as { code?: unknown }).code === '57014');
}
