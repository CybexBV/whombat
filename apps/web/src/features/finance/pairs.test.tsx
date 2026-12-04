/**
 * The double check on costs on the web (session minor 51): *For your accountant* lists each pair, a held one (a draft
 * on either side waiting in To do) marked as held, with the cost's entry or that it isn't booked yet, and the
 * document's day as the page writes days; an amount-only pair says "probably two purchases" only when the payment is
 * known to have gone to someone else; a cost without a receipt the owner changed is listed and marked as changed.
 * Facts (kinds, marks, days, which catalog note), not sentences.
 */
import { waitFor } from '@testing-library/react';
import { type FinanceAccountantReport, newId } from '@whombat/core';
import { FINANCE_REMATCH_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { EN_FINANCE_PAIRS } from '../../i18n/en-finance-pairs';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

pinMockDate();

const HOLD = 'fad_fxholding';

function open(url: string, answer: (path: string, res: Response) => Response | Promise<Response>) {
  const world = createWebFixtureFetch({ finance: 'seeded' });
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = input instanceof Request ? input : new Request(parsed, init);
    return answer(parsed.pathname, await world(req));
  });
  return renderApp(url, mockedServices(fetch, { protocolMinor: FINANCE_REMATCH_MINOR }));
}

describe('the double check on the accountant’s list', () => {
  it('lists held pairs as held, a booked pair as booked, and an amount-only note', async () => {
    const pair = {
      kind: 'possibly_same_purchase' as const,
      bankLineId: newId('financeBankLine'),
      amount: -4235,
      lineCounterpartyName: 'Corner Shop',
      documentKind: 'receipt' as const,
      counterpartyName: 'Corner Shop',
      invoiceNumber: null,
      documentDate: '2026-03-08',
      partiesDiffer: false,
    };
    const report: FinanceAccountantReport = {
      administrationId: HOLD,
      from: '2026-03-01',
      to: '2026-03-31',
      currency: 'EUR',
      formKind: 'bv',
      vatFiling: 'returns',
      officialFiler: 'accountant',
      suspenseZeroHint: false,
      suspensePairedByAmount: false,
      korTurnoverNote: false,
      items: [
        // The cost is still a draft: no entry yet.
        {
          ...pair,
          partyMatch: true,
          held: true,
          entryId: null,
          entryNumber: null,
          entryDate: '2026-03-10',
          dossierId: newId('financeDossier'),
          documentBooked: true,
        },
        // The cost is posted, the document's draft waits.
        {
          ...pair,
          partyMatch: true,
          held: true,
          entryId: newId('financeEntry'),
          entryNumber: 41,
          entryDate: '2026-03-11',
          dossierId: newId('financeDossier'),
          documentBooked: false,
        },
        // Both booked without an answer, and only the amount in common.
        {
          ...pair,
          partyMatch: true,
          held: false,
          entryId: newId('financeEntry'),
          entryNumber: 42,
          entryDate: '2026-03-12',
          dossierId: newId('financeDossier'),
          documentBooked: true,
        },
        {
          ...pair,
          partyMatch: false,
          partiesDiffer: true,
          held: false,
          entryId: newId('financeEntry'),
          entryNumber: 43,
          entryDate: '2026-03-13',
          dossierId: newId('financeDossier'),
          documentBooked: true,
          lineCounterpartyName: 'Some Market',
        },
        // Only the amount, and nothing tells who was paid.
        {
          ...pair,
          partyMatch: false,
          held: false,
          entryId: newId('financeEntry'),
          entryNumber: 44,
          entryDate: '2026-03-14',
          dossierId: newId('financeDossier'),
          documentBooked: true,
          lineCounterpartyName: null,
        },
        // Costs without a receipt: as answered, and changed by hand before posting (split across two accounts).
        ...[false, true].map((edited, i) => ({
          kind: 'cost_answer' as const,
          answer: 'receipt_lost' as const,
          edited,
          entryId: newId('financeEntry'),
          entryNumber: 45 + i,
          entryDate: '2026-03-15',
          bankLineId: newId('financeBankLine'),
          lines: edited
            ? [
                { accountCode: '4500', accountName: 'Office costs', debit: 1700, credit: 0 },
                { accountCode: '4600', accountName: 'Travel costs', debit: 1176, credit: 0 },
              ]
            : [{ accountCode: '4500', accountName: 'Office costs', debit: 2875, credit: 0 }],
          counterpartyName: 'Corner Cafe',
          description: 'Card payment',
        })),
      ],
    };
    const app = open('/finance/reports?report=accountant', (path, res) =>
      path.endsWith('/finance/reports/accountant') ? jsonAnswer(report) : res,
    );
    await waitFor(() => {
      expect(document.querySelectorAll('[data-acct-kind="possibly_same_purchase"]')).toHaveLength(5);
    });
    const rows = [...document.querySelectorAll('[data-acct-kind="possibly_same_purchase"]')];
    expect(rows.map((r) => r.hasAttribute('data-acct-held'))).toEqual([true, true, false, false, false]);
    // "Probably two purchases" only where the payment went to someone else; otherwise only that the amount is the same.
    const notes = (row: Element | undefined) =>
      (['fin.acct.note.otherParty', 'fin.acct.note.sameAmount'] as const).filter((k) =>
        row?.textContent?.includes(EN_FINANCE_PAIRS[k]),
      );
    expect(notes(rows[3])).toEqual(['fin.acct.note.otherParty']);
    expect(notes(rows[4])).toEqual(['fin.acct.note.sameAmount']);
    expect(notes(rows[2])).toEqual([]);
    // Both costs without a receipt are listed; only the changed one says so.
    const costs = [...document.querySelectorAll('[data-acct-kind="cost_answer"]')];
    expect(costs.map((r) => r.hasAttribute('data-acct-edited'))).toEqual([false, true]);
    expect(costs[1]?.textContent).toContain(EN_FINANCE_PAIRS['fin.acct.note.changedByHand']);
    // The whole posting: each account of a split, and what it came to together.
    expect(costs[1]?.textContent).toContain('4500 Office costs');
    expect(costs[1]?.textContent).toContain('4600 Travel costs');
    expect(costs[1]?.textContent).toContain('28.76');
    // The draft has no entry number; the posted ones name theirs.
    expect(rows[0]?.textContent).not.toContain('41');
    expect(rows[1]?.textContent).toContain('41');
    // The document's day as the page writes days, never the raw date.
    for (const row of rows) expect(row.textContent).not.toContain('2026-03-08');
    app.unmount();
  });
});
