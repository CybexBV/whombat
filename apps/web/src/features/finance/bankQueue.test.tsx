/**
 * Finance → Bank's lines to book (Whombat finance.md): the lines not booked yet, a page at a time with Show more, the
 * counts over every page as the box gives them, each line's draft from its own page; and a bank account whose latest
 * statement of a day can't be told says so instead of a balance.
 */
import { screen, waitFor } from '@testing-library/react';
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
    ).toContain('250 to book');
    expect(screen.queryByText('Oldest Supplier B.V.')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(document.querySelectorAll('[data-bank-line]').length).toBe(250));
    expect(screen.getByText('Oldest Supplier B.V.')).toBeTruthy();
    expect(screen.getByText('January draft')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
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
      expect(document.querySelector('[data-finance-bank]')?.textContent).toContain('0 to book'),
    );
    expect(document.querySelector('[data-bank-line]')).toBeNull();
  });
});

describe('a bank account’s last statement', () => {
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
