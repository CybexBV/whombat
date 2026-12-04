/**
 * Tolerant decoding across session minor 40 (FINANCE_ANSWERS_MINOR) → FINANCE_DEADLINES_MINOR:
 * - Every answer that gained optional fields in FINANCE_DEADLINES_MINOR (FinanceTodoList, FinanceOverview)
 *   parses under the current endpoint schema AND decodes cleanly with minor-40 schemas through `decodeTolerant`
 *   and `decodeForUi` with zero skipped items when gated for minor 40, and degrades gracefully if newer To do
 *   kinds ever reach a minor-40 client.
 * - New endpoints (`finance.deadlinesList`, `finance.deadlinesSet`, `finance.deadlineFilerSet`) round-trip cleanly.
 */
import { FinanceBusinessFigures, FinanceTodoCounts, FinanceTodoItem, newId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { decodeTolerant } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decodeForUi } from '../tolerant';

const F = api.finance;

// Minor 40's schemas (before Finance deadlines added `overdue_invoice` / `deadline` kinds and optional fields).
const TodoKind40 = z.enum(['question', 'dossier', 'bank_line', 'draft', 'difference']);
const FinanceTodoItem40 = FinanceTodoItem.omit({
  overdueInvoice: true,
  deadline: true,
}).extend({
  kind: TodoKind40,
});
const FinanceTodoList40 = z.object({
  items: z.array(FinanceTodoItem40),
  nextCursor: z.string().nullable(),
  counts: FinanceTodoCounts,
});
const FinanceBusinessFigures40 = FinanceBusinessFigures.omit({
  overdueSalesCount: true,
  nextDeadline: true,
});
const FinanceOverview40 = z.object({
  businesses: z.array(FinanceBusinessFigures40),
});

describe('Finance deadlines tolerant decoding (minor 40 → FINANCE_DEADLINES_MINOR)', () => {
  const adminId = newId('financeAdministration');
  const dossierId = newId('financeDossier');
  const deadlineId = newId('financeDeadline');

  it('decodes FINANCE_DEADLINES_MINOR FinanceOverview with nextDeadline and overdueSalesCount cleanly under previous schema', () => {
    const payload = {
      businesses: [
        {
          administrationId: adminId,
          currency: 'EUR',
          bank: { amount: 250_000, at: '2026-12-01', accounts: 1, unexplained: null },
          result: {
            from: '2026-01-01',
            to: '2026-12-03',
            amount: 120_000,
            lastYear: null,
            waitingPayments: 0,
            beforeCorporateTax: true,
          },
          vat: {
            period: '2026-Q4',
            amount: 42_000,
            due: '2027-01-31',
            toReview: 0,
            incomingWaiting: 0,
            incomingOtherAnswers: 0,
          },
          receivable: { amount: 121_000, invoices: 1, counterparties: 1 },
          payable: { amount: 0, invoices: 0, counterparties: 0 },
          overdueSalesCount: 1,
          nextDeadline: {
            kind: 'vat' as const,
            period: '2026-Q4',
            dueDate: '2027-01-31',
            dateSource: 'standard' as const,
            filer: 'accountant' as const,
            weekend: true,
            payByDate: '2027-01-29',
            overdue: false,
            daysUntil: 59,
          },
        },
      ],
    };

    // Parses strictly under current contract.
    expect(F.overview.response.parse(payload)).toEqual(payload);

    // Minor-40 client strips the unknown optional fields cleanly with zero skipped items.
    const t40 = decodeTolerant(FinanceOverview40, payload);
    expect(t40.ok).toBe(true);
    if (t40.ok) {
      expect(t40.skipped).toEqual([]);
      expect(t40.data.businesses).toHaveLength(1);
      expect(t40.data.businesses[0]?.administrationId).toBe(adminId);
      expect(t40.data.businesses[0]?.vat?.due).toBe('2027-01-31');
    }
    const ui40 = decodeForUi(FinanceOverview40, payload);
    expect(ui40.ok).toBe(true);
    if (ui40.ok) expect(ui40.data.businesses).toHaveLength(1);
  });

  it('decodes FINANCE_DEADLINES_MINOR FinanceTodoList with overdue_invoice and deadline items, and previous-minor gated payload with zero skips', () => {
    const overdueItem = {
      key: `o:${dossierId}`,
      group: 'look' as const,
      kind: 'overdue_invoice' as const,
      administrationId: adminId,
      date: '2026-11-15',
      question: null,
      dossier: null,
      bankLine: null,
      proposal: null,
      difference: null,
      checksOk: null,
      suggestedAdministrationId: null,
      duplicateOf: null,
      related: null,
      draftAccount: null,
      overdueInvoice: {
        administrationId: adminId,
        itemRef: 'fcp_1:2026-042',
        dossierId,
        counterpartyName: 'Voorbeeld Klant BV',
        invoiceNumber: '2026-042',
        issueDate: '2026-10-16',
        dueDate: '2026-11-15',
        daysOverdue: 18,
        currency: 'EUR',
        open: 121_000,
        original: 121_000,
      },
    };
    const deadlineItem = {
      key: `l:${adminId}:vat:2026-Q3`,
      group: 'look' as const,
      kind: 'deadline' as const,
      administrationId: adminId,
      date: '2026-10-31',
      question: null,
      dossier: null,
      bankLine: null,
      proposal: null,
      difference: null,
      checksOk: null,
      suggestedAdministrationId: null,
      duplicateOf: null,
      related: null,
      draftAccount: null,
      deadline: {
        administrationId: adminId,
        kind: 'vat' as const,
        period: '2026-Q3',
        dueDate: '2026-10-31',
        dateSource: 'standard' as const,
        filer: 'accountant' as const,
        weekend: true,
        payByDate: '2026-10-30',
        overdue: false,
        daysUntil: 11,
      },
    };
    const fullPayload = {
      items: [deadlineItem, overdueItem],
      nextCursor: null,
      counts: { ready: 0, choice: 0, look: 2, reading: 0 },
    };

    expect(F.todo.response.parse(fullPayload).items).toHaveLength(2);

    // Server omits the new kinds for minor-40 sessions -> zero skips on minor-40 schema.
    const gatedFor40 = {
      items: [],
      nextCursor: null,
      counts: { ready: 0, choice: 0, look: 0, reading: 0 },
    };
    const t40Gated = decodeTolerant(FinanceTodoList40, gatedFor40);
    expect(t40Gated.ok).toBe(true);
    if (t40Gated.ok) expect(t40Gated.skipped).toEqual([]);

    // Even if an older client were ever handed new deadline items directly, decodeTolerant drops unknown kinds instead of crashing.
    const t40Fallback = decodeTolerant(FinanceTodoList40, fullPayload);
    expect(t40Fallback.ok).toBe(true);
    if (t40Fallback.ok) {
      expect(t40Fallback.data.items).toEqual([]);
      expect(t40Fallback.skipped).toHaveLength(2);
    }
  });

  it('parses finance.deadlinesList, deadlinesSet and deadlineFilerSet responses cleanly', () => {
    const listPayload = {
      today: '2026-12-03',
      businesses: [
        {
          administrationId: adminId,
          obligations: [
            {
              kind: 'vat' as const,
              applicability: 'applies' as const,
              filer: 'accountant' as const,
              filerCustom: false,
            },
            {
              kind: 'handover' as const,
              applicability: 'applies' as const,
              filer: 'accountant' as const,
              filerCustom: false,
            },
            {
              kind: 'ib' as const,
              applicability: 'not_applicable' as const,
              filer: 'accountant' as const,
              filerCustom: false,
            },
            {
              kind: 'vpb' as const,
              applicability: 'applies' as const,
              filer: 'accountant' as const,
              filerCustom: false,
            },
            {
              kind: 'kvk' as const,
              applicability: 'applies' as const,
              filer: 'accountant' as const,
              filerCustom: false,
            },
          ],
          deadlines: [
            {
              id: deadlineId,
              administrationId: adminId,
              kind: 'vat' as const,
              period: '2026-Q4',
              dueDate: '2027-01-31',
              standardDueDate: '2027-01-31',
              noticeDueDate: null,
              dateSource: 'standard' as const,
              filer: 'accountant' as const,
              weekend: true,
              payByDate: '2027-01-29',
              note: null,
              doneAt: null,
              reminded: false,
              overdue: false,
              daysUntil: 59,
            },
          ],
          vatPeriods: ['2027-Q1', '2026'],
          reportPeriods: ['2027-Q1', '2026'],
        },
      ],
    };
    const decoded = F.deadlinesList.response.parse(listPayload).businesses[0];
    expect(decoded?.vatPeriods).toEqual(['2027-Q1', '2026']);
    expect(decoded?.reportPeriods).toEqual(['2027-Q1', '2026']);
    const {
      vatPeriods: _left,
      reportPeriods: _alsoLeft,
      ...earlier
    } = listPayload.businesses[0] as (typeof listPayload.businesses)[0];
    expect(F.deadlinesList.response.parse({ ...listPayload, businesses: [earlier] }).businesses).toHaveLength(
      1,
    );
    expect(
      F.deadlinesSet.response.parse({ deadline: listPayload.businesses[0]?.deadlines[0] }).deadline.kind,
    ).toBe('vat');
    expect(
      F.deadlineFilerSet.response.parse({ obligation: listPayload.businesses[0]?.obligations[0] }).obligation
        .filer,
    ).toBe('accountant');
  });
});
