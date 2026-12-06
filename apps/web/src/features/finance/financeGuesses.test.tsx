/**
 * Answers for many at once and Whombat's reasons, against the fixture world (session minor 108): the receipts that ask
 * how they were paid as one card per business, answering the ticked ones in one call; *Business card* on a receipt's
 * own question and the owner's earlier answer first; “Which business?”'s reasons on a group and on a document, the
 * likely choice first; the receipt form's “How was it paid?”; and the VAT return's and the accountant's line on VAT that
 * is a guess. An older box shows none of it. Facts (which call, which body, which choice), not sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceDossier, FinanceItemAsk, FinanceReceiptGroup } from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { FINANCE_DOCUMENT_GUESSES_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { withReceiptGroups } from './ReceiptGroups';
import { itemAnswerActions } from './receiptModel';

pinMockDate();

const FIN = `/burrows/${burrow.slug}/finance`;
const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';
const OLDER = FINANCE_DOCUMENT_GUESSES_MINOR - 1;

function open(
  url: string,
  options: {
    minor?: number;
    groups?: boolean;
    answer?: (call: RecordedCall, res: Response) => Response | Promise<Response>;
  } = {},
) {
  const { fetch, calls } = recordingWorld(
    { finance: 'seeded', financeGuesses: true, ...(options.groups ? { financeGroups: true } : {}) },
    options.answer,
  );
  renderApp(url, mockedServices(fetch, options.minor === undefined ? {} : { protocolMinor: options.minor }));
  return calls;
}

const found = (selector: string) =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`no ${selector} yet`);
    return el;
  });

const ask = (over: Partial<FinanceItemAsk> = {}): FinanceItemAsk => ({
  itemRef: 'receipt:fds_a',
  dossierId: 'fds_a',
  documentKind: 'receipt',
  counterpartyName: 'Voorbeeld Winkel',
  invoiceNumber: null,
  documentDate: '2026-08-02',
  dueDate: null,
  open: 1210,
  currency: 'EUR',
  ownMoney: { role: 'current_account', accountCode: '1800', accountName: 'Current account' },
  ownMoneyBlocked: null,
  cashAccount: null,
  canNotReceipt: true,
  fuelVat: null,
  putOff: false,
  paidBy: null,
  ...over,
});

describe('the receipts’ card', () => {
  it('answers the ticked receipts in one call, each at the amount it showed', async () => {
    const user = userEvent.setup();
    const calls = open('/finance/todo');
    const card = await found(`[data-receipt-group="${TRADE}"]`);
    expect(card.querySelectorAll('[data-receipt-item]')).toHaveLength(3);
    // The fuel receipt says what own money does to its VAT.
    expect(card.querySelector('[data-receipt-fuel]')?.getAttribute('data-receipt-fuel')).toBe('1');

    await user.click(within(card).getByRole('button', { name: 'Show all 4' }));
    const park = card.querySelector('[data-receipt-item="fds_fxrg_park"]') as HTMLElement;
    await user.click(within(park).getByRole('checkbox'));
    expect(card.querySelector('[data-receipt-ticked]')?.getAttribute('data-receipt-ticked')).toBe('3');
    await user.click(within(card).getByRole('button', { name: 'Cash' }));

    await waitFor(() => expect(calls.filter((c) => c.path === `${FIN}/items/answers`)).toHaveLength(1));
    const body = calls.find((c) => c.path === `${FIN}/items/answers`)?.body as {
      answer: string;
      items: { administrationId: string; dossierId: string; itemRef: string; open: number }[];
    };
    expect(body.answer).toBe('cash');
    expect(body.items.map((i) => i.dossierId)).toEqual(['fds_fxrg_fuel', 'fds_fxrg_lunch', 'fds_fxrg_paper']);
    expect(body.items[0]).toMatchObject({ administrationId: TRADE, open: 6850 });
    // One receipt left asks on its own: the card goes.
    await waitFor(() => expect(document.querySelector('[data-receipt-group]')).toBeNull());
  });

  it('shows no card on an older box', async () => {
    open('/finance/todo', { minor: OLDER });
    await found('[data-todo-group="ready"]');
    expect(document.querySelector('[data-receipt-group]')).toBeNull();
  });

  it('counts each card as one choice', () => {
    const counts = { ready: 1, choice: 2, look: 0 } as Parameters<typeof withReceiptGroups>[0];
    const group = { administrationId: TRADE, count: 4, receipts: [ask(), ask()] } as FinanceReceiptGroup;
    expect(withReceiptGroups(counts, [group])).toMatchObject({ choice: 3 });
  });
});

describe('a receipt’s own question', () => {
  it('offers Business card first on a newer box, and the answer the owner gave first of all', () => {
    expect(itemAnswerActions(ask(), TRADE, true).map((a) => a.answer)[0]).toBe('card');
    expect(itemAnswerActions(ask(), TRADE).map((a) => a.answer)).not.toContain('card');
    expect(itemAnswerActions(ask({ said: 'cash' }), TRADE, true).map((a) => a.answer)[0]).toBe('cash');
    // An invoice isn't paid by card here: its own question stays as it was.
    const invoice = ask({ documentKind: 'purchase_invoice', canNotReceipt: false });
    expect(itemAnswerActions(invoice, TRADE, true).map((a) => a.answer)).not.toContain('card');
  });
});

describe('“Which business?” says why', () => {
  it('lists the reasons on a group, the likely business first', async () => {
    open('/finance/todo', { groups: true });
    const shop = await found('[data-business-group="supplier:fcp_fxExampleWebshopBV"]');
    const why = [...shop.querySelectorAll<HTMLElement>('[data-group-why]')].map((p) => p.dataset.groupWhy);
    expect(why).toEqual([TRADE, HOLD]);
    expect(shop.querySelector('[data-group-business]')?.getAttribute('data-group-business')).toBe(TRADE);
    // Its reasons say who paid it: the older paid line isn't shown beside them.
    expect(shop.querySelector('[data-group-paid]')).toBeNull();
    const sam = await found('[data-business-group^="addressee:"]');
    expect(sam.querySelector('[data-group-why="private"]')).not.toBeNull();
  });

  it('gives each choice on a document its reasons and outlines the likely one', async () => {
    // Its supplier's earlier invoices went to Holding only: Holding is likely.
    open('/finance/documents/fds_fxprint');
    const likely = await found('[data-likely]');
    expect(likely.querySelector(`[data-why-for="${HOLD}"]`)).not.toBeNull();
    expect(document.querySelectorAll('[data-likely]')).toHaveLength(1);
  });

  it('outlines none when the reasons point both ways', async () => {
    open('/finance/documents/fds_fxcloud');
    await found(`[data-why-for="${TRADE}"]`);
    expect(document.querySelector(`[data-why-for="${HOLD}"]`)).not.toBeNull();
    expect(document.querySelector('[data-likely]')).toBeNull();
  });

  it('gives no reasons on an older box', async () => {
    open('/finance/documents/fds_fxprint', { minor: OLDER });
    await found('[data-finance-ask]');
    expect(document.querySelector('[data-why-for]')).toBeNull();
  });
});

describe('the receipt form', () => {
  /** `fds_fxenergy` as a receipt in Holding waiting to be typed. */
  const asReceipt = async (call: RecordedCall, res: Response) => {
    if (call.method !== 'GET' || !call.path.endsWith('/dossiers/fds_fxenergy')) return res;
    const body = (await res.json()) as { dossier: FinanceDossier };
    return jsonAnswer({
      ...body,
      dossier: {
        ...body.dossier,
        administrationId: HOLD,
        kind: 'receipt',
        status: 'needs_review',
        proposalId: null,
        fields: { ...body.dossier.fields, documentType: 'receipt' },
      },
    });
  };

  it('asks how it was paid and sends the answer with the receipt', async () => {
    const user = userEvent.setup();
    const calls = open('/finance/documents/fds_fxenergy', { answer: asReceipt });
    await user.click(await found('[data-type-receipt]'));
    const paid = await found('[data-receipt-paid-with]');
    expect(paid.dataset.receiptPaidWith).toBe('unknown');
    await user.click(within(paid).getByRole('button', { name: 'Business card' }));
    await user.click(screen.getByRole('button', { name: 'Save receipt' }));
    await waitFor(() => expect(calls.filter((c) => c.path === `${FIN}/receipts`)).toHaveLength(1));
    expect(calls.find((c) => c.path === `${FIN}/receipts`)?.body).toMatchObject({
      receipt: { paidWith: 'card' },
    });
  });

  it('doesn’t ask on an older box', async () => {
    const user = userEvent.setup();
    open('/finance/documents/fds_fxenergy', { answer: asReceipt, minor: OLDER });
    await user.click(await found('[data-type-receipt]'));
    await found('[data-receipt-form]');
    expect(document.querySelector('[data-receipt-paid-with]')).toBeNull();
  });
});

describe('VAT that is a guess', () => {
  it('says how many bookings’ VAT is a guess on the VAT return', async () => {
    open(`/finance/reports?admin=${TRADE}&report=vat`);
    expect((await found('[data-vat-guesses]')).dataset.vatGuesses).toBe('2');
  });

  it('marks them on the accountant’s list', async () => {
    open(`/finance/reports?admin=${TRADE}&report=accountant`, {
      answer: async (call, res) => {
        if (!call.path.endsWith('/reports/accountant')) return res;
        const report = (await res.json()) as { items: unknown[] };
        return jsonAnswer({
          ...report,
          vatGuesses: 1,
          items: [
            {
              kind: 'suspense_open',
              entryId: 'fen_fxguess',
              entryNumber: 41,
              entryDate: '2026-08-04',
              bankLineId: null,
              accountCode: '1990',
              accountName: 'To sort out',
              debit: 12100,
              credit: 0,
              counterpartyName: 'Example Cloud Ltd',
              description: 'Example Cloud Ltd',
              answer: 'for_accountant',
              isFallback: false,
              vatGuess: true,
            },
          ],
        });
      },
    });
    expect((await found('[data-acct-vat-guesses]')).dataset.acctVatGuesses).toBe('1');
    expect(document.querySelector('[data-acct-kind="suspense_open"]')?.textContent).toContain(
      'VAT is a guess',
    );
  });
});
