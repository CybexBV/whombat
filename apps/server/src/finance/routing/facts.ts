/**
 * Routing on the server (docs/architecture/finance.md): the administrations' facts as core `routing.ts` reads them,
 * which of them a document's sources allow, and which kind a document is (a purchase or a sale) from which side of it
 * names one of the owner's businesses. The decision itself is core's and deterministic; nothing here guesses.
 *
 * - A document that came by mail may go only to the administrations its mail source allows (mail intake writes them
 *   into the source's `source_ref.adminIds`). A mail source never decides on its own: that is weak evidence.
 * - The administration a person uploaded a document in is a hint: it orders the choices, it never assigns.
 */
import type { DossierKind, FinanceRouting, InvoiceFields, JsonObject } from '@whombat/core';
import { type RoutingAdministration, routeDossier } from '@whombat/core/finance';
import { asc, eq } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAdministrations } from '../../db/schema/index';

/** Every administration of the burrow, as routing compares them. */
export async function routingAdministrations(
  db: Pick<Db | Tx, 'select'>,
  burrowId: string,
): Promise<RoutingAdministration[]> {
  const rows = await db
    .select({
      id: financeAdministrations.id,
      legalName: financeAdministrations.legalName,
      formerNames: financeAdministrations.formerNames,
      tradeNames: financeAdministrations.tradeNames,
      vatId: financeAdministrations.vatId,
      registrationId: financeAdministrations.registrationId,
      addresses: financeAdministrations.addresses,
    })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId))
    .orderBy(asc(financeAdministrations.createdAt), asc(financeAdministrations.id));
  return rows;
}

/** What a document's sources say about where it may go. */
export interface SourceHints {
  /** The administrations its mail sources allow; null when any may (it was uploaded, or no source names any). */
  allowed: string[] | null;
  /** The administrations it was uploaded in or mailed for: shown first among the choices, never a decision. */
  preferred: string[];
}

const ids = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').slice(0, 50) : [];

/**
 * The hints of a document's sources. Only mail sources restrict: an upload by the owner may go anywhere, so one
 * upload among the sources lifts the restriction.
 */
export function sourceHints(sources: readonly { source: string; sourceRef: JsonObject }[]): SourceHints {
  const allowed = new Set<string>();
  let restricted = sources.length > 0;
  const preferred: string[] = [];
  for (const s of sources) {
    if (s.source === 'mail') {
      const admins = ids(s.sourceRef.adminIds);
      if (admins.length === 0) restricted = false;
      for (const id of admins) allowed.add(id);
      if (admins.length === 1) preferred.push(admins[0] as string);
    } else {
      restricted = false;
      const hint = s.sourceRef.administrationId;
      if (typeof hint === 'string') preferred.push(hint);
    }
  }
  return { allowed: restricted ? [...allowed] : null, preferred: [...new Set(preferred)] };
}

/** The administrations a document may be routed to: the allowed ones that exist, else all (a source's list went stale). */
export function routingPool(
  admins: readonly RoutingAdministration[],
  hints: SourceHints,
): RoutingAdministration[] {
  if (!hints.allowed) return [...admins];
  const allowed = new Set(hints.allowed);
  const pool = admins.filter((a) => allowed.has(a.id));
  return pool.length > 0 ? pool : [...admins];
}

/** Routing for a dossier: core's decision over the pool, with the preferred administrations first when it asks. */
export function routeFor(
  kind: DossierKind,
  fields: InvoiceFields,
  admins: readonly RoutingAdministration[],
  hints: SourceHints,
): FinanceRouting {
  const routing = routeDossier({ kind, fields, administrations: routingPool(admins, hints) });
  if (routing.decision !== 'ask' || hints.preferred.length === 0) return routing;
  const first = routing.candidates.filter((id) => hints.preferred.includes(id));
  const rest = routing.candidates.filter((id) => !hints.preferred.includes(id));
  return { ...routing, candidates: [...first, ...rest] };
}

/** Whether routing points at the owner's businesses on that side: assigned, or several of them match. */
function ours(routing: FinanceRouting): boolean {
  return routing.decision === 'assigned' || routing.reason === 'several';
}

/**
 * The kind of a document read from its fields: a receipt, else a purchase or a sale, decided by which block names one
 * of the owner's businesses. A sale only when the seller block does: a document whose seller is no business of
 * the owner's is something they bought. When both blocks do (one business billing another), the administration it
 * was uploaded in or mailed for says which side this copy is; without that, a purchase.
 */
export function dossierKindFor(
  fields: InvoiceFields,
  admins: readonly RoutingAdministration[],
  hints: SourceHints,
): DossierKind {
  if (fields.documentType === 'receipt') return 'receipt';
  if (fields.documentType === 'unknown') return 'other';
  const credit = fields.documentType === 'credit_note';
  const purchase: DossierKind = credit ? 'purchase_credit_note' : 'purchase_invoice';
  const sale: DossierKind = credit ? 'sales_credit_note' : 'sales_invoice';
  const pool = routingPool(admins, hints);
  const asSale = routeDossier({ kind: sale, fields, administrations: pool });
  if (!ours(asSale)) return purchase;
  const asPurchase = routeDossier({ kind: purchase, fields, administrations: pool });
  if (!ours(asPurchase)) return sale;
  const preferred = hints.preferred;
  const sellerPreferred = asSale.candidates.some((id) => preferred.includes(id));
  const buyerPreferred = asPurchase.candidates.some((id) => preferred.includes(id));
  return sellerPreferred && !buyerPreferred ? sale : purchase;
}
