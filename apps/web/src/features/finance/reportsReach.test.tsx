/**
 * Every row of Finance's reports is reachable on the web (Whombat finance.md): an account's ledger past its first 200
 * lines, each line's entry opening where it came from, and the VAT return's lines to review past the first 500 with
 * their true count; both read the pages shown again from the first when the books change, so a line booked near the
 * top never pushes one out between two pages. An open invoice keeps its due date when it was corrected or part paid.
 * The comparison says it all matches only when it does: every figure supplied and compared, and VAT waiting on nothing.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  ComparisonRow,
  FinanceComparison,
  FinanceEntry,
  FinanceImport,
  LedgerRow,
  OpenItem,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';

const f = api.finance;
const BURROW = 'burrow-hq';
const HOLD = 'fad_fxholding';

pinMockDate();

type Session = AppServices['client']['session'];

/** Answers the endpoints `answers` names from the test, and the rest from the fixture world. */
function answer(services: AppServices, answers: Record<string, (query: Record<string, unknown>) => unknown>) {
  const session: Session = services.client.session;
  const call = session.call.bind(session);
  return vi.spyOn(session, 'call').mockImplementation(async (ep, input, options) => {
    const reply = answers[ep.id];
    if (!reply) return call(ep, input, options);
    return {
      status: 200,
      body: reply((input.query ?? {}) as Record<string, unknown>),
      requestId: 'req_test',
    };
  });
}

/** A posted entry of the fixture world, for a trail to open. */
async function someEntry(services: AppServices): Promise<FinanceEntry> {
  const result = await services.client.request(f.entriesList, {
    params: { burrow: BURROW },
    query: { administrationId: HOLD, limit: 1 },
  } as never);
  if (result.status !== 'ok') throw new Error('entries');
  return (result.data as { entries: FinanceEntry[] }).entries[0] as FinanceEntry;
}

describe('an account’s ledger', () => {
  it('shows every line page after page, and opens an entry’s trail from its number', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const entry = await someEntry(services);
    // 201 lines of €1 on the cash account, given 200 at a time as the box does.
    const rows: LedgerRow[] = Array.from({ length: 201 }, (_, i) => ({
      entryId: entry.id,
      entryNumber: i + 1,
      entryDate: '2026-01-05',
      lineId: `fln_line${String(i).padStart(4, '0')}`,
      description: `Line ${i + 1}`,
      debit: 100,
      credit: 0,
      balance: (i + 1) * 100,
      documentId: null,
      dossierId: null,
      bankLineId: null,
    }));
    const asked: (string | undefined)[] = [];
    answer(services, {
      [f.reportsTrialBalance.id]: (q) => ({
        administrationId: HOLD,
        from: q.from,
        to: q.to,
        rows: [
          {
            accountId: 'fac_cash',
            code: '1000',
            name: 'Kas',
            type: 'asset',
            rgsCode: null,
            opening: 0,
            debit: 20100,
            credit: 0,
            closing: 20100,
          },
        ],
        totals: { debit: 20100, credit: 0 },
      }),
      [f.reportsLedger.id]: (q) => {
        const cursor = q.cursor as string | undefined;
        asked.push(cursor);
        const from = cursor ? Number(cursor) : 0;
        const limit = Number(q.limit);
        return {
          account: {
            id: 'fac_cash',
            administrationId: HOLD,
            code: '1000',
            name: 'Kas',
            type: 'asset',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
          opening: 0,
          rows: rows.slice(from, from + limit),
          nextCursor: from + limit < rows.length ? String(from + limit) : null,
        };
      },
    });

    renderApp(`/finance/reports?report=trial&admin=${HOLD}`, services);
    await user.click(await screen.findByText('Kas'));
    await waitFor(() => expect(document.querySelectorAll('[data-ledger-line]')).toHaveLength(200));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(document.querySelectorAll('[data-ledger-line]')).toHaveLength(201));
    expect(document.querySelector('[data-ledger-line="fln_line0200"]')).not.toBeNull();
    expect(asked).toEqual([undefined, '200']);
    // Every line is there, so nothing is left to show.
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();

    const last = document.querySelector('[data-ledger-line="fln_line0200"]') as HTMLElement;
    await user.click(within(last).getByRole('button', { name: /201/ }));
    const trail = await waitFor(() => {
      const row = document.querySelector(`[data-trail="${entry.id}"]`);
      expect(row).not.toBeNull();
      return row as HTMLElement;
    });
    expect(await within(trail).findByText('Where it came from')).toBeTruthy();
  });
});

describe('an account’s ledger after a line is booked near the top', () => {
  it('reads the pages shown again from the first, so no line slips between two pages', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const entry = await someEntry(services);
    const row = (id: string, n: number): LedgerRow => ({
      entryId: entry.id,
      entryNumber: n,
      entryDate: '2026-01-05',
      lineId: id,
      description: `Line ${n}`,
      debit: 100,
      credit: 0,
      balance: n * 100,
      documentId: null,
      dossierId: null,
      bankLineId: null,
    });
    let rows = Array.from({ length: 250 }, (_, i) => row(`fln_line${String(i).padStart(4, '0')}`, i + 1));
    answer(services, {
      [f.reportsTrialBalance.id]: (q) => ({
        administrationId: HOLD,
        from: q.from,
        to: q.to,
        rows: [
          {
            accountId: 'fac_cash',
            code: '1000',
            name: 'Kas',
            type: 'asset',
            rgsCode: null,
            opening: 0,
            debit: 25000,
            credit: 0,
            closing: 25000,
          },
        ],
        totals: { debit: 25000, credit: 0 },
      }),
      // As the box pages: each page starts after the line its cursor names.
      [f.reportsLedger.id]: (q) => {
        const after = q.cursor ? rows.filter((r) => r.lineId > (q.cursor as string)) : rows;
        const page = after.slice(0, Number(q.limit));
        return {
          account: {
            id: 'fac_cash',
            administrationId: HOLD,
            code: '1000',
            name: 'Kas',
            type: 'asset',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
          opening: 0,
          rows: page,
          nextCursor: after.length > page.length ? (page.at(-1)?.lineId ?? null) : null,
        };
      },
    });
    const shown = () =>
      [...document.querySelectorAll('[data-ledger-line]')].map((r) => r.getAttribute('data-ledger-line'));

    renderApp(`/finance/reports?report=trial&admin=${HOLD}`, services);
    await user.click(await screen.findByText('Kas'));
    await waitFor(() => expect(shown()).toHaveLength(200));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(shown()).toHaveLength(250));

    // A line backdated to the top: the old last line of the first page moves to the second.
    rows = [row('fln_early', 251), ...rows];
    await act(async () => {
      await services.queryClient.invalidateQueries();
    });
    await waitFor(() => expect(shown()).toHaveLength(251));
    expect(shown()).toContain('fln_line0199');
    expect(new Set(shown()).size).toBe(251);
  });
});

describe('the VAT return’s lines to review', () => {
  it('counts all of them and shows the ones past the first 500', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const entry = await someEntry(services);
    const lines = Array.from({ length: 501 }, (_, i) => ({
      lineId: `fln_review${String(i).padStart(4, '0')}`,
      entryId: entry.id,
      reason: 'no_code',
    }));
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id !== f.reportsVat.id) return call(ep, input, options);
      const answered = await call(ep, input, options);
      const cursor = (input.query as { cursor?: string }).cursor;
      const from = cursor ? Number(cursor) : 0;
      return {
        ...answered,
        body: {
          ...(answered.body as object),
          toReview: lines.slice(from, from + 500),
          toReviewCount: lines.length,
          toReviewNext: from + 500 < lines.length ? String(from + 500) : null,
        },
      };
    });

    renderApp(`/finance/reports?report=vat&admin=${HOLD}`, services);
    await waitFor(() => expect(document.querySelector('[data-vat-review="501"]')).not.toBeNull());
    await waitFor(() => expect(document.querySelectorAll('[data-review-line]')).toHaveLength(500));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(document.querySelectorAll('[data-review-line]')).toHaveLength(501));
    expect(document.querySelector('[data-review-line="fln_review0500"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });
});

describe('the VAT return’s lines to review after a line is booked near the top', () => {
  it('reads the pages shown again from the first, so no line slips between two pages', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const entry = await someEntry(services);
    const line = (id: string) => ({ lineId: id, entryId: entry.id, reason: 'no_code' });
    let lines = Array.from({ length: 501 }, (_, i) => line(`fln_review${String(i).padStart(4, '0')}`));
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id !== f.reportsVat.id) return call(ep, input, options);
      const answered = await call(ep, input, options);
      const cursor = (input.query as { cursor?: string }).cursor;
      // As the box pages: each page starts after the line its cursor names.
      const after = cursor ? lines.filter((l) => l.lineId > cursor) : lines;
      const page = after.slice(0, 500);
      return {
        ...answered,
        body: {
          ...(answered.body as object),
          toReview: page,
          toReviewCount: lines.length,
          toReviewNext: after.length > page.length ? (page.at(-1)?.lineId ?? null) : null,
        },
      };
    });
    const shown = () =>
      [...document.querySelectorAll('[data-review-line]')].map((r) => r.getAttribute('data-review-line'));

    renderApp(`/finance/reports?report=vat&admin=${HOLD}`, services);
    await waitFor(() => expect(shown()).toHaveLength(500));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(shown()).toHaveLength(501));

    lines = [line('fln_early'), ...lines];
    await act(async () => {
      await services.queryClient.invalidateQueries();
    });
    await waitFor(() => expect(shown()).toHaveLength(502));
    expect(shown()).toContain('fln_review0499');
    expect(new Set(shown()).size).toBe(502);
    await waitFor(() => expect(document.querySelector('[data-vat-review="502"]')).not.toBeNull());
  });
});

describe('an open invoice', () => {
  const item = (over: Partial<OpenItem>): OpenItem => ({
    itemRef: 'fcp_example:VH-1',
    side: 'receivable',
    counterpartyId: null,
    counterpartyName: 'Example Customer B.V.',
    invoiceNumber: 'VH-1',
    entryDate: '2026-01-05',
    original: 10000,
    open: 8000,
    dossierId: null,
    dueDate: '2099-02-04',
    ...over,
  });

  it('keeps its due date beside what was paid of it', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    answer(services, {
      [f.reportsOpenItems.id]: () => ({ items: [item({})], nextCursor: null }),
    });
    renderApp(`/finance/reports?report=open&admin=${HOLD}`, services);
    const owed = await waitFor(() => {
      const card = document.querySelector('[data-open-items="receivable"]');
      expect(card?.textContent).toContain('Example Customer B.V.');
      return card as HTMLElement;
    });
    expect(owed.textContent).toMatch(/Part paid/);
    expect(owed.textContent).toMatch(/Due /);
  });

  it('says nothing was paid of an invoice the opening balance corrected', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    // Corrected from €100 to €80 by a later opening file: its original is what the books now hold.
    answer(services, {
      [f.reportsOpenItems.id]: () => ({ items: [item({ original: 8000 })], nextCursor: null }),
    });
    renderApp(`/finance/reports?report=open&admin=${HOLD}`, services);
    const owed = await waitFor(() => {
      const card = document.querySelector('[data-open-items="receivable"]');
      expect(card?.textContent).toContain('Example Customer B.V.');
      return card as HTMLElement;
    });
    expect(owed.textContent).not.toMatch(/Part paid/);
    expect(owed.textContent).toMatch(/Due /);
  });

  it('puts receipts in their own section and shows numberless documents by kind and date', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const receipt = item({
      itemRef: 'fcp_shop:~fds_rcpt1',
      side: 'payable',
      counterpartyName: 'Coffee Corner',
      invoiceNumber: null,
      entryDate: '2026-01-12',
      documentKind: 'receipt',
      documentDate: '2026-01-11',
      original: 1210,
      open: 1210,
      dueDate: null,
    });
    const bill = item({
      itemRef: 'fcp_vendor:~fds_inv1',
      side: 'payable',
      counterpartyName: 'Vendor B.V.',
      invoiceNumber: null,
      entryDate: '2026-01-10',
      documentKind: 'purchase_invoice',
      documentDate: '2026-01-09',
      original: 5000,
      open: 5000,
      dueDate: null,
    });
    answer(services, {
      [f.reportsOpenItems.id]: () => ({ items: [bill, receipt], nextCursor: null }),
    });
    renderApp(`/finance/reports?report=open&admin=${HOLD}`, services);
    const payable = await waitFor(() => {
      const card = document.querySelector('[data-open-items="payable"]');
      expect(card?.textContent).toContain('Vendor B.V.');
      return card as HTMLElement;
    });
    expect(payable.textContent).toContain('Purchase invoice');
    expect(payable.textContent).not.toContain('Coffee Corner');
    expect(payable.textContent).not.toContain('~fds_');

    const receiptsCard = document.querySelector('[data-open-items="receipts"]') as HTMLElement;
    expect(receiptsCard).not.toBeNull();
    expect(receiptsCard.textContent).toContain('Receipts without a payment yet');
    expect(receiptsCard.textContent).toContain('Coffee Corner');
    expect(receiptsCard.textContent).toContain('Receipt');
    expect(receiptsCard.textContent).not.toContain('~fds_');
  });
});

describe('the comparison’s header', () => {
  const row = (
    status: ComparisonRow['status'],
    scope: ComparisonRow['scope'] = 'account',
  ): ComparisonRow => ({
    scope,
    key: scope === 'account' ? '1100' : '1a',
    ...(scope === 'vat_rubric' ? { column: 'vat' as const } : {}),
    name: scope === 'account' ? 'Bank' : null,
    ours: 101000,
    theirs: status === 'same' ? 101000 : 100000,
    difference: status === 'same' ? 0 : 1000,
    differenceId: status === 'same' ? null : 'fdf_header',
    status,
    explanation: status === 'explained' ? 'Bank costs booked late' : null,
    explainedAt: status === 'explained' ? '2026-04-10T10:00:00.000Z' : null,
  });
  const header = async (cmp: Partial<FinanceComparison>) => {
    const services = fixtureServices({ finance: 'seeded' });
    answer(services, {
      [f.reportsComparison.id]: (q) => ({
        administrationId: HOLD,
        period: q.period,
        hasReference: { vat: true, balances: true },
        rows: [],
        ...cmp,
      }),
    });
    renderApp(`/finance/reports?report=compare&admin=${HOLD}`, services);
    return waitFor(() => {
      const line = document.querySelector('[data-differences]');
      expect(line).not.toBeNull();
      return line as HTMLElement;
    });
  };

  it('doesn’t say everything matches while an explained difference remains', async () => {
    const line = await header({ rows: [row('explained')], vatToReview: 0 });
    expect(line.getAttribute('data-explained')).toBe('1');
    expect(line.hasAttribute('data-all-same')).toBe(false);
    expect(line.textContent).not.toContain('Everything matches');
    expect(line.textContent).toContain('explained');
  });

  it('says which of the accountant’s figures weren’t supplied', async () => {
    const line = await header({ rows: [row('same')], hasReference: { vat: false, balances: true } });
    expect(line.hasAttribute('data-all-same')).toBe(false);
    expect(document.querySelector('[data-comparison-missing="vat"]')).not.toBeNull();
    expect(document.querySelector('[data-comparison-missing="balances"]')).toBeNull();
  });

  it('shows the VAT return’s lines to review beside a VAT match', async () => {
    const line = await header({ rows: [row('same', 'vat_rubric'), row('same')], vatToReview: 3 });
    expect(line.hasAttribute('data-all-same')).toBe(false);
    expect(
      document.querySelector('[data-comparison-vat-review]')?.getAttribute('data-comparison-vat-review'),
    ).toBe('3');
  });

  it('says everything matches when every figure was compared and agrees', async () => {
    const line = await header({ rows: [row('same', 'vat_rubric'), row('same')], vatToReview: 0 });
    expect(line.hasAttribute('data-all-same')).toBe(true);
    expect(line.textContent).toContain('Everything matches');
  });

  it('names a figure the accountant’s leave out, and doesn’t say everything matches', async () => {
    // A €100 sale with €21 VAT, the balances alike, and a return of the VAT only: the turnover isn't compared.
    const turnover: ComparisonRow = {
      ...row('same', 'vat_rubric'),
      key: '1a.base',
      column: 'base',
      ours: 10000,
      theirs: null,
      difference: 10000,
      differenceId: null,
      status: 'no_reference',
    };
    const line = await header({ rows: [row('same', 'vat_rubric'), turnover, row('same')], vatToReview: 0 });
    expect(line.hasAttribute('data-all-same')).toBe(false);
    expect(line.textContent).not.toContain('Everything matches');
    const note = document.querySelector('[data-comparison-not-compared]');
    expect(note?.getAttribute('data-comparison-not-compared')).toBe('vat_rubric:1a.base');
    expect(note?.textContent).toContain('1a · Turnover');
  });

  it('names the file that stored the period’s figures, never the latest import of another', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const listed = await services.client.request(f.importsList, {
      params: { burrow: BURROW },
      query: { administrationId: HOLD },
    } as never);
    if (listed.status !== 'ok') throw new Error('imports');
    const imports = (listed.data as { imports: FinanceImport[] }).imports;
    // The latest VAT import stands for another quarter's; this period's figures came from other files.
    const latest = imports.find((i) => i.kind === 'reference_vat_csv') as FinanceImport;
    const [vatFile, balanceFile] = imports.filter((i) => i.kind !== 'reference_vat_csv');
    if (!vatFile || !balanceFile) throw new Error('fixture imports');
    const nameOf = async (i: FinanceImport) => {
      const got = await services.client.request(f.documentsGet, {
        params: { burrow: BURROW, documentId: i.documentId },
      } as never);
      if (got.status !== 'ok') throw new Error('document');
      return (got.data as { document: { name: string } }).document.name;
    };
    const source = (i: FinanceImport) => ({
      importId: i.id,
      documentId: i.documentId,
      importedAt: '2027-04-10T09:00:00.000Z',
    });
    const comparison = (sources: FinanceComparison['sources']) => ({
      administrationId: HOLD,
      hasReference: { vat: true, balances: true },
      rows: [row('open', 'vat_rubric'), row('same')],
      vatToReview: 0,
      sources,
    });
    let sources: FinanceComparison['sources'] = { vat: source(vatFile), balances: source(balanceFile) };
    answer(services, { [f.reportsComparison.id]: (q) => ({ ...comparison(sources), period: q.period }) });
    renderApp(`/finance/reports?report=compare&admin=${HOLD}`, services);
    const [vatName, balanceName, latestName] = [
      await nameOf(vatFile),
      await nameOf(balanceFile),
      await nameOf(latest),
    ];
    const line = await waitFor(() => {
      const found = document.querySelector('[data-differences]');
      expect(found?.textContent).toContain(balanceName);
      return found as HTMLElement;
    });
    expect(line.textContent).toContain(vatName);
    expect(line.textContent).not.toContain(latestName);
    // Balances that no one import stored: no file is said to hold them, so none is named.
    sources = { vat: source(vatFile), balances: null };
    await act(async () => {
      await services.queryClient.invalidateQueries();
    });
    await waitFor(() => expect(line.textContent).not.toContain(vatName));
    expect(line.textContent).toContain('1 difference to explain.');
  });
});
