// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { RulesWorkshopInput, RulesWorkshopOutput } from '@whombat/home-api/v2';
import { WORKSHOP_EXAMPLES } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomeRuleWorkshopReach } from '../homeBox/ruleWorkshopChoices';
import type { HomeAppApi } from './api';
import { makeHomeBoxQueryClient } from './react';
import { useHomeRuleWorkshopValues } from './rulesReact';

afterEach(cleanup);

const HELPERS = WORKSHOP_EXAMPLES.helpers.output.helpers;
const SOURCES = WORKSHOP_EXAMPLES.sources.output.sources;

type At = { reach: HomeRuleWorkshopReach; scope: string | null };

/** A Home box answering the workshop's helpers and sources two pages each. */
function box(initialProps: At = { reach: 'read', scope: 'box:mara:owner' }) {
  const asked: RulesWorkshopInput[] = [];
  const app: HomeAppApi = {
    call: (async (name: string, input: RulesWorkshopInput) => {
      expect(name).toBe('rules.workshop');
      asked.push(input);
      const second = 'after' in input && input.after === 'page-2';
      if (input.action === 'helpers')
        return {
          status: 'helpers',
          helpers: second ? HELPERS.slice(2) : HELPERS.slice(0, 2),
          next: second ? null : 'page-2',
        } as unknown as RulesWorkshopOutput;
      if (input.action === 'sources')
        return {
          status: 'sources',
          sources: second ? SOURCES.slice(1) : SOURCES.slice(0, 1),
          next: second ? null : 'page-2',
        } as unknown as RulesWorkshopOutput;
      throw new Error(`unexpected ${input.action}`);
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook((at: At) => useHomeRuleWorkshopValues(app, at), { wrapper, initialProps });
  return { asked, hook };
}

describe('the automation editor’s helpers and events', () => {
  it('reads every page of both, keeping no text, and keeps them while the session is away a moment', async () => {
    const { asked, hook } = box();
    await waitFor(() => {
      expect(hook.result.current?.sources.length).toBe(3);
      expect(hook.result.current?.helpers.length).toBe(HELPERS.length);
    });
    expect(hook.result.current?.helpers.map((h) => h.value)).toEqual(HELPERS.map((h) => h.value));
    expect(asked.map((a) => [a.action, 'after' in a ? a.after : null])).toEqual(
      expect.arrayContaining([
        ['helpers', null],
        ['helpers', 'page-2'],
        ['sources', null],
        ['sources', 'page-2'],
      ]),
    );
    expect(JSON.stringify(hook.result.current)).not.toContain('The cleaner comes today');
    hook.rerender({ reach: 'keep', scope: 'box:mara:owner' });
    expect(hook.result.current?.helpers.length).toBe(HELPERS.length);
    // Through a Whombat, or for someone who may not, there are none.
    hook.rerender({ reach: 'none', scope: 'box:mara:owner' });
    expect(hook.result.current).toBeNull();
    expect(asked).toHaveLength(4);
  });

  it('asks nothing where the workshop isn’t reachable, nor while the session is away', async () => {
    const { asked, hook } = box({ reach: 'none', scope: 'box:teo:member' });
    await act(async () => {});
    expect(hook.result.current).toBeNull();
    hook.rerender({ reach: 'keep', scope: 'box:teo:member' });
    await act(async () => {});
    expect(hook.result.current).toBeNull();
    expect(asked).toEqual([]);
  });
});
