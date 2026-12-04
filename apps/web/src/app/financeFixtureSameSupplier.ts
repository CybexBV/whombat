/**
 * The fixture world's stand-in for the same answer for a supplier's other invoices (Whombat finance.md): after an answer
 * to “Which business?”, the others from that supplier that wait for it and may take that answer are listed, and the yes
 * answers those it listed alike. Fixture dossiers carry no supplier id, so the supplier's name stands in for it.
 */
import type {
  FinanceDossier,
  FinanceSameSupplier,
  FinanceSameSupplierAnswer,
  FinanceSameSupplierBody,
  FinanceSameSupplierDone,
} from '@whombat/core';
import { FINANCE_SAME_SUPPLIER_MAX } from '@whombat/core';

const SETTLED = ['booked', 'duplicate', 'not_invoice'];
const SOLD = ['sales_invoice', 'sales_credit_note'];

const supplierOf = (d: FinanceDossier) =>
  d.counterpartyId ??
  (d.fields.supplier.name ? `fcp_fx${d.fields.supplier.name.replace(/[^A-Za-z0-9]/g, '')}` : null);
const sideOf = (d: FinanceDossier) => (SOLD.includes(d.kind) ? 'sold' : 'bought');

/** Whether the dossier waits for “Which business?” as nobody answered it yet. */
export function fixtureWaitsForBusiness(d: FinanceDossier): boolean {
  return (
    d.administrationId === null &&
    !d.setAside &&
    !d.private &&
    !SETTLED.includes(d.status) &&
    d.routing?.decision === 'ask' &&
    d.questions.some((q) => q.reason === 'choose_administration' && q.status === 'open') &&
    !d.questions.some((q) => q.reason === 'choose_administration' && q.status === 'answered')
  );
}

/** Whether what the dossier names lets it take the answer: no other business, or none at all for private. */
function fits(d: FinanceDossier, answer: FinanceSameSupplierAnswer): boolean {
  const routing = d.routing;
  if (answer.to === 'private') return routing?.reason === 'no_evidence' || routing?.reason === 'not_ours';
  const candidates = routing?.candidates ?? [];
  return candidates.length === 0 || candidates.includes(answer.administrationId);
}

function othersWaiting(
  dossiers: readonly FinanceDossier[],
  source: FinanceDossier,
  answer: FinanceSameSupplierAnswer,
): FinanceDossier[] {
  const supplier = supplierOf(source);
  if (!supplier) return [];
  return dossiers
    .filter(
      (d) =>
        d.id !== source.id &&
        supplierOf(d) === supplier &&
        sideOf(d) === sideOf(source) &&
        fixtureWaitsForBusiness(d) &&
        fits(d, answer),
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function offerOf(
  dossiers: readonly FinanceDossier[],
  source: FinanceDossier,
  answer: FinanceSameSupplierAnswer,
): FinanceSameSupplier | null {
  const supplier = supplierOf(source);
  const waiting = othersWaiting(dossiers, source, answer);
  if (!supplier || waiting.length === 0) return null;
  return {
    counterpartyId: supplier,
    name: source.fields.supplier.name,
    side: sideOf(source),
    answer,
    dossierIds: waiting.slice(0, FINANCE_SAME_SUPPLIER_MAX).map((d) => d.id),
    waiting: waiting.length,
  };
}

/** The reply's `sameSupplier` after `answer` to `source`, when others wait. */
export function fixtureSameSupplier(
  dossiers: readonly FinanceDossier[],
  source: FinanceDossier,
  answer: FinanceSameSupplierAnswer,
): { sameSupplier?: FinanceSameSupplier } {
  const offer = offerOf(dossiers, source, answer);
  return offer ? { sameSupplier: offer } : {};
}

/**
 * The yes: each listed one that still waits answered as `answerOne` answers one, oldest first. Null when `source` no
 * longer carries the answer and supplier offered.
 */
export function fixtureAnswerSameSupplier(
  dossiers: readonly FinanceDossier[],
  source: FinanceDossier,
  yes: FinanceSameSupplierBody,
  answerOne: (d: FinanceDossier, answer: FinanceSameSupplierAnswer) => void,
): FinanceSameSupplierDone | null {
  const { answer } = yes;
  const carries =
    supplierOf(source) === yes.counterpartyId &&
    sideOf(source) === yes.side &&
    (answer.to === 'private' ? !!source.private : source.administrationId === answer.administrationId);
  if (!carries) return null;
  const listed = othersWaiting(dossiers, source, answer).filter((d) => yes.dossierIds.includes(d.id));
  for (const d of listed) answerOne(d, answer);
  const next = offerOf(dossiers, source, answer);
  return next ? { done: listed.length, left: next.waiting, next } : { done: listed.length, left: 0 };
}
