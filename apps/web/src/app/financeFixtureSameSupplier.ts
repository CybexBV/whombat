/**
 * The fixture world's stand-in for the same answer for a supplier's other invoices (Whombat finance.md): after an answer
 * to “Which business?”, the others from that supplier that wait for it are counted, and the yes answers them alike.
 * Fixture dossiers carry no supplier id, so the supplier's name stands in for it.
 */
import type { FinanceDossier, FinanceSameSupplier, FinanceSameSupplierAnswer } from '@whombat/core';

const SETTLED = ['booked', 'duplicate', 'not_invoice'];

const supplierOf = (d: FinanceDossier) =>
  d.counterpartyId ??
  (d.fields.supplier.name ? `fcp_fx${d.fields.supplier.name.replace(/[^A-Za-z0-9]/g, '')}` : null);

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

function othersWaiting(dossiers: readonly FinanceDossier[], source: FinanceDossier): FinanceDossier[] {
  const supplier = supplierOf(source);
  if (!supplier) return [];
  return dossiers.filter(
    (d) => d.id !== source.id && supplierOf(d) === supplier && fixtureWaitsForBusiness(d),
  );
}

/** The reply's `sameSupplier` after an answer to `source`, when others wait. */
export function fixtureSameSupplier(
  dossiers: readonly FinanceDossier[],
  source: FinanceDossier,
): { sameSupplier?: FinanceSameSupplier } {
  const supplier = supplierOf(source);
  const waiting = othersWaiting(dossiers, source).length;
  return supplier && waiting > 0
    ? { sameSupplier: { counterpartyId: supplier, name: source.fields.supplier.name, waiting } }
    : {};
}

/** The yes: each waiting one answered as `answerOne` answers one, oldest first. */
export function fixtureAnswerSameSupplier(
  dossiers: readonly FinanceDossier[],
  source: FinanceDossier,
  answer: FinanceSameSupplierAnswer,
  answerOne: (d: FinanceDossier, answer: FinanceSameSupplierAnswer) => void,
): { done: number; left: number } {
  const waiting = othersWaiting(dossiers, source).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const d of waiting) answerOne(d, answer);
  return { done: waiting.length, left: 0 };
}
