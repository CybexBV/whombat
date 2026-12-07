/**
 * Finance guards across the Bank tab, Edit draft, Dossier screen and Journal (Whombat finance.md): refusal flag vs
 * non-refusal notes, bank-line notes, origin/edited subtitles (vs minor < 36 and Journal's madeBy), expectedDraft on
 * propose, read-only item labels dropped off AR/AP, and Enter disabled on the dossier screen while a look reason shows.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceBankLine, FinanceProposal } from '@whombat/core';
import { FINANCE_GUARDS_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { press } from './todoTestKit';

pinMockDate();

function open(
  url: string,
  options: {
    protocolMinor?: number;
    answer?: (call: RecordedCall, res: Response) => Response | Promise<Response>;
  } = {},
) {
  const { fetch, calls } = recordingWorld({ finance: 'seeded' }, options.answer);
  const app = renderApp(
    url,
    mockedServices(
      fetch,
      options.protocolMinor === undefined ? {} : { protocolMinor: options.protocolMinor },
    ),
  );
  return { app, calls };
}

describe('Bank tab guards', () => {
  it('follows refuses, shows non-refusal notes beside usable Book, renders line notes, and checks origin subtitles', async () => {
    const user = userEvent.setup();
    const { calls } = open('/finance/bank', {
      protocolMinor: FINANCE_GUARDS_MINOR,
      answer: async (call, res) => {
        if (!call.path.endsWith('/bank/lines') || call.method !== 'GET') return res;
        const data = (await res.clone().json()) as {
          lines: FinanceBankLine[];
          proposals?: FinanceProposal[];
          waiting?: unknown;
          nextCursor: string | null;
        };
        // The seeded world has one bank draft: the second, for the non-refusal note, goes on a payment without one.
        const noDraftLines = data.lines.filter((l) => !l.proposalId && l.status === 'new');
        const first = data.proposals?.[0];
        const spare = first && !data.proposals?.[1] ? noDraftLines.pop() : undefined;
        const proposals = [
          ...(data.proposals ?? []),
          ...(first && spare ? [{ ...first, id: 'fpp_fxsecond', bankLineId: spare.id }] : []),
        ];
        const lines = data.lines.map((l) =>
          spare && l.id === spare.id ? { ...l, status: 'proposed' as const, proposalId: 'fpp_fxsecond' } : l,
        );
        const p0 = proposals[0];
        const p1 = proposals[1];
        const updatedProposals = proposals.map((p) => {
          if (p0 && p.id === p0.id) {
            return {
              ...p,
              madeBy: 'rule' as const,
              origin: { kind: 'answer' as const, answer: 'vat' as const },
              edited: false,
              version: 1,
              refuses: true,
              lookReasons: [
                { code: 'item_not_in_books' as const, itemRef: 'fcp_1:2026-9', side: 'payable' as const },
              ],
            };
          }
          if (p1 && p.id === p1.id) {
            return {
              ...p,
              madeBy: 'rule' as const,
              origin: { kind: 'match' as const },
              edited: true,
              version: 2,
              refuses: false,
              lookReasons: [
                {
                  code: 'another_draft_first' as const,
                  itemRef: 'fcp_2:2026-10',
                  side: 'payable' as const,
                  byProposalId: 'fpp_older',
                  byEntryDate: '2026-04-01',
                },
              ],
            };
          }
          return p;
        });
        const lBefore = noDraftLines[0];
        const lBatch = noDraftLines[1];
        const updatedLines = lines.map((l) => {
          if (lBefore && l.id === lBefore.id) {
            return { ...l, notes: [{ code: 'before_start' as const, canChangeStartDate: false }] };
          }
          if (lBatch && l.id === lBatch.id) {
            return {
              ...l,
              notes: [
                { code: 'settled_reference' as const, itemRef: 'fcp_1:2026-001' },
                { code: 'batch_line' as const, transactionCount: 3 },
              ],
            };
          }
          return l;
        });
        return jsonAnswer({ ...data, lines: updatedLines, proposals: updatedProposals });
      },
    });

    await waitFor(() =>
      expect(document.querySelector('[data-look-reason="item_not_in_books"]')).toBeTruthy(),
    );

    // Refused draft: Book hidden, Change the booking first and the rest under ⋯, origin subtitle reads answer (not
    // "every month").
    const refusedRow = (
      document.querySelector('[data-look-reason="item_not_in_books"]') as HTMLElement
    ).closest('[data-bank-line]') as HTMLElement;
    expect(refusedRow.querySelector('[data-book]')).toBeNull();
    expect(within(refusedRow).getByRole('button', { name: 'Change the booking' })).toBeTruthy();
    expect(refusedRow.querySelector('[data-todo-more]')).toBeTruthy();
    expect(refusedRow.querySelector('[data-draft-origin]')?.textContent).toBe('Chosen by you');

    // Non-refusal note: Book stays usable with the other ways out under ⋯, edited draft says Changed by hand.
    const noteRow = (
      document.querySelector('[data-look-reason="another_draft_first"]') as HTMLElement
    ).closest('[data-bank-line]') as HTMLElement;
    expect(noteRow.querySelector('[data-book]')).toBeTruthy();
    expect(noteRow.querySelector('[data-todo-more]')).toBeTruthy();
    expect(noteRow.querySelector('[data-draft-origin]')?.textContent).toBe('Changed by hand');

    // before_start line: no Propose a booking, only Not something to book.
    const beforeRow = (document.querySelector('[data-line-note="before_start"]') as HTMLElement).closest(
      '[data-bank-line]',
    ) as HTMLElement;
    expect(within(beforeRow).getByRole('button', { name: 'Not something to book' })).toBeTruthy();
    expect(beforeRow.querySelector('[data-todo-more]')).toBeNull();
    expect(beforeRow.querySelector('[data-todo-action="propose"]')).toBeNull();

    // Settled + batch line: shows both notes and sends expectedDraft: null on Propose.
    const batchRow = (document.querySelector('[data-line-note="batch_line"]') as HTMLElement).closest(
      '[data-bank-line]',
    ) as HTMLElement;
    expect(batchRow.querySelector('[data-line-note="settled_reference"]')).toBeTruthy();
    expect(batchRow.querySelector('[data-line-note="batch_line"]')?.textContent).toContain('3');
    await press(user, batchRow, 'Propose a booking');
    await waitFor(() =>
      expect(calls.find((c) => c.path.includes('/bank/lines/') && c.path.endsWith('/act'))?.body).toEqual({
        action: 'propose',
        expectedDraft: null,
      }),
    );
  });

  it('keeps the earlier subtitle and omits expectedDraft below minor 36', async () => {
    const user = userEvent.setup();
    const { calls } = open('/finance/bank', {
      protocolMinor: FINANCE_GUARDS_MINOR - 1,
      answer: async (call, res) => {
        if (!call.path.endsWith('/bank/lines') || call.method !== 'GET') return res;
        const data = (await res.clone().json()) as {
          lines: FinanceBankLine[];
          proposals?: FinanceProposal[];
        };
        const updatedProposals = (data.proposals ?? []).map((p, i) =>
          i === 0
            ? {
                ...p,
                madeBy: 'rule' as const,
                origin: { kind: 'answer' as const, answer: 'vat' as const },
                edited: true,
              }
            : p,
        );
        return jsonAnswer({ ...data, proposals: updatedProposals });
      },
    });
    await waitFor(() => expect(document.querySelector('[data-bank-line]')).toBeTruthy());
    expect(document.querySelector('[data-draft-origin]')).toBeNull();
    expect(screen.getAllByText('Booked like this every month').length).toBeGreaterThan(0);

    const newRow = [...document.querySelectorAll<HTMLElement>('[data-bank-line]')].find(
      (r) =>
        !r.querySelector('[data-book]') && r.querySelector('[data-todo-more], [data-todo-action="propose"]'),
    ) as HTMLElement;
    await press(user, newRow, 'Propose a booking');
    await waitFor(() =>
      expect(calls.find((c) => c.path.includes('/bank/lines/') && c.path.endsWith('/act'))?.body).toEqual({
        action: 'propose',
      }),
    );
  });
});

describe('Edit draft item display and drop', () => {
  it('shows read-only item labels on receivables/payables lines and drops itemRef when moved to another account', async () => {
    const user = userEvent.setup();
    const { calls } = open('/finance/bank', {
      protocolMinor: FINANCE_GUARDS_MINOR,
      answer: async (call, res) => {
        if (!call.path.endsWith('/bank/lines') || call.method !== 'GET') return res;
        const data = (await res.clone().json()) as {
          lines: FinanceBankLine[];
          proposals?: FinanceProposal[];
        };
        const p0 = data.proposals?.[0];
        if (!p0) return res;
        const itemRef = 'fcp_acme:2026-031';
        const lines = p0.lines.map((l, idx) => (idx === 1 ? { ...l, accountCode: '1600', itemRef } : l));
        const updatedProposals = data.proposals?.map((p) =>
          p.id === p0.id
            ? {
                ...p,
                lines,
                refuses: true,
                lookReasons: [{ code: 'item_not_in_books' as const, itemRef, side: 'payable' as const }],
                items: [
                  {
                    itemRef,
                    side: 'payable' as const,
                    invoiceNumber: '2026-031',
                    counterpartyName: 'Acme BV',
                    inBooks: true,
                  },
                ],
              }
            : p,
        );
        return jsonAnswer({ ...data, proposals: updatedProposals });
      },
    });

    await waitFor(() =>
      expect(document.querySelector('[data-look-reason="item_not_in_books"]')).toBeTruthy(),
    );
    const row = (document.querySelector('[data-look-reason="item_not_in_books"]') as HTMLElement).closest(
      '[data-bank-line]',
    ) as HTMLElement;
    await press(user, row, 'Change the booking');
    const dialog = await screen.findByRole('dialog');

    await waitFor(() => expect(dialog.querySelector('[data-line-item="fcp_acme:2026-031"]')).toBeTruthy());
    expect(dialog.querySelector('[data-line-item]')?.textContent).toContain('2026-031');
    expect(dialog.querySelector('[data-line-item]')?.textContent).toContain('Acme BV');

    // Move the payable line to an expense account (4500): item label vanishes and save sends itemRef: null.
    const itemRow = (dialog.querySelector('[data-line-item]') as HTMLElement).closest('tr') as HTMLElement;
    const select = within(itemRow).getByRole('combobox', { name: 'Account' });
    await waitFor(() => expect(select.querySelector('option[value="4500"]')).toBeTruthy());
    await user.selectOptions(select, '4500');
    expect(dialog.querySelector('[data-line-item]')).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH' && c.path.includes('/proposals/'))).toBeTruthy(),
    );
    const patch = calls.find((c) => c.method === 'PATCH' && c.path.includes('/proposals/'))?.body as {
      lines: { accountCode: string; itemRef: string | null }[];
    };
    expect(patch.lines.find((l) => l.accountCode === '4500')?.itemRef).toBeNull();
  });
});

describe('DossierScreen and JournalTab look reasons', () => {
  it('shows look reasons on the dossier screen and disables Enter while one shows', async () => {
    const user = userEvent.setup();
    const { calls } = open('/finance/documents/fds_fxacme', {
      protocolMinor: FINANCE_GUARDS_MINOR,
      answer: async (call, res) => {
        if (call.method !== 'GET' || !call.path.includes('/proposals/')) return res;
        const data = (await res.clone().json()) as { proposal?: FinanceProposal };
        if (!data.proposal) return res;
        return jsonAnswer({
          proposal: {
            ...data.proposal,
            refuses: false,
            lookReasons: [
              {
                code: 'another_draft_first',
                itemRef: 'fcp_acme:2026-0412',
                side: 'payable',
                byProposalId: 'fpp_other',
                byEntryDate: '2026-04-01',
              },
            ],
          },
        });
      },
    });

    await waitFor(() => expect(document.querySelector('[data-look-reasons]')).toBeTruthy());
    const approveBtn = document.querySelector('[data-approve]') as HTMLButtonElement;
    expect(approveBtn).toBeTruthy();
    expect(approveBtn.getAttribute('aria-keyshortcuts')).toBeNull();

    // Pressing Enter does not approve while a look reason is shown.
    await user.keyboard('{Enter}');
    expect(calls.filter((c) => c.path.endsWith('/approve'))).toEqual([]);

    // Clicking the button explicitly still approves.
    await user.click(approveBtn);
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/approve')).length).toBe(1));
  });

  it('shows look reasons on the Journal, disables Book when refuses is true, and keeps madeBy', async () => {
    open('/finance/journal', {
      protocolMinor: FINANCE_GUARDS_MINOR,
      answer: async (call, res) => {
        if (call.method !== 'GET' || !call.path.endsWith('/proposals')) return res;
        const data = (await res.clone().json()) as { proposals: FinanceProposal[] };
        const updated = data.proposals.map((p, idx) =>
          idx === 0
            ? {
                ...p,
                madeBy: 'rule' as const,
                origin: { kind: 'answer' as const, answer: 'vat' as const },
                edited: true,
                version: 2,
                refuses: true,
                lookReasons: [
                  { code: 'item_not_open' as const, itemRef: 'fcp_1:2026-1', side: 'payable' as const },
                ],
              }
            : p,
        );
        return jsonAnswer({ ...data, proposals: updated });
      },
    });

    await waitFor(() => expect(document.querySelector('[data-look-reasons]')).toBeTruthy());
    const draft = (document.querySelector('[data-look-reasons]') as HTMLElement).closest(
      '[data-draft]',
    ) as HTMLElement;
    expect(within(draft).getByText(/Proposed by Whombat/)).toBeTruthy();
    expect((within(draft).getByRole('button', { name: 'Book' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
