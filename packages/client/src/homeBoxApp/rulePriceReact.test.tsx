// @vitest-environment jsdom
/** The price limit beside an automation: who may set it, what is sent after the automation, and trying only it again. */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { HomeCallInput } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomeIfForm } from '../homeBox/ruleForm';
import { homeBlankTest, homeEditorChoices } from '../homeBox/ruleFormChoices';
import { homePriceLimit, homePriceValue, homeRulePrices } from '../homeBox/rulePrice';
import { homeAppApi } from './api';
import type { SourcesHere } from './connectionsSetupReact';
import { eventsSetupWords } from './eventsSetup';
import { createFakeHomeApp, type FakeHomeAppOptions } from './fake';
import { makeHomeBoxQueryClient } from './reactBase';
import { useRulePrice, useRulePriceChoices } from './rulePriceReact';

afterEach(cleanup);
const w = eventsSetupWords('en').price;
const RULE = 'hr_aaaaaaaaaaaaaaaa';
const below = (way: 'import' | 'export'): HomeIfForm => ({
  if: 'value',
  value: homePriceValue(way),
  test: { is: 'state', states: ['below'] },
});

function open(options: FakeHomeAppOptions = {}, rule: string | null = RULE) {
  const fake = createFakeHomeApp(options);
  const calls = vi.spyOn(fake.session, 'call');
  const here = {
    box: fake.box,
    app: homeAppApi(() => fake.session),
    connection: fake.connection,
    state: fake.connection.state(),
    role: options.as ?? 'owner',
  } as SourcesHere;
  const qc = makeHomeBoxQueryClient();
  const base = homeEditorChoices([]);
  const view = renderHook(
    ({ onlyIf }: { onlyIf: HomeIfForm[] }) => {
      const { choices, setup } = useRulePriceChoices(here, base, 'en');
      return { choices, price: useRulePrice(here, setup, rule, { onlyIf }, 'en') };
    },
    {
      initialProps: { onlyIf: [below('import')] },
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: qc }, children),
    },
  );
  const sent = () =>
    calls.mock.calls.flatMap(([call, input]) =>
      call === 'events.setup' ? [input as HomeCallInput<'events.setup'>] : [],
    );
  return { view, sent, calls, now: () => view.result.current, fake };
}

describe('the electricity price as a condition', () => {
  it('is offered in conditions only, and starts as “below”', async () => {
    const { now } = open();
    await waitFor(() => expect(now().price.may).toBe(true));
    const { choices } = now();
    expect(choices?.more?.read.map((g) => g.name)).toEqual([w.group]);
    expect([choices?.more?.when, choices?.more?.set]).toEqual([[], []]);
    const value = choices?.value(homePriceValue('import'));
    expect(value && homeBlankTest(value)).toEqual({ is: 'state', states: ['below'] });
  });

  it('waits for a limit, then saves it after the automation, and only when it changed', async () => {
    const { now, sent, view } = open({}, null);
    await waitFor(() => expect(now().price.may).toBe(true));
    expect(now().price.blocked).toBe(true);
    act(() => now().price.set('import', '0,18'));
    expect(now().price.blocked).toBe(false);
    let done: boolean | undefined;
    await act(async () => {
      done = await now().price.save(RULE);
    });
    expect(done).toBe(true);
    expect(sent()).toContainEqual(
      expect.objectContaining({
        change: { kind: 'price', limit: { rule: RULE, import: 0.18, export: null } },
      }),
    );
    expect(sent().filter((i) => i.action === 'confirm')).toHaveLength(1);
    view.unmount();
  });

  it('reads a saved limit back, leaves it alone, and takes it away with its condition', async () => {
    const { now, sent, view, fake } = open();
    await waitFor(() => expect(now().price.may).toBe(true));
    act(() => now().price.set('import', '0.18'));
    await act(async () => void (await now().price.save(RULE)));
    await waitFor(() => expect(now().price.text('import')).toBe('0.18'));
    await waitFor(async () => {
      const out = await fake.session.call('events.setup', { action: 'list' });
      expect(out).toMatchObject({ prices: [{ rule: RULE, import: 0.18 }] });
    });
    const changes = () => sent().filter((i) => i.action === 'preview').length;
    const before = changes();
    await waitFor(() => expect(sent().filter((i) => i.action === 'list').length).toBeGreaterThan(1));
    await act(async () => void (await now().price.save(RULE)));
    expect(changes()).toBe(before);
    view.rerender({ onlyIf: [] });
    await act(async () => void (await now().price.save(RULE)));
    expect(sent()).toContainEqual(expect.objectContaining({ change: { kind: 'price.remove', rule: RULE } }));
  });

  it('says the automation is there without its limit, and asks again with the same request', async () => {
    const { now, sent, calls } = open();
    await waitFor(() => expect(now().price.may).toBe(true));
    act(() => now().price.set('import', '0.18'));
    let lose = true;
    const confirm = '5e'.repeat(32);
    const at = '2026-12-10T19:45:00Z';
    calls.mockImplementation((async (_name: string, input: unknown) => {
      const i = input as { action: string; request?: string };
      if (i.action === 'confirm' && lose) {
        lose = false;
        throw new Error('gone');
      }
      if (i.action === 'preview')
        return {
          status: 'preview',
          revision: 1,
          confirm,
          expires: at,
          rules: [],
          rulesMore: 0,
          anyone: false,
          next: [],
        };
      if (i.action === 'confirm')
        return {
          status: 'saved',
          request: i.request,
          again: true,
          revision: 2,
          row: null,
          once: null,
          undo: null,
          undoUntil: null,
        };
      return { status: 'list', revision: 1, sources: [], presence: [], prices: [], next: null };
    }) as never);
    let done: boolean | undefined;
    await act(async () => {
      done = await now().price.save(RULE);
    });
    expect(done).toBe(false);
    expect(now().price).toMatchObject({ waiting: RULE, failed: expect.any(String) });
    await act(async () => {
      done = await now().price.save(RULE);
    });
    expect(done).toBe(true);
    const [first, second] = sent().filter((i) => i.action === 'confirm');
    expect(second).toEqual(first);
    expect(now().price.waiting).toBeNull();
  });

  it('keeps an automation with a price whole for an admin, who can’t set the limit', async () => {
    const { now, sent } = open({ as: 'admin' });
    await act(async () => {});
    expect(now().choices?.value(homePriceValue('import'))?.name).toBe(w.import);
    expect(now().choices?.more).toBeUndefined();
    expect(now().price).toMatchObject({ may: false, blocked: false, note: w.owner });
    await act(async () => void (await now().price.save(RULE)));
    expect(sent()).toEqual([]);
  });

  it('isn’t known below 2.60', async () => {
    const { now, sent } = open({ minor: 59 });
    await act(async () => {});
    expect(now().choices?.value(homePriceValue('import'))).toBeNull();
    expect(sent()).toEqual([]);
  });
});

it('reads a price as people type it', () => {
  expect(['0,18', '0.18', '-0,02', '−0.02', '10', '0'].map(homePriceLimit)).toEqual([
    0.18, 0.18, -0.02, -0.02, 10, 0,
  ]);
  expect(['', 'cheap', '11', '1,2,3', '0,'].map(homePriceLimit)).toEqual([null, null, null, null, null]);
  expect(
    homeRulePrices({ onlyIf: [{ if: 'any', of: [{ if: 'sun', is: 'up' }, below('export') as never] }] }),
  ).toEqual(['export']);
});
