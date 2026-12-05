/**
 * Finance answers across minors, through today's schemas. Within a session major a box and an app may be a minor apart
 * (the hosted app ships apart from the boxes), so:
 * - an older box's answer, without what later minors added, still reads in today's app;
 * - a newer box's answer degrades as designed in today's app: a list item of a kind it doesn't know is left out, an
 *   optional member of a kind it doesn't know is unset, and the rest of the answer stays.
 * What a box sends an app of the minor before is checked with that app's own contracts in the server's tests, and the
 * repair itself in the conformance suite's tolerant decoding test, so nothing here rebuilds an older schema.
 */
import { type FinanceTodoItem, newId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { decodeTolerant } from './tolerant.js';

const F = api.finance;
const NOW = '2026-12-03T10:00:00.000Z';
const ADMIN_ID = newId('financeAdministration');
const BANK_ACC_ID = newId('financeBankAccount');
const LINE_ID = newId('financeBankLine');
const PROP_ID = newId('financeProposal');
const DOSSIER_ID = newId('financeDossier');
const CP_ID = newId('financeCounterparty');
const ITEM_REF = `${CP_ID}:INV-2026-031`;

const todoItem: FinanceTodoItem = {
  key: `d:${DOSSIER_ID}`,
  group: 'look',
  kind: 'dossier',
  administrationId: ADMIN_ID,
  date: '2026-11-20',
  question: null,
  dossier: null,
  bankLine: null,
  proposal: null,
  difference: null,
  checksOk: null,
  suggestedAdministrationId: null,
  duplicateOf: null,
  related: null,
};

const ledgerLine = (extra: Record<string, unknown>) => ({
  accountCode: '1100',
  debit: 0,
  credit: 0,
  description: 'Bank',
  vatCode: null,
  vatRate: null,
  vatBase: null,
  sourceCurrency: null,
  sourceAmount: null,
  fxRate: null,
  fxSource: null,
  counterpartyId: null,
  itemRef: null,
  documentId: null,
  bankLineId: null,
  ...extra,
});

const proposal = {
  id: PROP_ID,
  administrationId: ADMIN_ID,
  dossierId: null,
  bankLineId: LINE_ID,
  kind: 'bank' as const,
  status: 'draft' as const,
  version: 1,
  entryDate: '2026-11-20',
  description: 'Pay INV-2026-031',
  counterpartyId: CP_ID,
  invoiceNumber: 'INV-2026-031',
  lines: [
    ledgerLine({ credit: 12100, bankLineId: LINE_ID }),
    ledgerLine({ accountCode: '1600', debit: 12100, counterpartyId: CP_ID, itemRef: ITEM_REF }),
  ],
  madeBy: 'rule' as const,
  origin: { kind: 'match' as const },
  edited: false,
  lookReasons: [{ code: 'batch_line' as const, transactionCount: 3 }],
  readyNotes: [{ code: 'incoming_not_counted_vat' as const }],
  refuses: false,
  problems: [],
  entryId: null,
  approvedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const bankLine = {
  id: LINE_ID,
  administrationId: ADMIN_ID,
  bankAccountId: BANK_ACC_ID,
  statementId: newId('financeStatement'),
  bookingDate: '2026-11-20',
  valueDate: '2026-11-20',
  amount: -12100,
  currency: 'EUR',
  counterpartyName: 'Acme B.V.',
  counterpartyIban: 'NL91ABNA0417164300',
  description: 'Payment INV-2026-031',
  endToEndId: 'E2E-1',
  status: 'proposed' as const,
  proposalId: PROP_ID,
  transactionCount: 3,
  notes: [{ code: 'settled_reference' as const, itemRef: ITEM_REF }],
};

const payItem = {
  itemRef: ITEM_REF,
  side: 'payable' as const,
  counterpartyId: CP_ID,
  counterpartyName: 'Acme B.V.',
  invoiceNumber: 'INV-2026-031',
  dossierId: DOSSIER_ID,
  documentKind: 'purchase_invoice' as const,
  documentDate: '2026-11-01',
  entryDate: '2026-11-01',
  dueDate: '2026-12-01',
  journalOpen: 500_000,
  open: 500_000,
  applied: 5_000,
  overpayment: 0,
  documentCount: 1,
  takenByDraft: null,
  lookReasons: [{ code: 'part_payment_unlinked' as const }],
  readyNotes: [{ code: 'unseen_account' as const, side: 'payable' as const, direction: 'to' as const }],
};

describe('Finance answers across minors', () => {
  it('reads an older box’s answers without what later minors added', () => {
    const counts = { ready: 0, choice: 0, look: 1, reading: 0 };
    // Before the bank link, the top of To do and the payments under an invoice.
    const todo = F.todo.response.parse({ items: [todoItem], nextCursor: null, counts, strips: [] });
    expect(todo.bankLinks).toBeUndefined();
    expect(todo.setup).toBeUndefined();
    expect(todo.vatLines).toBeUndefined();
    expect(todo.items[0]?.paymentsHere).toBeUndefined();

    // Before the VAT counts: a business without a VAT figure (fiscal unity, KOR, exempt) sends null.
    const overview = F.overview.response.parse({
      businesses: [
        {
          administrationId: ADMIN_ID,
          currency: 'EUR',
          bank: null,
          result: { from: '2026-01-01', to: '2026-11-30', amount: 10000, lastYear: null },
          vat: null,
          receivable: { amount: 0, invoices: 0, counterparties: 0 },
          payable: { amount: 0, invoices: 0, counterparties: 0 },
        },
      ],
    });
    expect(overview.businesses[0]?.vat).toBeNull();
    expect(overview.businesses[0]?.setAside).toBeUndefined();

    // Before the deadlines' periods.
    const deadlines = F.deadlinesList.response.parse({
      today: '2026-12-03',
      businesses: [{ administrationId: ADMIN_ID, obligations: [], deadlines: [] }],
    });
    expect(deadlines.businesses[0]?.vatPeriods).toBeUndefined();

    // Before the ECB rates and a credit note's own rate.
    const dossierAnswer = F.dossiersGet.response.omit({ dossier: true });
    expect(dossierAnswer.parse({ payment: null })).toEqual({ payment: null });

    // Before the payment reference's reading.
    expect(F.bankAnswers.response.shape.reference.safeParse(undefined).success).toBe(true);
  });

  it('leaves out what a newer box adds to a list, unsets an optional member it doesn’t know, and keeps the rest', () => {
    const lines = decodeTolerant(F.bankLines.response, {
      lines: [{ ...bankLine, notes: [...bankLine.notes, { code: 'future_note', extra: 1 }] }],
      nextCursor: null,
      waiting: [{ bankAccountId: BANK_ACC_ID, count: 1 }],
      proposals: [
        {
          ...proposal,
          origin: { kind: 'future_origin' },
          lookReasons: [...proposal.lookReasons, { code: 'future_look', value: 'x' }],
          readyNotes: [...proposal.readyNotes, { code: 'future_ready' }],
        },
      ],
    });
    expect(lines.ok).toBe(true);
    if (!lines.ok) return;
    expect(lines.data.lines[0]?.notes).toEqual(bankLine.notes);
    const [read] = lines.data.proposals ?? [];
    expect(read?.id).toBe(PROP_ID);
    expect(read?.origin).toBeUndefined();
    expect(read?.lookReasons).toEqual(proposal.lookReasons);
    expect(read?.readyNotes).toEqual(proposal.readyNotes);
    expect(lines.skipped.map((s) => s.value).sort()).toEqual([
      'future_look',
      'future_note',
      'future_origin',
      'future_ready',
    ]);

    // The *Pays an invoice* picker keeps its invoice when one of its reasons or notes is new.
    const picker = decodeTolerant(F.bankPayItems.response, {
      bankLineId: LINE_ID,
      currency: 'EUR',
      currentDraft: null,
      total: 1,
      items: [
        {
          ...payItem,
          lookReasons: [...payItem.lookReasons, { code: 'future_reason' }],
          readyNotes: [...payItem.readyNotes, { code: 'future_ready_note' }],
        },
      ],
    });
    expect(picker.ok && picker.data.items[0]).toMatchObject({
      lookReasons: payItem.lookReasons,
      readyNotes: payItem.readyNotes,
    });
  });

  it('refuses what an older box doesn’t know in a change, so the app sends it only from the minor that has it', () => {
    const body = F.proposalsUpdate.body;
    expect(body.safeParse({ expectedVersion: 1, fxRate: '0.95' }).success).toBe(true);
    expect(body.safeParse({ expectedVersion: 1, notYetAField: '0.95' }).success).toBe(false);
  });
});
