/**
 * Who a purchase is from when its text doesn't say (docs/architecture/finance.md, “Who it is from”). Core's
 * `supplierHint` weighs the business's bank payment of exactly that invoice, the mail it came in and its file's name;
 * here is what it reads and where it acts:
 *
 * - **When a dossier is saved** (`saveDossier`, every change and arrival), a purchase without a supplier name that a
 *   sure hint names gets that name, with evidence `payment` or `mail` saying what it rests on; then the usual path finds
 *   or makes its supplier, and twins and copies are planned with it. Nothing a person, the assistant or AI reading set
 *   is overwritten, and a hint never chooses a business.
 * - **When bank lines are stored, and every hour** (`supplier-fill.ts`), waiting documents a sure hint now names are
 *   saved again, oldest first.
 *
 * A hint that isn't sure is a suggestion only, read live by To do and the document's page; the owner's yes saves the
 * name as theirs.
 */
import type {
  DossierKind,
  DossierStatus,
  FinanceSupplierHint,
  FinanceWhoFrom,
  InvoiceFields,
} from '@whombat/core';
import {
  addDays,
  counterpartyNamesMatch,
  DOCUMENT_FIT_AFTER_DAYS,
  DOCUMENT_FIT_BEFORE_DAYS,
  hasUnconfirmedAiFields,
  type SupplierHint,
  type SupplierHintDocument,
  type SupplierHintParty,
  type SupplierHintWorld,
  supplierHint,
  supplierHintEvidence,
  takesSupplierHint,
} from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, lte, notInArray, or, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeCounterparties,
  financeDocumentSources,
  financeDossierDocuments,
  financeDossiers,
} from '../../db/schema/index';
import { counterpartyFor } from './plan';
import type { DossierRow } from './views';

type Reader = Pick<Db | Tx, 'select' | 'selectDistinct'>;

/** The most bank lines, other documents and known suppliers one read weighs. */
const READ_MAX = 5_000;
const PARTIES_MAX = 20_000;

/** The statuses a document without a supplier may wait in: read, or asking. A copy set aside as one stays as it is. */
export const WAITING_FOR_SUPPLIER: DossierStatus[] = ['new', 'needs_review'];

export const HINT_KINDS = ['purchase_invoice', 'purchase_credit_note', 'receipt'];

/** Whether someone (a person, the assistant or AI reading) set the supplier's name: theirs stays, also when empty. */
const setBySomeone = (row: Pick<DossierRow, 'evidence'>): boolean => {
  const e = row.evidence['supplier.name'];
  return e !== undefined && (e.source === 'person' || e.source === 'assistant' || e.source === 'ai');
};

/**
 * Whether a hint may name a dossier's supplier: a purchase, credit note or receipt without a supplier name, waiting
 * (not booked, drafted, put aside, set aside before the books or typed), whose document could be read, and whose
 * supplier's name nobody set.
 */
export function mayTakeHint(row: DossierRow): boolean {
  return (
    takesSupplierHint(row.kind) &&
    !row.fields.supplier.name?.trim() &&
    WAITING_FOR_SUPPLIER.includes(row.status as DossierStatus) &&
    row.setAsideAt === null &&
    row.privateAt === null &&
    row.beforeStartAt === null &&
    row.receipt === null &&
    row.problem === null &&
    !setBySomeone(row)
  );
}

/** What a dossier comes to, as a payment of it must: `totalGross`, else `amountDue`. */
const totalOf = (f: InvoiceFields): number | null => f.totalGross ?? f.amountDue;

/** The senders and file names of each dossier's documents (and of `extra`, a new dossier's not attached yet). */
async function mailOf(
  db: Reader,
  dossierIds: readonly string[],
  extra: Readonly<Record<string, readonly string[]>>,
): Promise<Map<string, { senders: string[]; fileNames: string[] }>> {
  const out = new Map<string, { senders: string[]; fileNames: string[] }>();
  if (dossierIds.length === 0) return out;
  const attached = await db
    .select({ dossierId: financeDossierDocuments.dossierId, documentId: financeDossierDocuments.documentId })
    .from(financeDossierDocuments)
    .where(inArray(financeDossierDocuments.dossierId, [...dossierIds]));
  const docsOf = new Map<string, Set<string>>();
  for (const id of dossierIds) docsOf.set(id, new Set(extra[id] ?? []));
  for (const a of attached) docsOf.get(a.dossierId)?.add(a.documentId);
  const documentIds = [...new Set([...docsOf.values()].flatMap((s) => [...s]))];
  const sources =
    documentIds.length === 0
      ? []
      : await db
          .select({
            documentId: financeDocumentSources.documentId,
            source: financeDocumentSources.source,
            ref: financeDocumentSources.sourceRef,
          })
          .from(financeDocumentSources)
          .where(inArray(financeDocumentSources.documentId, documentIds));
  for (const [dossierId, docs] of docsOf) {
    const senders = new Set<string>();
    const fileNames = new Set<string>();
    for (const s of sources) {
      if (!docs.has(s.documentId) || s.source === 'import') continue;
      if (s.source === 'mail' && typeof s.ref.sender === 'string' && s.ref.sender)
        senders.add(s.ref.sender.toLowerCase());
      if (typeof s.ref.name === 'string' && s.ref.name) fileNames.add(s.ref.name.slice(0, 255));
    }
    out.set(dossierId, { senders: [...senders], fileNames: [...fileNames] });
  }
  return out;
}

/** The owner's businesses' names (display, legal, trade and former) and their own accounts. */
async function ownFacts(db: Reader, burrowId: string): Promise<{ names: string[]; ibans: string[] }> {
  const [admins, accounts] = await Promise.all([
    db
      .select({
        name: financeAdministrations.name,
        legalName: financeAdministrations.legalName,
        tradeNames: financeAdministrations.tradeNames,
        formerNames: financeAdministrations.formerNames,
      })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.burrowId, burrowId)),
    db
      .select({ iban: financeBankAccounts.iban })
      .from(financeBankAccounts)
      .where(eq(financeBankAccounts.burrowId, burrowId)),
  ]);
  const names = admins.flatMap((a) => [
    a.name,
    a.legalName,
    ...a.tradeNames,
    ...a.formerNames.map((f) => f.name),
  ]);
  return { names: [...new Set(names.filter(Boolean))], ibans: accounts.map((a) => a.iban) };
}

/**
 * By sender: the suppliers of earlier purchases from that address that were booked, or whose supplier's name the owner
 * set. A sender's history counts only for those.
 */
async function senderHistory(
  db: Reader,
  burrowId: string,
  senders: readonly string[],
): Promise<Record<string, SupplierHintParty[]>> {
  if (senders.length === 0) return {};
  const rows = await db
    .selectDistinct({
      sender: sql<string>`lower(${financeDocumentSources.sourceRef}->>'sender')`,
      id: financeCounterparties.id,
      name: financeCounterparties.name,
    })
    .from(financeDocumentSources)
    .innerJoin(
      financeDossierDocuments,
      eq(financeDossierDocuments.documentId, financeDocumentSources.documentId),
    )
    .innerJoin(financeDossiers, eq(financeDossiers.id, financeDossierDocuments.dossierId))
    .innerJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(
      and(
        eq(financeDocumentSources.burrowId, burrowId),
        eq(financeDocumentSources.source, 'mail'),
        inArray(sql`lower(${financeDocumentSources.sourceRef}->>'sender')`, [...senders]),
        inArray(financeDossiers.kind, HINT_KINDS),
        or(
          eq(financeDossiers.status, 'booked'),
          sql`${financeDossiers.evidence}->'supplier.name'->>'source' = 'person'`,
        ),
      ),
    )
    .limit(READ_MAX);
  const out: Record<string, SupplierHintParty[]> = {};
  for (const r of rows) {
    const list = out[r.sender] ?? [];
    list.push({ id: r.id, name: r.name, ibans: [] });
    out[r.sender] = list;
  }
  return out;
}

/**
 * The hints for these dossiers, by id, as core weighs them over one read (`extra`: a new dossier's documents, attached
 * only after it is written). A dossier a hint may not name gets none; one whose supplier is known by its identifiers
 * gets only a hint that agrees with it.
 */
export async function supplierHintsFor(
  db: Reader,
  burrowId: string,
  rows: readonly DossierRow[],
  extra: Readonly<Record<string, readonly string[]>> = {},
): Promise<Map<string, SupplierHint>> {
  const out = new Map<string, SupplierHint>();
  const eligible = rows.filter(mayTakeHint);
  if (eligible.length === 0) return out;
  const mail = await mailOf(
    db,
    eligible.map((r) => r.id),
    extra,
  );
  const adminIds = [...new Set(eligible.flatMap((r) => (r.adminId ? [r.adminId] : [])))];
  const totals = [
    ...new Set(eligible.flatMap((r) => (totalOf(r.fields) ? [totalOf(r.fields) as number] : []))),
  ];
  const days = eligible.flatMap((r) => (r.fields.issueDate ? [r.fields.issueDate] : [])).sort();
  const reads = adminIds.length > 0 && totals.length > 0 && days.length > 0;
  const senders = [...new Set([...mail.values()].flatMap((m) => m.senders))];
  const [lines, others, parties, own, history] = await Promise.all([
    reads
      ? db
          .select()
          .from(financeBankLines)
          .where(
            and(
              eq(financeBankLines.burrowId, burrowId),
              inArray(financeBankLines.adminId, adminIds),
              inArray(financeBankLines.amount, [...totals, ...totals.map((t) => -t)]),
              gte(financeBankLines.bookingDate, addDays(days[0] as string, -DOCUMENT_FIT_BEFORE_DAYS)),
              lte(financeBankLines.bookingDate, addDays(days.at(-1) as string, DOCUMENT_FIT_AFTER_DAYS)),
            ),
          )
          .limit(READ_MAX)
      : [],
    reads
      ? db
          .select({
            id: financeDossiers.id,
            kind: financeDossiers.kind,
            adminId: financeDossiers.adminId,
            fields: financeDossiers.fields,
          })
          .from(financeDossiers)
          .where(
            and(
              eq(financeDossiers.burrowId, burrowId),
              inArray(financeDossiers.adminId, adminIds),
              notInArray(financeDossiers.status, ['not_invoice', 'duplicate']),
              sql`coalesce((${financeDossiers.fields}->>'totalGross')::bigint, (${financeDossiers.fields}->>'amountDue')::bigint) in (${sql.join(
                totals.map((t) => sql`${t}`),
                sql`, `,
              )})`,
            ),
          )
          .limit(READ_MAX)
      : [],
    db
      .select({
        id: financeCounterparties.id,
        name: financeCounterparties.name,
        ibans: financeCounterparties.ibans,
      })
      .from(financeCounterparties)
      .where(eq(financeCounterparties.burrowId, burrowId))
      .orderBy(asc(financeCounterparties.createdAt))
      .limit(PARTIES_MAX),
    ownFacts(db, burrowId),
    senderHistory(db, burrowId, senders),
  ]);
  const world: SupplierHintWorld = {
    lines: lines.map((l) => ({
      id: l.id,
      administrationId: l.adminId,
      bookingDate: l.bookingDate,
      amount: l.amount,
      currency: l.currency,
      counterpartyName: l.counterpartyName,
      counterpartyIban: l.counterpartyIban,
      description: l.description,
      endToEndId: l.endToEndId,
    })),
    others: others.map((o) => ({
      id: o.id,
      kind: o.kind,
      administrationId: o.adminId,
      supplierName: o.fields.supplier.name,
      invoiceNumber: o.fields.invoiceNumber,
      total: totalOf(o.fields),
      currency: o.fields.currency,
      issueDate: o.fields.issueDate,
    })),
    parties,
    ownNames: own.names,
    ownIbans: own.ibans,
    senderParties: history,
  };
  const nameOf = new Map(parties.map((p) => [p.id, p.name]));
  for (const row of eligible) {
    const m = mail.get(row.id) ?? { senders: [], fileNames: [] };
    const doc: SupplierHintDocument = {
      id: row.id,
      kind: row.kind,
      administrationId: row.adminId,
      supplierName: row.fields.supplier.name,
      invoiceNumber: row.fields.invoiceNumber,
      total: totalOf(row.fields),
      currency: row.fields.currency,
      issueDate: row.fields.issueDate,
      senders: m.senders,
      fileNames: m.fileNames,
    };
    const hint = supplierHint(doc, world);
    if (!hint) continue;
    // A supplier known by its identifiers stays: a hint that names another says nothing sure.
    const known = row.counterpartyId ? nameOf.get(row.counterpartyId) : undefined;
    if (
      row.counterpartyId &&
      hint.counterpartyId !== row.counterpartyId &&
      !counterpartyNamesMatch(known ?? '', hint.name)
    )
      continue;
    out.set(row.id, hint);
  }
  return out;
}

/**
 * A dossier with its supplier's name filled in when a sure hint names it, as `saveDossier` writes it: the name, its
 * evidence (`payment` or `mail`, with what it rests on and never an account number) and the supplier found or made by
 * the usual path. Unchanged otherwise.
 */
export async function withSupplierHint(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  row: DossierRow,
  documentIds: readonly string[] = [],
): Promise<DossierRow> {
  if (!mayTakeHint(row)) return row;
  const hint = (await supplierHintsFor(tx, ctx.burrow.id, [row], { [row.id]: documentIds })).get(row.id);
  if (hint?.certainty !== 'sure') return row;
  const fields: InvoiceFields = { ...row.fields, supplier: { ...row.fields.supplier, name: hint.name } };
  return {
    ...row,
    fields,
    evidence: {
      ...row.evidence,
      'supplier.name': {
        source: hint.from,
        documentId: null,
        page: null,
        path: null,
        text: supplierHintEvidence(hint) || null,
      },
    },
    counterpartyId: (await counterpartyFor(tx, ctx, row.kind as DossierKind, fields)) ?? row.counterpartyId,
  };
}

/** A hint as the apps read it: what it names and rests on, never the payment's account or its text. */
export function toFinanceSupplierHint(hint: SupplierHint): FinanceSupplierHint {
  return {
    name: hint.name,
    counterpartyId: hint.counterpartyId,
    from: hint.from,
    payment: hint.payment
      ? {
          bankLineId: hint.payment.bankLineId,
          day: hint.payment.day,
          amount: hint.payment.amount,
          currency: hint.payment.currency,
        }
      : null,
    domain: hint.from === 'mail' ? hint.domain : null,
  };
}

/** Whether the supplier is all a dossier waits for: the only check that fails asks for its name. */
export function onlySupplierMissing(row: DossierRow): boolean {
  const failing = row.checks.filter((c) => !c.ok);
  return (
    failing.length === 1 &&
    failing[0]?.id === 'required' &&
    failing[0].fields.every((f) => f === 'supplier.name') &&
    !hasUnconfirmedAiFields(row)
  );
}

/**
 * To do's `whoFrom` for the page's `check_fields` questions about a purchase without a supplier: the suggestion (null
 * when none) and whether that is all it waits for. Reads only the page's dossiers.
 */
export async function whoFromFor(
  db: Reader,
  burrowId: string,
  dossierIds: readonly string[],
): Promise<Map<string, FinanceWhoFrom>> {
  const out = new Map<string, FinanceWhoFrom>();
  if (dossierIds.length === 0) return out;
  const rows = (
    await db
      .select()
      .from(financeDossiers)
      .where(and(eq(financeDossiers.burrowId, burrowId), inArray(financeDossiers.id, [...dossierIds])))
  ).filter(mayTakeHint);
  const hints = await supplierHintsFor(db, burrowId, rows);
  for (const row of rows) {
    const hint = hints.get(row.id);
    out.set(row.id, {
      hint: hint ? toFinanceSupplierHint(hint) : null,
      onlySupplier: onlySupplierMissing(row),
    });
  }
  return out;
}

/** The document page's suggestion: a hint for a purchase without a supplier that waits, sure or not. */
export async function supplierHintOn(db: Reader, row: DossierRow): Promise<FinanceSupplierHint | null> {
  if (!mayTakeHint(row)) return null;
  const hint = (await supplierHintsFor(db, row.burrowId, [row])).get(row.id);
  return hint ? toFinanceSupplierHint(hint) : null;
}
