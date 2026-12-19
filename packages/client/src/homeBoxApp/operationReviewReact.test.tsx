// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import {
  HOME_NATIVE_CONTROL_MINOR,
  type ImportOperationGaps,
  type OperationReview,
  type RuleRow,
} from '@whombat/home-api/v2';
import {
  OPERATION_GAPS,
  OPERATION_REFS,
  OPERATION_REFUSALS,
  OPERATION_REVIEW_FIRST,
  OPERATION_REVIEW_REST,
} from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { useHomeImportGaps, useHomeOperationReview, useHomeSwitchReview } from './operationReviewReact';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './react';
import { useHomeRuleSwitch } from './rulesReact';

afterEach(cleanup);

const RULE = OPERATION_REFS.rule;
const PEER = 'hr_gardenlightsaaaa';
const PEER_DIGEST = 'c'.repeat(32);
const first = OPERATION_REVIEW_FIRST as unknown as OperationReview;
const rest = OPERATION_REVIEW_REST as unknown as OperationReview;

type Asked = { name: string; input: Record<string, unknown> };

/**
 * A Home box at 2.28 whose evening rule switches on with a garden rule: two pages for the rule, one for its peer.
 * `switchAnswers` answer `rules.switch` in turn: a row, or an error to refuse with.
 */
function box(options: { group?: boolean; switchAnswers?: unknown[]; alive?: () => boolean } = {}) {
  const asked: Asked[] = [];
  const answers = [...(options.switchAnswers ?? [])];
  const together = options.group ? { together: [PEER] } : {};
  const app: HomeAppApi = {
    ...(options.alive ? { reviewSession: () => options.alive as () => boolean } : {}),
    call: (async (name: string, input: Record<string, unknown>) => {
      asked.push({ name, input });
      if (name === 'rules.switch') {
        const next = answers.shift();
        if (next instanceof HomeBoxV2Error) throw next;
        return next ?? { rule: input.rule, on: input.on };
      }
      if (name !== 'rules.operations') throw new Error(`unexpected ${name}`);
      const of = input.of as { rule: string };
      if (of.rule === PEER)
        return {
          status: 'review',
          review: {
            ...rest,
            of: { of: 'rule', rule: PEER },
            together: [RULE],
            digest: PEER_DIGEST,
            from: 0,
            effects: [...first.effects, ...rest.effects],
            next: null,
          },
        };
      const page = input.page as { from: number } | undefined;
      return { status: 'review', review: page ? { ...rest, ...together } : { ...first, ...together } };
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { app, asked, wrapper, qc };
}

describe('a review on the screen', () => {
  it('reads every page as the person looks, and nothing without something to review', async () => {
    const { app, asked, wrapper } = box();
    const hook = renderHook(
      ({ of }: { of: { of: 'rule'; rule: string } | null }) => useHomeOperationReview(app, of),
      { wrapper, initialProps: { of: null as { of: 'rule'; rule: string } | null } },
    );
    await act(async () => {});
    expect(asked).toHaveLength(0);
    expect(hook.result.current.review.state).toBe('idle');
    hook.rerender({ of: { of: 'rule', rule: RULE } });
    await waitFor(() => expect(hook.result.current.review.state).toBe('ready'));
    const r = hook.result.current.review;
    expect(r.state === 'ready' && r.review.effects).toHaveLength(11);
    expect(asked.filter((a) => a.name === 'rules.operations')).toHaveLength(2);
  });

  it('drops what it read when the session it began in closed or changed', async () => {
    let alive = true;
    const { app, wrapper } = box({ alive: () => alive });
    alive = false;
    const hook = renderHook(() => useHomeOperationReview(app, { of: 'rule', rule: RULE }), { wrapper });
    await waitFor(() => expect(hook.result.current.review.state).toBe('failed'));
  });
});

describe('a group switching on', () => {
  it('reads the rule, then each rule that switches with it, and names every digest', async () => {
    const { app, asked, wrapper } = box({ group: true });
    const hook = renderHook(() => useHomeSwitchReview(app, RULE), { wrapper });
    await waitFor(() => expect(hook.result.current.reviewed).not.toBeNull());
    expect(hook.result.current.reviewed).toEqual({
      reviewed: first.digest,
      together: [{ rule: PEER, reviewed: PEER_DIGEST }],
    });
    expect(hook.result.current.read).toBe(2);
    expect(hook.result.current.total).toBe(2);
    expect(hook.result.current.reading).toBe(false);
    const ruled = asked.map((a) => (a.input.of as { rule: string }).rule);
    expect(ruled).toEqual([RULE, RULE, PEER]);
  });
});

describe('the switch from 2.28', () => {
  it('on waits for the review, then names it with the whole group; off acts at once', async () => {
    const { app, asked, wrapper } = box();
    const hook = renderHook(() => useHomeRuleSwitch(app, { reviews: true }), { wrapper });
    await act(() => hook.result.current.set(RULE, true));
    expect(hook.result.current.review).toEqual({ rule: RULE, anyway: false, approve: false });
    expect(asked).toHaveLength(0);
    let err: unknown = 'none';
    await act(async () => {
      err = await hook.result.current.confirm({
        reviewed: first.digest,
        together: [{ rule: PEER, reviewed: PEER_DIGEST }],
      });
    });
    expect(err).toBeNull();
    expect(hook.result.current.review).toBeNull();
    expect(asked[0]).toEqual({
      name: 'rules.switch',
      input: {
        rule: RULE,
        on: true,
        reviewed: first.digest,
        together: [{ rule: PEER, reviewed: PEER_DIGEST }],
      },
    });
    await act(() => hook.result.current.set(RULE, false));
    expect(asked[1]).toEqual({ name: 'rules.switch', input: { rule: RULE, on: false } });
  });

  it('a changed review keeps the sheet open with why; another refusal closes it', async () => {
    const changed = new HomeBoxV2Error({
      code: 'expired',
      operation: OPERATION_REFUSALS.reviewChanged,
    } as never);
    const checkNeeded = new HomeBoxV2Error({ code: 'check_needed', rule: RULE, state: 'checking' } as never);
    const { app, wrapper } = box({ switchAnswers: [changed, checkNeeded] });
    const hook = renderHook(() => useHomeRuleSwitch(app, { reviews: true }), { wrapper });
    await act(() => hook.result.current.set(RULE, true, true));
    let err: { code: string } | null = null;
    await act(async () => {
      err = (await hook.result.current.confirm({ reviewed: first.digest })) as { code: string } | null;
    });
    expect(err).toMatchObject({ code: 'expired' });
    expect(hook.result.current.review).toEqual({ rule: RULE, anyway: true, approve: false });
    expect(hook.result.current.error).toBeNull();
    await act(async () => {
      err = (await hook.result.current.confirm({ reviewed: first.digest })) as { code: string } | null;
    });
    expect(err).toMatchObject({ code: 'check_needed' });
    expect(hook.result.current.review).toBeNull();
    expect(hook.result.current.checkNeeded).toMatchObject({ asked: RULE });
    hook.result.current.cancelReview();
  });

  it('below 2.28 switching on acts at once and names nothing', async () => {
    const { app, asked, wrapper } = box();
    const hook = renderHook(() => useHomeRuleSwitch(app), { wrapper });
    await act(() => hook.result.current.set(RULE, true));
    expect(hook.result.current.review).toBeNull();
    expect(asked[0]).toEqual({ name: 'rules.switch', input: { rule: RULE, on: true } });
    act(() => hook.result.current.approve(RULE));
    expect(hook.result.current.review).toBeNull();
  });
});

describe('Take over anyway from 2.46', () => {
  const ENTITY = 'automation.evening_lights';
  const DOUBT = { rule: RULE, entity: ENTITY, name: 'Evening lights', why: 'refused' as const };
  const since = '2026-12-07T00:00:00+01:00';

  /** The evening rule as the tab last read it: off, Take over paused on Home Assistant's refusal unless `problem`. */
  function row(over: Partial<RuleRow> = {}): RuleRow {
    return {
      rule: RULE,
      on: false,
      problem: { problem: 'counterpart', entity: ENTITY, why: 'refused' },
      takesOver: [{ entity: ENTITY, name: 'Evening lights', state: 'on', switched: null }],
      ...over,
    } as RuleRow;
  }

  function seeded(rows: RuleRow[], minor = HOME_NATIVE_CONTROL_MINOR, switchAnswers: unknown[] = []) {
    const b = box({ switchAnswers });
    b.qc.setQueryData(homeAppQueryKey('rules', { all: true }), { rules: rows, total: rows.length });
    const hook = renderHook(() => useHomeRuleSwitch(b.app, { reviews: true, minor }), { wrapper: b.wrapper });
    const switched = () => b.asked.filter((a) => a.name === 'rules.switch').map((a) => a.input);
    return { ...b, hook, switched };
  }

  const checking = { state: 'waiting' as const, matched: 0, differed: 0, since };

  it('asks the owner about Home Assistant before a check’s anyway, and sends each decision after review', async () => {
    const { hook, switched } = seeded([row({ check: checking })]);
    await act(() => hook.result.current.set(RULE, true, true));
    expect(hook.result.current.ownershipNeeded).toEqual({ asked: RULE, check: true, ...DOUBT });
    expect(hook.result.current.review).toBeNull();
    await act(() => hook.result.current.set(RULE, true, { check: true, ownership: true }));
    expect(hook.result.current.ownershipNeeded).toBeNull();
    expect(hook.result.current.review).toEqual({
      rule: RULE,
      anyway: true,
      approve: false,
      ownership: DOUBT,
    });
    expect(switched()).toHaveLength(0);
    await act(async () => {
      await hook.result.current.confirm({ reviewed: first.digest });
    });
    expect(switched()).toEqual([
      { rule: RULE, on: true, anyway: true, confirmOwnership: true, reviewed: first.digest },
    ]);
  });

  it('an ownership confirmation alone cannot override an unrelated check', async () => {
    const { hook, switched } = seeded([row()]);
    await act(() => hook.result.current.set(RULE, true, { ownership: true }));
    await act(async () => {
      await hook.result.current.confirm({ reviewed: first.digest });
    });
    expect(switched()).toEqual([{ rule: RULE, on: true, confirmOwnership: true, reviewed: first.digest }]);
  });

  it('asks about a check the rows show isn’t matched after the ownership yes, and keeps that yes for it alone', async () => {
    const { hook, switched } = seeded([row({ check: checking })]);
    act(() => hook.result.current.askOwnership(RULE));
    expect(hook.result.current.ownershipNeeded).toEqual({ asked: RULE, check: false, ...DOUBT });
    await act(() => hook.result.current.set(RULE, true, { ownership: true }));
    expect(hook.result.current.ownershipNeeded).toBeNull();
    expect(hook.result.current.checkNeeded).toEqual({ asked: RULE, rule: RULE, state: 'waiting' });
    expect(hook.result.current.review).toBeNull();
    await act(() => hook.result.current.set(RULE, true, true));
    expect(hook.result.current.review).toEqual({
      rule: RULE,
      anyway: true,
      approve: false,
      ownership: DOUBT,
    });
    // Kept, the check's ask forgets the ownership yes: the next check yes asks it again.
    act(() => hook.result.current.cancelReview());
    await act(() => hook.result.current.set(RULE, true, { ownership: true }));
    act(() => hook.result.current.clearCheckNeeded());
    await act(() => hook.result.current.set(RULE, true, true));
    expect(hook.result.current.ownershipNeeded).toEqual({ asked: RULE, check: true, ...DOUBT });
    expect(switched()).toHaveLength(0);
  });

  it('a switch on alone tries again and asks nothing more', async () => {
    const { hook } = seeded([row({ check: checking })]);
    await act(() => hook.result.current.set(RULE, true));
    expect(hook.result.current.ownershipNeeded).toBeNull();
    expect(hook.result.current.review).toEqual({ rule: RULE, anyway: false, approve: false });
  });

  it('asks about a doubt on a rule that switches with it', async () => {
    const { hook } = seeded([row({ problem: null, group: 'g1' }), row({ rule: PEER, group: 'g1' })]);
    await act(() => hook.result.current.set(RULE, true, true));
    expect(hook.result.current.ownershipNeeded).toMatchObject({ asked: RULE, rule: PEER, check: true });
  });

  it('without a doubt Home showed, anyway is the check’s alone and an ownership yes switches on as usual', async () => {
    const { hook } = seeded([row({ problem: null, check: checking })]);
    act(() => hook.result.current.askOwnership(RULE));
    expect(hook.result.current.ownershipNeeded).toBeNull();
    await act(() => hook.result.current.set(RULE, true, true));
    expect(hook.result.current.review).toEqual({ rule: RULE, anyway: true, approve: false });
    await act(() => hook.result.current.set(RULE, true, { ownership: true }));
    expect(hook.result.current.review).toEqual({ rule: RULE, anyway: false, approve: false });
  });

  it('below 2.46 a counterpart problem asks nothing more', async () => {
    const { hook } = seeded([row({ check: checking })], HOME_NATIVE_CONTROL_MINOR - 1);
    act(() => hook.result.current.askOwnership(RULE));
    expect(hook.result.current.ownershipNeeded).toBeNull();
    await act(() => hook.result.current.set(RULE, true, true));
    expect(hook.result.current.ownershipNeeded).toBeNull();
    expect(hook.result.current.review).toEqual({ rule: RULE, anyway: true, approve: false });
  });

  it('a reviewed switch held back for its check opens the review again once ownership is said yes to', async () => {
    const checkNeeded = new HomeBoxV2Error({ code: 'check_needed', rule: RULE, state: 'waiting' } as never);
    const { hook, switched } = seeded([row({ check: checking })], HOME_NATIVE_CONTROL_MINOR, [checkNeeded]);
    await act(() => hook.result.current.set(RULE, true));
    await act(async () => {
      await hook.result.current.confirm({ reviewed: first.digest });
    });
    expect(hook.result.current.checkNeeded).toMatchObject({ asked: RULE });
    await act(() => hook.result.current.set(RULE, true, true));
    expect(hook.result.current.ownershipNeeded).toMatchObject({ check: true });
    await act(() => hook.result.current.set(RULE, true, { check: true, ownership: true }));
    expect(hook.result.current.review).toEqual({
      rule: RULE,
      anyway: true,
      approve: false,
      ownership: DOUBT,
    });
    // Only the switch that was held back went: the yes waits for the review.
    expect(switched()).toEqual([{ rule: RULE, on: true, reviewed: first.digest }]);
  });

  it('reads the rule’s own page when the tab wasn’t read', async () => {
    const b = box();
    b.qc.setQueryData(homeAppQueryKey('rule', { rule: RULE }), row());
    const hook = renderHook(
      () => useHomeRuleSwitch(b.app, { reviews: true, minor: HOME_NATIVE_CONTROL_MINOR }),
      { wrapper: b.wrapper },
    );
    await act(() => hook.result.current.set(RULE, true, true));
    expect(hook.result.current.ownershipNeeded).toMatchObject({ rule: RULE, check: true });
  });
});

describe('Bring in’s gaps', () => {
  const gaps = OPERATION_GAPS as unknown as ImportOperationGaps;

  function gapsBox(answers: unknown[]) {
    const asked: Record<string, unknown>[] = [];
    const app: HomeAppApi = {
      call: (async (_name: string, input: Record<string, unknown>) => {
        asked.push(input);
        return answers.shift();
      }) as HomeAppApi['call'],
    };
    return { app, asked };
  }

  it('reads a page, the next on more, and starts over when Bring in ran again', async () => {
    const one = { ...gaps, gaps: gaps.gaps.slice(0, 1), next: { at: gaps.at, from: 1 } };
    const { app, asked } = gapsBox([
      { status: 'gaps', gaps: one },
      { status: 'refused', why: 'changed', digest: null },
      { status: 'gaps', gaps },
    ]);
    const hook = renderHook(() => useHomeImportGaps(app));
    await waitFor(() => expect(hook.result.current.gaps.state).toBe('ready'));
    act(() => hook.result.current.more());
    await waitFor(() => expect(hook.result.current.restarted).toBe(true));
    await waitFor(() => {
      const g = hook.result.current.gaps;
      expect(g.state === 'ready' && g.gaps.gaps.length).toBe(3);
    });
    expect(asked).toEqual([
      { view: 'gaps', limit: 100 },
      { view: 'gaps', page: { at: gaps.at, from: 1 }, limit: 100 },
      { view: 'gaps', limit: 100 },
    ]);
  });

  it('says when no Bring in kept a list, and asks nothing when not enabled', async () => {
    const { app, asked } = gapsBox([{ status: 'gaps', gaps: null }]);
    const off = renderHook(() => useHomeImportGaps(app, false));
    await act(async () => {});
    expect(off.result.current.gaps.state).toBe('idle');
    expect(asked).toHaveLength(0);
    const hook = renderHook(() => useHomeImportGaps(app));
    await waitFor(() => expect(hook.result.current.gaps.state).toBe('none'));
  });
});
