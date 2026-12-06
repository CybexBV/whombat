/**
 * To do's supplier cards against the fixture world (session minor 90): one card per supplier and business with the
 * plain choices, *Something else…* and *Let my accountant decide* last; a suggestion from another business starts
 * selected but sends nothing; a choice sends what the card showed (the choice and its account) as expected, and the
 * card then shows the choice with *Change*; *Something else…* offers only accounts a supplier's invoice may take; an
 * older box shows no cards. Facts (which call, which body, which choices), not sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FINANCE_SUPPLIER_CHOICE_MINOR } from '@whombat/protocol/session';
import { beforeEach, describe, expect, it } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { openTodoFolds } from './todoTestKit';

pinMockDate();

const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';
const CLOUD = `${TRADE}:fcp_fxcloud`;

const cardOf = (key: string) => document.querySelector<HTMLElement>(`[data-supplier-card="${key}"]`);
const choicesOf = (card: HTMLElement) =>
  [...card.querySelectorAll('[data-supplier-choice]')].map((b) => b.getAttribute('data-supplier-choice'));
const effectOf = (card: HTMLElement) => card.querySelector('[data-supplier-effect]')?.textContent ?? '';
const choiceCalls = (calls: RecordedCall[]) => calls.filter((c) => c.path.endsWith('/choice'));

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
    expect(keys).toEqual([CLOUD, `${TRADE}:fcp_fxtelecom`, `${HOLD}:fcp_fxcloud`]);

    const cloud = cardOf(CLOUD) as HTMLElement;
    const choices = choicesOf(cloud);
    expect(choices).toContain('software');
    expect(choices.slice(-2)).toEqual(['other', 'for_accountant']);
    expect(cloud.textContent).toContain('24');
    // The payments of its invoices wait under the card, counted there.
    expect(cloud.textContent).toContain('3 payments wait for these');
    expect(cardOf(`${TRADE}:fcp_fxtelecom`)?.textContent).not.toContain('wait for these');
    const apply = within(cloud).getByRole('button', { name: 'Use this' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);

    // The choice made for this supplier elsewhere starts selected, with what it would do, and nothing is sent.
    const telecom = cardOf(`${TRADE}:fcp_fxtelecom`) as HTMLElement;
    expect(telecom.querySelector('[aria-pressed="true"]')?.getAttribute('data-supplier-choice')).toBe(
      'phone_internet',
    );
    expect(telecom.querySelector('[data-supplier-suggested]')).not.toBeNull();
    expect(effectOf(telecom)).toContain('Telephone and internet');
    expect(choiceCalls(calls)).toHaveLength(0);

    await user.click(within(cloud).getByRole('button', { name: 'Software' }));
    expect(effectOf(cloud)).toContain('24');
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
    await user.click(within(cardOf(CLOUD) as HTMLElement).getByRole('button', { name: 'Hosting' }));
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
    const select = (await within(cloud).findByRole('combobox', { name: 'Account' })) as HTMLSelectElement;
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
    const select = (await within(cloud).findByRole('combobox', { name: 'Account' })) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(1));
    const codes = [...select.options].map((o) => o.value);
    expect(codes).toContain('4300');
    // Suspense, bank and VAT accounts are booked by their role, never chosen for a supplier.
    for (const code of ['1990', '1100', '1520', '8000']) expect(codes).not.toContain(code);
    await user.selectOptions(select, '4300');
    expect(effectOf(cloud)).toContain('Energy');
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
      name: 'Account',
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

  it('shows no cards on an older box', async () => {
    const { fetch } = recordingWorld({ finance: 'seeded' });
    renderApp('/finance/todo', mockedServices(fetch, { protocolMinor: FINANCE_SUPPLIER_CHOICE_MINOR - 1 }));
    await waitFor(() => expect(document.querySelector('[data-todo-group="ready"]')).not.toBeNull());
    expect(document.querySelector('[data-todo-group="suppliers"]')).toBeNull();
  });
});
