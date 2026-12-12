/**
 * The top of To do and the overview's bank tile against the fixture world (Whombat finance.md, “To do and the
 * overview”): what is missing from the books with one import each, *Later* and a way to leave it out for good, each business's
 * next VAT return with its filter (and only what books in that period beside it, or that nothing waits; no groups of
 * “Which business?”, and another business leaves it), a payment
 * waiting under its invoice's row, the cards' slot, the bank tile without statements, and an older box without any of
 * it. Facts (which rows, which call, which address), not sentences.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  FinanceBusinessGroup,
  FinanceSetupFact,
  FinanceTodoBeforeStart,
  FinanceTodoList,
} from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { FINANCE_SETUP_LATER_MINOR, FINANCE_TODO_SETUP_MINOR } from '@whombat/protocol/session';
import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { useFinanceFormat } from './format';
import { type TodoCardProps, TodoCards } from './TodoTab';
import { setupWords } from './TodoTop';
import { openTodoFolds } from './todoTestKit';

pinMockDate();

const FIN = `/burrows/${burrow.slug}/finance`;
const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';

function open(
  url: string,
  options: { protocolMinor?: number; before?: (fetch: Mock) => Promise<void> } = {},
) {
  const { fetch, calls } = recordingWorld({ finance: 'seeded' });
  const services = mockedServices(
    fetch,
    options.protocolMinor === undefined ? {} : { protocolMinor: options.protocolMinor },
  );
  return { app: renderApp(url, services), calls, fetch };
}

/** The addresses of To do's reads so far. */
const todoReads = (fetch: Mock) =>
  fetch.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((u) => u.includes(`${FIN}/todo`));

/** A write to the fixture world before the app opens, as another device would make it. */
async function put(fetch: Mock, method: string, path: string, body: unknown) {
  const res = await fetch(`http://whombat.test/api/v1${FIN}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await res.json()) as Record<string, { id: string }>;
}

/** A setup row's answers in their order: the import, *Later*, then the “no”. */
const answers = (row: HTMLElement) =>
  [...row.querySelectorAll<HTMLElement>('[data-setup-import], [data-setup-later], [data-setup-dismiss]')].map(
    (el) => (el.dataset.setupImport ? 'import' : el.dataset.setupLater ? 'later' : 'no'),
  );

// The owner opened To do's folded sections once on this browser.
beforeEach(() => openTodoFolds());

describe('what is missing from the books', () => {
  it('lists each fact with its import, Later and a “no” that says what it means, leaves one out for good and puts one off', async () => {
    const user = userEvent.setup();
    const { calls } = open('/finance/todo');
    const section = await screen.findByRole('region', { name: 'Missing from the books' });
    const rows = () => [...section.querySelectorAll<HTMLElement>('[data-setup]')];
    // Both businesses file quarterly from 1 January; nobody said whether Q1 and Q2 were filed.
    expect(rows().map((r) => r.dataset.todoRow)).toEqual([
      `setup:${HOLD}:earlier_returns:2026-Q2`,
      `setup:${TRADE}:earlier_returns:2026-Q2`,
    ]);
    const first = rows()[0] as HTMLElement;
    expect(answers(first)).toEqual(['import', 'later', 'no']);
    expect(within(first).getByRole('link').getAttribute('href')).toBe(
      `/finance/import?admin=${HOLD}&kind=reference_vat_csv`,
    );
    const no = first.querySelector('[data-setup-dismiss]') as HTMLElement;
    expect(no.textContent).toContain('None');
    await user.click(no);
    await waitFor(() => expect(rows().length).toBe(1));
    expect(calls).toContainEqual({
      method: 'POST',
      path: `${FIN}/administrations/${HOLD}/setup/dismiss`,
      body: { key: 'earlier_returns:2026-Q2' },
    });

    // Later puts the other off and says the day it asks again: 23 September and four weeks, 21 October.
    await user.click((rows()[0] as HTMLElement).querySelector('[data-setup-later]') as HTMLElement);
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: `${FIN}/administrations/${TRADE}/setup/dismiss`,
        body: { key: 'earlier_returns:2026-Q2', later: true },
      }),
    );
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('21 Oct 2026'));
  });

  it('offers only the permanent answer an older box knows', async () => {
    open('/finance/todo', { protocolMinor: FINANCE_SETUP_LATER_MINOR - 1 });
    const section = await screen.findByRole('region', { name: 'Missing from the books' });
    const row = await waitFor(() => {
      const el = section.querySelector<HTMLElement>('[data-setup]');
      if (!el) throw new Error('no row yet');
      return el;
    });
    expect(answers(row)).toEqual(['import', 'no']);
  });

  it('asks for statements of an account without them, and whether a new business existed before its books', async () => {
    const { fetch } = recordingWorld({ finance: 'seeded' });
    await put(fetch, 'PUT', `/administrations/${TRADE}/bank-accounts`, {
      iban: 'NL20INGB0001234567',
      name: 'Spaarrekening',
      currency: 'EUR',
      accountCode: '1100',
    });
    renderApp(`/finance/todo?admin=${TRADE}`, mockedServices(fetch));
    const section = await screen.findByRole('region', { name: 'Missing from the books' });
    const kinds = () =>
      [...section.querySelectorAll<HTMLElement>('[data-setup]')].map((r) => r.dataset.setup);
    await waitFor(() => expect(kinds()).toEqual(['no_statements', 'earlier_returns']));
    const row = section.querySelector('[data-setup="no_statements"]') as HTMLElement;
    expect(row.textContent).toContain('Spaarrekening');
    expect(within(row).getByRole('link').getAttribute('href')).toBe(
      `/finance/import?admin=${TRADE}&kind=camt053`,
    );
    expect(answers(row)).toEqual(['import', 'later', 'no']);
  });
});

/** A setup fact's words as the page shows them, in English. */
function wordsOf(fact: FinanceSetupFact) {
  let out: ReturnType<typeof setupWords> | null = null;
  function Probe() {
    out = setupWords(fact, 'Holding', useFinanceFormat());
    return null;
  }
  render(
    <WebI18nProvider>
      <Probe />
    </WebI18nProvider>,
  );
  if (!out) throw new Error('no words');
  return out as ReturnType<typeof setupWords>;
}

describe('a setup fact’s words', () => {
  const stop = {
    kind: 'statements_stop',
    administrationId: HOLD,
    key: 'statements_stop:fbk_ing:2026-Q4',
    bankAccountId: 'fbk_ing',
    bankAccountName: 'ING Zakelijk',
    lastDay: '2026-11-20',
    period: '2026-Q4',
    periodEnd: '2026-12-31',
  } as FinanceSetupFact;

  it('promises the period’s last day only once the period is over', () => {
    const behind = wordsOf({ ...stop, periodEnded: false } as FinanceSetupFact);
    expect(behind.line).toContain('ING Zakelijk');
    expect(behind.line).not.toContain('31 Dec');
    expect(wordsOf({ ...stop, periodEnded: true } as FinanceSetupFact).line).toContain('31 Dec');
    // An older box sends no periodEnded and asks only once the period is over.
    expect(wordsOf(stop).line).toContain('31 Dec');
  });
});

describe('the next VAT return', () => {
  it('names each business’s next return with what comes before it, and narrows To do to it', async () => {
    const user = userEvent.setup();
    const { app, fetch } = open('/finance/todo');
    const line = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(`[data-todo-row="vat_return:${HOLD}:2026-Q3"]`);
      if (!el) throw new Error('no line yet');
      return el;
    });
    expect(document.querySelector(`[data-todo-row="vat_return:${TRADE}:2026-Q3"]`)).toBeTruthy();
    const before = Number(line.dataset.vatLineCount);
    expect(before).toBeGreaterThan(0);
    // The return's line counts payments, not bank lines.
    expect(line.textContent).toMatch(/\d+ payments?\b/);

    await user.click(within(line).getByRole('button'));
    await waitFor(() => expect(app.location()).toBe(`/finance/todo?admin=${HOLD}&needs=2026-Q3`));
    await waitFor(() => expect(todoReads(fetch).some((u) => u.includes('period=2026-Q3'))).toBe(true));
    // Only what books in Q3 is left: every row of the business's own sections.
    await waitFor(() => {
      const rows = document.querySelectorAll(
        '[data-todo-group="ready"] [data-todo-row], [data-todo-group="choice"] [data-todo-row], [data-todo-group="look"] [data-todo-row]',
      );
      expect(rows.length).toBe(before);
    });
    const notice = document.querySelector('[data-todo-only="needs"]') as HTMLElement;
    await user.click(within(notice).getByRole('button'));
    await waitFor(() => expect(app.location()).toBe(`/finance/todo?admin=${HOLD}`));
  });
});

describe('beside the filter to a period', () => {
  it('keeps the return through one-at-a-time review and back to the list', async () => {
    const user = userEvent.setup();
    const search = '?admin=' + HOLD + '&needs=2026-Q3';
    const { app, fetch } = open('/finance/todo' + search);
    const start = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-todo-review-link]');
      if (!el) throw new Error('no review');
      return el;
    });
    await user.click(start);
    await waitFor(() => expect(app.location()).toBe('/finance/todo/review' + search));
    const back = await waitFor(() => {
      const el = document.querySelector<HTMLAnchorElement>('[data-finance-review] a[href*="/finance/todo?"]');
      if (!el) throw new Error('no way back');
      return el;
    });
    const reads = todoReads(fetch).filter((u) => u.includes('group='));
    expect(reads.length).toBeGreaterThanOrEqual(3);
    for (const url of reads) {
      expect(url).toContain('administrationId=' + HOLD);
      expect(url).toContain('period=2026-Q3');
      expect(url).toContain('individual=true');
    }
    await user.click(back);
    await waitFor(() => expect(app.location()).toBe('/finance/todo' + search));
  });

  const before: FinanceTodoBeforeStart = {
    administrationId: HOLD,
    startDate: '2026-01-01',
    count: 1,
    dossiers: [],
  };

  /**
   * The fixture world, with every To do answer carrying documents from before the books, and nothing missing from the
   * books (which shows beside the filter too).
   */
  function withBeforeStart(url: string) {
    const { fetch } = recordingWorld({ finance: 'seeded' }, async (call, res) =>
      call.path.endsWith('/finance/todo')
        ? jsonAnswer({ ...(await res.json()), beforeStart: [before], setup: [] })
        : res,
    );
    return { app: renderApp(url, mockedServices(fetch)), fetch };
  }

  it('shows the documents from before the books and the suppliers without it, and leaves them out beside it', async () => {
    const { app, fetch } = withBeforeStart(`/finance/todo?admin=${HOLD}`);
    await waitFor(() => expect(document.querySelector(`[data-before-start-group="${HOLD}"]`)).toBeTruthy());
    expect(document.querySelector('[data-todo-group="suppliers"]')).toBeTruthy();

    // Nothing books in that period: nothing waits.
    act(() => app.history.push(`/finance/todo?admin=${HOLD}&needs=2025-Q1`));
    await waitFor(() => expect(todoReads(fetch).some((u) => u.includes('period=2025-Q1'))).toBe(true));
    const body = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-finance-todo]');
      if (!el?.querySelector('[role="status"]')) throw new Error('no empty card yet');
      return el;
    });
    expect(body.querySelector('[data-before-start-group]')).toBeNull();
    expect(body.querySelector('[data-todo-group="suppliers"]')).toBeNull();
    expect(body.querySelector('[data-todo-row]:not([data-todo-row^="vat_return:"])')).toBeNull();
  });

  it('leaves out the groups of “Which business?”, which gather documents of every period', async () => {
    const user = userEvent.setup();
    // Every answer carries the groups, as a box that sent them beside the filter would.
    let groups: FinanceBusinessGroup[] | undefined;
    const { fetch } = recordingWorld({ finance: 'seeded', financeGroups: true }, async (call, res) =>
      call.path.endsWith('/finance/todo') && groups
        ? jsonAnswer({ ...(await res.json()), businessGroups: groups })
        : res,
    );
    const all = (await (
      await fetch(`http://whombat.test/api/v1${FIN}/todo?limit=50`)
    ).json()) as FinanceTodoList;
    groups = all.businessGroups;
    expect(groups?.length).toBeGreaterThan(0);
    const app = renderApp('/finance/todo?needs=2026-Q3', mockedServices(fetch));
    await waitFor(() => expect(todoReads(fetch).some((u) => u.includes('period=2026-Q3'))).toBe(true));
    const notice = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-todo-only="needs"]');
      if (!el) throw new Error('no filter notice yet');
      return el;
    });
    expect(document.querySelector('[data-business-groups]')).toBeNull();
    // Beside everything they are back.
    await user.click(within(notice).getByRole('button'));
    await waitFor(() => expect(app.location()).toBe('/finance/todo'));
    await waitFor(() => expect(document.querySelector('[data-business-groups]')).toBeTruthy());
  });

  it('goes with its business when the picker chooses another or all of them', async () => {
    const user = userEvent.setup();
    const { app } = open(`/finance/todo?admin=${HOLD}&needs=2026-Q3`);
    await waitFor(() => expect(document.querySelector('[data-todo-only="needs"]')).toBeTruthy());
    const select = await waitFor(() => {
      const el = document.querySelector<HTMLSelectElement>('[data-business-select]');
      if (!el) throw new Error('no picker yet');
      return el;
    });
    await user.selectOptions(select, TRADE);
    await waitFor(() => expect(app.location()).toBe(`/finance/todo?admin=${TRADE}`));
    expect(document.querySelector('[data-todo-only="needs"]')).toBeNull();
  });
});

describe('a payment that only waits for its invoice', () => {
  it('waits under the invoice’s row, and stays on the Bank tab', async () => {
    open('/finance/todo');
    const invoice = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-payments-here]');
      if (!el) throw new Error('no row with its payment yet');
      return el;
    });
    expect(invoice.dataset.paymentsHere).toBe('1');
    expect(invoice.textContent).toContain('its payment is here too');
  });
});

describe('the cards’ slot', () => {
  const props: TodoCardProps = {
    burrow: burrow.slug,
    admins: [],
    search: {},
    onSearch: () => {},
    first: [],
    fmt: {} as TodoCardProps['fmt'],
    folds: { isOpen: () => false, toggle: () => {} },
  };

  it('renders the cards given, in their order, with what To do read', () => {
    const { container } = render(
      <TodoCards
        {...props}
        cards={[
          { name: 'SupplierCards', Card: (p) => <p data-card="suppliers">{p.burrow}</p> },
          { name: 'BusinessGroupCards', Card: () => <p data-card="groups" /> },
        ]}
      />,
    );
    expect([...container.querySelectorAll<HTMLElement>('[data-card]')].map((c) => c.dataset.card)).toEqual([
      'suppliers',
      'groups',
    ]);
    expect(container.textContent).toBe(burrow.slug);
  });
});

describe('the overview’s bank tile', () => {
  it('asks for statements instead of showing the books’ balance as the bank’s', async () => {
    const { fetch } = recordingWorld({ finance: 'seeded' });
    await put(fetch, 'PUT', `/administrations/${HOLD}/bank-accounts`, {
      iban: 'NL20INGB0001234567',
      name: 'Spaarrekening',
      currency: 'EUR',
      accountCode: '1100',
    });
    renderApp('/finance', mockedServices(fetch));
    const hold = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-finance-business="${HOLD}"] [data-finance-tile="bank"]`,
      );
      if (!el) throw new Error('no tile yet');
      return el;
    });
    // One of its two accounts has none yet: the amount stays, and it says so.
    await waitFor(() => expect(hold.textContent).toContain('1 without statements'));
    expect(hold.dataset.bankStatements).toBeUndefined();
  });

  it('shows no amount for a business none of whose accounts has a statement', async () => {
    const { fetch } = recordingWorld({ finance: 'seeded' });
    const list = (await (await fetch(`http://whombat.test/api/v1${FIN}/administrations/${HOLD}`)).json()) as {
      administration: Record<string, unknown>;
    };
    const { id: _id, version: _v, createdAt: _c, updatedAt: _u, ...input } = list.administration;
    const created = await put(fetch, 'POST', '/administrations', { ...input, name: 'Example Studio B.V.' });
    const studio = created.administration?.id as string;
    await put(fetch, 'PUT', `/administrations/${studio}/bank-accounts`, {
      iban: 'NL39RABO0300065264',
      name: 'Zakelijke rekening',
      currency: 'EUR',
      accountCode: '1100',
    });
    renderApp('/finance', mockedServices(fetch));
    const tile = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-finance-business="${studio}"] [data-finance-tile="bank"]`,
      );
      if (!el) throw new Error('no tile yet');
      return el;
    });
    expect(tile.dataset.bankStatements).toBe('none');
    expect(tile.querySelector('a[data-bank-import]')?.getAttribute('href')).toBe(
      `/finance/import?admin=${studio}&kind=camt053`,
    );
  });
});

describe('an older box', () => {
  it('shows none of it, and sends no period', async () => {
    const { fetch } = open(`/finance/todo?admin=${HOLD}&needs=2026-Q3`, {
      protocolMinor: FINANCE_TODO_SETUP_MINOR - 1,
    });
    await screen.findAllByRole('heading', { level: 2 });
    await waitFor(() => expect(todoReads(fetch).length).toBeGreaterThan(0));
    expect(document.querySelector('[data-todo-group="setup"]')).toBeNull();
    expect(document.querySelector('[data-todo-group="vat_return"]')).toBeNull();
    expect(document.querySelector('[data-todo-only="needs"]')).toBeNull();
    expect(todoReads(fetch).some((u) => u.includes('period='))).toBe(false);
  });
});
