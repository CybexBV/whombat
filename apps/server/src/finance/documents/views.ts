/**
 * Dossiers and questions as the apps see them (`FinanceDossier`, `FinanceDossierSummary`, `FinanceQuestion`): a
 * dossier with its documents, its questions (open ones first) and the proposal booking made of it. Reads only; inside
 * a command they read through its transaction, so a stale refusal carries the dossier as it is now.
 */
import type {
  DossierKind,
  DossierStatus,
  FinanceDossier,
  FinanceDossierSummary,
  FinanceQuestion,
  QuestionReason,
} from '@whombat/core';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  type financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { toFinanceDocument } from '../archive';
import { untypedReceiptUpload } from '../receipts/untyped';
import {
  readsFinanceAiReading,
  readsFinanceAiSharedMail,
  readsFinanceDocumentGuesses,
  readsFinanceRatesBeforeStart,
  readsFinanceReceipts,
  readsFinanceSupplierHint,
} from '../views';

export type DossierRow = typeof financeDossiers.$inferSelect;
export type QuestionRow = typeof financeQuestions.$inferSelect;
type Reader = Pick<Db | Tx, 'select'>;

/** How many questions a dossier shows: its open ones, then the latest answered. */
const QUESTIONS_SHOWN = 20;

/**
 * The earliest day a document's mails reached the mailbox, as the mailbox dates them; null while none is known. The page
 * shows it as the day the document came in, rather than the day Whombat stored it.
 */
const MAILED_AT = sql<string | null>`(select min(${financeDocumentSources.sourceRef}->>'receivedAt')
  from ${financeDocumentSources}
  where ${financeDocumentSources.documentId} = ${financeDocuments.id}
    and ${financeDocumentSources.source} = 'mail')`;

const isoOrNull = (at: string | null): string | null => {
  const ms = at ? Date.parse(at) : Number.NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

export function toFinanceQuestion(row: QuestionRow): FinanceQuestion {
  return {
    id: row.id,
    dossierId: row.dossierId,
    administrationId: row.adminId,
    bankLineId: row.bankLineId,
    reason: row.reason as QuestionReason,
    status: row.status,
    dossierVersion: row.dossierVersion,
    createdAt: row.createdAt.toISOString(),
    answeredAt: row.answeredAt?.toISOString() ?? null,
  };
}

/** One dossier with everything the dossier screen shows. */
export async function toFinanceDossier(db: Reader, row: DossierRow): Promise<FinanceDossier> {
  const [documents, questions, proposals, typeFirst] = await Promise.all([
    db
      .select({ document: financeDocuments, role: financeDossierDocuments.role, mailedAt: MAILED_AT })
      .from(financeDossierDocuments)
      .innerJoin(financeDocuments, eq(financeDocuments.id, financeDossierDocuments.documentId))
      .where(eq(financeDossierDocuments.dossierId, row.id))
      .orderBy(asc(financeDossierDocuments.createdAt), asc(financeDocuments.id))
      .limit(50),
    db
      .select()
      .from(financeQuestions)
      .where(eq(financeQuestions.dossierId, row.id))
      .orderBy(
        sql`case when ${financeQuestions.status} = 'open' then 0 else 1 end`,
        desc(financeQuestions.createdAt),
        desc(financeQuestions.id),
      )
      .limit(QUESTIONS_SHOWN),
    db
      .select({ id: financeProposals.id })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.dossierId, row.id),
          inArray(financeProposals.status, ['draft', 'approved', 'posted']),
        ),
      )
      .orderBy(desc(financeProposals.createdAt), desc(financeProposals.id))
      .limit(1),
    untypedReceiptUpload(db, row),
  ]);
  return {
    id: row.id,
    administrationId: row.adminId,
    kind: row.kind as DossierKind,
    status: row.status as DossierStatus,
    version: row.version,
    fields: row.fields,
    evidence: row.evidence,
    checks: row.checks,
    counterpartyId: row.counterpartyId,
    routing: row.routing,
    relatedDossierId: row.relatedDossierId,
    duplicateOf: row.duplicateOf,
    documents: documents.map((d) => ({
      document: toFinanceDocument(d.document, isoOrNull(d.mailedAt)),
      role: d.role,
    })),
    questions: questions.map(toFinanceQuestion),
    proposalId: proposals[0]?.id ?? null,
    problem: row.problem ?? null,
    ...(isSetAside(row) ? { setAside: true, ...(row.privateAt ? { private: true } : {}) } : {}),
    ...(isBeforeStart(row) ? { beforeStart: true } : {}),
    ...(row.receipt ? { receipt: row.receipt } : {}),
    ...(row.aiRead ? { aiRead: row.aiRead } : {}),
    ...(typeFirst ? { typeFirst: true } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The answers that carry a dossier (`{ dossier }`). */
const DOSSIER_ANSWERS: ReadonlySet<string> = new Set([
  'finance.dossiersGet',
  'finance.dossiersUpdateFields',
  'finance.dossiersRoute',
  'finance.dossiersAct',
]);

/**
 * A dossier as an app from before the supply date (below `FINANCE_ICP_MINOR`) reads it: without `fields.supplyDate`,
 * its evidence and its mention in the checks. Its edits keep the saved date (`financeUpdateDossierFields`).
 */
export function dossierWithoutSupplyDate(dossier: FinanceDossier): FinanceDossier {
  if (dossier.fields.supplyDate === undefined && !('supplyDate' in dossier.evidence)) return dossier;
  const { supplyDate: _date, ...fields } = dossier.fields;
  const { supplyDate: _evidence, ...evidence } = dossier.evidence;
  return {
    ...dossier,
    fields: fields as FinanceDossier['fields'],
    evidence,
    checks: dossier.checks.map((c) =>
      c.fields.includes('supplyDate') ? { ...c, fields: c.fields.filter((f) => f !== 'supplyDate') } : c,
    ),
  };
}

/** An answer carrying a dossier as the app reads it (`dossierWithoutSupplyDate` for an app that doesn't know it). */
export function dossierAnswerFor(op: string, body: unknown, readsSupplyDate: boolean): unknown {
  if (readsSupplyDate || !DOSSIER_ANSWERS.has(op) || !body || typeof body !== 'object') return body;
  const dossier = (body as { dossier?: FinanceDossier }).dossier;
  if (!dossier?.fields) return body;
  return { ...body, dossier: dossierWithoutSupplyDate(dossier) };
}

/** Dossier kinds where the other side is the buyer. */
export const SALES_KINDS = new Set(['sales_invoice', 'sales_credit_note']);

/** A dossier in a list: what its row shows. */
export function toFinanceDossierSummary(
  row: DossierRow,
  counterpartyName: string | null,
  openQuestions: number,
  openReason: string | null = null,
  aside?: { sender: string | null; fileName: string | null },
  typeFirst = false,
  includeBeforeStart = true,
): FinanceDossierSummary {
  const f = row.fields;
  return {
    id: row.id,
    administrationId: row.adminId,
    kind: row.kind as DossierKind,
    status: row.status as DossierStatus,
    counterpartyName:
      (counterpartyName ?? (SALES_KINDS.has(row.kind) ? f.buyer.name : f.supplier.name))?.slice(0, 200) ??
      null,
    invoiceNumber: f.invoiceNumber,
    issueDate: f.issueDate,
    totalGross: f.totalGross ?? f.amountDue,
    currency: f.currency,
    openQuestions,
    openReason: openReason as QuestionReason | null,
    ...(isSetAside(row)
      ? {
          setAside: true,
          ...(row.privateAt ? { private: true } : {}),
          sender: aside?.sender ?? null,
          fileName: aside?.fileName ?? null,
        }
      : {}),
    ...(includeBeforeStart && isBeforeStart(row) ? { beforeStart: true } : {}),
    ...(typeFirst ? { typeFirst: true } : {}),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Whether the dossier is put aside (by Finance, or as private by the owner) and the owner hasn't reopened it. */
export function isSetAside(row: Pick<DossierRow, 'status' | 'setAsideAt'>): boolean {
  return row.status === 'not_invoice' && row.setAsideAt !== null;
}

/** Whether the dossier was set aside as dated before its business's first day and hasn't been reopened. */
export function isBeforeStart(row: Pick<DossierRow, 'status' | 'beforeStartAt'>): boolean {
  return row.status === 'not_invoice' && row.beforeStartAt !== null;
}

/**
 * A dossier as a caller's session minor reads it:
 * - below `FINANCE_RECEIPTS_MINOR`, `receipt` and `typeFirst` are omitted;
 * - below `FINANCE_AI_READING_MINOR`, `aiRead` and a typed receipt's `aiPrefilled` are omitted and `'ai'` evidence maps
 *   to `'assistant'`;
 * - below `FINANCE_RATES_BEFORE_START_MINOR`, `beforeStart` is omitted;
 * - below `FINANCE_AI_SHARED_MAIL_MINOR`, `aiRead.askedByOwner` is omitted;
 * - below `FINANCE_DOCUMENT_GUESSES_MINOR`, a typed receipt's `paidWith` is omitted.
 */
export function dossierForMinor(dossier: FinanceDossier, protocolMinor: number | undefined): FinanceDossier {
  const keepsReceipts = readsFinanceReceipts(protocolMinor);
  const keepsAi = readsFinanceAiReading(protocolMinor);
  const keepsBeforeStart = readsFinanceRatesBeforeStart(protocolMinor);
  const keepsSharedMail = readsFinanceAiSharedMail(protocolMinor);
  const keepsHints = readsFinanceSupplierHint(protocolMinor);
  const keepsPaidWith = readsFinanceDocumentGuesses(protocolMinor);
  if (keepsReceipts && keepsAi && keepsBeforeStart && keepsSharedMail && keepsHints && keepsPaidWith)
    return dossier;
  let next: FinanceDossier = dossier;
  if (!keepsPaidWith && next.receipt?.paidWith !== undefined) {
    const { paidWith: _, ...receipt } = next.receipt;
    next = { ...next, receipt };
  }
  // An app from before names from the payment or the mail gets the name without its evidence: it knows no such source.
  if (
    !keepsHints &&
    Object.values(next.evidence).some((e) => e.source === 'payment' || e.source === 'mail')
  ) {
    next = {
      ...next,
      evidence: Object.fromEntries(
        Object.entries(next.evidence).filter(([, e]) => e.source !== 'payment' && e.source !== 'mail'),
      ),
    };
  }
  if (!keepsSharedMail && next.aiRead?.askedByOwner !== undefined) {
    const { askedByOwner: _, ...aiRead } = next.aiRead;
    next = { ...next, aiRead };
  }
  if (!keepsBeforeStart && next.beforeStart !== undefined) {
    const { beforeStart: _, ...rest } = next;
    next = rest;
  }
  if (!keepsReceipts && (next.receipt !== undefined || next.typeFirst !== undefined)) {
    const { receipt: _, typeFirst: __, ...rest } = next;
    next = rest;
  }
  if (!keepsAi) {
    const { aiRead: _, ...withoutRead } = next;
    let rest: FinanceDossier = withoutRead;
    if (rest.receipt && rest.receipt.aiPrefilled !== undefined) {
      const { aiPrefilled: __, ...receipt } = rest.receipt;
      rest = { ...rest, receipt };
    }
    const hasAi = Object.values(rest.evidence).some((e) => e.source === 'ai');
    next = hasAi
      ? {
          ...rest,
          evidence: Object.fromEntries(
            Object.entries(rest.evidence).map(([k, v]) => [
              k,
              v.source === 'ai' ? { ...v, source: 'assistant' as const } : v,
            ]),
          ),
        }
      : rest;
  }
  return next;
}
