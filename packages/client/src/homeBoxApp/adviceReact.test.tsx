// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import {
  HOME_ADVICE_MINOR,
  HOME_REHEARSAL_MINOR,
  type HomeRole,
  HomeSuggestions,
} from '@whombat/home-api/v2';
import {
  ADVICE_CALL_EXAMPLES,
  OPERATION_REVIEW_FIRST,
  OPERATION_REVIEW_REST,
} from '@whombat/home-api/v2/examples';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { homeAdviceAvailable, homeAdviceWords, homeRehearsalView, homeVerificationView } from './advice';
import { useHomeBackupVerification, useHomeRehearsal, useHomeSuggestions } from './adviceReact';
import type { HomeAppApi } from './api';
import type { HomeConnectionState } from './connection';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './reactBase';

afterEach(cleanup);

const o = { locale: 'nl-NL', timeZone: 'Europe/Amsterdam' };
const words = homeAdviceWords(o.locale);
const owner: Extract<HomeConnectionState, { phase: 'open' }> = {
  phase: 'open',
  api: { major: 2, minor: HOME_ADVICE_MINOR },
  route: 'own_link',
  reach: null,
  you: { role: 'owner', name: 'Mara', person: 'mara' },
};
const report = HomeSuggestions.parse(ADVICE_CALL_EXAMPLES['rules.suggestions'].output);
const idea = ADVICE_CALL_EXAMPLES['rules.suggestions'].output.items[0];
const off = { ...report, enabled: false, items: [], since: null, revision: 'off' };
const draft = { ...idea.draft, draft: 'hd_eveninglightaaaa', rule: null, willBe: 'off' };
const page = (data: object) => ({
  status: 'review',
  review: { ...data, of: { of: 'draft', draft: draft.draft } },
});
const verified = ADVICE_CALL_EXAMPLES['backup.verification'].output;
const first = page(OPERATION_REVIEW_FIRST);
const last = page(OPERATION_REVIEW_REST);

const initial = {
  box: 'linden',
  state: owner as HomeConnectionState,
  role: 'owner' as HomeRole,
  locale: o.locale,
};

function suggestions(call: HomeAppApi['call'], alive = () => true) {
  const app = { call, reviewSession: () => alive };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    ({ box, state, role, locale }) => useHomeSuggestions({ app, box, role, state }, { locale }),
    {
      wrapper,
      initialProps: initial,
    },
  );
  return { ...hook, qc };
}

function draftCall() {
  return vi
    .fn()
    .mockResolvedValueOnce(report)
    .mockResolvedValueOnce(draft)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(last);
}

describe('private suggestions', () => {
  it('only offers the checks in a live, personal owner session on a supporting box', () => {
    expect(homeAdviceAvailable(owner)).toBe(true);
    expect(homeAdviceAvailable({ ...owner, route: 'home_network' })).toBe(true);
    expect(homeAdviceAvailable({ ...owner, route: 'whombat' })).toBe(false);
    expect(homeAdviceAvailable({ ...owner, api: { major: 2, minor: HOME_ADVICE_MINOR - 1 } })).toBe(false);
    expect(homeAdviceAvailable({ ...owner, api: { major: 3, minor: HOME_ADVICE_MINOR } })).toBe(false);
    expect(homeAdviceAvailable({ ...owner, you: { ...owner.you, person: '' } })).toBe(false);
    for (const role of ['admin', 'member'] as const) {
      expect(homeAdviceAvailable({ ...owner, you: { ...owner.you, role } })).toBe(false);
    }
    const call = vi.fn();
    const { result, rerender } = suggestions(call);
    rerender({ ...initial, role: 'admin' });
    expect(result.current).toBeNull();
    rerender({ ...initial, state: { phase: 'connecting' } });
    expect(result.current).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });

  it('opts in on request, dismisses one suggestion and turns off at the revision just seen', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(off)
      .mockResolvedValueOnce(report)
      .mockResolvedValueOnce({ ...report, items: [], revision: 'two' })
      .mockResolvedValueOnce(off);
    const { result } = suggestions(call);
    expect(call).not.toHaveBeenCalled();
    await act(async () => result.current?.toggle());
    expect(result.current?.enabled).toBe(false);
    await act(async () => result.current?.setEnabled());
    expect(result.current?.rows[0]?.replay?.result).toContain(words.suggestions.starts(7));
    await act(async () => result.current?.dismiss(idea.id));
    expect(result.current?.rows).toEqual([]);
    await act(async () => result.current?.setEnabled());
    expect(result.current?.enabled).toBe(false);
    expect(call.mock.calls).toEqual([
      ['rules.suggestions', { language: 'nl' }],
      ['rules.suggestions.set', { language: 'nl', op: 'enable', revision: 'off' }],
      ['rules.suggestions.set', { language: 'nl', op: 'dismiss', id: idea.id, revision: report.revision }],
      ['rules.suggestions.set', { language: 'nl', op: 'disable', revision: 'two' }],
    ]);
  });

  it('discards an expired list and never repeats a dismissal against a newer revision', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(report)
      .mockRejectedValueOnce(new HomeBoxV2Error({ code: 'expired' }))
      .mockResolvedValueOnce({ ...report, revision: 'new' });
    const { result } = suggestions(call);
    await act(async () => result.current?.toggle());
    const dismiss = result.current?.dismiss;
    await act(async () => dismiss?.(idea.id));
    expect(result.current?.error).toBe(words.suggestions.changed);
    expect(result.current?.rows).toEqual([]);
    await act(async () => result.current?.refresh());
    await act(async () => dismiss?.(idea.id));
    expect(call.mock.calls.map(([name]) => name)).toEqual([
      'rules.suggestions',
      'rules.suggestions.set',
      'rules.suggestions',
    ]);
  });

  it('reviews all pages of a new, off draft and saves once with exactly that digest, without caching it', async () => {
    const call = draftCall().mockResolvedValueOnce({ rule: 'new', on: false });
    const { result, qc } = suggestions(call);
    await act(async () => result.current?.toggle());
    await act(async () => result.current?.review(idea.id));
    expect(result.current?.preview?.review.review.effects).toHaveLength(
      OPERATION_REVIEW_FIRST.counts.effects,
    );
    expect(call.mock.calls.map(([name]) => name)).toEqual([
      'rules.suggestions',
      'rules.draft',
      'rules.operations',
      'rules.operations',
    ]);
    expect(call).toHaveBeenNthCalledWith(2, 'rules.draft', idea.draft);
    const save = result.current?.save;
    await act(async () => {
      save?.();
      save?.();
    });
    expect(call).toHaveBeenCalledTimes(5);
    expect(call).toHaveBeenLastCalledWith('rules.save', {
      draft: draft.draft,
      reviewed: OPERATION_REVIEW_FIRST.digest,
    });
    expect(result.current?.saved).toBe('new');
    expect(result.current?.preview).toBeUndefined();
    expect(result.current?.rows).toHaveLength(0);
    expect(qc.getQueryCache().getAll()).toHaveLength(0);
    expect(qc.getMutationCache().getAll()).toHaveLength(0);
  });

  it('does not offer the saved item again when cancelling another review in the same visit', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce({ ...report, items: [idea, { ...idea, id: 'other' }] })
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(last)
      .mockResolvedValueOnce({ rule: 'new', on: false })
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(last);
    const { result } = suggestions(call);
    await act(async () => result.current?.toggle());
    await act(async () => result.current?.review(idea.id));
    await act(async () => result.current?.save?.());
    await act(async () => result.current?.review('other'));
    expect(result.current?.preview?.id).toBe('other');
    act(() => result.current?.cancel());
    expect(result.current?.rows.map((row) => row.id)).toEqual(['other']);
    expect(call.mock.calls.filter(([name]) => name === 'rules.save')).toHaveLength(1);
  });

  it('never sends a review for an existing or switched-on draft and blocks an incomplete or refused review', async () => {
    for (const bad of [{ willBe: 'on' }, { rule: 'existing' }, { takesOver: ['other'] }]) {
      const call = vi
        .fn()
        .mockResolvedValueOnce(report)
        .mockResolvedValueOnce({ ...draft, ...bad });
      const { result } = suggestions(call);
      await act(async () => result.current?.toggle());
      await act(async () => result.current?.review(idea.id));
      expect(call).toHaveBeenCalledTimes(2);
      expect(result.current?.save).toBeNull();
    }
    for (const bad of [{ next: null }, { accepts: false }]) {
      const call = vi
        .fn()
        .mockResolvedValueOnce(report)
        .mockResolvedValueOnce(draft)
        .mockResolvedValueOnce(page({ ...OPERATION_REVIEW_FIRST, ...bad }))
        .mockResolvedValueOnce(page({ ...OPERATION_REVIEW_REST, ...bad }));
      const { result } = suggestions(call);
      await act(async () => result.current?.toggle());
      await act(async () => result.current?.review(idea.id));
      expect(result.current?.save).toBeNull();
    }
  });

  it('keeps conflicts and overrides inspectable without creating a draft, and qualifies an incomplete replay', async () => {
    const call = vi.fn().mockResolvedValueOnce({
      ...report,
      truncated: true,
      items: ['conflict', 'override'].map((kind) => ({
        ...idea,
        id: kind,
        kind,
        draft: undefined,
        rule: 'existing',
        replay: { ...idea.replay, incomplete: true, conflicts: 2, unknown: 1 },
      })),
    });
    const { result } = suggestions(call);
    await act(async () => result.current?.toggle());
    expect(result.current?.partial).toBe(true);
    expect(result.current?.rows).toHaveLength(2);
    for (const row of result.current?.rows ?? []) {
      expect(row.rule).toBe('existing');
      expect(row.canDraft).toBe(false);
      expect(row.replay?.result).toContain(words.suggestions.conflicts(2));
      expect(row.replay?.result).toContain(words.suggestions.unknown(1));
      expect(row.replay?.caution).toBe(words.suggestions.incomplete);
      await act(async () => result.current?.review(row.id));
    }
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('drops evidence on a lost write, refreshes by reading and hides the panel on a refusal', async () => {
    const call = draftCall()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(report)
      .mockRejectedValueOnce(new HomeBoxV2Error({ code: 'not_allowed', need: 'owner' }));
    const { result, qc } = suggestions(call);
    const list = homeAppQueryKey('rules', { all: true });
    qc.setQueryData(list, { rules: [], total: 0 });
    await act(async () => result.current?.toggle());
    await act(async () => result.current?.review(idea.id));
    await act(async () => result.current?.save?.());
    expect(result.current?.error).toBe(words.suggestions.saveUnknown);
    expect(qc.getQueryState(list)?.isInvalidated).toBe(true);
    expect(result.current?.rows).toEqual([]);
    await act(async () => result.current?.refresh());
    expect(call).toHaveBeenLastCalledWith('rules.suggestions', { language: 'nl' });
    await act(async () => result.current?.refresh());
    expect(result.current).toBeNull();
    expect(call.mock.calls.filter(([name]) => name === 'rules.save')).toHaveLength(1);
  });

  it('ends a confirmation when the box, language, role, session or person changes, even for an old callback', async () => {
    for (const change of [
      { box: 'other' },
      { locale: 'en' },
      { role: 'member' as const },
      { state: { ...owner } },
      { state: { ...owner, you: { ...owner.you, person: 'new' } } },
    ]) {
      const call = draftCall();
      const { result, rerender } = suggestions(call);
      await act(async () => result.current?.toggle());
      await act(async () => result.current?.review(idea.id));
      const save = result.current?.save;
      expect(save).toBeTypeOf('function');
      rerender({ ...initial, ...change });
      expect(result.current?.preview).toBeUndefined();
      rerender(initial);
      expect(result.current?.expanded).toBe(false);
      await act(async () => save?.());
      expect(call).toHaveBeenCalledTimes(4);
    }
  });

  it('rechecks the sealed session at confirmation even before the screen hears of a disconnect', async () => {
    let open = true;
    const call = draftCall();
    const { result, rerender } = suggestions(call, () => open);
    await act(async () => result.current?.toggle());
    await act(async () => result.current?.review(idea.id));
    expect(result.current?.save).toBeTypeOf('function');
    open = false;
    await act(async () => result.current?.save?.());
    expect(call).toHaveBeenCalledTimes(4);
    rerender(initial);
    expect(result.current).toBeNull();
  });

  it('drops a late reply even if the same person reopens the card', async () => {
    let finish!: (value: HomeSuggestions) => void;
    const late = new Promise<HomeSuggestions>((resolve) => {
      finish = resolve;
    });
    const call = vi.fn().mockReturnValueOnce(late).mockResolvedValueOnce(off);
    const { result } = suggestions(call);
    act(() => result.current?.toggle());
    act(() => result.current?.toggle());
    await act(async () => result.current?.toggle());
    await act(async () => finish(report));
    expect(result.current?.enabled).toBe(false);
    expect(result.current?.rows).toEqual([]);
  });
});

describe('restore tests', () => {
  it('distinguishes a new failure from the last successful test and identifies each backup in Home time', () => {
    const w = words.backup;
    const view = homeVerificationView(
      {
        ...verified,
        state: 'failed',
        reason: 'restore',
        attemptedAt: '2026-12-20T14:00:00Z',
        backupAt: '2026-12-20T13:40:00Z',
      },
      o,
    );
    expect(view.detail).toBe(w.reason.restore);
    expect(view.times.map((row) => row.label)).toEqual([w.attempted, w.backup, w.success, w.verified]);
    expect(view.times.map((row) => row.when.slice(-5))).toEqual(['15:00', '14:40', '03:14', '03:12']);
    for (const state of ['running', 'never', 'unavailable', 'failed'] as const) {
      const unverified = homeVerificationView({ state }, o);
      expect(unverified.label).toBe(w.state[state]);
      expect(unverified.times).toEqual([]);
    }
  });

  it('ignores a successful test that arrives after moving to another home', async () => {
    let finish!: (value: typeof verified) => void;
    const late = new Promise<typeof verified>((resolve) => {
      finish = resolve;
    });
    const app = { call: vi.fn().mockReturnValueOnce(late).mockResolvedValueOnce({ state: 'never' }) };
    const { result, rerender } = renderHook(
      ({ box, role, state }) => useHomeBackupVerification({ box, role, state, app }, o),
      { initialProps: initial },
    );
    await act(async () => rerender({ ...initial, box: 'other' }));
    await act(async () => finish(verified));
    expect(result.current?.view?.state).toBe('never');
    expect(result.current?.view?.times).toEqual([]);
    rerender({ ...initial, role: 'member' });
    expect(result.current).toBeNull();
    expect(app.call).toHaveBeenCalledTimes(2);
  });

  it('asks only for a result and never shows stale success after a refusal', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(verified)
      .mockRejectedValueOnce(new HomeBoxV2Error({ code: 'unknown_call', call: 'backup.verification' }));
    const app = { call };
    const { result, rerender } = renderHook(
      ({ box, role, state }) => useHomeBackupVerification({ box, role, state, app }, o),
      { initialProps: { ...initial, role: 'admin' as HomeRole } },
    );
    expect(call).not.toHaveBeenCalled();
    await act(async () => rerender(initial));
    expect(result.current?.view?.state).toBe('verified');
    await act(async () => result.current?.refresh());
    expect(result.current).toBeNull();
    expect(call.mock.calls).toEqual(Array(2).fill(['backup.verification', {}]));
  });
});

describe('private Beta comparisons', () => {
  const compared = ADVICE_CALL_EXAMPLES['updates.rehearsal'].output;
  const w = words.rehearsal;
  it('only reads in a compatible personal owner session and forgets the result when it ends', async () => {
    const app = { call: vi.fn().mockResolvedValueOnce(compared).mockResolvedValueOnce({ state: 'never' }) };
    const recent = { ...initial, state: { ...owner, api: { major: 2, minor: HOME_REHEARSAL_MINOR } } };
    const { result, rerender } = renderHook(
      ({ box, state, role }) => useHomeRehearsal({ app, box, state, role }, o),
      { initialProps: initial },
    );
    rerender({ ...recent, role: 'admin' });
    rerender({ ...recent, state: { ...recent.state, route: 'whombat' } });
    expect(app.call).not.toHaveBeenCalled();
    await act(async () => rerender(recent));
    expect(app.call.mock.calls).toEqual([['updates.rehearsal', {}]]);
    expect(result.current?.label).toBe(w.changed(2));
    expect(result.current?.warn).toBe(true);
    expect(result.current?.view?.detail).toContain(w.heating(2));
    expect(result.current?.view?.noSuccess).toBe(w.incomplete);
    rerender({ ...recent, role: 'member' });
    expect(result.current).toBeNull();
    await act(async () => rerender(recent));
    expect(result.current).toBeNull();
  });
  it('never reports a match for a skipped comparison, no active rules or no coverage', () => {
    const empty = { ...compared, checked: 0, changed: 0, added: 0, removed: 0, heatingRemoved: 0 };
    expect(homeRehearsalView({ ...empty, rules: 0 }, o).label).toBe(w.none);
    expect(homeRehearsalView(empty, o).label).toBe(w.unchecked);
    expect(
      homeRehearsalView(
        { state: 'unavailable', version: compared.version, checkedAt: compared.checkedAt },
        o,
      ),
    ).toMatchObject({ label: w.unavailable, warn: true });
    expect(homeRehearsalView({ ...empty, checked: 12, complete: true }, o)).toMatchObject({
      label: w.same,
      warn: false,
    });
  });
});
