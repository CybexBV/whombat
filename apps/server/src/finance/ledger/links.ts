/**
 * Where a draft's lines point (docs/architecture/finance.md, Posting). Like the draft's own dossier and bank line, a
 * line's counterparty, open item and document belong to the draft's business: the counterparty is one of this box's,
 * the open item is this business's (or the draft's own new one), and the document is one of the draft's dossier, or
 * for the owner's own entry without a dossier, one of the business's. Checked when the owner or the assistant saves a
 * draft and again when it is posted, so a link that changed in between is caught too.
 */
import { itemRefFor } from '@whombat/core/finance';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAdministrations,
  financeBankStatements,
  financeCounterparties,
  financeDossierDocuments,
  financeDossiers,
  financeImports,
  financeLines,
} from '../../db/schema/index';
import { keptTildeKey } from '../booking/facts';
import { dossierUsesDossierKey } from '../documents/twins';
import type { ProposalRow } from '../views';

type Reader = Db | Tx;

export type LinkedDraft = Pick<
  ProposalRow,
  'burrowId' | 'adminId' | 'dossierId' | 'madeBy' | 'counterpartyId' | 'invoiceNumber' | 'lines'
>;

export interface LineLinkMisfit {
  /** The line, from 1. */
  line: number;
  field: 'counterpartyId' | 'itemRef' | 'documentId';
}

/** The counterparty an open item's key names (`<counterpartyId>:<invoice number>`), or null for a key without one. */
export function partyOfItemRef(itemRef: string): string | null {
  const at = itemRef.indexOf(':');
  return at > 0 ? itemRef.slice(0, at) : null;
}

/** Pre-loaded facts for checking line links across one or many drafts without per-draft queries. */
export interface LineLinkFacts {
  knownCounterpartyIds: ReadonlySet<string>;
  itemAdminIds: ReadonlyMap<string, ReadonlySet<string>>;
  allowedDocuments: ReadonlySet<string>;
  /** Resolved own-item key for the draft (including `~` keys and rebook rules); falls back to `itemRefFor` when omitted. */
  ownItemRef?: string | null | undefined;
}

/** Pure line-link check shared by `lineLinkMisfit` (saving and approving) and `look.ts`. */
export function checkLineLinksPure(draft: LinkedDraft, facts: LineLinkFacts): LineLinkMisfit | null {
  const own =
    facts.ownItemRef !== undefined
      ? facts.ownItemRef
      : itemRefFor(draft.counterpartyId, draft.invoiceNumber, { dossierId: draft.dossierId });
  for (const [index, l] of draft.lines.entries()) {
    const line = index + 1;
    if (l.counterpartyId && !facts.knownCounterpartyIds.has(l.counterpartyId))
      return { line, field: 'counterpartyId' };
    if (l.itemRef) {
      const party = partyOfItemRef(l.itemRef);
      if (
        !party ||
        !facts.knownCounterpartyIds.has(party) ||
        (l.counterpartyId && l.counterpartyId !== party)
      )
        return { line, field: 'itemRef' };
      const at = facts.itemAdminIds.get(l.itemRef);
      if (l.itemRef !== own && at && !at.has(draft.adminId)) return { line, field: 'itemRef' };
    }
    if (l.documentId && !facts.allowedDocuments.has(l.documentId)) return { line, field: 'documentId' };
  }
  return null;
}

/** The documents among `ids` that belong to the business: one of its dossiers', statements' or imports' files. */
async function businessDocuments(db: Reader, draft: LinkedDraft, ids: string[]): Promise<Set<string>> {
  const [dossiers, statements, imports] = await Promise.all([
    db
      .select({ id: financeDossierDocuments.documentId })
      .from(financeDossierDocuments)
      .innerJoin(financeDossiers, eq(financeDossiers.id, financeDossierDocuments.dossierId))
      .where(
        and(eq(financeDossiers.adminId, draft.adminId), inArray(financeDossierDocuments.documentId, ids)),
      ),
    db
      .select({ id: financeBankStatements.documentId })
      .from(financeBankStatements)
      .where(
        and(eq(financeBankStatements.adminId, draft.adminId), inArray(financeBankStatements.documentId, ids)),
      ),
    db
      .select({ id: financeImports.documentId })
      .from(financeImports)
      .where(and(eq(financeImports.adminId, draft.adminId), inArray(financeImports.documentId, ids))),
  ]);
  return new Set([...dossiers, ...statements, ...imports].map((r) => r.id));
}

/** The first line link that points outside the draft's business (see the header); null when every link is its own. */
export async function lineLinkMisfit(db: Reader, draft: LinkedDraft): Promise<LineLinkMisfit | null> {
  const parties = new Set<string>();
  const refs = new Set<string>();
  const docs = new Set<string>();
  for (const l of draft.lines) {
    if (l.counterpartyId) parties.add(l.counterpartyId);
    if (l.itemRef) {
      refs.add(l.itemRef);
      const party = partyOfItemRef(l.itemRef);
      if (party) parties.add(party);
    }
    if (l.documentId) docs.add(l.documentId);
  }
  if (parties.size === 0 && refs.size === 0 && docs.size === 0) return null;
  const ids = [...docs];
  const [known, items, documents] = await Promise.all([
    parties.size === 0
      ? []
      : db
          .select({ id: financeCounterparties.id })
          .from(financeCounterparties)
          .where(
            and(
              eq(financeCounterparties.burrowId, draft.burrowId),
              inArray(financeCounterparties.id, [...parties]),
            ),
          ),
    refs.size === 0
      ? []
      : db
          .select({ id: financeAdministrations.id })
          .from(financeAdministrations)
          .where(eq(financeAdministrations.burrowId, draft.burrowId))
          .then((admins) =>
            admins.length === 0
              ? []
              : db
                  .selectDistinct({ adminId: financeLines.adminId, itemRef: financeLines.itemRef })
                  .from(financeLines)
                  .where(
                    and(
                      inArray(
                        financeLines.adminId,
                        admins.map((a) => a.id),
                      ),
                      isNotNull(financeLines.itemRef),
                      inArray(financeLines.itemRef, [...refs]),
                    ),
                  ),
          ),
    ids.length === 0
      ? new Set<string>()
      : draft.dossierId
        ? db
            .select({ id: financeDossierDocuments.documentId })
            .from(financeDossierDocuments)
            .where(
              and(
                eq(financeDossierDocuments.dossierId, draft.dossierId),
                inArray(financeDossierDocuments.documentId, ids),
              ),
            )
            .then((rows) => new Set(rows.map((r) => r.id)))
        : // Only the owner's own entry may name a file of the business that is no dossier's: the assistant's and
          // Whombat's cite what they read, which is a dossier's.
          draft.madeBy === 'person'
          ? businessDocuments(db, draft, ids)
          : new Set<string>(),
  ]);
  const ours = new Set(known.map((k) => k.id));
  // Which of the box's businesses have each item in their books.
  const booked = new Map<string, Set<string>>();
  for (const i of items) {
    if (!i.itemRef) continue;
    const at = booked.get(i.itemRef) ?? new Set<string>();
    at.add(i.adminId);
    booked.set(i.itemRef, at);
  }
  // A draft opens its own invoice's item (including `~` keys for numberless documents, secondary cross-kind twins, and
  // rebooked paid `~` items); any other item it names must be in this business's books already, or in none.
  let ownItemRef: string | null | undefined;
  if (refs.size > 0 && draft.dossierId) {
    const [dossier] = await db
      .select()
      .from(financeDossiers)
      .where(and(eq(financeDossiers.id, draft.dossierId), eq(financeDossiers.burrowId, draft.burrowId)));
    if (dossier && dossier.adminId === draft.adminId) {
      const [useDossierKey, kept] = await Promise.all([
        dossierUsesDossierKey(db, dossier),
        keptTildeKey(db, {
          id: dossier.id,
          adminId: draft.adminId,
          counterpartyId: draft.counterpartyId,
          kind: dossier.kind,
        }),
      ]);
      ownItemRef = itemRefFor(draft.counterpartyId, draft.invoiceNumber, {
        dossierId: draft.dossierId,
        useDossierKey,
        keptTildeKey: kept,
      });
    }
  }
  return checkLineLinksPure(draft, {
    knownCounterpartyIds: ours,
    itemAdminIds: booked,
    allowedDocuments: documents,
    ...(ownItemRef !== undefined ? { ownItemRef } : {}),
  });
}
