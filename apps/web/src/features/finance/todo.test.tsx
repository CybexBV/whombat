/**
 * Finance's place against the fixture world (Whombat finance.md): To do's three sections in order with the box's
 * counts, Book all stopping at the first refusal, the answers in a row calling the right change, the header's one
 * business picker and its rules, the old tabs' addresses, and an older box's To do and Overview. Facts (which call,
 * which business, how many rows), not sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { burrow } from '@whombat/fixtures';
import { FINANCE_TODO_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

pinMockDate();

const FIN = `/burrows/${burrow.slug}/finance`;
const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';

function open(
  url: string,
  options: { protocolMinor?: number; refuse?: (call: RecordedCall) => boolean } = {},
) {
  const { fetch, calls } = recordingWorld({ finance: 'seeded' }, (call, res) =>
    options.refuse?.(call)
      ? jsonAnswer(
          {
            error: {
              code: 'conflict',
              message: 'proposal_problems',
              details: { code: 'proposal_problems', problems: ['unbalanced'] },
            },
          },
          409,
        )
      : res,
  );
  const app = renderApp(
    url,
    mockedServices(
      fetch,
      options.protocolMinor === undefined ? {} : { protocolMinor: options.protocolMinor },
    ),
  );
  return { app, calls };
}

const section = (name: string) => screen.findByRole('region', { name });
const rowsOf = (region: HTMLElement) => [...region.querySelectorAll<HTMLElement>('[data-todo-row]')];

describe('To do', () => {
  it('shows what waits in three sections by effort, with the box’s count on its tab', async () => {
    open('/finance/todo');
    const ready = await section('Ready to book');
    await waitFor(() => expect(rowsOf(ready).length).toBe(3));
    const choice = await section('Your choice');
    const look = await section('Needs a look');
    expect(rowsOf(choice).length).toBe(5);
    expect(rowsOf(look).length).toBe(8);
    const groups = [...document.querySelectorAll<HTMLElement>('[data-todo-group]')].map(
      (g) => g.dataset.todoGroup,
    );
    expect(groups).toEqual(['ready', 'choice', 'look']);
    const tab = document.querySelector('[data-finance-tab="todo"]') as HTMLElement;
    await waitFor(() => expect(tab.textContent).toContain('16'));
    // Each ready row has Book; a look row only Open.
    for (const row of rowsOf(ready)) expect(within(row).getByRole('button', { name: 'Book' })).toBeTruthy();
    for (const row of rowsOf(look)) expect(within(row).queryAllByRole('button').length).toBe(0);
    expect(within(ready).getByRole('button', { name: 'Book all 3' })).toBeTruthy();
  });

  it('books all shown in order and stops at the first the box refuses, naming it', async () => {
    const user = userEvent.setup();
    let approvals = 0;
    const { calls } = open('/finance/todo', {
      refuse: (call) => call.path.endsWith('/approve') && ++approvals === 2,
    });
    const ready = await section('Ready to book');
    await waitFor(() => expect(rowsOf(ready).length).toBe(3));
    const second = rowsOf(ready)[1] as HTMLElement;
    const name = within(second).getByRole('link').textContent ?? '';
    await user.click(within(ready).getByRole('button', { name: 'Book all 3' }));
    const stopped = await screen.findByRole('alert');
    expect(stopped.hasAttribute('data-book-all-stopped')).toBe(true);
    expect(stopped.textContent).toContain(name);
    // The third was never tried.
    expect(calls.filter((c) => c.path.endsWith('/approve')).length).toBe(2);
  });

  it('answers a choice in its row with the change it asks for', async () => {
    const user = userEvent.setup();
    const { calls } = open('/finance/todo');
    const choice = await section('Your choice');
    await waitFor(() => expect(rowsOf(choice).length).toBe(5));
    const row = (text: string) => rowsOf(choice).find((r) => r.textContent?.includes(text)) as HTMLElement;

    await user.click(within(row('AC-55120')).getByRole('button', { name: 'Voorbeeld Holding' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === `${FIN}/dossiers/fds_fxcloud/route`)?.body).toMatchObject({
        administrationId: HOLD,
      }),
    );

    // The business the evidence leans to is drawn as the suggested one.
    const print = within(row('Example Print')).getByRole('button', { name: 'Example Trading' });
    expect(print.getAttribute('data-business')).toBe(TRADE);
    expect(print.hasAttribute('data-suggested')).toBe(true);

    await user.click(within(row('-0398')).getByRole('button', { name: 'Yes, a copy' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === `${FIN}/dossiers/fds_fxdup/act`)?.body).toMatchObject({
        action: 'duplicate',
        of: 'fds_fxdupfirst',
      }),
    );

    await user.click(within(row('Example Trading B.V.')).getByRole('button', { name: 'Not to book' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path.startsWith(`${FIN}/bank/lines/`))?.body).toEqual({ action: 'ignore' }),
    );
  });

  it('leads a row’s title to the document’s page, saying it came from To do', async () => {
    const { app } = open('/finance/todo');
    const look = await section('Needs a look');
    const link = await within(look).findByRole('link', { name: /88123/ });
    await userEvent.setup().click(link);
    await waitFor(() => expect(app.location()).toBe('/finance/documents/fds_fxenergy?from=todo'));
  });
});

describe('the header', () => {
  const options = () =>
    [...(document.querySelector('[data-business-select]') as HTMLSelectElement).options].map((o) => o.value);

  it('offers every business and what waits for one on To do, without the waiting ones on the Overview', async () => {
    open('/finance/todo');
    await section('Ready to book');
    await waitFor(() => expect(options()).toEqual(['', 'staging', HOLD, TRADE]));
    await userEvent.setup().click(screen.getAllByRole('link', { name: 'Overview' })[0] as HTMLElement);
    await waitFor(() => expect(options()).toEqual(['', HOLD, TRADE]));
  });

  it('always shows one business on Reports, the list’s first without a choice', async () => {
    open('/finance/reports');
    await waitFor(() => expect(options()).toEqual([HOLD, TRADE]));
    expect((document.querySelector('[data-business-select]') as HTMLSelectElement).value).toBe(HOLD);
  });

  it('adds through one menu: documents, a bank statement or something else to import', async () => {
    const user = userEvent.setup();
    const { app } = open('/finance');
    await user.click(await screen.findByRole('button', { name: 'Add' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem').length).toBe(3);
    await user.click(within(menu).getByRole('menuitem', { name: 'A bank statement' }));
    await waitFor(() => expect(app.location()).toBe('/finance/import?kind=camt053'));
  });

  it('opens the Journal’s old address on Reports’ All bookings', async () => {
    const { app } = open(`/finance/journal?admin=${HOLD}`);
    await waitFor(() => expect(app.location()).toBe(`/finance/reports?admin=${HOLD}&report=bookings`));
  });
});

describe('the overview', () => {
  it('shows what waits in one bar and each business’s figures, each opening its page', async () => {
    open('/finance');
    const bar = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-finance-wait]');
      if (!el || el.dataset.financeWait === '0') throw new Error('not yet');
      return el;
    });
    expect(bar.dataset.financeWait).toBe('16');
    expect(within(bar).getByRole('link', { name: 'Start' }).getAttribute('href')).toBe('/finance/todo');
    const hold = document.querySelector(`[data-finance-business="${HOLD}"]`) as HTMLElement;
    await waitFor(() => expect(hold.querySelectorAll('[data-finance-tile]').length).toBe(4));
    expect(within(hold).getByText('€4,434.40')).toBeTruthy();
    const vat = hold.querySelector('[data-finance-tile="vat"]') as HTMLAnchorElement;
    // The tile's own period, so the return shows the figures the tile does.
    expect(vat.getAttribute('href')).toMatch(
      new RegExp(`^/finance/reports\\?admin=${HOLD}&report=vat&period=\\d{4}-`),
    );
    const trade = document.querySelector(`[data-finance-business="${TRADE}"]`) as HTMLElement;
    await waitFor(() => expect(within(trade).getByText(/€45\.00/)).toBeTruthy());
  });
});

describe('an older box', () => {
  const older = { protocolMinor: FINANCE_TODO_MINOR - 1 };

  it('shows its questions under To do', async () => {
    open('/finance/todo', older);
    await waitFor(() => expect(document.querySelector('[data-finance-questions]')).toBeTruthy());
    expect(document.querySelector('[data-finance-todo]')).toBeNull();
  });

  it('shows what waits per business on the Overview, without figures', async () => {
    open('/finance', older);
    const hold = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(`[data-finance-business="${HOLD}"]`);
      if (!el) throw new Error('not yet');
      return el;
    });
    expect(
      within(hold)
        .getByRole('link', { name: /Questions for you/ })
        .getAttribute('href'),
    ).toBe(`/finance/todo?admin=${HOLD}`);
    expect(document.querySelector('[data-finance-tile]')).toBeNull();
    expect(document.querySelector('[data-finance-wait]')).toBeNull();
  });
});
