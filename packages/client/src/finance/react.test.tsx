// @vitest-environment jsdom
/**
 * A business's whole chart of accounts in React (Whombat finance.md): a chart longer than one page of the list is read
 * page after page, so every account can be chosen; Finance's own refetch reads it again.
 */
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { FinanceAccount } from '@whombat/core';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { invalidateFinance } from '../query/finance';
import { WhombatClientProvider } from '../react/context';
import { fakeClient } from '../test/session';
import { FINANCE_CHART_PAGES_MAX, loadFinanceChart } from './index';
import { useFinanceChart } from './react';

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
