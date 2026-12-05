/**
 * Finance → Bank's lines to book (Whombat finance.md): the lines not booked yet, a page at a time with Show more, the
 * counts over every page as the box gives them, each line's draft from its own page, the pages shown read again from
 * the first when the books change and started again in another business; and a bank account's card shows the latest
 * statement the box chose, and says so when that, or the statement before it, can't be told.
 */
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceBankLine, FinanceBankStatement, FinanceProposal } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';

const f = api.finance;

pinMockDate();

/** A line of the fixture world to copy, and its draft. */
async function template(services: AppServices) {
  const lines = await services.client.request(f.bankLines, {
    params: { burrow: 'burrow-hq' },
    query: { limit: 200 },
  } as never);
  const proposals = await services.client.request(f.proposalsList, {
    params: { burrow: 'burrow-hq' },
    query: { status: 'draft', limit: 200 },
  } as never);
  if (lines.status !== 'ok' || proposals.status !== 'ok') throw new Error('fixture');
  const line = (lines.data as { lines: FinanceBankLine[] }).lines[0] as FinanceBankLine;
  const draft = (proposals.data as { proposals: FinanceProposal[] }).proposals[0] as FinanceProposal;
  return { line, draft };
}

describe('the lines to book', () => {
  it('pages through every waiting line with the box’s counts, and each page brings its drafts', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const { line, draft } = await template(services);
    // 250 waiting lines of one account, the oldest (in January) on the second page with a draft only it brings.
    const all: FinanceBankLine[] = Array.from({ length: 250 }, (_, i) => ({
      ...line,
      id: `fbn_queue${String(i).padStart(4, '0')}`,
      status: 'new' as const,
      proposalId: null,
      bookingDate: i === 249 ? '2026-01-05' : '2026-11-30',
      counterpartyName: i === 249 ? 'Oldest Supplier B.V.' : `Supplier ${i}`,
    }));
    const oldest = { ...(all[249] as FinanceBankLine), status: 'proposed' as const, proposalId: draft.id };
    all[249] = oldest;
    const later = { ...draft, description: 'January draft' };
    const asked: Record<string, unknown>[] = [];
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id !== f.bankLines.id) return call(ep, input, options);
      const query = input.query as { cursor?: string; limit: number; open?: boolean };
      asked.push(query);
      const from = query.cursor ? Number(query.cursor) : 0;
      const lines = all.slice(from, from + query.limit);
      return {
        status: 200,
        body: {
          lines,
          nextCursor: from + query.limit < all.length ? String(from + query.limit) : null,
          waiting: [{ bankAccountId: line.bankAccountId, count: 250 }],
          proposals: lines.some((l) => l.proposalId === draft.id) ? [later] : [],
        },
        requestId: 'req_bank',
      };
    });

    renderApp('/finance/bank', services);
    await waitFor(() => expect(document.querySelectorAll('[data-bank-line]').length).toBe(200));
    expect(asked.every((q) => q.open === true)).toBe(true);
    expect(
      document.querySelector(`[data-finance-bank-account="${line.bankAccountId}"]`)?.textContent,
    ).toContain('250 not booked yet');
    expect(screen.getByRole('heading', { name: 'Payments not booked yet' })).toBeTruthy();
    expect(screen.queryByText('Oldest Supplier B.V.')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(document.querySelectorAll('[data-bank-line]').length).toBe(250));
    expect(screen.getByText('Oldest Supplier B.V.')).toBeTruthy();
    // Its draft came with the second page: the row names it instead of “No match yet”.
    expect(document.querySelector('[data-bank-line="fbn_queue0249"] [data-draft-title]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  /** 250 waiting lines, newest first by id, paged as the box does: a page starts after the cursor's line. */
  async function queue(services: AppServices) {
    const { line } = await template(services);
    let all: FinanceBankLine[] = Array.from({ length: 250 }, (_, i) => ({
      ...line,
      id: `fbn_queue${String(i).padStart(4, '0')}`,
      status: 'new' as const,
      proposalId: null,
      counterpartyName: `Supplier ${i}`,
    }));
    const asked: { cursor?: string; administrationId?: string }[] = [];
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id !== f.bankLines.id) return call(ep, input, options);
      const query = input.query as { cursor?: string; limit: number; administrationId?: string };
      asked.push(query);
      const after = query.cursor ? all.filter((l) => l.id > (query.cursor as string)) : all;
      const lines = after.slice(0, query.limit);
      return {
        status: 200,
        body: {
          lines,
          nextCursor: after.length > query.limit ? (lines.at(-1)?.id ?? null) : null,
          waiting: [{ bankAccountId: line.bankAccountId, count: all.length }],
          proposals: [],
        },
        requestId: 'req_queue',
      };
    });
    return { asked, book: (id: string) => (all = all.filter((l) => l.id !== id)) };
  }

  const shownIds = () =>
    [...document.querySelectorAll('[data-bank-line]')].map((r) => r.getAttribute('data-bank-line'));

  it('reads the pages shown again from the first when a line is booked: none shows twice or goes missing', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const { book } = await queue(services);
    renderApp('/finance/bank', services);
    await waitFor(() => expect(shownIds()).toHaveLength(200));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(shownIds()).toHaveLength(250));

    // A line on the first page is booked: the first line of the second page moves up to the first.
    book('fbn_queue0005');
    await act(async () => {
      await services.queryClient.invalidateQueries();
    });
    await waitFor(() => expect(shownIds()).toHaveLength(249));
    const ids = shownIds();
    expect(new Set(ids).size).toBe(249);
    expect(ids).not.toContain('fbn_queue0005');
    expect(ids).toContain('fbn_queue0200');
  });

  it('starts at the first page in another business', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const { asked } = await queue(services);
    const { history } = renderApp('/finance/bank', services);
    await waitFor(() => expect(shownIds()).toHaveLength(200));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(shownIds()).toHaveLength(250));

    asked.length = 0;
    act(() => history.push('/finance/bank?admin=fad_fxholding'));
    await waitFor(() => expect(asked.some((q) => q.administrationId === 'fad_fxholding')).toBe(true));
    await waitFor(() => expect(shownIds()).toHaveLength(200));
    // Only the new business's first page was read: no cursor of the other one.
    expect(asked.filter((q) => q.administrationId === 'fad_fxholding').map((q) => q.cursor)).toEqual([
      undefined,
    ]);
    expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy();
  });

  it('says nothing waits only when the box has no line left to book', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) =>
      ep.id === f.bankLines.id
        ? {
            status: 200,
            body: { lines: [], nextCursor: null, waiting: [], proposals: [] },
            requestId: 'req_none',
          }
        : call(ep, input, options),
    );
    renderApp('/finance/bank', services);
    await waitFor(() =>
      expect(document.querySelector('[data-finance-bank]')?.textContent).toContain('0 not booked yet'),
    );
    expect(document.querySelector('[data-bank-line]')).toBeNull();
  });
});

describe('a bank account’s last statement', () => {
  /** The fixture world's statements, the box's answer changed by `change` (given the query). */
  function statementsAnswer(
    services: AppServices,
    change: (statements: FinanceBankStatement[], query: { latest?: boolean }) => FinanceBankStatement[],
  ) {
    const asked: { latest?: boolean }[] = [];
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      const out = await call(ep, input, options);
      if (ep.id !== f.bankStatements.id || out.status !== 200) return out;
      const query = input.query as { latest?: boolean };
      asked.push(query);
      const body = out.body as { statements: FinanceBankStatement[] };
      return { ...out, body: { ...body, statements: change(body.statements, query) } };
    });
    return asked;
  }

  it('shows the latest statement the box chose among all of the account’s statements', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const asked = statementsAnswer(services, (statements, query) => {
      const [one] = statements;
      if (!one) return statements;
      const latest = { ...one, closingBalance: 4242_00, openingBalance: 4242_00, balanced: true, gap: null };
      // A page would give an older statement of the account first; the box's choice is the latest.
      return query.latest ? [latest] : [{ ...one, closingBalance: 1_00 }, latest];
    });
    renderApp('/finance/bank', services);
    await waitFor(() =>
      expect(document.querySelector('[data-finance-bank-account]')?.textContent).toContain('4,242.00'),
    );
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((q) => q.latest === true)).toBe(true);
  });

  it('says a missing statement isn’t checked when the statement before can’t be told', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    statementsAnswer(services, (statements) =>
      statements.map((s) => ({ ...s, gap: null, balanced: true, beforeUnknown: true })),
    );
    renderApp('/finance/bank', services);
    await waitFor(() => expect(document.querySelector('[data-bank-before-unknown]')).toBeTruthy());
    const card = document.querySelector('[data-bank-before-unknown]')?.closest('[data-finance-bank-account]');
    expect(card?.textContent).toContain('Opening');
    expect(card?.querySelector('[data-bank-gap]')).toBeNull();
  });

  it('says which ends last can’t be told instead of showing a balance', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      const out = await call(ep, input, options);
      if (ep.id !== f.bankStatements.id || out.status !== 200) return out;
      const body = out.body as { statements: FinanceBankStatement[] };
      return {
        ...out,
        body: { ...body, statements: body.statements.map((s) => ({ ...s, orderUnknown: true })) },
      };
    });
    renderApp('/finance/bank', services);
    await waitFor(() => expect(document.querySelector('[data-bank-same-day]')).toBeTruthy());
    const card = document.querySelector('[data-bank-same-day]')?.closest('[data-finance-bank-account]');
    expect(card?.textContent).not.toContain('Opening');
  });
});
