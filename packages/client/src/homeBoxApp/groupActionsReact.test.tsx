// @vitest-environment jsdom
/**
 * A group's actions in React (Home API 2.29): a preview sends nothing; Run sends the preview's own token once with a
 * request id made for it, and only for a preview that adds up for the command asked and still holds. When the run's
 * answer doesn't come, Try again sends exactly the same run while the token holds, also after leaving and coming back;
 * once it ran out nothing is sent again and the run is read back by its request id. Another Home box or person never
 * gets what was held for one, and a person who is no longer the owner loses it. Steps go to the editor once, for the
 * same box and owner; a comparison is read only when there are steps to compare.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  GROUP_ACTION_EXAMPLES as EX,
  GROUP_ACTION_TOKENS,
  GROUP_REFS,
  GROUPS_SUMMARY,
} from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import {
  HomeGroupActionsRefused,
  useHomeGroupAction,
  useHomeGroupDrift,
  useHomeGroupExpansion,
  useHomeGroupStepsTaken,
} from './groupActionsReact';
import { HOME_GROUP_ACTION_LOST_KEY, useHomeGroups } from './groupsReact';
import { applyHomeLiveMessage } from './live';
import { makeHomeBoxQueryClient } from './react';

type Input = { action: string; request?: string; confirm?: string; slots?: number; [k: string]: unknown };

/** A Home box that answers `groups.actions` (and the groups summary, for pages that read it) as `answer` says. */
function stub(answer: (input: Input, n: number) => unknown) {
  const sent: Input[] = [];
  const api: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call === 'groups')
        return { status: 'summary', summary: { ...GROUPS_SUMMARY, checked: new Date().toISOString() } };
      if (call !== 'groups.actions') throw new Error(`unexpected call ${call}`);
      sent.push(input);
      return answer(input, sent.length);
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

const at = { box: 'box-a', person: 'hp_mara' };
const ask = {
  group: GROUP_REFS.livingLights,
  version: 1,
  name: 'Living room lights',
  set: EX.preview.input.set,
};
/** The living room's preview, with a token that holds `minutes` from now. */
const previewOut = (minutes = 2) => ({
  ...EX.preview.output,
  expires: new Date(Date.now() + minutes * 60_000).toISOString(),
});
/** How the run went, answered for the request id the app sent. */
const ranFor = (request: string, base: typeof EX.run.output | typeof EX.result.output = EX.run.output) => ({
  ...base,
  request,
  outcomes: base.outcomes.map((o, i) => ({ ...o, request: `${request}-m${i}` })),
});
const lost = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('preview and run', () => {
  it('previews without sending, then runs once with the preview’s token and a request id', async () => {
    const { api, sent } = stub((input) =>
      input.action === 'preview' ? previewOut() : ranFor(input.request ?? ''),
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeGroupAction(api, at), { wrapper });
    await act(async () => {
      await result.current.preview(ask, 52);
    });
    expect(sent).toEqual([EX.preview.input]);
    expect(result.current.state).toMatchObject({ status: 'preview', expired: false });
    await act(async () => {
      await result.current.run();
    });
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ action: 'run', confirm: GROUP_ACTION_TOKENS.livingOn });
    expect(sent[1]?.request).toMatch(/^[A-Za-z0-9_-]{8,56}$/);
    expect(result.current.state).toMatchObject({ status: 'ran', ran: { again: false } });
  });

  it('never runs a preview that ran out or doesn’t add up for the command asked', async () => {
    const short = stub((input) =>
      input.action === 'preview' ? previewOut(0.001) : ranFor(input.request ?? ''),
    );
    const a = renderHook(() => useHomeGroupAction(short.api, at), { wrapper: wrapperOf().wrapper });
    await act(async () => {
      await a.result.current.preview(ask, 52);
    });
    await waitFor(() => expect(a.result.current.state).toMatchObject({ status: 'preview', expired: true }));
    await act(async () => {
      await a.result.current.run();
    });
    expect(short.sent.map((s) => s.action)).toEqual(['preview']);

    // The box answers a preview of switching off, while the owner asked to switch on.
    const off = stub((input) =>
      input.action === 'preview'
        ? {
            ...previewOut(),
            set: { action: 'power', value: false },
            writes: EX.preview.output.writes.map((w) => ({ ...w, to: false })),
          }
        : ranFor(input.request ?? ''),
    );
    const b = renderHook(() => useHomeGroupAction(off.api, at), { wrapper: wrapperOf().wrapper });
    await act(async () => {
      await b.result.current.preview(ask, 52);
    });
    await act(async () => {
      await b.result.current.run();
    });
    expect(off.sent.map((s) => s.action)).toEqual(['preview']);
  });

  it('sends the same run again on Try again when no answer came, also after leaving and coming back', async () => {
    let lose = true;
    const { api, sent } = stub((input) => {
      if (input.action === 'preview') return previewOut();
      if (lose) {
        lose = false;
        throw lost();
      }
      return ranFor(input.request ?? '', EX.result.output);
    });
    const { qc, wrapper } = wrapperOf();
    const { result, unmount } = renderHook(() => useHomeGroupAction(api, at), { wrapper });
    await act(async () => {
      await result.current.preview(ask, 52);
    });
    await act(async () => {
      await result.current.run();
    });
    expect(result.current.state).toMatchObject({ status: 'lost', expired: false });
    expect(qc.getQueryData(HOME_GROUP_ACTION_LOST_KEY)).toMatchObject({ box: 'box-a', person: 'hp_mara' });
    unmount();
    const again = renderHook(() => useHomeGroupAction(api, at), { wrapper });
    expect(again.result.current.state).toMatchObject({ status: 'lost' });
    await act(async () => {
      await again.result.current.retry();
    });
    const runs = sent.filter((s) => s.action === 'run');
    expect(runs).toHaveLength(2);
    expect(runs[1]).toEqual(runs[0]);
    expect(again.result.current.state).toMatchObject({ status: 'ran', ran: { again: true } });
    expect(qc.getQueryData(HOME_GROUP_ACTION_LOST_KEY)).toBeNull();
  });

  it('treats an answer about another run as lost, and reads it back by its own request id', async () => {
    const { api, sent } = stub((input) => {
      if (input.action === 'preview') return previewOut();
      if (input.action === 'run') return ranFor('rq_someone_else_01');
      return ranFor(input.request ?? '', EX.result.output);
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeGroupAction(api, at), { wrapper });
    await act(async () => {
      await result.current.preview(ask, 52);
    });
    await act(async () => {
      await result.current.run();
    });
    expect(result.current.state).toMatchObject({ status: 'lost' });
    await act(async () => {
      await result.current.check();
    });
    const request = sent.find((s) => s.action === 'run')?.request;
    expect(sent.at(-1)).toEqual({ action: 'result', request });
    expect(result.current.state).toMatchObject({ status: 'ran', ran: { request } });
  });

  it('sends nothing again once a lost run’s preview ran out; a run the box no longer keeps says so', async () => {
    const { api, sent } = stub((input) => {
      if (input.action === 'preview') return previewOut();
      if (input.action === 'run') throw lost();
      return { status: 'refused', why: 'unknown_request', revision: 52 };
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeGroupAction(api, at), { wrapper });
    await act(async () => {
      await result.current.preview(ask, 52);
    });
    await act(async () => {
      await result.current.run();
    });
    // Eleven minutes later: the token ran out and the box forgot the run.
    const later = Date.now() + 11 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await act(async () => {
      await result.current.retry();
    });
    expect(sent.filter((s) => s.action === 'run')).toHaveLength(1);
    expect(result.current.state).toMatchObject({ status: 'lost', expired: true });
    await act(async () => {
      await result.current.check();
    });
    expect(result.current.state).toMatchObject({ status: 'refused', why: 'unknown_request', late: true });
  });

  it('keeps the answer it had when the box no longer keeps a run it answered', async () => {
    const { api } = stub((input) => {
      if (input.action === 'preview') return previewOut();
      if (input.action === 'run') return ranFor(input.request ?? '');
      return { status: 'refused', why: 'unknown_request', revision: 52 };
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeGroupAction(api, at), { wrapper });
    await act(async () => {
      await result.current.preview(ask, 52);
    });
    await act(async () => {
      await result.current.run();
    });
    await act(async () => {
      await result.current.check();
    });
    expect(result.current.state).toMatchObject({ status: 'ran', ran: { again: false } });
  });

  it('reads the groups again when the group changed since the preview', async () => {
    const { api, sent } = stub((input) => (input.action === 'preview' ? previewOut() : EX.stale.output));
    const { wrapper } = wrapperOf();
    const reads = vi.spyOn(api, 'call');
    const groups = renderHook(
      () =>
        useHomeGroups(api, {
          version: { major: 2, minor: 29 },
          role: 'owner',
          route: 'home_network',
          connected: true,
        }),
      { wrapper },
    );
    await waitFor(() => expect(groups.result.current.access.view).toBe('groups'));
    const summaries = () => reads.mock.calls.filter(([call]) => call === 'groups').length;
    const before = summaries();
    const { result } = renderHook(() => useHomeGroupAction(api, at), { wrapper });
    await act(async () => {
      await result.current.preview(ask, 52);
    });
    await act(async () => {
      await result.current.run();
    });
    expect(result.current.state).toMatchObject({ status: 'refused', why: 'stale', at: 'run' });
    await waitFor(() => expect(summaries()).toBeGreaterThan(before));
    expect(sent.filter((s) => s.action === 'run')).toHaveLength(1);
  });
});

describe('who it is for', () => {
  it('never sends what was held for one Home box or person to another', async () => {
    let lose = true;
    const { api, sent } = stub((input) => {
      if (input.action === 'preview') return previewOut();
      if (lose) {
        lose = false;
        throw lost();
      }
      return ranFor(input.request ?? '');
    });
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      (p: { box: string; person: string }) => useHomeGroupAction(api, p),
      {
        wrapper,
        initialProps: at,
      },
    );
    await act(async () => {
      await result.current.preview(ask, 52);
    });
    rerender({ box: 'box-b', person: 'hp_mara' });
    expect(result.current.state).toEqual({ status: 'idle' });
    await act(async () => {
      await result.current.run();
    });
    expect(sent.map((s) => s.action)).toEqual(['preview']);

    // A lost run of box-a's waits for box-a, never offered to its other person.
    rerender(at);
    await act(async () => {
      await result.current.preview(ask, 52);
    });
    await act(async () => {
      await result.current.run();
    });
    expect(result.current.state).toMatchObject({ status: 'lost' });
    rerender({ box: 'box-a', person: 'hp_ada' });
    expect(result.current.state).toEqual({ status: 'idle' });
    await act(async () => {
      await result.current.retry();
    });
    rerender(at);
    expect(result.current.state).toMatchObject({ status: 'lost' });
    expect(sent.filter((s) => s.action === 'run')).toHaveLength(1);
  });

  it('forgets a lost run once the person is no longer the owner', async () => {
    const { api } = stub((input) => {
      if (input.action === 'preview') return previewOut();
      throw lost();
    });
    const { qc, wrapper } = wrapperOf();
    const { result, unmount } = renderHook(() => useHomeGroupAction(api, at), { wrapper });
    await act(async () => {
      await result.current.preview(ask, 52);
    });
    await act(async () => {
      await result.current.run();
    });
    unmount();
    const groups = renderHook(
      ({ role }: { role: 'owner' | 'admin' }) =>
        useHomeGroups(api, {
          version: { major: 2, minor: 29 },
          role,
          route: 'home_network',
          connected: true,
        }),
      { wrapper, initialProps: { role: 'owner' as 'owner' | 'admin' } },
    );
    groups.rerender({ role: 'admin' });
    await waitFor(() => expect(qc.getQueryData(HOME_GROUP_ACTION_LOST_KEY)).toBeNull());
    const after = renderHook(() => useHomeGroupAction(api, at), { wrapper });
    expect(after.result.current.state).toEqual({ status: 'idle' });
  });
});

describe('steps for an automation', () => {
  const garden = {
    group: GROUP_REFS.gardenLights,
    version: 2,
    name: 'Garden lights',
    set: EX.expand.input.set,
  };

  it('asks for every step a new automation has, and hands steps that hold up to the editor once', async () => {
    const { api, sent } = stub(() => EX.expand.output);
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeGroupExpansion(api, at), { wrapper });
    await act(async () => {
      await result.current.expand(garden, 52);
    });
    expect(sent).toEqual([{ ...EX.expand.input, slots: 16 }]);
    expect(result.current.state).toMatchObject({ status: 'expansion' });
    act(() => {
      expect(result.current.give()).toBe(true);
    });
    // Another owner of the same box never gets them; the owner who made them does, once.
    const other = renderHook(() => useHomeGroupStepsTaken({ box: 'box-a', person: 'hp_ada' }), { wrapper });
    expect(other.result.current).toBeNull();
    const taken = renderHook(() => useHomeGroupStepsTaken(at), { wrapper });
    expect(taken.result.current?.steps).toEqual(EX.expand.output.steps);
    expect(taken.result.current?.name).toBe('Garden lights');
    const again = renderHook(() => useHomeGroupStepsTaken(at), { wrapper });
    expect(again.result.current).toBeNull();
  });

  it('hands nothing for steps that don’t match the writes listed', async () => {
    const extra = {
      ...EX.expand.output,
      steps: [...EX.expand.output.steps, { do: 'set', device: 'hall-lamp', control: 'on', value: true }],
    };
    const { api } = stub(() => extra);
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeGroupExpansion(api, at), { wrapper });
    await act(async () => {
      await result.current.expand(garden, 52);
    });
    act(() => {
      expect(result.current.give()).toBe(false);
    });
    const taken = renderHook(() => useHomeGroupStepsTaken(at), { wrapper });
    expect(taken.result.current).toBeNull();
  });
});

describe('comparing an automation', () => {
  it('reads only when there are steps, and again when the devices changed', async () => {
    const { api, sent } = stub(() => EX.drift.output);
    const { qc, wrapper } = wrapperOf();
    const none = renderHook(() => useHomeGroupDrift(api, GROUP_REFS.livingLights, null), { wrapper });
    expect(none.result.current.fetchStatus).toBe('idle');
    const { result } = renderHook(
      () => useHomeGroupDrift(api, GROUP_REFS.livingLights, EX.drift.input.steps as never),
      { wrapper },
    );
    await waitFor(() => expect(result.current.data?.uncovered).toBe(1));
    expect(sent).toEqual([EX.drift.input]);
    act(() => {
      applyHomeLiveMessage(qc, { kind: 'changed', what: ['devices'] } as never);
    });
    await waitFor(() => expect(sent).toHaveLength(2));
  });

  it('says when the Home box refused', async () => {
    const { api } = stub(() => ({ status: 'refused', why: 'unknown_ref', revision: 52 }));
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => useHomeGroupDrift(api, GROUP_REFS.livingLights, EX.drift.input.steps as never),
      { wrapper },
    );
    await waitFor(() => expect(result.current.error).toBeInstanceOf(HomeGroupActionsRefused));
  });
});
