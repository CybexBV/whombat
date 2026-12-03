/**
 * Web tests for *Pays an invoice* (A1 step 2, session minor 37):
 * - To do and the Bank tab offer *Pays an invoice* first on eligible lines (and replaceable fallback drafts) from
 *   minor 37, and hide it at minor 36;
 * - picker modal renders part-payment stays-open breakdown, greyed fully-reserved items naming the draft, pre-tap
 *   `lookReasons` and `readyNotes`, unbooked-document reminder, search `q`, and sends exact stale-check fields on tap;
 * - a payment <= open with `unseen_account` sits in *Ready to book* with its `origin` subtitle and note and goes
 *   through *Book all*; an overpayment sits in *Needs a look* with `overpayment_suspense`;
 * - deposit journey from the web alone: the deposit bank line waits first, then its invoice is booked on To do, then
 *   one tap in *Pays an invoice* drafts the part payment into *Ready to book* and books it.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  BankPayItemChoice,
  FinanceBankLine,
  FinanceBankPayItems,
  FinanceProposal,
  FinanceTodoList,
} from '@whombat/core';
import { FINANCE_PAYS_ITEM_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { chosenFirst } from './PaysItemModal';

pinMockDate();

vi.mock('../messaging/pdf', () => ({
  openPdf: async () => {
    throw new Error('No PDF drawing in tests.');
  },
}));

interface CallInfo {
  method: string;
  path: string;
  url: URL;
  body: unknown;
}

function open(
  url: string,
  options: {
    protocolMinor?: number;
    answer?: (call: CallInfo, res: Response) => Response | Promise<Response>;
  } = {},
) {
  const world = createWebFixtureFetch({ finance: 'seeded' });
  const calls: CallInfo[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = input instanceof Request ? input : new Request(parsed, init);
    const path = parsed.pathname.replace('/api/v1', '');
    const text = req.method === 'GET' ? '' : await req.clone().text();
    const call: CallInfo = {
      method: req.method,
      path,
      url: parsed,
      body: text ? JSON.parse(text) : undefined,
    };
    calls.push(call);
    const res = await world(req);
    return options.answer ? options.answer(call, res) : res;
  });
  const app = renderApp(
    url,
    mockedServices(
      fetch,
      options.protocolMinor === undefined ? {} : { protocolMinor: options.protocolMinor },
    ),
  );
  return { app, calls };
}

describe('Pays an invoice (To do & Bank tab)', () => {
  it('offers Pays an invoice first on To do and Bank tab at minor 37, and hides it at minor 36', async () => {
    // Minor 37 on To do: Pays an invoice is the first action button on an eligible bank line.
    const { app: todo37 } = open('/finance/todo', { protocolMinor: FINANCE_PAYS_ITEM_MINOR });
    await waitFor(() => expect(document.querySelector('[data-todo-action="pays_item"]')).toBeTruthy());
    const paysBtn = document.querySelector('[data-todo-action="pays_item"]') as HTMLButtonElement;
    const row = paysBtn.closest('[data-todo-row]') as HTMLElement;
    const actionKinds = [...row.querySelectorAll('[data-todo-action]')].map((el) =>
      el.getAttribute('data-todo-action'),
    );
    expect(actionKinds[0]).toBe('pays_item');
    expect(paysBtn.textContent).toBe('Pays an invoice');
    todo37.unmount();

    // Minor 36 on To do: Pays an invoice is hidden.
    const { app: todo36 } = open('/finance/todo', { protocolMinor: FINANCE_PAYS_ITEM_MINOR - 1 });
    await waitFor(() => expect(document.querySelector('[data-todo-action="propose"]')).toBeTruthy());
    expect(document.querySelector('[data-todo-action="pays_item"]')).toBeNull();
    todo36.unmount();

    // Minor 37 on Bank tab: Pays an invoice shows first beside Choose….
    const { app: bank37 } = open('/finance/bank', { protocolMinor: FINANCE_PAYS_ITEM_MINOR });
    await waitFor(() => expect(document.querySelector('[data-pays-open]')).toBeTruthy());
    const bankPayBtn = document.querySelector('[data-pays-open]') as HTMLButtonElement;
    const actWrap = bankPayBtn.parentElement as HTMLElement;
    expect(actWrap.firstElementChild).toBe(bankPayBtn);
    bank37.unmount();

    // Minor 36 on Bank tab: Pays an invoice is hidden.
    const { app: bank36 } = open('/finance/bank', { protocolMinor: FINANCE_PAYS_ITEM_MINOR - 1 });
    await waitFor(() => expect(document.querySelector('[data-bank-line]')).toBeTruthy());
    expect(document.querySelector('[data-pays-open]')).toBeNull();
    bank36.unmount();
  });

  it('shows part-payment breakdown, greyed draft, pre-tap warnings/notes, search and sends exact stale-check fields on tap', async () => {
    const user = userEvent.setup();
    const choices: BankPayItemChoice[] = [
      {
        itemRef: 'fcp_1:INV-5000',
        side: 'payable',
        counterpartyId: 'fcp_1',
        counterpartyName: 'Large Supplier B.V.',
        invoiceNumber: 'INV-5000',
        dossierId: 'fds_big',
        documentKind: 'purchase_invoice',
        documentDate: '2026-03-01',
        entryDate: '2026-03-01',
        dueDate: '2026-04-01',
        journalOpen: 500_000,
        open: 500_000,
        applied: 5_000,
        overpayment: 0,
        documentCount: 1,
        takenByDraft: null,
        lookReasons: [{ code: 'part_payment_unlinked' }],
        readyNotes: [{ code: 'unseen_account', side: 'payable', direction: 'to' }],
      },
      {
        itemRef: 'fcp_2:INV-TAKEN',
        side: 'payable',
        counterpartyId: 'fcp_2',
        counterpartyName: 'Taken Vendor B.V.',
        invoiceNumber: 'INV-TAKEN',
        dossierId: null,
        documentKind: 'purchase_invoice',
        documentDate: '2026-03-05',
        entryDate: '2026-03-05',
        dueDate: '2026-04-05',
        journalOpen: 5_000,
        open: 0,
        applied: 0,
        overpayment: 0,
        documentCount: 1,
        takenByDraft: { proposalId: 'fpp_existing1', entryDate: '2026-03-12' },
        lookReasons: [],
        readyNotes: [],
      },
      {
        itemRef: 'fcp_3:INV-OTHER',
        side: 'payable',
        counterpartyId: 'fcp_3',
        counterpartyName: 'Other Supplier B.V.',
        invoiceNumber: 'INV-OTHER',
        dossierId: null,
        documentKind: 'purchase_invoice',
        documentDate: '2026-03-08',
        entryDate: '2026-03-08',
        dueDate: '2026-04-08',
        journalOpen: 5_000,
        open: 5_000,
        applied: 5_000,
        overpayment: 0,
        documentCount: 1,
        takenByDraft: null,
        lookReasons: [
          { code: 'other_counterparty_name', counterpartyId: 'fcp_9', counterpartyName: 'Wrong Party' },
          { code: 'same_amount_other_item' },
        ],
        readyNotes: [],
      },
    ];

    let tappedBody: unknown = null;
    const { calls } = open('/finance/todo', {
      protocolMinor: FINANCE_PAYS_ITEM_MINOR,
      answer: async (call, res) => {
        if (call.path.endsWith('/pay-items') && call.method === 'GET') {
          const lineId = call.path.split('/').at(-2) ?? 'fbn_1';
          const q = call.url.searchParams.get('q')?.toLowerCase() ?? '';
          const filtered = q
            ? choices.filter((c) => (c.counterpartyName ?? '').toLowerCase().includes(q))
            : choices;
          const payload: FinanceBankPayItems = {
            bankLineId: lineId,
            currency: 'EUR',
            currentDraft: { id: 'fpp_fb1', version: 1 },
            items: filtered,
            total: filtered.length,
          };
          return jsonAnswer(payload);
        }
        if (call.path.endsWith('/pay-item') && call.method === 'POST') {
          tappedBody = call.body;
          return res;
        }
        return res;
      },
    });

    await waitFor(() => expect(document.querySelector('[data-todo-action="pays_item"]')).toBeTruthy());
    await user.click(document.querySelector('[data-todo-action="pays_item"]') as HTMLButtonElement);

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.querySelector('[data-pays-item="fcp_1:INV-5000"]')).toBeTruthy());

    // Part payment shows stays-open breakdown and unlinked part-payment warning + unseen account note.
    const partRow = dialog.querySelector('[data-pays-item="fcp_1:INV-5000"]') as HTMLButtonElement;
    expect(partRow.querySelector('[data-pays-part]')?.textContent).toContain('stays open');
    expect(partRow.querySelector('[data-pays-part]')?.textContent).toContain('50');
    expect(partRow.querySelector('[data-pays-part]')?.textContent).toContain('4,950');
    expect(partRow.querySelector('[data-pays-look="part_payment_unlinked"]')).toBeTruthy();
    expect(partRow.querySelector('[data-pays-note="unseen_account"]')).toBeTruthy();

    // Taken item is disabled/greyed and names the draft date.
    const takenRow = dialog.querySelector('[data-pays-item="fcp_2:INV-TAKEN"]') as HTMLButtonElement;
    expect(takenRow.disabled).toBe(true);
    expect(takenRow.querySelector('[data-pays-taken]')?.textContent).toContain('12');
    expect(takenRow.querySelector('[data-pays-taken]')?.textContent).toContain('March');

    // Other-party name & same-amount warnings render before tap.
    const otherRow = dialog.querySelector('[data-pays-item="fcp_3:INV-OTHER"]') as HTMLButtonElement;
    expect(otherRow.querySelector('[data-pays-look="other_counterparty_name"]')?.textContent).toContain(
      'Wrong Party',
    );
    expect(otherRow.querySelector('[data-pays-look="same_amount_other_item"]')).toBeTruthy();

    // Search filters via query param `q`.
    const searchInput = dialog.querySelector('[data-pays-search]') as HTMLInputElement;
    await user.type(searchInput, 'Large');
    await waitFor(() =>
      expect(
        calls.some((c) => c.path.endsWith('/pay-items') && c.url.searchParams.get('q') === 'Large'),
      ).toBe(true),
    );
    await waitFor(() => expect(dialog.querySelector('[data-pays-item="fcp_2:INV-TAKEN"]')).toBeNull());

    // One tap sends exact stale-check fields including `replacesDraft`.
    await user.click(dialog.querySelector('[data-pays-item="fcp_1:INV-5000"]') as HTMLButtonElement);
    await waitFor(() => expect(tappedBody).not.toBeNull());
    expect(tappedBody).toEqual({
      itemRef: 'fcp_1:INV-5000',
      side: 'payable',
      dossierId: 'fds_big',
      applied: 5_000,
      open: 500_000,
      replacesDraft: { id: 'fpp_fb1', version: 1 },
    });
  });

  it('shows readyNotes on Ready to book rows, overpayment_suspense in Needs a look, and pays a deposit from the web alone', async () => {
    const user = userEvent.setup();

    // Deposit journey from the web alone:
    // 1. A €500 deposit bank line waits in To do (`choice`), and its €2,000 invoice draft waits in `ready`.
    // 2. Book the invoice in To do -> it becomes open (€2,000).
    // 3. Click *Pays an invoice* on the deposit bank line -> invoice appears showing €500 of €2,000 · €1,500 stays open.
    // 4. One tap drafts the part payment into *Ready to book* with origin subtitle and unseen_account note.
    // 5. Book the deposit draft in *Ready to book* -> deposit line is booked!
    let invoiceBooked = false;
    let depositDraft: FinanceProposal | null = null;
    let depositBooked = false;

    const depositLine: FinanceBankLine = {
      id: 'fbn_deposit_1',
      administrationId: 'fad_fxholding',
      bankAccountId: 'fbk_fxholding',
      statementId: 'fsm_fxholding',
      bookingDate: '2026-04-02',
      valueDate: '2026-04-02',
      amount: -50_000,
      currency: 'EUR',
      counterpartyName: 'Deposit Builder B.V.',
      counterpartyIban: null,
      description: 'Deposit 25%',
      endToEndId: null,
      status: 'new',
      proposalId: null,
      canPaysItem: true,
    };

    const invoiceProposal: FinanceProposal = {
      id: 'fpp_depinv',
      administrationId: 'fad_fxholding',
      dossierId: 'fds_depinv',
      bankLineId: null,
      kind: 'purchase',
      status: 'draft',
      version: 1,
      entryDate: '2026-04-10',
      description: 'Deposit Builder B.V. · DEP-2026-01',
      counterpartyId: 'fcp_builder',
      invoiceNumber: 'DEP-2026-01',
      lines: [
        {
          accountCode: '4000',
          debit: 200_000,
          credit: 0,
          description: 'Work',
          vatCode: null,
          vatRate: null,
          vatBase: null,
          sourceCurrency: null,
          sourceAmount: null,
          fxRate: null,
          fxSource: null,
          counterpartyId: 'fcp_builder',
          itemRef: null,
          documentId: null,
          bankLineId: null,
        },
        {
          accountCode: '1600',
          debit: 0,
          credit: 200_000,
          description: 'Payable',
          vatCode: null,
          vatRate: null,
          vatBase: null,
          sourceCurrency: null,
          sourceAmount: null,
          fxRate: null,
          fxSource: null,
          counterpartyId: 'fcp_builder',
          itemRef: 'fcp_builder:DEP-2026-01',
          documentId: null,
          bankLineId: null,
        },
      ],
      madeBy: 'rule',
      origin: null,
      edited: false,
      lookReasons: [],
      refuses: false,
      problems: [],
      rejectReason: null,
      approvedAt: null,
      entryId: null,
      createdAt: '2026-04-10T09:00:00.000Z',
      updatedAt: '2026-04-10T09:00:00.000Z',
    };

    const overpaymentProposal: FinanceProposal = {
      ...invoiceProposal,
      id: 'fpp_overpay',
      dossierId: null,
      bankLineId: 'fbn_over1',
      kind: 'bank',
      origin: { kind: 'pays_item' },
      madeBy: 'person',
      problems: ['choose_account'],
      lookReasons: [{ code: 'overpayment_suspense' }],
    };

    open('/finance/todo', {
      protocolMinor: FINANCE_PAYS_ITEM_MINOR,
      answer: async (call, res) => {
        if (call.path.endsWith('/todo') && call.method === 'GET') {
          const group = call.url.searchParams.get('group');
          const readyItems: FinanceTodoList['items'] = [];
          if (!invoiceBooked) {
            readyItems.push({
              key: 'draft:fpp_depinv',
              group: 'ready',
              kind: 'draft',
              administrationId: 'fad_fxholding',
              date: '2026-04-10',
              question: null,
              dossier: {
                id: 'fds_depinv',
                administrationId: 'fad_fxholding',
                status: 'proposed',
                kind: 'purchase_invoice',
                counterpartyName: 'Deposit Builder B.V.',
                invoiceNumber: 'DEP-2026-01',
                issueDate: '2026-04-10',
                totalGross: 200_000,
                currency: 'EUR',
                openQuestions: 0,
                openReason: null,
                createdAt: '2026-04-10T09:00:00.000Z',
              },
              bankLine: null,
              proposal: invoiceProposal,
              difference: null,
              checksOk: true,
              suggestedAdministrationId: null,
              duplicateOf: null,
              related: null,
              draftAccount: { code: '4000', name: 'Project costs' },
            });
          }
          if (depositDraft && !depositBooked) {
            readyItems.push({
              key: `draft:${depositDraft.id}`,
              group: 'ready',
              kind: 'draft',
              administrationId: 'fad_fxholding',
              date: depositLine.bookingDate,
              question: null,
              dossier: null,
              bankLine: {
                ...depositLine,
                status: 'proposed',
                proposalId: depositDraft.id,
                canPaysItem: false,
              },
              proposal: depositDraft,
              difference: null,
              checksOk: null,
              suggestedAdministrationId: null,
              duplicateOf: null,
              related: null,
              draftAccount: null,
            });
          }
          const choiceItems: FinanceTodoList['items'] =
            !depositDraft && !depositBooked
              ? [
                  {
                    key: `bank_line:${depositLine.id}`,
                    group: 'choice',
                    kind: 'bank_line',
                    administrationId: 'fad_fxholding',
                    date: depositLine.bookingDate,
                    question: null,
                    dossier: null,
                    bankLine: depositLine,
                    proposal: null,
                    difference: null,
                    checksOk: null,
                    suggestedAdministrationId: null,
                    duplicateOf: null,
                    related: null,
                  },
                ]
              : [];
          const lookItems: FinanceTodoList['items'] = [
            {
              key: 'draft:fpp_overpay',
              group: 'look',
              kind: 'draft',
              administrationId: 'fad_fxholding',
              date: '2026-04-09',
              question: null,
              dossier: null,
              bankLine: {
                ...depositLine,
                id: 'fbn_over1',
                counterpartyName: 'Overpaid Vendor',
                status: 'proposed',
                proposalId: 'fpp_overpay',
                canPaysItem: false,
              },
              proposal: overpaymentProposal,
              difference: null,
              checksOk: null,
              suggestedAdministrationId: null,
              duplicateOf: null,
              related: null,
            },
          ];
          const items = group === 'ready' ? readyItems : group === 'choice' ? choiceItems : lookItems;
          return jsonAnswer({
            items,
            nextCursor: null,
            counts: {
              ready: readyItems.length,
              choice: choiceItems.length,
              look: lookItems.length,
              reading: 0,
            },
          } satisfies FinanceTodoList);
        }
        if (call.path.endsWith('/proposals/fpp_depinv/approve') && call.method === 'POST') {
          invoiceBooked = true;
          return jsonAnswer({
            proposal: { ...invoiceProposal, status: 'posted', version: 2 },
            entry: {
              id: 'fen_depinv',
              administrationId: 'fad_fxholding',
              number: 99,
              entryDate: '2026-04-10',
              kind: 'purchase',
              description: invoiceProposal.description,
              reversesEntryId: null,
              reversedByEntryId: null,
              reason: null,
              proposalId: invoiceProposal.id,
              importId: null,
              createdAt: '2026-04-10T09:00:00.000Z',
              lines: [],
            },
          });
        }
        if (call.path.endsWith(`/bank/lines/${depositLine.id}/pay-items`) && call.method === 'GET') {
          const items: BankPayItemChoice[] = invoiceBooked
            ? [
                {
                  itemRef: 'fcp_builder:DEP-2026-01',
                  side: 'payable',
                  counterpartyId: 'fcp_builder',
                  counterpartyName: 'Deposit Builder B.V.',
                  invoiceNumber: 'DEP-2026-01',
                  dossierId: 'fds_depinv',
                  documentKind: 'purchase_invoice',
                  documentDate: '2026-04-10',
                  entryDate: '2026-04-10',
                  dueDate: '2026-05-10',
                  journalOpen: 200_000,
                  open: 200_000,
                  applied: 50_000,
                  overpayment: 0,
                  documentCount: 1,
                  takenByDraft: null,
                  lookReasons: [],
                  readyNotes: [{ code: 'unseen_account', side: 'payable', direction: 'to' }],
                },
              ]
            : [];
          return jsonAnswer({
            bankLineId: depositLine.id,
            currency: 'EUR',
            currentDraft: null,
            items,
            total: items.length,
          } satisfies FinanceBankPayItems);
        }
        if (call.path.endsWith(`/bank/lines/${depositLine.id}/pay-item`) && call.method === 'POST') {
          depositDraft = {
            ...invoiceProposal,
            id: 'fpp_deppay',
            dossierId: null,
            bankLineId: depositLine.id,
            kind: 'bank',
            entryDate: depositLine.bookingDate,
            madeBy: 'person',
            origin: { kind: 'pays_item' },
            edited: false,
            invoiceNumber: 'DEP-2026-01',
            lookReasons: [],
            readyNotes: [{ code: 'unseen_account', side: 'payable', direction: 'to' }],
            problems: [],
          };
          return jsonAnswer({
            line: { ...depositLine, status: 'proposed', proposalId: depositDraft.id, canPaysItem: false },
            proposal: depositDraft,
          });
        }
        if (call.path.endsWith('/proposals/fpp_deppay/approve') && call.method === 'POST' && depositDraft) {
          depositBooked = true;
          const approved = depositDraft;
          return jsonAnswer({
            proposal: { ...approved, status: 'posted', version: 2 },
            entry: {
              id: 'fen_deppay',
              administrationId: 'fad_fxholding',
              number: 100,
              entryDate: depositLine.bookingDate,
              kind: 'bank',
              description: approved.description,
              reversesEntryId: null,
              reversedByEntryId: null,
              reason: null,
              proposalId: approved.id,
              importId: null,
              createdAt: '2026-04-10T09:05:00.000Z',
              lines: [],
            },
          });
        }
        return res;
      },
    });

    // Step 1: overpayment draft is in Needs a look with overpayment_suspense text and Open (no Book).
    await waitFor(() => expect(document.querySelector('[data-todo-row="draft:fpp_overpay"]')).toBeTruthy());
    const overRow = document.querySelector('[data-todo-row="draft:fpp_overpay"]') as HTMLElement;
    expect(overRow.textContent).toContain('suspense');
    expect(overRow.querySelector('[data-todo-action="book"]')).toBeNull();

    // Step 2: deposit bank line waits in Your choice; opening Pays an invoice before the invoice is booked shows empty state.
    const depRow = await waitFor(() => {
      const el = document.querySelector('[data-todo-row="bank_line:fbn_deposit_1"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    await user.click(within(depRow).getByRole('button', { name: 'Pays an invoice' }));
    const emptyDialog = await screen.findByRole('dialog');
    await waitFor(() => expect(emptyDialog.querySelector('[data-pays-empty]')).toBeTruthy());
    await user.click(within(emptyDialog).getByRole('button', { name: 'Close' }));

    // Step 3: book the invoice in Ready to book.
    const invRow = document.querySelector('[data-todo-row="draft:fpp_depinv"]') as HTMLElement;
    await user.click(within(invRow).getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(document.querySelector('[data-todo-row="draft:fpp_depinv"]')).toBeNull());

    // Step 4: now tap Pays an invoice on the deposit line -> invoice appears with part-payment stays-open text -> one tap!
    const depRowAfter = document.querySelector('[data-todo-row="bank_line:fbn_deposit_1"]') as HTMLElement;
    await user.click(within(depRowAfter).getByRole('button', { name: 'Pays an invoice' }));
    const dialog = await screen.findByRole('dialog');
    const invBtn = await waitFor(() => {
      const el = dialog.querySelector('[data-pays-item="fcp_builder:DEP-2026-01"]');
      expect(el).toBeTruthy();
      return el as HTMLButtonElement;
    });
    expect(invBtn.querySelector('[data-pays-part]')?.textContent).toContain('1,500');
    await user.click(invBtn);

    // Step 5: deposit draft moves into Ready to book with origin subtitle and unseen_account note -> click Book!
    const readyDep = await waitFor(() => {
      const el = document.querySelector('[data-todo-row="draft:fpp_deppay"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(readyDep.textContent).toContain('DEP-2026-01');
    expect(readyDep.textContent).toContain('hasn’t used before');
    await user.click(within(readyDep).getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(document.querySelector('[data-todo-row="draft:fpp_deppay"]')).toBeNull());
  });
});

describe('the invoice To do points to', () => {
  it('comes first in the picker, the others after it as they were', () => {
    const items = [{ itemRef: 'cp_1:A' }, { itemRef: 'cp_1:B' }, { itemRef: 'cp_1:C' }];
    expect(chosenFirst(items, 'cp_1:B').map((i) => i.itemRef)).toEqual(['cp_1:B', 'cp_1:A', 'cp_1:C']);
    expect(chosenFirst(items, undefined)).toEqual(items);
    expect(chosenFirst(items, 'cp_1:gone')).toEqual(items);
  });
});
