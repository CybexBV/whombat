/**
 * The last of Finance's web forms and lists against the fixture world (Whombat finance.md): open invoices count and add
 * up every page, not the first 200.
 */
import { screen, waitFor } from '@testing-library/react';
import type { OpenItem } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';

const f = api.finance;
const HOLD = 'fad_fxholding';

pinMockDate();

const item = (side: OpenItem['side'], n: number, open: number): OpenItem => ({
  itemRef: `fcp_example:${side}${String(n).padStart(4, '0')}`,
  side,
  counterpartyId: null,
  counterpartyName: 'Example Customer B.V.',
  invoiceNumber: `VH-${n}`,
  entryDate: '2026-01-05',
  original: open,
  open,
  dossierId: null,
  dueDate: null,
});

describe('open invoices', () => {
  it('counts and adds up every page of them', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    // 250 receivables of €1 and one payable of €50, given 200 at a time as the box does.
    const all = [
      ...Array.from({ length: 250 }, (_, i) => item('receivable', i, 100)),
      item('payable', 1, 5000),
    ];
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id !== f.reportsOpenItems.id) return call(ep, input, options);
      const query = input.query as { cursor?: string; limit: number };
      const from = query.cursor ? Number(query.cursor) : 0;
      const items = all.slice(from, from + query.limit);
      const next = from + query.limit < all.length ? String(from + query.limit) : null;
      return { status: 200, body: { items, nextCursor: next }, requestId: 'req_open' };
    });

    renderApp(`/finance/reports?report=open&admin=${HOLD}`, services);
    const owed = await screen.findByText(/^250 · /);
    expect(owed.textContent).toContain('250.00');
    await waitFor(() =>
      expect(document.querySelector('[data-open-items="payable"]')?.textContent).toContain('1 · €50.00'),
    );
    expect(document.querySelector('[data-open-items-truncated]')).toBeNull();
  });
});
