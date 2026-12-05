/**
 * Routing on the server (docs/architecture/finance.md): the administrations' facts as core `routing.ts` reads them,
 * which of them a document's sources allow, and which kind a document is (a purchase or a sale) from which side of it
 * names one of the owner's businesses. The decision itself is core's and deterministic; nothing here guesses.
 *
 * - A document that came by mail may go only to the administrations its mail source allows (mail intake writes them
 *   into the source's `source_ref.adminIds`). A mail source never decides on its own: that is weak evidence.
 * - The administration a person uploaded a document in is a hint: it orders the choices, it never assigns.
 * - An invoice dated before a business changed its VAT id is compared with the VAT id the business had on that day.
 *   Changes are read by their days, not by the order they were saved in (`vatIdTimeline`).
 */
import type { DossierKind, FinanceDate, FinanceRouting, InvoiceFields, JsonObject } from '@whombat/core';
import { type RoutingAdministration as CoreAdministration, routeDossier } from '@whombat/core/finance';
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAdminChanges, financeAdministrations } from '../../db/schema/index';

/** An administration as routing compares it, with the VAT ids it had before each change (oldest day first). */
export interface RoutingAdministration extends CoreAdministration {
  earlierVatIds?: readonly { vatId: string | null; until: FinanceDate }[];
}

/** One saved change of a business's VAT id. */
export interface VatIdChange {
  version: number;
  effectiveFrom: FinanceDate;
  from: string | null;
  to: string | null;
}

/**
 * The VAT ids a business had before its current one, each with the day it held until, oldest day first. A change
 * counts from its day. When one was dated back before a change saved earlier, the change saved last wins from its day
 * on, so the last span is always the VAT id the business has now; before the first day, it had the VAT id its first
 * saved change started from.
 */
export function vatIdTimeline(
  changes: readonly VatIdChange[],
): { vatId: string | null; until: FinanceDate }[] {
  const saved = [...changes].sort((a, b) => a.version - b.version);
  const first = saved[0];
  if (!first) return [];
  const on = (day: string): string | null => {
    let value = first.from;
    for (const c of saved) if (c.effectiveFrom <= day) value = c.to;
    return value;
  };
  const days = [...new Set(saved.map((c) => c.effectiveFrom))].sort();
  return days.map((until, i) => {
    const before = days[i - 1];
    return { vatId: before === undefined ? first.from : on(before), until };
  });
}

/** Every administration of the burrow, as routing compares them. */
export async function routingAdministrations(
  db: Pick<Db | Tx, 'select'>,
  burrowId: string,
): Promise<RoutingAdministration[]> {
  const [rows, changes] = await Promise.all([
    db
      .select({
        id: financeAdministrations.id,
        legalName: financeAdministrations.legalName,
        legalForm: financeAdministrations.legalForm,
        formerNames: financeAdministrations.formerNames,
        tradeNames: financeAdministrations.tradeNames,
        vatId: financeAdministrations.vatId,
        vatTaxNumber: financeAdministrations.vatTaxNumber,
        registrationId: financeAdministrations.registrationId,
        addresses: financeAdministrations.addresses,
        matchByAddress: financeAdministrations.matchByAddress,
        endedOn: financeAdministrations.endedOn,
      })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.burrowId, burrowId))
      .orderBy(asc(financeAdministrations.createdAt), asc(financeAdministrations.id)),
    db
      .select({
        adminId: financeAdminChanges.adminId,
        version: financeAdminChanges.version,
        effectiveFrom: financeAdminChanges.effectiveFrom,
        vatId: sql<{ from: unknown; to: unknown }>`${financeAdminChanges.changed} -> 'vatId'`,
      })
      .from(financeAdminChanges)
      .where(
        and(
          eq(financeAdminChanges.burrowId, burrowId),
          isNotNull(financeAdminChanges.effectiveFrom),
          sql`${financeAdminChanges.changed} ? 'vatId'`,
        ),
      )
      .orderBy(asc(financeAdminChanges.version)),
  ]);
  const text = (v: unknown) => (typeof v === 'string' ? v : null);
  const byAdmin = new Map<string, VatIdChange[]>();
  for (const c of changes) {
    if (!c.effectiveFrom) continue;
    const list = byAdmin.get(c.adminId) ?? [];
    list.push({
      version: c.version,
      effectiveFrom: c.effectiveFrom,
      from: text(c.vatId?.from),
      to: text(c.vatId?.to),
    });
    byAdmin.set(c.adminId, list);
  }
  return rows.map((r) => {
    const list = byAdmin.get(r.id);
    return list ? { ...r, earlierVatIds: vatIdTimeline(list) } : r;
  });
}

/**
 * The administrations as they were on an invoice's day: one whose VAT id changed after that day is compared with the
 * VAT id it had then. Without a day (or with no change after it) they are as they are now.
 */
export function asOnDay(
  admins: readonly RoutingAdministration[],
  day: string | null,
): RoutingAdministration[] {
  if (!day) return [...admins];
  return admins.map((a) => {
    const then = a.earlierVatIds?.find((c) => day < c.until);
    return then ? { ...a, vatId: then.vatId } : a;
  });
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
  const pool = asOnDay(routingPool(admins, hints), fields.issueDate);
  const routing = routeDossier({ kind, fields, administrations: pool });
  if (routing.decision !== 'ask' || hints.preferred.length === 0) return routing;
  const first = routing.candidates.filter((id) => hints.preferred.includes(id));
  const rest = routing.candidates.filter((id) => !hints.preferred.includes(id));
  return { ...routing, candidates: [...first, ...rest] };
}

/**
 * What a document's fields make of it, given where it came from: its kind and its routing over the businesses its
 * sources allow. The one step the intake, leaving alone and a mailbox's test run share.
 */
export function kindAndRouting(
  fields: InvoiceFields,
  admins: readonly RoutingAdministration[],
  sources: readonly { source: string; sourceRef: JsonObject }[],
): { kind: DossierKind; routing: FinanceRouting } {
  const hints = sourceHints(sources);
  const kind = dossierKindFor(fields, admins, hints);
  return { kind, routing: routeFor(kind, fields, admins, hints) };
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
  const pool = asOnDay(routingPool(admins, hints), fields.issueDate);
  const asSale = routeDossier({ kind: sale, fields, administrations: pool });
  if (!ours(asSale)) return purchase;
  const asPurchase = routeDossier({ kind: purchase, fields, administrations: pool });
  if (!ours(asPurchase)) return sale;
  const preferred = hints.preferred;
  const sellerPreferred = asSale.candidates.some((id) => preferred.includes(id));
  const buyerPreferred = asPurchase.candidates.some((id) => preferred.includes(id));
  return sellerPreferred && !buyerPreferred ? sale : purchase;
}
