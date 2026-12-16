// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { RuleReuseInput, RuleReuseOutput } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type HomeAppApi, homeAppApi } from './api';
import { createFakeHomeApp } from './fake';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './react';
import { useHomeRuleReuse } from './ruleReuseReact';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const rule = 'hr_wakeuplightaaaaa';
const lamp = 'bedroom-lamp.on';
const dining = 'kitchen-dining-table.on';
function setup(intercept?: (ask: RuleReuseInput, out: RuleReuseOutput) => Promise<RuleReuseOutput>) {
  const fake = createFakeHomeApp({ as: 'owner' });
  let connected = true;
  const api = homeAppApi(() => (connected ? fake.connection.session() : null));
  const calls: RuleReuseInput[] = [];
  const app: HomeAppApi = {
    ...api,
    call: (async (name: string, ask: RuleReuseInput) => {
      expect(name).toBe('rules.reuse');
      calls.push(ask);
      const out = await api.call('rules.reuse', ask);
      return intercept ? intercept(ask, out) : out;
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook((locale: string) => useHomeRuleReuse(app, rule, locale), {
    wrapper,
    initialProps: 'en',
  });
  const view = () => hook.result.current;
  async function pick() {
    await act(view().open);
    await act(() => view().chooseRoom('kitchen'));
    act(() => view().choose(lamp, dining));
  }
  return {
    api,
    calls,
    qc,
    view,
    hook,
    pick,
    disconnect: () => {
      connected = false;
    },
  };
}

describe('copying an automation with the person’s current Home session', () => {
  it('requires an explicit choice, saves once, refreshes the list and undoes only the new copy', async () => {
    const { view, calls, api, qc } = setup();
    const before = await api.call('rule', { rule });
    const key = homeAppQueryKey('rules');
    qc.setQueryData(key, { rules: [before], total: 1 });
    await act(view().open);
    expect(view().origin).toBe('Bedroom');
    expect(view().room).toBe('');
    await act(() => view().chooseRoom('kitchen'));
    expect(view().name).toContain('Kitchen');
    expect(view().canReview).toBe(false);
    act(() => view().choose(lamp, 'kitchen-ceiling.on'));
    expect(view().slots[0]?.selected).toBe('');
    act(() => view().choose(lamp, dining));
    act(() => view().setName('  Early breakfast  '));
    expect(view().canReview).toBe(true);
    await act(view().review);
    expect(view().lines.join(' ')).toContain('06:45');
    expect(view().name).toBe('Early breakfast');
    expect(view().timing).toContain('300');
    expect(view().canSave).toBe(true);
    const save = view().save;
    await act(async () => {
      await Promise.all([save(), save()]);
    });
    expect(calls.filter((c) => c.action === 'save')).toHaveLength(1);
    expect(view().phase).toBe('saved');
    expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
    const created = view().created as string;
    expect(await api.call('rule', { rule: created })).toMatchObject({
      name: 'Early breakfast',
      on: false,
      editable: false,
      takesOver: [],
    });
    await act(view().undo);
    expect(view().phase).toBe('undone');
    await expect(api.call('rule', { rule: created })).rejects.toBeDefined();
    expect(await api.call('rule', { rule })).toEqual(before);
    expect(
      JSON.stringify(
        qc
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain('review_');
  });
  it('cancels on back and when the page language changes', async () => {
    const { view, calls, hook, pick } = setup();
    await pick();
    await act(view().review);
    act(view().back);
    expect(view().canReview).toBe(true);
    await act(view().review);
    hook.rerender('nl');
    expect(calls.filter((c) => c.action === 'cancel')).toHaveLength(2);
    expect(view().words.copy).toContain('kamer');
    expect(view().phase).toBe('closed');
  });
  it('checks expiry on tap even if the app was asleep', async () => {
    const { view, calls, pick } = setup();
    await pick();
    await act(view().review);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31000);
    await act(view().save);
    expect(view().canSave).toBe(false);
    expect(view().error).toBe(view().words.expired);
    expect(calls.some((c) => c.action === 'save')).toBe(false);
  });
  it('never sends a ticket to a new session', async () => {
    const { view, calls, disconnect, pick } = setup();
    await pick();
    await act(view().review);
    disconnect();
    await act(view().save);
    expect(view().phase).toBe('unavailable');
    expect(calls.at(-1)?.action).toBe('preview');
  });
  it('drops a late reply when the room was cleared', async () => {
    const { view } = setup();
    await act(view().open);
    await act(async () => {
      const late = view().chooseRoom('kitchen');
      await view().chooseRoom('');
      await late;
    });
    expect(view().slots).toEqual([]);
    expect(view().room).toBe('');
  });
  it('distinguishes identical device names without changing the mapping sent for review', async () => {
    const { view, pick } = setup(async (_, out) => {
      if (out.status === 'targets') {
        for (const candidate of out.slots[0]?.candidates ?? []) candidate.name = 'Dining table light';
      }
      return out;
    });
    await pick();
    expect(view().slots[0]?.candidates.map((c) => c.name)).toEqual([
      'Dining table light (kitchen-ceiling.on)',
      'Dining table light (kitchen-dining-table.on)',
    ]);
    await act(view().review);
    expect(view().canSave).toBe(true);
  });
  it('refuses a review whose labels changed', async () => {
    const { view, calls, pick } = setup(async (_, out) => {
      if (out.status === 'preview') out.reuse.destination = { room: 'kitchen', name: 'Other room' };
      return out;
    });
    await pick();
    await act(view().review);
    expect(view().canSave).toBe(false);
    expect(calls.at(-1)?.action).toBe('cancel');
  });
  it('does not retry or display a receipt when a save reply is lost', async () => {
    const { view, calls, pick } = setup(async (ask, out) => {
      if (ask.action === 'save') throw new Error('lost');
      return out;
    });
    await pick();
    await act(view().review);
    await act(view().save);
    expect(view().error).toBe(view().words.uncertain);
    expect(view().created).toBeNull();
    expect(calls.filter((c) => c.action === 'save')).toHaveLength(1);
  });
});
