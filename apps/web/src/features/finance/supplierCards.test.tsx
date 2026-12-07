/**
 * To do's supplier cards against the fixture world (session minor 90): one card per supplier and business with the
 * plain choices, *Something else…* and *Let my accountant decide* last; a suggestion folds the card to one line (from
 * session minor 108; before it the suggestion starts selected) and sends nothing until *Use*; a choice sends what the
 * card showed (the choice and its account) as expected, and the card then folds to the choice with *Change*; what a
 * choice does names its category, never an account number; *Something else…* offers only accounts a supplier's
 * invoice may take; *Check and use all* sends the suggestions left ticked in one call and names one that refuses, never
 * *Private*, which only its own open card uses, saying that the supplier's later invoices are left alone too; an older
 * box shows no cards. Facts (which call, which body, which choices), not sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FINANCE_DOCUMENT_GUESSES_MINOR, FINANCE_SUPPLIER_CHOICE_MINOR } from '@whombat/protocol/session';
import { beforeEach, describe, expect, it } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { openTodoFolds } from './todoTestKit';

pinMockDate();

const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';
const CLOUD = `${TRADE}:fcp_fxcloud`;
const TELECOM = `${TRADE}:fcp_fxtelecom`;

const cardOf = (key: string) => document.querySelector<HTMLElement>(`[data-supplier-card="${key}"]`);
const choicesOf = (card: HTMLElement) =>
  [...card.querySelectorAll('[data-supplier-choice]')].map((b) => b.getAttribute('data-supplier-choice'));
const effectOf = (card: HTMLElement) => card.querySelector('[data-supplier-effect]')?.textContent ?? '';
const choiceCalls = (calls: RecordedCall[]) => calls.filter((c) => c.path.endsWith('/choice'));
const useAllCalls = (calls: RecordedCall[]) =>
  calls.filter((c) => c.path.endsWith('/counterparties/choices'));
/** No account number shows where the owner reads what a choice does. */
const NUMBER = /\b\d{4}\b/;

// The owner opened To do's folded sections once on this browser.
beforeEach(() => openTodoFolds());

describe('supplier cards in To do', () => {
  it('offers the plain choices, and a choice teaches the supplier and can be changed', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingWorld({ finance: 'seeded' });
    renderApp('/finance/todo', mockedServices(fetch));
    const section = await screen.findByRole('region', { name: 'Suppliers' });
    const keys = [...section.querySelectorAll('[data-supplier-card]')].map((c) =>
      c.getAttribute('data-supplier-card'),
    );
    expect(keys).toEqual([CLOUD, TELECOM, `${HOLD}:fcp_fxcloud`]);

    const cloud = cardOf(CLOUD) as HTMLElement;
    const choices = choicesOf(cloud);
    expect(choices).toEqual(expect.arrayContaining(['software', 'car', 'bank_costs', 'private']));
    expect(choices.slice(-2)).toEqual(['other', 'for_accountant']);
    expect(cloud.textContent).toContain('24');
    // The payments of its invoices wait under the card, counted there.
    expect(cloud.textContent).toContain('3 payments wait for these');
    expect(cardOf(`${TRADE}:fcp_fxtelecom`)?.textContent).not.toContain('wait for these');
    const apply = within(cloud).getByRole('button', { name: 'Use this' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);

    // The choice made for this supplier elsewhere folds its card to one line with *Use*, and nothing is sent.
    const telecom = cardOf(TELECOM) as HTMLElement;
    expect(telecom.getAttribute('data-supplier-suggested')).toBe('phone_internet');
    expect(telecom.textContent).toContain('Phone and internet');
    expect(telecom.querySelector('[data-supplier-choice]')).toBeNull();
    expect(within(telecom).getByRole('button', { name: 'Use' })).toBeTruthy();
    expect(
      section.querySelector('[data-supplier-suggestions]')?.getAttribute('data-supplier-suggestions'),
    ).toBe('1');
    expect(choiceCalls(calls)).toHaveLength(0);

    await user.click(within(cloud).getByRole('button', { name: 'Software' }));
    expect(effectOf(cloud)).toContain('24');
    expect(effectOf(cloud)).toContain('Software');
    expect(effectOf(cloud)).not.toMatch(NUMBER);
    await user.click(apply);
    await waitFor(() => expect(choiceCalls(calls)).toHaveLength(1));
    expect(choiceCalls(calls)[0]).toMatchObject({
      method: 'POST',
      path: expect.stringContaining('/finance/counterparties/fcp_fxcloud/choice'),
      body: { administrationId: TRADE, choice: 'software', expected: null },
    });

    // The card shows the choice until something is booked with it, and Change sends the choice it showed.
    await waitFor(() => expect(cardOf(CLOUD)?.getAttribute('data-supplier-chosen')).toBe('software'));
    await user.click(within(cardOf(CLOUD) as HTMLElement).getByRole('button', { name: 'Change' }));
    await user.click(within(cardOf(CLOUD) as HTMLElement).getByRole('button', { name: /^Hosting/ }));
    await user.click(within(cardOf(CLOUD) as HTMLElement).getByRole('button', { name: 'Use this' }));
    await waitFor(() => expect(choiceCalls(calls)).toHaveLength(2));
    // The fixture chart has no software account yet: the card showed none.
    expect(choiceCalls(calls)[1]?.body).toEqual({
      administrationId: TRADE,
      choice: 'hosting',
      expected: { choice: 'software', accountCode: null },
    });
    // Hosting books on the same account as Software, so nothing was drafted again: the card says it saved the choice.
    expect(await screen.findByText('Choice saved.')).toBeTruthy();
  });

  it('leaves accounts closed on the days its invoices book on out of something else', async () => {
    const user = userEvent.setup();
    const { fetch } = recordingWorld({ finance: 'seeded' }, async (call, res) => {
      if (!call.path.endsWith(`/administrations/${TRADE}/accounts`)) return res;
      const chart = (await res.json()) as {
        accounts: { code: string; activeFrom: string | null; activeUntil: string | null }[];
      };
      for (const a of chart.accounts) {
        // Closed before the card's first day, and opened after it.
        if (a.code === '4500') a.activeUntil = '2026-06-30';
        if (a.code === '4120') a.activeFrom = '2026-08-01';
      }
      return jsonAnswer(chart);
    });
    renderApp('/finance/todo', mockedServices(fetch));
    await screen.findByRole('region', { name: 'Suppliers' });
    const cloud = cardOf(CLOUD) as HTMLElement;
    await user.click(within(cloud).getByRole('button', { name: 'Something else…' }));
    const select = (await within(cloud).findByRole('combobox', { name: 'Category' })) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(1));
    const codes = [...select.options].map((o) => o.value);
    expect(codes).toContain('4300');
    expect(codes).not.toContain('4500');
    expect(codes).not.toContain('4120');
  });

  it('offers only accounts a supplier’s invoice may take for something else, and sends the one picked', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingWorld({ finance: 'seeded' });
    renderApp('/finance/todo', mockedServices(fetch));
    await screen.findByRole('region', { name: 'Suppliers' });
    const cloud = cardOf(CLOUD) as HTMLElement;
    await user.click(within(cloud).getByRole('button', { name: 'Something else…' }));
    const select = (await within(cloud).findByRole('combobox', { name: 'Category' })) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(1));
    const codes = [...select.options].map((o) => o.value);
    expect(codes).toContain('4300');
    // The picker names the categories, not their numbers.
    expect([...select.options].some((o) => NUMBER.test(o.textContent ?? ''))).toBe(false);
    // Suspense, bank and VAT accounts are booked by their role, never chosen for a supplier.
    for (const code of ['1990', '1100', '1520', '8000']) expect(codes).not.toContain(code);
    await user.selectOptions(select, '4300');
    expect(effectOf(cloud)).toContain('Energy');
    expect(effectOf(cloud)).not.toMatch(NUMBER);
    await user.click(within(cloud).getByRole('button', { name: 'Use this' }));
    await waitFor(() => expect(choiceCalls(calls)).toHaveLength(1));
    expect(choiceCalls(calls)[0]?.body).toEqual({
      administrationId: TRADE,
      choice: 'other',
      expected: null,
      accountCode: '4300',
    });

    // Another account for something else sends the account the card showed, so another screen's change is seen.
    await waitFor(() => expect(cardOf(CLOUD)?.getAttribute('data-supplier-chosen')).toBe('other'));
    await user.click(within(cardOf(CLOUD) as HTMLElement).getByRole('button', { name: 'Change' }));
    const again = (await within(cardOf(CLOUD) as HTMLElement).findByRole('combobox', {
      name: 'Category',
    })) as HTMLSelectElement;
    await user.selectOptions(again, '4500');
    await user.click(within(cardOf(CLOUD) as HTMLElement).getByRole('button', { name: 'Use this' }));
    await waitFor(() => expect(choiceCalls(calls)).toHaveLength(2));
    expect(choiceCalls(calls)[1]?.body).toEqual({
      administrationId: TRADE,
      choice: 'other',
      expected: { choice: 'other', accountCode: '4300' },
      accountCode: '4500',
    });
  });

  it('says so when the card changed since it was shown', async () => {
    const user = userEvent.setup();
    const { fetch } = recordingWorld({ finance: 'seeded' }, (call, res) =>
      call.path.endsWith('/choice')
        ? jsonAnswer({ error: { code: 'conflict', message: 'stale', details: { code: 'stale' } } }, 409)
        : res,
    );
    renderApp('/finance/todo', mockedServices(fetch));
    await screen.findByRole('region', { name: 'Suppliers' });
    const cloud = cardOf(CLOUD) as HTMLElement;
    await user.click(within(cloud).getByRole('button', { name: 'Travel' }));
    await user.click(within(cloud).getByRole('button', { name: 'Use this' }));
    await waitFor(() => expect(cloud.querySelector('[data-supplier-error]')).not.toBeNull());
  });

  it('uses a suggestion in one press, and Something else opens every choice with none picked', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingWorld({ finance: 'seeded' });
    renderApp('/finance/todo', mockedServices(fetch));
    await screen.findByRole('region', { name: 'Suppliers' });
    await user.click(within(cardOf(TELECOM) as HTMLElement).getByRole('button', { name: 'Something else' }));
    const open = cardOf(TELECOM) as HTMLElement;
    expect(choicesOf(open)).toContain('phone_internet');
    expect(open.querySelector('[aria-pressed="true"]')).toBeNull();
    await user.click(within(open).getByRole('button', { name: 'Cancel' }));

    await user.click(within(cardOf(TELECOM) as HTMLElement).getByRole('button', { name: 'Use' }));
    await waitFor(() => expect(choiceCalls(calls)).toHaveLength(1));
    expect(choiceCalls(calls)[0]).toMatchObject({
      path: expect.stringContaining('/finance/counterparties/fcp_fxtelecom/choice'),
      body: { administrationId: TRADE, choice: 'phone_internet', expected: null },
    });
    // The card folds to the choice made, with Change.
    await waitFor(() => expect(cardOf(TELECOM)?.getAttribute('data-supplier-chosen')).toBe('phone_internet'));
    expect(within(cardOf(TELECOM) as HTMLElement).getByRole('button', { name: 'Change' })).toBeTruthy();
  });

  it('checks and uses all suggestions left ticked in one call, and names one that refuses', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingWorld(
      { finance: 'seeded', financeGuesses: true },
      async (call, res) => {
        if (!call.path.endsWith('/counterparties/choices')) return res;
        const done = (await res.json()) as { refused: unknown[] };
        // Another screen chose for the ads supplier meanwhile.
        done.refused.push({
          administrationId: TRADE,
          counterpartyId: 'fcp_fxads',
          code: 'stale',
          reason: null,
        });
        return jsonAnswer(done);
      },
    );
    renderApp('/finance/todo', mockedServices(fetch));
    const section = await screen.findByRole('region', { name: 'Suppliers' });
    // The folded section shows its first five cards: open all of them.
    await user.click(section.querySelector('[data-todo-fold-all]') as HTMLElement);
    // A supplier Whombat knows, a word on its invoices and another business's choice.
    const from = [...section.querySelectorAll('[data-supplier-from]')].map((e) =>
      e.getAttribute('data-supplier-from'),
    );
    expect(from).toEqual(expect.arrayContaining(['known_supplier', 'invoice_words', 'other_business']));
    expect(section.textContent).toContain('advertising');
    // The supermarket's Private isn't one of them: it is counted and listed nowhere but on its own card.
    expect(
      section.querySelector('[data-supplier-suggestions]')?.getAttribute('data-supplier-suggestions'),
    ).toBe('4');

    await user.click(within(section).getByRole('button', { name: 'Check and use all' }));
    const list = section.querySelector('[data-supplier-use-all]') as HTMLElement;
    const rows = [...list.querySelectorAll('[data-supplier-use]')].map((r) =>
      r.getAttribute('data-supplier-use'),
    );
    expect(rows).toHaveLength(4);
    expect(rows).not.toContain(`${TRADE}|fcp_fxsuper`);
    await user.click(within(list).getByRole('button', { name: 'Use 4 suggestions' }));
    await waitFor(() => expect(useAllCalls(calls)).toHaveLength(1));
    const body = useAllCalls(calls)[0]?.body as { choices: { counterpartyId: string; choice: string }[] };
    const sent = body.choices;
    expect(sent.map((c) => c.counterpartyId).sort()).toEqual(
      ['fcp_fxads', 'fcp_fxmobiel', 'fcp_fxtank', 'fcp_fxtelecom'].sort(),
    );
    expect(sent.find((c) => c.counterpartyId === 'fcp_fxtank')).toMatchObject({
      administrationId: HOLD,
      choice: 'car',
      expected: null,
    });
    expect(choiceCalls(calls)).toHaveLength(0);
    // The one refused is named.
    const refused = await waitFor(() => {
      const el = section.querySelector('[data-supplier-refused]');
      if (!el) throw new Error('not yet');
      return el;
    });
    expect(refused.textContent).toContain('Example Ads Ltd');
  });

  it('uses Private only on its own open card, which says what it does to later invoices too', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingWorld({ finance: 'seeded', financeGuesses: true });
    renderApp('/finance/todo', mockedServices(fetch));
    const section = await screen.findByRole('region', { name: 'Suppliers' });
    await user.click(section.querySelector('[data-todo-fold-all]') as HTMLElement);
    // Not folded to one line with a one-press Use: the whole card. Private only from the list of suppliers Whombat
    // knows is no advice: nothing picked, no reason line, and Use this waits for the owner's own pick.
    const shop = cardOf(`${TRADE}:fcp_fxsuper`) as HTMLElement;
    expect(within(shop).queryByRole('button', { name: 'Use' })).toBeNull();
    expect(shop.querySelector('[aria-pressed="true"]')).toBeNull();
    expect(shop.querySelector('[data-supplier-suggested]')).toBeNull();
    expect(within(shop).getByRole('button', { name: 'Use this' })).toHaveProperty('disabled', true);
    await user.click(shop.querySelector('[data-supplier-choice="private"]') as HTMLElement);
    // Picked: what it does now and to later invoices, said before the press.
    expect(effectOf(shop)).toContain('3');
    expect(effectOf(shop)).toContain('don’t name one of your businesses');
    expect(choiceCalls(calls)).toHaveLength(0);

    await user.click(within(shop).getByRole('button', { name: 'Use this' }));
    await waitFor(() => expect(choiceCalls(calls)).toHaveLength(1));
    // It sends back the invoices the card listed, each at the version it showed.
    const body = choiceCalls(calls)[0]?.body as {
      choice: string;
      dossiers: { id: string; version: number }[];
    };
    expect(body.choice).toBe('private');
    expect(body.dossiers).toHaveLength(3);
    for (const d of body.dossiers) expect(d.version).toBeGreaterThan(0);
    expect(useAllCalls(calls)).toHaveLength(0);
  });

  it('keeps the suggestion selected on the full card on a box before the one-line suggestions', async () => {
    const { fetch } = recordingWorld({ finance: 'seeded' });
    renderApp('/finance/todo', mockedServices(fetch, { protocolMinor: FINANCE_DOCUMENT_GUESSES_MINOR - 1 }));
    const section = await screen.findByRole('region', { name: 'Suppliers' });
    const telecom = cardOf(TELECOM) as HTMLElement;
    expect(telecom.querySelector('[aria-pressed="true"]')?.getAttribute('data-supplier-choice')).toBe(
      'phone_internet',
    );
    expect(section.querySelector('[data-supplier-check-all]')).toBeNull();
  });

  it('shows no cards on an older box', async () => {
    const { fetch } = recordingWorld({ finance: 'seeded' });
    renderApp('/finance/todo', mockedServices(fetch, { protocolMinor: FINANCE_SUPPLIER_CHOICE_MINOR - 1 }));
    await waitFor(() => expect(document.querySelector('[data-todo-group="ready"]')).not.toBeNull());
    expect(document.querySelector('[data-todo-group="suppliers"]')).toBeNull();
  });
});
