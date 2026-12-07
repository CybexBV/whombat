/**
 * What the “Which business?” groups in To do and the document's business card show, worked out without React: the
 * businesses in the order to offer them (the likely one, or the one whose account paid the most, first), Whombat's
 * reasons for each choice in words, the suppliers a group holds, and which business each of an invoice's buyer details
 * points to.
 */
import type {
  DossierKind,
  FinanceAdministration,
  FinanceBusinessGroup,
  FinanceBusinessReasons,
  InvoiceParty,
} from '@whombat/core';
import {
  administrationActiveOn,
  normalizeName,
  normalizeRegistrationId,
  normalizeVatId,
  ourParty,
} from '@whombat/core/finance';

type Business = Pick<FinanceAdministration, 'id' | 'name'>;

/**
 * Whether *Private* on one document also marks its supplier, so the supplier's later mail is left alone, as the box
 * does it: only a supplier Whombat could tell (`known`), on what the owner buys or a document whose kind it couldn't
 * tell. A sale's *Private* marks nobody.
 */
export function privateMarksSupplier(kind: DossierKind, known: boolean): boolean {
  return known && (kind === 'other' || ourParty(kind) === 'buyer');
}

/** The choice Whombat's reasons point to: a business's id, `private`, or null when they point nowhere. */
export function likelyChoice(why: FinanceBusinessReasons | null | undefined): string | null {
  const likely = why?.likely;
  return likely ? (likely.to === 'business' ? likely.administrationId : 'private') : null;
}

/**
 * Whombat's reasons in a few words, the strongest first: for one choice (a business's id, or `private`), or for all of
 * them when `choice` is undefined. A reason for a business not among `admins` is left out.
 */
export function reasonLines(
  why: FinanceBusinessReasons | null | undefined,
  admins: readonly Business[],
  tp: (key: string, count: number, values?: Record<string, string | number>) => string,
  choice?: string,
): { key: string; for: string; words: string }[] {
  return (why?.reasons ?? []).flatMap((r) => {
    const forChoice = r.administrationId ?? 'private';
    if (choice !== undefined && forChoice !== choice) return [];
    const business = r.administrationId ? admins.find((a) => a.id === r.administrationId)?.name : '';
    if (business === undefined) return [];
    return [
      { key: `${forChoice}|${r.why}`, for: forChoice, words: tp(`fin.why.${r.why}`, r.count, { business }) },
    ];
  });
}

/** How many of a group's invoices each business's account paid, most first. */
export function paidByBusiness(group: Pick<FinanceBusinessGroup, 'dossiers'>): [string, number][] {
  const paid = new Map<string, number>();
  for (const d of group.dossiers)
    if (d.paidFromAdministrationId)
      paid.set(d.paidFromAdministrationId, (paid.get(d.paidFromAdministrationId) ?? 0) + 1);
  return [...paid].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/**
 * The businesses a document dated `day` can be for: one that stopped before that day, or that stopped at all for an
 * undated document, is left out, as routing leaves it out.
 */
export function businessesOn<T extends Pick<FinanceAdministration, 'endedOn'>>(
  admins: readonly T[],
  day: string | null | undefined,
): T[] {
  return admins.filter((a) => administrationActiveOn(a, day));
}

/**
 * The businesses in the order to offer them: the one that paid the most of these invoices first (the payment is
 * evidence, never the answer), then by name.
 */
export function businessesToOffer<T extends Business>(admins: readonly T[], firstId: string | null): T[] {
  return [...admins].sort(
    (a, b) => Number(b.id === firstId) - Number(a.id === firstId) || a.name.localeCompare(b.name),
  );
}

/** The suppliers a group holds, the most invoices first; null stands for invoices whose supplier wasn't read. */
export function groupSuppliers(group: Pick<FinanceBusinessGroup, 'dossiers'>): (string | null)[] {
  const count = new Map<string | null, number>();
  for (const d of group.dossiers) count.set(d.supplierName, (count.get(d.supplierName) ?? 0) + 1);
  return [...count]
    .sort((a, b) => b[1] - a[1] || (a[0] ?? '￿').localeCompare(b[0] ?? '￿'))
    .map(([name]) => name);
}

/** The documents an answer takes: those ticked, at the version the group showed. */
export function groupAnswerDossiers(
  group: Pick<FinanceBusinessGroup, 'dossiers'>,
  leftOut: ReadonlySet<string>,
): { id: string; version: number }[] {
  return group.dossiers.filter((d) => !leftOut.has(d.id)).map(({ id, version }) => ({ id, version }));
}

export type BuyerField = 'name' | 'vatId' | 'registrationId';

export interface BuyerPointer {
  field: BuyerField;
  value: string;
  /** The business it points to, or null when it is none of them. */
  administrationId: string | null;
}

type PointsTo = Pick<
  FinanceAdministration,
  'id' | 'legalName' | 'tradeNames' | 'formerNames' | 'vatId' | 'vatTaxNumber' | 'registrationId'
>;

/**
 * The buyer details an invoice gives, each with the business it points to: what a conflict shows beside the payment,
 * so the owner sees which detail says what.
 */
export function buyerPointers(
  buyer: Pick<InvoiceParty, 'name' | 'vatId' | 'registrationId'>,
  admins: readonly PointsTo[],
): BuyerPointer[] {
  const rows: BuyerPointer[] = [];
  const name = normalizeName(buyer.name);
  if (buyer.name && name) {
    const named = admins.find((a) =>
      [a.legalName, ...a.tradeNames, ...a.formerNames.map((f) => f.name)].some(
        (n) => normalizeName(n) === name,
      ),
    );
    rows.push({ field: 'name', value: buyer.name, administrationId: named?.id ?? null });
  }
  const vat = normalizeVatId(buyer.vatId);
  if (buyer.vatId && vat) {
    const byVat = admins.find(
      (a) => normalizeVatId(a.vatId) === vat || normalizeVatId(a.vatTaxNumber) === vat,
    );
    rows.push({ field: 'vatId', value: buyer.vatId, administrationId: byVat?.id ?? null });
  }
  const reg = normalizeRegistrationId(buyer.registrationId);
  if (buyer.registrationId && reg) {
    const byReg = admins.find((a) => normalizeRegistrationId(a.registrationId) === reg);
    rows.push({ field: 'registrationId', value: buyer.registrationId, administrationId: byReg?.id ?? null });
  }
  return rows;
}
