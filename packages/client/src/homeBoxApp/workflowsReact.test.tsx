// @vitest-environment jsdom
/**
 * Climate, water and charging in React (Home API 2.33): nothing read below 2.33; an answer that doesn't fit the
 * contract is never shown or taken as empty; a control goes once, a lost answer is never sent again by itself and Ask
 * again sends the very same request; the owner's save goes only for the dry run they see while its token holds, the
 * rehearsal starts only by the digest they checked, and a withheld payment request is never settled. Fern Yard is an
 * invented home.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { makeHomeBoxQueryClient } from './react';
import { homeWorkflowControlInput, homeWorkflowRequest } from './workflowsControls';
import {
  HomeWorkflowsReadRefused,
  useHomeWorkflowControl,
  useHomeWorkflowGrantChange,
  useHomeWorkflowGrants,
  useHomeWorkflowPaymentClose,
  useHomeWorkflowSetup,
  useHomeWorkflowsSummary,
} from './workflowsReact';

type Sent = { call: string; input: Record<string, unknown> };

function stub(answer: (call: string, input: Record<string, unknown>, n: number) => unknown) {
  const sent: Sent[] = [];
  const api: HomeAppApi = {
    call: (async (call: string, input: Record<string, unknown>) => {
      sent.push({ call, input });
      return answer(call, input, sent.length);
    }) as HomeAppApi['call'],
  };
  return { api, sent };
}

function wrapperOf() {
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { qc, wrapper };
}

const V33 = { major: 2, minor: 33 };
const NOW = Date.parse('2027-03-10T09:00:00Z');
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const DIGEST = 'ab'.repeat(16);
const CONFIRM = 'cd'.repeat(32);
const ROBIN = 'hp_fernyardmemberxy';
const LIVE = { effects: 'simulated', outstanding: ['independent_safety_review'] };

const summary = (over: Record<string, unknown> = {}) => ({
  part: 'summary',
  kind: 'water',
  revision: 7,
  checked: new Date(NOW).toISOString(),
  setup: 'on',
  digest: DIGEST,
  live: LIVE,
  step: null,
  feeds: [],
  counts: { gaps: 1, staleInputs: 0, activeInterlocks: 0, holds: 0, faults: 0, queued: 0, running: 0 },
  gaps: [{ gap: 'live_blocked', item: null, path: null, repair: 'code_release', by: 'nobody' }],
  ...over,
});

const lost = () => {
  throw new HomeBoxV2Error({ code: 'unreachable', since: new Date(NOW).toISOString() });
};

describe('reading a family', () => {
  it('asks nothing of a Home box below 2.33', () => {
    const { api, sent } = stub(() => summary());
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () =>
        useHomeWorkflowsSummary(api, 'water', {
          version: { major: 2, minor: 32 },
          role: 'owner',
          route: 'home_network',
          connected: true,
        }),
      { wrapper },
    );
    expect(result.current.access.view).toBe('older');
    expect(sent).toEqual([]);
  });

  it('never shows an answer that claims live effects, and doesn’t ask again by itself', async () => {
    const { api, sent } = stub(() => summary({ live: { effects: 'live', outstanding: [] } }));
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () =>
        useHomeWorkflowsSummary(api, 'water', {
          version: V33,
          role: 'member',
          route: 'whombat',
          connected: true,
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.unreadable).toBe(true));
    expect(result.current.summary).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it('never takes an answer for another family', async () => {
    const { api } = stub(() => summary({ kind: 'climate' }));
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () =>
        useHomeWorkflowsSummary(api, 'water', {
          version: V33,
          role: 'owner',
          route: 'own_link',
          connected: true,
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.unreadable).toBe(true));
  });
});

describe('controls', () => {
  it('sends once, keeps a lost request and sends exactly it again only when asked', async () => {
    let first = true;
    const { api, sent } = stub((_call, input) => {
      if (first) {
        first = false;
        return lost();
      }
      return {
        status: 'done',
        action: 'water.run',
        request: input.request,
        again: true,
        revision: 8,
        at: new Date(NOW).toISOString(),
        entry: null,
        until: null,
      };
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeWorkflowControl(api, { box: 'fern', session: 's1' }), {
      wrapper,
    });
    const input = homeWorkflowControlInput(
      { action: 'water.run', zone: 'veg-patch' },
      { length: 600 },
      7,
      homeWorkflowRequest(),
    );
    if (!input) throw new Error('no input');
    await act(async () => {
      await result.current.send('run', input);
    });
    expect(result.current.state.status).toBe('lost');
    expect(sent).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.filter((s) => s.call === 'workflows.control')).toHaveLength(1);
    await act(async () => {
      await result.current.askAgain();
    });
    const controls = sent.filter((s) => s.call === 'workflows.control');
    expect(controls).toHaveLength(2);
    expect(controls[1]?.input).toEqual(controls[0]?.input);
    expect(result.current.state).toMatchObject({ status: 'done', again: true });
  });

  it('takes an answer for another request as unknown, and remembers a grant Home says the person hasn’t', async () => {
    const { api } = stub((_call, input) =>
      input.zone === 'veg-patch'
        ? { status: 'refused', why: 'no_grant', revision: 7 }
        : {
            status: 'done',
            action: 'water.run',
            request: 'someoneelse123',
            again: false,
            revision: 8,
            at: new Date(NOW).toISOString(),
            entry: null,
            until: null,
          },
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeWorkflowControl(api, { box: 'fern', session: 's1' }), {
      wrapper,
    });
    const veg = homeWorkflowControlInput(
      { action: 'water.run', zone: 'veg-patch' },
      { length: 600 },
      7,
      homeWorkflowRequest(),
    );
    const lawn = homeWorkflowControlInput(
      { action: 'water.run', zone: 'lawn' },
      { length: 600 },
      7,
      homeWorkflowRequest(),
    );
    if (!veg || !lawn) throw new Error('no input');
    await act(async () => {
      await result.current.send('veg', veg);
    });
    expect(result.current.noGrant.has('veg')).toBe(true);
    await act(async () => {
      await result.current.send('lawn', lawn);
    });
    expect(result.current.state.status).toBe('lost');
  });

  it('forgets a grant Home said the person hasn’t once the family’s revision changes', async () => {
    const { api } = stub(() => ({ status: 'refused', why: 'no_grant', revision: 7 }));
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      ({ revision }) => useHomeWorkflowControl(api, { box: 'fern', session: 's1', revision }),
      { wrapper, initialProps: { revision: 7 } },
    );
    const input = homeWorkflowControlInput(
      { action: 'water.run', zone: 'beds' },
      { length: 600 },
      7,
      homeWorkflowRequest(),
    );
    if (!input) throw new Error('no input');
    await act(async () => {
      await result.current.send('beds', input);
    });
    expect(result.current.noGrant.has('beds')).toBe(true);
    rerender({ revision: 7 });
    expect(result.current.noGrant.has('beds')).toBe(true);
    // The owner gave a new grant: the family's revision moved, and the control may be asked again.
    rerender({ revision: 8 });
    await waitFor(() => expect(result.current.noGrant.size).toBe(0));
  });

  it('forgets everything when the session changes', async () => {
    const { api } = stub(() => ({ status: 'refused', why: 'no_grant', revision: 7 }));
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      ({ session }) => useHomeWorkflowControl(api, { box: 'fern', session }),
      { wrapper, initialProps: { session: 's1' } },
    );
    const input = homeWorkflowControlInput({ action: 'water.stop_all' }, {}, 7, homeWorkflowRequest());
    if (!input) throw new Error('no input');
    await act(async () => {
      await result.current.send('stop', input);
    });
    expect(result.current.noGrant.size).toBe(1);
    rerender({ session: 's2' });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));
    expect(result.current.noGrant.size).toBe(0);
  });
});

describe('the owner’s setup', () => {
  function home(options: { saveLost?: boolean } = {}) {
    let saves = 0;
    return stub((call, input) => {
      if (call !== 'workflows.setup') return null;
      switch (input.action) {
        case 'open':
          return {
            status: 'draft',
            kind: 'water',
            draft: 1,
            base: { revision: 7, digest: null },
            changed: new Date(NOW).toISOString(),
            counts: [],
            replaced: false,
          };
        case 'read':
          return { status: 'items', kind: 'water', draft: 1, items: [], next: null };
        case 'preview':
          return {
            status: 'preview',
            kind: 'water',
            revision: 7,
            draft: input.draft,
            digest: DIGEST,
            issues: [],
            issuesMore: 0,
            changes: [],
            writes: [],
            writesMore: 0,
            dryRun: [],
            dryRunMore: 0,
            live: LIVE,
            confirm: CONFIRM,
            expires: at(5),
          };
        case 'save':
          saves += 1;
          if (options.saveLost && saves === 1) return lost();
          return {
            status: 'saved',
            kind: 'water',
            revision: 8,
            digest: DIGEST,
            enabled: false,
            again: saves > 1,
            undo: 'wu_AbCdEfGhIjKlMnOpQrStUv',
            undoUntil: at(30),
          };
        case 'enable':
          return {
            status: 'enabled',
            kind: 'water',
            revision: 9,
            digest: input.digest,
            enabled: true,
            again: false,
            live: LIVE,
          };
        default:
          return { status: 'refused', why: 'stale', revision: 7, issues: [] };
      }
    });
  }

  it('saves nothing without a dry run, and starts only by the digest the owner checked', async () => {
    const { api, sent } = home();
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => useHomeWorkflowSetup(api, { box: 'fern', kind: 'water', enabled: true }),
      {
        wrapper,
      },
    );
    await act(async () => {
      await result.current.open('empty');
    });
    await act(async () => {
      await result.current.save();
    });
    expect(sent.some((s) => s.input.action === 'save')).toBe(false);
    await act(async () => {
      await result.current.enable(7, DIGEST);
    });
    expect(sent.some((s) => s.input.action === 'enable')).toBe(false);
    await act(async () => {
      await result.current.dryRun();
    });
    expect(result.current.canSave).toBe(true);
    await act(async () => {
      await result.current.save();
    });
    expect(result.current.saved?.digest).toBe(DIGEST);
    expect(result.current.reviewed).toBe(DIGEST);
    await act(async () => {
      await result.current.enable(8, 'ef'.repeat(16));
    });
    expect(sent.some((s) => s.input.action === 'enable')).toBe(false);
    await act(async () => {
      await result.current.enable(8, DIGEST);
    });
    expect(sent.filter((s) => s.input.action === 'enable')).toHaveLength(1);
  });

  it('asks a lost save again with the same request, only when asked', async () => {
    const { api, sent } = home({ saveLost: true });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => useHomeWorkflowSetup(api, { box: 'fern', kind: 'water', enabled: true }),
      {
        wrapper,
      },
    );
    await act(async () => {
      await result.current.open('empty');
    });
    await act(async () => {
      await result.current.dryRun();
    });
    await act(async () => {
      await result.current.save();
    });
    expect(result.current.note).toMatchObject({ status: 'lost', step: 'saving' });
    expect(sent.filter((s) => s.input.action === 'save')).toHaveLength(1);
    await act(async () => {
      await result.current.askAgain();
    });
    const saves = sent.filter((s) => s.input.action === 'save');
    expect(saves).toHaveLength(2);
    expect(saves[1]?.input.request).toBe(saves[0]?.input.request);
    expect(result.current.note).toMatchObject({ status: 'done', step: 'saving', again: true });
  });

  it('lets nothing be saved once the dry run’s time ran out', async () => {
    const { api, sent } = home();
    const { wrapper } = wrapperOf();
    let clock = Date.now();
    const { result } = renderHook(
      () => useHomeWorkflowSetup(api, { box: 'fern', kind: 'water', enabled: true, now: () => clock }),
      { wrapper },
    );
    await act(async () => {
      await result.current.open('empty');
    });
    await act(async () => {
      await result.current.dryRun();
    });
    clock += 6 * 60_000;
    await act(async () => {
      await result.current.save();
    });
    expect(sent.some((s) => s.input.action === 'save')).toBe(false);
  });
});

describe('grants and payment requests', () => {
  it('lists nothing when Home refuses, and never gives again after a lost answer', async () => {
    const { api, sent } = stub((_call, input) => {
      if (input.action === 'list') return { status: 'refused', why: 'route', revision: 3 };
      return lost();
    });
    const { wrapper } = wrapperOf();
    const list = renderHook(() => useHomeWorkflowGrants(api, true), { wrapper });
    await waitFor(() => expect(list.result.current.error).toBeInstanceOf(HomeWorkflowsReadRefused));
    expect(list.result.current.grants).toBeNull();
    const change = renderHook(() => useHomeWorkflowGrantChange(api, 'fern'), { wrapper });
    await act(async () => {
      await change.result.current.give({
        action: 'set',
        revision: 3,
        person: ROBIN,
        kind: 'water',
        item: 'veg-patch',
        ops: ['run'],
        days: 7,
      });
    });
    expect(change.result.current.state.status).toBe('lost');
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.filter((s) => s.input.action === 'set')).toHaveLength(1);
  });

  it('never settles a withheld request', async () => {
    const { api, sent } = stub(() => null);
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeWorkflowPaymentClose(api, 'fern'), { wrapper });
    await act(async () => {
      await result.current.close(
        {
          request: 'pay-0123456789abcdef',
          charger: 'carport',
          session: 'carport-42-k3x9',
          status: 'withheld',
          energyKwh: null,
          pricePerKwhMinor: 31,
          currency: 'EUR',
          amountMinor: null,
          withheld: 'unmeasured',
          created: new Date(NOW).toISOString(),
          closed: null,
          closedBy: null,
        },
        'settled_outside_home',
        3,
      );
    });
    expect(sent).toEqual([]);
  });
});
