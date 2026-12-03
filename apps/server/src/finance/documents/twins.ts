/**
 * Twin detection and accepted twin pairs for Finance dossiers (docs/architecture/finance.md):
 * - Two numbered documents of the same party and kind group (`purchase_invoice` + `receipt` together; credit notes and
 *   sales apart) with the same normalized invoice number are twins. Same-kind numbered twins are enforced by the
 *   database index and can never be overridden by an accepted pair (`duplicate_number`); cross-kind numbered twins can
 *   be accepted, with the pair recording which side keeps the ordinary item key (`ordinaryDossierId`) and the other
 *   opening on `<counterpartyId>:~<dossierId>`.
 * - A numbered and a numberless document of the same party, kind group, currency, gross total (`totalGross`, else
 *   `amountDue`) and issue date (all known) are twins, whichever arrived first.
 * - Two numberless documents are never held as twins.
 * - Candidates are walked same-kind numbered twins first, then the others, oldest first (`createdAt`, `id`).
 */
import type { DossierStatus, InvoiceFields } from '@whombat/core';
import { and, asc, eq, inArray, isNotNull, isNull, ne, notInArray, or } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeAcceptedTwinPairs, financeDossiers, financeProposals } from '../../db/schema/index';
import type { DossierRow } from './views';

type Reader = Pick<Db | Tx, 'select'>;

export type AcceptedTwinPairRow = typeof financeAcceptedTwinPairs.$inferSelect;

/** Statuses that stand aside: not a live document for twins or booking. */
export const NOT_LIVE_DOSSIER_STATUSES: DossierStatus[] = ['duplicate', 'not_invoice'];

/** What twin detection needs of a dossier (`fields` stays optional for callers that check numbered copies only). */
export interface LiveTwinInput {
  id: string;
  burrowId: string;
  adminId: string | null;
  counterpartyId: string | null;
  kind: string;
  invoiceNumberNorm: string | null;
  fields?: InvoiceFields | undefined;
  status?: string | undefined;
  createdAt?: Date | undefined;
}

/** Purchase invoices and receipts form one kind group; each credit note kind, sales and other stay apart. */
export function twinKindGroup(kind: string): string {
  return kind === 'purchase_invoice' || kind === 'receipt' ? 'purchase' : kind;
}

/** Every dossier kind in `kind`'s twin group. */
export function twinKindsFor(kind: string): string[] {
  return kind === 'purchase_invoice' || kind === 'receipt' ? ['purchase_invoice', 'receipt'] : [kind];
}

/** Gross total used for numberless twin comparison: `totalGross`, else `amountDue`. */
export function grossOfFields(fields: InvoiceFields | undefined): number | null {
  if (!fields) return null;
  return fields.totalGross ?? fields.amountDue ?? null;
}

/** Normalized currency code used for numberless twin comparison, or null when absent. */
export function currencyOfFields(fields: InvoiceFields | undefined): string | null {
  const c = fields?.currency;
  return c ? c.toUpperCase() : null;
}

/** Whether `a` and `b` are two numbered documents of the same kind with the same normalized number. */
export function isSameKindNumberedTwin(
  a: Pick<LiveTwinInput, 'kind' | 'invoiceNumberNorm'>,
  b: Pick<LiveTwinInput, 'kind' | 'invoiceNumberNorm'>,
): boolean {
  return (
    a.invoiceNumberNorm !== null &&
    b.invoiceNumberNorm !== null &&
    a.kind === b.kind &&
    a.invoiceNumberNorm === b.invoiceNumberNorm
  );
}

/** Whether `a` and `b` are two numbered documents of different kinds in the same kind group with the same number. */
export function isCrossKindNumberedTwin(
  a: Pick<LiveTwinInput, 'kind' | 'invoiceNumberNorm'>,
  b: Pick<LiveTwinInput, 'kind' | 'invoiceNumberNorm'>,
): boolean {
  return (
    a.invoiceNumberNorm !== null &&
    b.invoiceNumberNorm !== null &&
    a.kind !== b.kind &&
    twinKindGroup(a.kind) === twinKindGroup(b.kind) &&
    a.invoiceNumberNorm === b.invoiceNumberNorm
  );
}

/** Whether `a` and `b` are a numbered + numberless look-alike pair on kind group, currency, gross total and date. */
export function isNumberlessTwin(
  a: Pick<LiveTwinInput, 'kind' | 'invoiceNumberNorm' | 'fields'>,
  b: Pick<LiveTwinInput, 'kind' | 'invoiceNumberNorm' | 'fields'>,
): boolean {
  if ((a.invoiceNumberNorm !== null) === (b.invoiceNumberNorm !== null)) return false;
  if (twinKindGroup(a.kind) !== twinKindGroup(b.kind)) return false;
  const currencyA = currencyOfFields(a.fields);
  const currencyB = currencyOfFields(b.fields);
  const grossA = grossOfFields(a.fields);
  const grossB = grossOfFields(b.fields);
  const dateA = a.fields?.issueDate ?? null;
  const dateB = b.fields?.issueDate ?? null;
  return (
    currencyA !== null &&
    currencyA === currencyB &&
    grossA !== null &&
    grossA === grossB &&
    dateA !== null &&
    dateA === dateB
  );
}

/** Whether two live dossiers in the same business and counterparty are twins by any A1b rule. */
export function areTwins(a: LiveTwinInput, b: LiveTwinInput): boolean {
  if (a.id && b.id && a.id === b.id) return false;
  if (!a.adminId || a.adminId !== b.adminId) return false;
  if (!a.counterpartyId || a.counterpartyId !== b.counterpartyId) return false;
  if (twinKindGroup(a.kind) !== twinKindGroup(b.kind)) return false;
  return isSameKindNumberedTwin(a, b) || isCrossKindNumberedTwin(a, b) || isNumberlessTwin(a, b);
}

/** Orders two dossiers canonically (`dossierAId < dossierBId`) for symmetric accepted-pair lookup and storage. */
function canonicalPair<T extends Pick<LiveTwinInput, 'id'>>(x: T, y: T): [T, T] {
  return x.id < y.id ? [x, y] : [y, x];
}

/**
 * Whether an accepted twin pair row still covers `x` and `y`: same business, party, each one's own kind and the
 * compared fields as stored. Never overrides two numbered documents of the same kind.
 */
export function pairMatches(
  pair: Pick<
    AcceptedTwinPairRow,
    | 'adminId'
    | 'dossierAId'
    | 'dossierBId'
    | 'kindA'
    | 'kindB'
    | 'counterpartyId'
    | 'invoiceNumberNormA'
    | 'invoiceNumberNormB'
    | 'currency'
    | 'totalGross'
    | 'issueDate'
  >,
  x: LiveTwinInput,
  y: LiveTwinInput,
): boolean {
  if (!x.id || !y.id || x.id === y.id) return false;
  const [a, b] = canonicalPair(x, y);
  if (pair.dossierAId !== a.id || pair.dossierBId !== b.id) return false;
  if (!a.adminId || pair.adminId !== a.adminId || pair.adminId !== b.adminId) return false;
  if (
    !a.counterpartyId ||
    pair.counterpartyId !== a.counterpartyId ||
    pair.counterpartyId !== b.counterpartyId
  )
    return false;
  if (pair.kindA !== a.kind || pair.kindB !== b.kind) return false;
  if (isSameKindNumberedTwin(a, b)) return false;
  if (pair.invoiceNumberNormA !== a.invoiceNumberNorm || pair.invoiceNumberNormB !== b.invoiceNumberNorm)
    return false;
  if (pair.invoiceNumberNormA === null || pair.invoiceNumberNormB === null) {
    if ((pair.invoiceNumberNormA === null) === (pair.invoiceNumberNormB === null)) return false;
    return (
      pair.currency !== null &&
      pair.currency === currencyOfFields(a.fields) &&
      pair.currency === currencyOfFields(b.fields) &&
      pair.totalGross !== null &&
      pair.totalGross === grossOfFields(a.fields) &&
      pair.totalGross === grossOfFields(b.fields) &&
      pair.issueDate !== null &&
      pair.issueDate === (a.fields?.issueDate ?? null) &&
      pair.issueDate === (b.fields?.issueDate ?? null)
    );
  }
  return pair.invoiceNumberNormA === pair.invoiceNumberNormB && pair.kindA !== pair.kindB;
}

/** Orders matching twin candidates: same-kind numbered twins first, then others, oldest first (`createdAt`, `id`). */
export function orderTwinCandidates<T extends LiveTwinInput>(
  row: LiveTwinInput,
  candidates: readonly T[],
): T[] {
  return [...candidates].sort((a, b) => {
    const rankA = isSameKindNumberedTwin(row, a) ? 0 : 1;
    const rankB = isSameKindNumberedTwin(row, b) ? 0 : 1;
    if (rankA !== rankB) return rankA - rankB;
    const timeA = a.createdAt?.getTime() ?? 0;
    const timeB = b.createdAt?.getTime() ?? 0;
    if (timeA !== timeB) return timeA - timeB;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** Pure twin lookup over pre-loaded candidates and accepted pairs (shared by `liveTwins` and `look.ts`). */
export function findTwinsInMemory<T extends LiveTwinInput>(
  row: LiveTwinInput,
  candidates: readonly T[],
  acceptedPairs: readonly AcceptedTwinPairRow[],
): T[] {
  const matched = candidates.filter((candidate) => {
    if (!areTwins(row, candidate)) return false;
    if (isSameKindNumberedTwin(row, candidate)) return true;
    return !acceptedPairs.some((pair) => pairMatches(pair, row, candidate));
  });
  return orderTwinCandidates(row, matched);
}

/**
 * Every live non-accepted twin of `row` in the same administration, ordered same-kind numbered twins first, then
 * cross-kind numbered and numberless twins, oldest first.
 */
export async function liveTwins(db: Reader, row: LiveTwinInput): Promise<DossierRow[]> {
  if (!row.adminId || !row.counterpartyId) return [];
  const kinds = twinKindsFor(row.kind);
  const currency = currencyOfFields(row.fields);
  const gross = grossOfFields(row.fields);
  const issueDate = row.fields?.issueDate ?? null;
  const comparable = currency !== null && gross !== null && issueDate !== null;
  if (row.invoiceNumberNorm === null && !comparable) return [];

  const numberFilter =
    row.invoiceNumberNorm !== null
      ? comparable
        ? or(
            eq(financeDossiers.invoiceNumberNorm, row.invoiceNumberNorm),
            isNull(financeDossiers.invoiceNumberNorm),
          )
        : eq(financeDossiers.invoiceNumberNorm, row.invoiceNumberNorm)
      : isNotNull(financeDossiers.invoiceNumberNorm);

  const [candidates, accepted] = await Promise.all([
    db
      .select()
      .from(financeDossiers)
      .where(
        and(
          eq(financeDossiers.burrowId, row.burrowId),
          eq(financeDossiers.adminId, row.adminId),
          eq(financeDossiers.counterpartyId, row.counterpartyId),
          inArray(financeDossiers.kind, kinds),
          numberFilter,
          notInArray(financeDossiers.status, NOT_LIVE_DOSSIER_STATUSES),
          ...(row.id ? [ne(financeDossiers.id, row.id)] : []),
        ),
      )
      .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id)),
    row.id
      ? db
          .select()
          .from(financeAcceptedTwinPairs)
          .where(
            and(
              eq(financeAcceptedTwinPairs.adminId, row.adminId),
              or(
                eq(financeAcceptedTwinPairs.dossierAId, row.id),
                eq(financeAcceptedTwinPairs.dossierBId, row.id),
              ),
            ),
          )
      : [],
  ]);

  return findTwinsInMemory(row, candidates, accepted);
}

/** The first live non-accepted twin of `row` (same-kind numbered first, then others, oldest first), or null. */
export async function liveTwin(db: Reader, row: LiveTwinInput): Promise<DossierRow | null> {
  const twins = await liveTwins(db, row);
  return twins[0] ?? null;
}

/**
 * Records that the owner confirmed `x` and `y` are not duplicates of each other.
 * For a cross-kind numbered pair, records which side keeps the ordinary item key (`ordinaryDossierId`: the side
 * already booked or with a live draft, else the side stored first); if a matching pair row already exists, keeps its
 * stored `ordinaryDossierId` so a later rebook never swaps them.
 */
export async function recordAcceptedTwinPair(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'actor'>,
  x: DossierRow,
  y: DossierRow,
): Promise<AcceptedTwinPairRow | null> {
  if (!x.adminId || !x.counterpartyId || !areTwins(x, y) || isSameKindNumberedTwin(x, y)) return null;
  const [a, b] = canonicalPair(x, y);
  const crossKindNumbered = isCrossKindNumberedTwin(a, b);
  let ordinaryDossierId: string | null = null;
  if (crossKindNumbered) {
    const [existing] = await tx
      .select()
      .from(financeAcceptedTwinPairs)
      .where(
        and(eq(financeAcceptedTwinPairs.dossierAId, a.id), eq(financeAcceptedTwinPairs.dossierBId, b.id)),
      );
    if (existing?.ordinaryDossierId && pairMatches(existing, a, b)) {
      ordinaryDossierId = existing.ordinaryDossierId;
    } else {
      const drafts = await tx
        .select({ dossierId: financeProposals.dossierId })
        .from(financeProposals)
        .where(
          and(
            eq(financeProposals.adminId, a.adminId as string),
            inArray(financeProposals.dossierId, [a.id, b.id]),
            inArray(financeProposals.status, ['draft', 'approved']),
          ),
        );
      const hasDraft = new Set(drafts.flatMap((d) => (d.dossierId ? [d.dossierId] : [])));
      const aBooked = a.status === 'booked';
      const bBooked = b.status === 'booked';
      const aLiveDraft = hasDraft.has(a.id);
      const bLiveDraft = hasDraft.has(b.id);
      if (aBooked !== bBooked) {
        ordinaryDossierId = aBooked ? a.id : b.id;
      } else if (aLiveDraft !== bLiveDraft) {
        ordinaryDossierId = aLiveDraft ? a.id : b.id;
      } else {
        const aTime = a.createdAt.getTime();
        const bTime = b.createdAt.getTime();
        ordinaryDossierId = aTime <= bTime ? a.id : b.id;
      }
    }
  }
  const numberless = isNumberlessTwin(a, b);
  const values = {
    burrowId: ctx.burrow.id,
    adminId: a.adminId as string,
    dossierAId: a.id,
    dossierBId: b.id,
    kindA: a.kind,
    kindB: b.kind,
    counterpartyId: a.counterpartyId as string,
    invoiceNumberNormA: a.invoiceNumberNorm,
    invoiceNumberNormB: b.invoiceNumberNorm,
    currency: numberless ? currencyOfFields(a.fields) : null,
    totalGross: numberless ? grossOfFields(a.fields) : null,
    issueDate: numberless ? (a.fields.issueDate ?? null) : null,
    ordinaryDossierId,
    createdAt: ctx.now,
    createdBy: ctx.actor.id,
  };
  const [saved] = await tx
    .insert(financeAcceptedTwinPairs)
    .values(values)
    .onConflictDoUpdate({
      target: [financeAcceptedTwinPairs.dossierAId, financeAcceptedTwinPairs.dossierBId],
      set: {
        adminId: values.adminId,
        kindA: values.kindA,
        kindB: values.kindB,
        counterpartyId: values.counterpartyId,
        invoiceNumberNormA: values.invoiceNumberNormA,
        invoiceNumberNormB: values.invoiceNumberNormB,
        currency: values.currency,
        totalGross: values.totalGross,
        issueDate: values.issueDate,
        ordinaryDossierId: values.ordinaryDossierId,
        createdAt: values.createdAt,
        createdBy: values.createdBy,
      },
    })
    .returning();
  return saved ?? null;
}

/**
 * Which of `dossiers` are the secondary side of an active accepted cross-kind numbered twin pair (so they must open on
 * `<counterpartyId>:~<dossierId>` rather than the shared invoice number). Batched for callers like `look.ts`.
 */
export async function dossiersUsingDossierKey(
  db: Reader,
  dossiers: readonly LiveTwinInput[],
): Promise<Set<string>> {
  const numbered = dossiers.filter((d) => d.adminId && d.counterpartyId && d.invoiceNumberNorm !== null);
  if (numbered.length === 0) return new Set();
  const adminIds = [...new Set(numbered.map((d) => d.adminId as string))];
  const dossierIds = [...new Set(numbered.map((d) => d.id))];
  const pairs = await db
    .select()
    .from(financeAcceptedTwinPairs)
    .where(
      and(
        inArray(financeAcceptedTwinPairs.adminId, adminIds),
        isNotNull(financeAcceptedTwinPairs.ordinaryDossierId),
        or(
          inArray(financeAcceptedTwinPairs.dossierAId, dossierIds),
          inArray(financeAcceptedTwinPairs.dossierBId, dossierIds),
        ),
      ),
    );
  if (pairs.length === 0) return new Set();
  const byId = new Map(numbered.map((d) => [d.id, d]));
  const otherIds = new Set<string>();
  const relevant: { dossier: LiveTwinInput; otherId: string; pair: AcceptedTwinPairRow }[] = [];
  for (const pair of pairs) {
    for (const [selfId, otherId] of [
      [pair.dossierAId, pair.dossierBId],
      [pair.dossierBId, pair.dossierAId],
    ] as const) {
      const dossier = byId.get(selfId);
      if (!dossier || pair.ordinaryDossierId === selfId) continue;
      relevant.push({ dossier, otherId, pair });
      if (!byId.has(otherId)) otherIds.add(otherId);
    }
  }
  if (relevant.length === 0) return new Set();
  const others =
    otherIds.size === 0
      ? []
      : await db
          .select()
          .from(financeDossiers)
          .where(inArray(financeDossiers.id, [...otherIds]));
  const otherMap = new Map<string, LiveTwinInput>([
    ...numbered.map((d) => [d.id, d] as const),
    ...others.map((d) => [d.id, d] as const),
  ]);
  const out = new Set<string>();
  for (const { dossier, otherId, pair } of relevant) {
    const other = otherMap.get(otherId);
    if (!other) continue;
    if (other.status && NOT_LIVE_DOSSIER_STATUSES.includes(other.status as DossierStatus)) continue;
    if (pairMatches(pair, dossier, other)) out.add(dossier.id);
  }
  return out;
}

/** Whether `dossier` is the secondary side of an active accepted cross-kind numbered twin pair. */
export async function dossierUsesDossierKey(db: Reader, dossier: LiveTwinInput): Promise<boolean> {
  return (await dossiersUsingDossierKey(db, [dossier])).has(dossier.id);
}
