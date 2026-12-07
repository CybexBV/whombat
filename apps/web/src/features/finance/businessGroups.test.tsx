/**
 * “Which business?” in groups and the payment as evidence (Whombat finance.md): To do's cards from the box's
 * `businessGroups` (addressed to one person first, then one supplier), each business and *Private* answering the ticked
 * invoices at the versions shown, the business that paid first, nothing on an older box; the document's business card
 * with the payment and, for a conflict, which business each buyer detail points to; *Private* while choosing another
 * for an invoice in a business, and on Whombat's own draft only. Facts (which call, which body, which business), not
 * sentences.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceBusinessGroup } from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { FINANCE_BUSINESS_GROUPS_MINOR } from '@whombat/protocol/session';
import { beforeEach, describe, expect, it } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { withBusinessGroups } from './BusinessGroups';
import { openTodoFolds } from './todoTestKit';
import { buyerPointers, groupSuppliers, paidByBusiness } from './whichBusinessModel';

pinMockDate();

const FIN = `/burrows/${burrow.slug}/finance`;
const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';
const SAM = 'addressee:sam de vries|1234AB 12';

function open(
  url: string,
  options: {
    minor?: number;
    answer?: (call: RecordedCall, res: Response) => Response | Promise<Response>;
  } = {},
) {
  const { fetch, calls } = recordingWorld({ finance: 'seeded', financeGroups: true }, options.answer);
  renderApp(url, mockedServices(fetch, options.minor === undefined ? {} : { protocolMinor: options.minor }));
  return { calls, groupCalls: () => calls.filter((c) => c.path === `${FIN}/dossiers/answer-group`) };
}

const rowsText = () =>
  [...document.querySelectorAll<HTMLElement>('[data-todo-row]')].map((r) => r.textContent ?? '').join('\n');

const cardOf = (key: string) =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(`[data-business-group="${key}"]`);
    if (!el) throw new Error(`no group ${key} yet`);
    return el;
  });

// The owner opened To do's folded sections once on this browser.
beforeEach(() => openTodoFolds());

describe('To do’s “Which business?” groups', () => {
  it('shows a card for the person’s invoices first, then the supplier’s, the paying business first', async () => {
    open('/finance/todo');
    const sam = await cardOf(SAM);
    const shop = await cardOf('supplier:fcp_fxExampleWebshopBV');
    const cards = [...document.querySelectorAll<HTMLElement>('[data-business-group]')];
    expect(cards.map((c) => c.dataset.groupBy)).toEqual(['addressee', 'supplier']);
    expect(sam.querySelectorAll('[data-group-item]')).toHaveLength(3);
    expect(sam.textContent).toContain('Sam de Vries');
    // Each business answers it, and Private; the business whose account paid the webshop comes first.
    expect(
      [...sam.querySelectorAll<HTMLElement>('[data-group-business]')].map((b) => b.dataset.groupBusiness),
    ).toEqual([TRADE, HOLD]);
    const shopBusinesses = [...shop.querySelectorAll<HTMLElement>('[data-group-business]')];
    expect(shopBusinesses.map((b) => b.dataset.groupBusiness)).toEqual([TRADE, HOLD]);
    expect(shop.querySelector('[data-group-paid]')?.getAttribute('data-group-paid')).toBe(TRADE);
    expect(sam.querySelector('[data-group-private]')).not.toBeNull();
    // The card stands for its questions: they leave the list.
    await screen.findByRole('region', { name: /Questions for you/ });
    expect(rowsText()).not.toContain('VS-24017');
  });

  it('ends the line naming its suppliers with one full stop, also after “B.V.”', async () => {
    open('/finance/todo');
    const sam = await cardOf(SAM);
    expect(sam.textContent).toContain('Water B.V.');
    expect(sam.textContent).not.toContain('B.V..');
  });

  it('answers the ticked invoices at the versions shown, leaving out the unticked one', async () => {
    const user = userEvent.setup();
    const { groupCalls } = open('/finance/todo');
    const sam = await cardOf(SAM);
    const listed = [...sam.querySelectorAll<HTMLElement>('[data-group-item]')].map(
      (li) => li.dataset.groupItem,
    );
    await user.click(within(sam).getByRole('button', { name: 'Leave some out' }));
    const boxes = within(sam).getAllByRole('checkbox');
    expect(boxes).toHaveLength(3);
    await user.click(boxes[2] as HTMLElement);
    expect(sam.querySelector('[data-group-ticked]')?.getAttribute('data-group-ticked')).toBe('2');
    await user.click(sam.querySelector<HTMLElement>(`[data-group-business="${HOLD}"]`) as HTMLElement);
    await waitFor(() => expect(groupCalls()).toHaveLength(1));
    expect(groupCalls()[0]?.body).toEqual({
      by: 'addressee',
      key: SAM,
      answer: { to: 'business', administrationId: HOLD },
      dossiers: listed.slice(0, 2).map((id) => ({ id, version: 1 })),
    });
    // One is left of the person's: no group of one.
    await waitFor(() => expect(document.querySelector(`[data-business-group="${SAM}"]`)).toBeNull());
  });

  it('says Private for the supplier’s whole lot in one call', async () => {
    const user = userEvent.setup();
    const { groupCalls } = open('/finance/todo');
    const shop = await cardOf('supplier:fcp_fxExampleWebshopBV');
    await user.click(shop.querySelector<HTMLElement>('[data-group-private]') as HTMLElement);
    await waitFor(() => expect(groupCalls()).toHaveLength(1));
    expect(groupCalls()[0]?.body).toMatchObject({
      by: 'supplier',
      key: 'supplier:fcp_fxExampleWebshopBV',
      answer: { to: 'private' },
    });
    expect((groupCalls()[0]?.body as { dossiers?: unknown[] } | undefined)?.dossiers).toHaveLength(2);
  });

  it('keeps the card and says why when the box refuses', async () => {
    const user = userEvent.setup();
    open('/finance/todo', {
      answer: (call, res) =>
        call.path.endsWith('/answer-group')
          ? jsonAnswer({ error: { code: 'not_found', message: 'Not here.' } }, 404)
          : res,
    });
    const sam = await cardOf(SAM);
    await user.click(sam.querySelector<HTMLElement>('[data-group-private]') as HTMLElement);
    await waitFor(() => expect(sam.querySelector('[data-group-error]')).not.toBeNull());
  });

  it('stands for its questions beside that question’s own filter too: each invoice once, on its card', async () => {
    open('/finance/todo?reason=choose_administration');
    await cardOf(SAM);
    // A question in no group is a row there; one on the card isn't a row as well.
    await waitFor(() => expect(rowsText()).toContain('AC-55120'));
    expect(rowsText()).not.toContain('VS-24017');
  });

  it('adds each card to To do’s choices, as the box leaves its questions out', () => {
    const group = (): FinanceBusinessGroup => ({
      by: 'supplier',
      key: 'supplier:fcp_x',
      name: 'Voorbeeld Stroom B.V.',
      dossiers: [],
      waiting: 2,
    });
    const counts = { ready: 1, choice: 2, look: 3, reading: 0 };
    expect(withBusinessGroups(counts, [group(), group()])).toEqual({ ...counts, choice: 4 });
    expect(withBusinessGroups(counts, [])).toBe(counts);
    expect(withBusinessGroups(null, [group()])).toBeNull();
  });

  it('shows no card on an older box', async () => {
    open('/finance/todo', { minor: FINANCE_BUSINESS_GROUPS_MINOR - 1 });
    await screen.findByRole('region', { name: /Questions for you/ });
    expect(document.querySelector('[data-business-groups]')).toBeNull();
  });
});

describe('the document’s business card', () => {
  const askCard = () =>
    waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-finance-ask]');
      if (!el) throw new Error('no question yet');
      return el;
    });

  it('names the payment and which business each buyer detail points to, the payer first', async () => {
    open('/finance/documents/fds_fxshop1');
    const ask = await askCard();
    await waitFor(() => expect(ask.querySelector('[data-paid-from]')).not.toBeNull());
    expect(ask.querySelector('[data-paid-from]')?.getAttribute('data-paid-from')).toBe(TRADE);
    const pointers = [...ask.querySelectorAll<HTMLElement>('[data-buyer-field]')].map((li) => [
      li.dataset.buyerField,
      li.dataset.pointsTo,
    ]);
    expect(pointers).toEqual([
      ['name', HOLD],
      ['vatId', TRADE],
    ]);
    const options = within(ask).getAllByRole('radio');
    expect(options[0]?.closest('label')?.textContent).toContain('Example Trading B.V.');
  });

  it('shows no payment on an older box', async () => {
    open('/finance/documents/fds_fxshop1', { minor: FINANCE_BUSINESS_GROUPS_MINOR - 1 });
    const ask = await askCard();
    await within(ask).findAllByRole('radio');
    expect(ask.querySelector('[data-paid-from]')).toBeNull();
  });

  it('offers Private when choosing another for an invoice in a business', async () => {
    const user = userEvent.setup();
    const { calls } = open('/finance/documents/fds_fxenergy');
    await user.click(await screen.findByRole('button', { name: 'Choose another' }));
    const ask = await askCard();
    await user.click(within(ask).getByRole('radio', { name: /Private, not for a business/ }));
    await user.click(within(ask).getByRole('button', { name: 'Choose' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === `${FIN}/dossiers/fds_fxenergy/act`)?.body).toMatchObject({
        action: 'private',
      }),
    );
  });

  it('says what Private does to later mail whenever it marks the supplier, also when choosing another', async () => {
    const user = userEvent.setup();
    // The box knows the energy supplier; the second time the document is a sale, whose Private marks nobody.
    let kind = 'purchase_invoice';
    const answer = async (call: RecordedCall, res: Response) => {
      if (call.method !== 'GET' || call.path !== `${FIN}/dossiers/fds_fxenergy`) return res;
      const body = (await res.clone().json()) as { dossier: { counterpartyId: string | null; kind: string } };
      return jsonAnswer({ ...body, dossier: { ...body.dossier, counterpartyId: 'fcp_fxenergy', kind } });
    };
    open('/finance/documents/fds_fxenergy', { answer });
    await user.click(await screen.findByRole('button', { name: 'Choose another' }));
    let ask = await askCard();
    let choice = within(ask)
      .getByRole('radio', { name: /Private, not for a business/ })
      .closest('label');
    expect(choice?.querySelector('[data-private-leaves]')).not.toBeNull();
    expect(choice?.querySelector('[data-private-later]')).not.toBeNull();
    cleanup();
    kind = 'sales_invoice';
    open('/finance/documents/fds_fxenergy', { answer });
    await user.click(await screen.findByRole('button', { name: 'Choose another' }));
    ask = await askCard();
    choice = within(ask)
      .getByRole('radio', { name: /Private, not for a business/ })
      .closest('label');
    expect(choice?.querySelector('[data-private-leaves]')).not.toBeNull();
    expect(choice?.querySelector('[data-private-later]')).toBeNull();
  });

  it('offers no Private there on an older box', async () => {
    const user = userEvent.setup();
    open('/finance/documents/fds_fxenergy', { minor: FINANCE_BUSINESS_GROUPS_MINOR - 1 });
    await user.click(await screen.findByRole('button', { name: 'Choose another' }));
    const ask = await askCard();
    expect(within(ask).queryByRole('radio', { name: /Private, not for a business/ })).toBeNull();
  });

  it('offers Private beside Whombat’s own draft, never beside the assistant’s', async () => {
    const user = userEvent.setup();
    let madeBy = 'assistant';
    const answer = async (call: RecordedCall, res: Response) => {
      if (call.method !== 'GET' || !call.path.includes('/proposals/')) return res;
      const body = (await res.clone().json()) as { proposal?: { madeBy: string } };
      if (body.proposal) body.proposal.madeBy = madeBy;
      return jsonAnswer(body);
    };
    open('/finance/documents/fds_fxcafe', { answer });
    await user.click(await screen.findByRole('button', { name: 'Choose another' }));
    let ask = await askCard();
    expect(within(ask).queryByRole('radio', { name: /Private, not for a business/ })).toBeNull();
    cleanup();
    madeBy = 'rule';
    open('/finance/documents/fds_fxcafe', { answer });
    await user.click(await screen.findByRole('button', { name: 'Choose another' }));
    ask = await askCard();
    await within(ask).findByRole('radio', { name: /Private, not for a business/ });
  });
});

describe('what the cards are worked out from', () => {
  const dossier = (id: string, supplierName: string | null, paid: string | null) => ({
    id,
    version: 1,
    counterpartyId: null,
    supplierName,
    invoiceNumber: null,
    issueDate: null,
    totalGross: null,
    currency: null,
    paidFromAdministrationId: paid,
  });

  it('counts the payments per business and the suppliers, most first', () => {
    const group = {
      dossiers: [
        dossier('a', 'Voorbeeld Water B.V.', HOLD),
        dossier('b', 'Voorbeeld Stroom B.V.', TRADE),
        dossier('c', 'Voorbeeld Stroom B.V.', TRADE),
        dossier('d', null, null),
      ],
    };
    expect(paidByBusiness(group)).toEqual([
      [TRADE, 2],
      [HOLD, 1],
    ]);
    expect(groupSuppliers(group)).toEqual(['Voorbeeld Stroom B.V.', 'Voorbeeld Water B.V.', null]);
  });

  it('points a buyer detail at no business when it is none of them', () => {
    const admins = [
      {
        id: HOLD,
        legalName: 'Voorbeeld Holding B.V.',
        tradeNames: [],
        formerNames: [],
        vatId: 'NL000099998B57',
        vatTaxNumber: null,
        registrationId: '12345678',
      },
    ];
    expect(
      buyerPointers(
        { name: 'VOORBEELD HOLDING BV', vatId: 'NL999999999B99', registrationId: '12345678' },
        admins,
      ),
    ).toEqual([
      { field: 'name', value: 'VOORBEELD HOLDING BV', administrationId: HOLD },
      { field: 'vatId', value: 'NL999999999B99', administrationId: null },
      { field: 'registrationId', value: '12345678', administrationId: HOLD },
    ]);
  });
});
