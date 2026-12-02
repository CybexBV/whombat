// @vitest-environment jsdom
/**
 * A business's whole chart of accounts in React (Whombat finance.md): a chart longer than one page of the list is read
 * page after page, so every account can be chosen; Finance's own refetch reads it again. And a list shown a page at a
 * time: Show more never cancels the refresh of the pages shown, so no page is added from a cursor that no longer holds.
 */
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { type FinanceAccount, type FinanceBankLine, newId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { invalidateFinance } from '../query/finance';
import { WhombatClientProvider } from '../react/context';
import { fakeClient } from '../test/session';
import { FINANCE_CHART_PAGES_MAX, loadFinanceChart } from './index';
import { useFinanceChart, useFinancePages } from './react';

const BURROW = 'mara';
const ADMIN = 'fad_AAAAAAAAAAAAAAAAAAAA';

const chart = (n: number): FinanceAccount[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `fac_${String(i).padStart(20, '0')}`,
    administrationId: ADMIN,
    code: String(1000 + i),
    name: `Account ${i}`,
    type: 'expense',
    rgsCode: null,
    defaultVatCode: null,
    role: null,
    activeFrom: null,
    activeUntil: null,
  }));

/** The box's list: at most `limit` accounts after the cursor's code, in code order. */
function page(all: readonly FinanceAccount[], version: number, url: string) {
  const query = new URL(url, 'http://box').searchParams;
  const limit = Number(query.get('limit') ?? 200);
  const after = query.get('cursor');
  const rest = all.filter((a) => !after || a.code > after);
  const accounts = rest.slice(0, limit);
  const more = rest.length > limit;
  return {
    administrationVersion: version,
    accounts,
    nextCursor: more ? (accounts.at(-1)?.code ?? null) : null,
  };
}

describe('a whole chart of accounts', () => {
  it('reads every page of a chart of 450 accounts, with the first page’s version', async () => {
    const all = chart(450);
    let version = 7;
    const asked: (string | null)[] = [];
    const out = await loadFinanceChart(async (cursor) => {
      asked.push(cursor);
      const answer = page(all, version, `/accounts?limit=200${cursor ? `&cursor=${cursor}` : ''}`);
      version += 1; // the chart changes while it is read: the version a change sends stays the first one
      return answer;
    });
    expect(out.accounts).toHaveLength(450);
    expect(out.accounts.at(-1)?.code).toBe('1449');
    expect(asked).toEqual([null, '1199', '1399']);
    expect(out.administrationVersion).toBe(7);
    expect(out.truncated).toBe(false);
  });

  it('stops after its most pages and says so', async () => {
    let n = 0;
    const out = await loadFinanceChart(async () => {
      n += 1;
      return { administrationVersion: 1, accounts: chart(1), nextCursor: 'more' };
    });
    expect(n).toBe(FINANCE_CHART_PAGES_MAX);
    expect(out.truncated).toBe(true);
  });

  it('gives a screen all 450 accounts, and reads them again when Finance changes', async () => {
    const all = chart(450);
    const sent: string[] = [];
    const fetch = vi.fn(async (url: string) => {
      sent.push(String(url));
      return new Response(JSON.stringify(page(all, 3, String(url))), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const client = fakeClient(fetch);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} realtime={null} queryClient={queryClient} connect={false}>
        {children}
      </WhombatClientProvider>
    );
    act(() => client.session?.connect());
    const { result } = renderHook(() => useFinanceChart(BURROW, ADMIN), { wrapper });
    await waitFor(() => expect(result.current.data?.accounts).toHaveLength(450));
    expect(result.current.data?.administrationVersion).toBe(3);
    expect(sent.filter((u) => u.includes('/accounts'))).toHaveLength(3);

    act(() => invalidateFinance(queryClient));
    await waitFor(() => expect(sent.filter((u) => u.includes('/accounts'))).toHaveLength(6));
    client.session?.close();
  });

  it('asks nothing while the business isn’t known', () => {
    const fetch = vi.fn();
    const client = fakeClient(fetch);
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} realtime={null} queryClient={queryClient} connect={false}>
        {children}
      </WhombatClientProvider>
    );
    const { result } = renderHook(() => useFinanceChart(BURROW, null), { wrapper });
    expect(result.current.data).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('a list a page at a time', () => {
  /** A line the box could give; `name` (`l0`…) stands for its id in what the test says. */
  const ids = new Map<string, string>();
  const names = new Map<string, string>();
  const idOf = (name: string) => {
    if (!ids.has(name)) {
      const id = newId('financeBankLine');
      ids.set(name, id);
      names.set(id, name);
    }
    return ids.get(name) as string;
  };
  const line = (name: string): FinanceBankLine => ({
    id: idOf(name),
    administrationId: ADMIN,
    bankAccountId: newId('financeBankAccount'),
    statementId: newId('financeStatement'),
    bookingDate: '2027-01-05',
    valueDate: null,
    amount: -1000,
    currency: 'EUR',
    counterpartyName: null,
    counterpartyIban: null,
    description: name,
    endToEndId: null,
    status: 'new',
    proposalId: null,
  });

  /** Lines `l0`… newest first; a page is `limit` lines after the cursor's line. */
  function box(ids: string[]) {
    let all = [...ids];
    const sent: (string | null)[] = [];
    let hold: { release: () => void; seen: Promise<void> } | null = null;
    const fetch = vi.fn(async (url: string) => {
      const query = new URL(String(url), 'http://box').searchParams;
      const cursor = query.get('cursor') ? (names.get(query.get('cursor') as string) ?? null) : null;
      sent.push(cursor);
      if (hold && cursor === null) {
        const held = hold;
        hold = null;
        await held.seen;
      }
      const limit = Number(query.get('limit') ?? 2);
      const rest = cursor ? all.slice(all.indexOf(cursor) + 1) : all;
      const lines = rest.slice(0, limit).map((id) => line(id));
      const body = { lines, nextCursor: rest.length > limit ? (lines.at(-1)?.id ?? null) : null };
      // (The cursor is the last line's id, as the box's is an opaque key of the last line.)
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    return {
      fetch,
      sent,
      book: (id: string) => {
        all = all.filter((x) => x !== id);
      },
      /** The next first-page read waits until `release`. */
      holdNextRefresh() {
        let release = () => {};
        const seen = new Promise<void>((done) => {
          release = done;
        });
        hold = { release, seen };
        return () => release();
      },
    };
  }

  it('does nothing on Show more while the pages shown are read again, and shows the new chain whole', async () => {
    const b = box(['l0', 'l1', 'l2', 'l3', 'l4', 'l5']);
    const client = fakeClient(b.fetch);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} realtime={null} queryClient={queryClient} connect={false}>
        {children}
      </WhombatClientProvider>
    );
    act(() => client.session?.connect());
    const { result } = renderHook(
      () =>
        useFinancePages(
          api.finance.bankLines,
          { params: { burrow: BURROW }, query: { open: true, limit: 2 } },
          (page) => page.nextCursor,
        ),
      { wrapper },
    );
    const shown = () => result.current.pages.flatMap((p) => p.lines.map((l) => names.get(l.id)));
    await waitFor(() => expect(shown()).toEqual(['l0', 'l1']));
    act(() => result.current.more());
    await waitFor(() => expect(shown()).toEqual(['l0', 'l1', 'l2', 'l3']));
    expect(b.sent).toEqual([null, 'l1']);

    // A line on the first page is booked; the refresh's first page waits while Show more is pressed, once from a
    // screen that doesn't know yet that a read began, once after it does.
    b.book('l1');
    const pressedEarly = result.current.more;
    const release = b.holdNextRefresh();
    act(() => invalidateFinance(queryClient));
    await waitFor(() => expect(b.sent).toHaveLength(3));
    act(() => pressedEarly());
    await waitFor(() => expect(result.current.busy).toBe(true));
    act(() => result.current.more());
    release();
    await waitFor(() => expect(result.current.busy).toBe(false));
    // The chain was read again from its first page and nothing came from the old chain's cursor (`l3`).
    expect(b.sent).toEqual([null, 'l1', null, 'l2']);
    expect(shown()).toEqual(['l0', 'l2', 'l3', 'l4']);
    expect(result.current.hasMore).toBe(true);
    client.session?.close();
  });
});
