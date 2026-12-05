/**
 * Finance's place against the fixture world (Whombat finance.md): To do's three sections in order with the box's
 * counts, Book all stopping at the first refusal, the answers in a row calling the right change, the header's one
 * business picker and its rules, the old tabs' addresses, and an older box's To do and Overview. Facts (which call,
 * which business, how many rows), not sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { burrow } from '@whombat/fixtures';
import { FINANCE_GUARDS_MINOR, FINANCE_TODO_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

pinMockDate();

const FIN = `/burrows/${burrow.slug}/finance`;
const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';

function open(
  url: string,
  options: {
    protocolMinor?: number;
    refuse?: (call: RecordedCall) => boolean;
    before?: (call: RecordedCall) => Response | undefined;
  } = {},
) {
  if (options.before) {
    const world = createWebFixtureFetch({ finance: 'seeded' });
    const calls: RecordedCall[] = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlObj = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
      const req = input instanceof Request ? input : new Request(urlObj, init);
      const path = urlObj.pathname.replace('/api/v1', '');
      const text = req.method === 'GET' ? '' : await req.clone().text();
      const call: RecordedCall = { method: req.method, path, body: text ? JSON.parse(text) : undefined };
      if (req.method !== 'GET') calls.push(call);
      const early = options.before?.(call);
      if (early) return early;
      return world(req);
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
    const choice = await section('Questions for you');
    const look = await section('Needs a look');
    expect(rowsOf(choice).length).toBe(5);
    // Two payments wait under the invoice each pays, so they aren't rows of their own.
    expect(rowsOf(look).length).toBe(6);
    const groups = [...document.querySelectorAll<HTMLElement>('[data-todo-group]')].map(
      (g) => g.dataset.todoGroup,
    );
    // The fixture world's bank link needs the owner too: its section comes first, then what is missing from the books,
    // the next VAT returns and the suppliers' cards.
    expect(groups).toEqual(['bank_link', 'setup', 'vat_return', 'suppliers', 'ready', 'choice', 'look']);
    const tab = document.querySelector('[data-finance-tab="todo"]') as HTMLElement;
    // The box's 14 and the fixture world's three supplier cards, one choice each.
    await waitFor(() => expect(tab.textContent).toContain('17'));
    // Each ready row has Book; a look row Open, and a document that may be no invoice also Not an invoice.
    for (const row of rowsOf(ready)) expect(within(row).getByRole('button', { name: 'Book' })).toBeTruthy();
    const lookButtons = rowsOf(look).flatMap((row) => within(row).queryAllByRole('button'));
    expect(lookButtons.length).toBeGreaterThan(0);
    for (const b of lookButtons) expect(b.textContent).toBe('Not an invoice');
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

  it('sends one pressId per Book all press, skips needs_look showing its reason on that row, and stops on look_timeout', async () => {
    const user = userEvent.setup();
    let approvals = 0;
    const { calls } = open('/finance/todo', {
      before: (call) => {
        if (!call.path.endsWith('/approve')) return undefined;
        approvals += 1;
        if (approvals === 1) {
          return jsonAnswer(
            {
              error: {
                code: 'conflict',
                message: 'needs_look',
                details: {
                  code: 'needs_look',
                  reason: {
                    code: 'other_counterparty_iban',
                    counterpartyId: 'fcp_x',
                    counterpartyName: 'Other BV',
                  },
                  reasons: [
                    {
                      code: 'other_counterparty_iban',
                      counterpartyId: 'fcp_x',
                      counterpartyName: 'Other BV',
                    },
                  ],
                },
              },
            },
            409,
          );
        }
        if (approvals === 3) {
          return jsonAnswer(
            { error: { code: 'unavailable', message: 'timeout', details: { code: 'look_timeout' } } },
            503,
          );
        }
        return undefined;
      },
    });
    const ready = await section('Ready to book');
    await waitFor(() => expect(rowsOf(ready).length).toBe(3));
    const firstKey = rowsOf(ready)[0]?.dataset.todoRow;
    await user.click(within(ready).getByRole('button', { name: 'Book all 3' }));

    // Stopped at #3 (look_timeout), while #1 (needs_look) was skipped and #2 succeeded.
    const stopped = await screen.findByRole('alert');
    expect(stopped.hasAttribute('data-book-all-stopped')).toBe(true);
    const firstRow = document.querySelector(`[data-todo-row="${firstKey}"]`) as HTMLElement;
    expect(firstRow.querySelector('[data-todo-skipped]')?.textContent).toContain('Other BV');

    const sent = calls.filter((c) => c.path.endsWith('/approve'));
    expect(sent.length).toBe(3);
    const pressIds = sent.map((c) => (c.body as { bookAll?: { pressId?: string } })?.bookAll?.pressId);
    expect(pressIds[0]).toBeTruthy();
    expect(new Set(pressIds).size).toBe(1);
    // At minor 36+, To do reads no charts for drafts.
    expect(calls.filter((c) => c.path.includes('/accounts'))).toEqual([]);
  });

  it('skips a draft an earlier booking of the same run made again, and carries on', async () => {
    const user = userEvent.setup();
    let approvals = 0;
    const { calls } = open('/finance/todo', {
      before: (call) => {
        if (!call.path.endsWith('/approve')) return undefined;
        approvals += 1;
        if (approvals !== 2) return undefined;
        return jsonAnswer(
          {
            error: {
              code: 'conflict',
              message: 'draft_outdated',
              details: { code: 'draft_outdated' },
            },
          },
          409,
        );
      },
    });
    const ready = await section('Ready to book');
    await waitFor(() => expect(rowsOf(ready).length).toBe(3));
    const secondKey = rowsOf(ready)[1]?.dataset.todoRow;
    await user.click(within(ready).getByRole('button', { name: 'Book all 3' }));
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/approve')).length).toBe(3));
    const second = document.querySelector(`[data-todo-row="${secondKey}"]`) as HTMLElement;
    await waitFor(() => expect(second.querySelector('[data-todo-skipped]')).toBeTruthy());
    expect(document.querySelector('[data-book-all-stopped]')).toBeNull();
  });

  it('omits bookAll and expectedDraft below minor 36, and sends expectedDraft: null from minor 36', async () => {
    const user = userEvent.setup();
    const older = open('/finance/todo', { protocolMinor: FINANCE_GUARDS_MINOR - 1 });
    const readyOld = await section('Ready to book');
    await waitFor(() => expect(rowsOf(readyOld).length).toBe(3));
    await user.click(within(readyOld).getByRole('button', { name: 'Book all 3' }));
    await waitFor(() => expect(older.calls.filter((c) => c.path.endsWith('/approve')).length).toBe(3));
    for (const c of older.calls.filter((x) => x.path.endsWith('/approve'))) {
      expect((c.body as Record<string, unknown>).bookAll).toBeUndefined();
    }
    older.app.unmount();

    const current = open('/finance/todo', { protocolMinor: FINANCE_GUARDS_MINOR });
    const choice = await section('Questions for you');
    await waitFor(() => expect(rowsOf(choice).length).toBe(5));
    const bankRow = rowsOf(choice).find((r) =>
      r.textContent?.includes('Example Trading B.V.'),
    ) as HTMLElement;
    await user.click(within(bankRow).getByRole('button', { name: 'Make a booking' }));
    await waitFor(() =>
      expect(current.calls.find((c) => c.path.startsWith(`${FIN}/bank/lines/`))?.body).toEqual({
        action: 'propose',
        expectedDraft: null,
      }),
    );
  });

  it('answers a choice in its row with the change it asks for', async () => {
    const user = userEvent.setup();
    const { calls } = open('/finance/todo');
    const choice = await section('Questions for you');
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

    // A payment nothing fits asks what it was for.
    expect(row('Example Trading B.V.').textContent).toContain('What was this for?');
    await user.click(within(row('Example Trading B.V.')).getByRole('button', { name: 'Not to book' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path.startsWith(`${FIN}/bank/lines/`))?.body).toEqual({ action: 'ignore' }),
    );

    // A document waiting for a business may be no invoice at all: its row puts it aside.
    await user.click(within(row('Example Print')).getByRole('button', { name: 'Not an invoice' }));
    await waitFor(() =>
      expect(
        calls.find(
          (c) => c.path.endsWith('/act') && (c.body as { action?: string })?.action === 'not_invoice',
        ),
      ).toBeTruthy(),
    );
  });

  it('leads a row’s title to the document’s page, saying it came from To do', async () => {
    const { app } = open('/finance/todo');
    const look = await section('Needs a look');
    const link = await within(look).findByRole('link', { name: /88123/ });
    await userEvent.setup().click(link);
    await waitFor(() => expect(app.location()).toBe('/finance/documents/fds_fxenergy?from=todo'));
  });

  it('clears the same-supplier offer when the business or filter search params change', async () => {
    const user = userEvent.setup();
    const offer = {
      counterpartyId: 'fcp_fxprint',
      name: 'Example Print B.V.',
      answer: { to: 'business', administrationId: HOLD },
      dossierIds: Array.from({ length: 6 }, (_, i) => `fds_fxsame${i}`),
      waiting: 6,
    };
    const { fetch } = recordingWorld({ finance: 'seeded' }, async (call, res) => {
      if (call.method === 'POST' && call.path.endsWith('/route')) {
        return jsonAnswer({ ...(await res.json()), sameSupplier: offer });
      }
      return res;
    });
    renderApp('/finance/todo?reason=choose_administration', mockedServices(fetch));

    const choice = await section('Questions for you');
    const routeBtn = await waitFor(() => {
      const btn = choice.querySelector<HTMLButtonElement>('[data-todo-action="route"]');
      if (!btn) throw new Error('no route button yet');
      return btn;
    });
    await user.click(routeBtn);
    await waitFor(() => expect(document.querySelector('[data-same-supplier]')).not.toBeNull());

    // Clearing the reason filter clears the same-supplier offer.
    await user.click(
      document.querySelector('[data-todo-only="choose_administration"] button') as HTMLElement,
    );
    await waitFor(() => expect(document.querySelector('[data-same-supplier]')).toBeNull());

    // Answering another row shows the offer again; switching the business selector clears it too, and switching back
    // keeps it cleared.
    const nextBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-todo-action="route"]');
      if (!btn) throw new Error('no second route button yet');
      return btn;
    });
    await user.click(nextBtn);
    await waitFor(() => expect(document.querySelector('[data-same-supplier]')).not.toBeNull());
    const select = document.querySelector<HTMLSelectElement>('[data-business-select]') as HTMLSelectElement;
    await user.selectOptions(select, HOLD);
    await waitFor(() => expect(document.querySelector('[data-same-supplier]')).toBeNull());
    await user.selectOptions(select, '');
    expect(document.querySelector('[data-same-supplier]')).toBeNull();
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
    // The box's 14 and the fixture world's three supplier cards, one choice each.
    expect(bar.dataset.financeWait).toBe('17');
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
