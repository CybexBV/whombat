import { waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceTodoItem, FinanceTodoList } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

pinMockDate();

describe('TodoReview error recovery and multi-page continuation', () => {
  it('renders an error card with a retry button when the initial load fails', async () => {
    const user = userEvent.setup();
    let fail = true;
    const world = recordingWorld({ finance: 'seeded' }, async (call, res) => {
      if (call.method === 'GET' && call.path.endsWith('/finance/todo')) {
        if (fail) return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
        return res;
      }
      return res;
    });
    renderApp('/finance/todo/review', mockedServices(world.fetch));

    const err = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-review-error]');
      if (!el) throw new Error('expected error card');
      return el;
    });
    const retryBtn = err.querySelector<HTMLButtonElement>('[data-review-retry]');
    expect(retryBtn).toBeTruthy();

    fail = false;
    await user.click(retryBtn as HTMLButtonElement);
    await waitFor(() => expect(document.querySelector('[data-review-card]')).not.toBeNull());
  });

  it('fetches the next page before showing All done when reaching the end of loaded cards', async () => {
    const user = userEvent.setup();
    const baseFetch = createWebFixtureFetch({ finance: 'seeded' });
    const cursorsRequested: string[] = [];
    let page1Item: FinanceTodoItem | null = null;
    let page2Item: FinanceTodoItem | null = null;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
      const req = input instanceof Request ? input : new Request(url, init);
      const res = await baseFetch(req);
      if (req.method !== 'GET' || !url.pathname.endsWith('/finance/todo')) return res;
      const body = (await res.json()) as FinanceTodoList;
      const group = url.searchParams.get('group');
      const cursor = url.searchParams.get('cursor');
      if (cursor) cursorsRequested.push(cursor);
      const stripped: FinanceTodoList = {
        ...body,
        items: [],
        nextCursor: null,
        counts: { ...body.counts, ready: 0, choice: 2, look: 0, reading: 0 },
        supplierCards: [],
        businessGroups: [],
        paymentGroups: [],
        receiptGroups: [],
        invoiceGroups: [],
        beforeStart: [],
        setup: [],
        vatLines: [],
        bankLinks: [],
        yearEnd: [],
      };
      if (group !== 'choice') return jsonAnswer(stripped);
      const usable = body.items.filter((i) => !i.waitsOn && i.kind !== 'overdue_invoice');
      if (!page1Item && usable[0]) {
        page1Item = { ...usable[0], key: 'choice:page1' };
        page2Item = { ...(usable[1] ?? usable[0]), key: 'choice:page2' };
      }
      if (!page1Item || !page2Item) return jsonAnswer(stripped);
      if (!cursor) {
        return jsonAnswer({
          ...stripped,
          items: [page1Item],
          nextCursor: 'cur_page_2',
        });
      }
      return jsonAnswer({
        ...stripped,
        items: [page2Item],
        nextCursor: null,
      });
    });

    renderApp('/finance/todo/review', mockedServices(fetch));

    // Page 1 card shows first (card 1 of 2).
    await waitFor(() =>
      expect(document.querySelector('[data-review-at]')?.getAttribute('data-review-at')).toBe('1'),
    );
    expect(document.querySelector('[data-review-done]')).toBeNull();
    expect(cursorsRequested).toEqual([]);

    // Skipping the last item of page 1 fetches page 2 instead of ending the walk.
    await user.click(document.querySelector('[data-review-skip]') as HTMLElement);
    await waitFor(() => expect(cursorsRequested).toEqual(['cur_page_2']));
    await waitFor(() =>
      expect(document.querySelector('[data-review-at]')?.getAttribute('data-review-at')).toBe('2'),
    );
    expect(document.querySelector('[data-review-done]')).toBeNull();

    // Skipping the last item of page 2 ends the walk cleanly.
    await user.click(document.querySelector('[data-review-skip]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-review-done]')).not.toBeNull());
  });
});
