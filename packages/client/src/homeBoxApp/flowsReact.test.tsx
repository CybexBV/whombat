// @vitest-environment jsdom
/**
 * The flow editor against the stand-in Home box: an edit checked, reviewed and saved switched off, then undone; a
 * missing input that never reaches the Home box; a review that changed under the person; an answer that never came,
 * tried again without saving twice; and a session that closed.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { HomeAppApi } from './api';
import { createFakeFlows, FAKE_FLOW_REFS } from './flowsFake';
import type { HomeFlowStepForm } from './flowsForm';
import { HOME_FLOW_SCRIPTS_KEY, HOME_FLOWS_KEY, useHomeFlowEditor, useHomeScriptRemove } from './flowsReact';
import { applyHomeLiveMessage } from './live';
import { makeHomeBoxQueryClient } from './react';

function setup(open = () => true) {
  const fake = createFakeFlows({ now: () => new Date('2026-12-17T17:05:00Z') });
  const drafts: unknown[] = [];
  const app: HomeAppApi = {
    reviewSession: () => open,
    call: (async (call: string, input: { action?: string }) => {
      if (call === 'rules.flows') {
        if (input.action === 'draft') drafts.push(input);
        return fake.answer(input);
      }
      if (call === 'rules.operations') return fake.review(input);
      throw new Error(call);
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const digestOf = (draft: string) => {
    const r = fake.review({ view: 'review', of: { of: 'draft', draft }, limit: 64 });
    if (r?.status !== 'review') throw new Error('review');
    return r.review.digest;
  };
  return { qc, fake, app, wrapper, drafts, digestOf };
}

async function openEvening(h: ReturnType<typeof setup>) {
  const hook = renderHook(() => useHomeFlowEditor(h.app, { locale: 'en' }), { wrapper: h.wrapper });
  await act(() => hook.result.current.openEdit(FAKE_FLOW_REFS.evening));
  await waitFor(() => expect(hook.result.current.phase).toBe('edit'));
  await waitFor(() => expect(hook.result.current.canCheck).toBe(true));
  return hook;
}

describe('the flow editor', () => {
  it('refreshes flows and scripts after another person makes a change', () => {
    const { qc } = setup();
    const keys = [HOME_FLOWS_KEY, HOME_FLOW_SCRIPTS_KEY];
    for (const key of keys) qc.setQueryData(key, []);
    applyHomeLiveMessage(qc, { kind: 'changed', what: ['rules'] } as never);
    for (const key of keys) expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('checks an edit, saves it only naming the review, switched off, and undoes it', async () => {
    const h = setup();
    const hook = await openEvening(h);
    act(() => hook.result.current.change({ ...hook.result.current.form, name: 'Evening lights, later' }));
    await act(() => hook.result.current.check());
    expect(hook.result.current.phase).toBe('review');
    const draft = hook.result.current.draft as string;
    expect(hook.result.current.compare).toMatchObject({ changed: 1, any: true });
    expect(hook.result.current.outputs?.sets.length).toBeGreaterThan(0);

    // Without the review's digest nothing is sent.
    await act(() => hook.result.current.save(null));
    expect(hook.result.current.phase).toBe('review');

    await act(() => hook.result.current.save(h.digestOf(draft)));
    expect(hook.result.current.phase).toBe('saved');
    expect(hook.result.current.receipt?.saved).toMatchObject({ kind: 'flow', on: false });
    expect(h.fake.flows().find((f) => f.rule === FAKE_FLOW_REFS.evening)?.name).toBe('Evening lights, later');

    await act(() => hook.result.current.undo());
    expect(hook.result.current.phase).toBe('undone');
    expect(h.fake.flows().find((f) => f.rule === FAKE_FLOW_REFS.evening)?.name).toBe(
      'Evening lights in turn',
    );
  });

  it('keeps a missing input from the Home box and names it at its step', async () => {
    const h = setup();
    const hook = await openEvening(h);
    const form = hook.result.current.form;
    const sides = form.do[0] as Extract<HomeFlowStepForm, { do: 'parallel' }>;
    const first = sides.branches[0]?.steps[0] as Extract<HomeFlowStepForm, { do: 'call' }>;
    const broken = {
      ...sides,
      branches: [{ steps: [{ ...first, args: [] }] }, ...sides.branches.slice(1)],
    };
    act(() => hook.result.current.change({ ...form, do: [broken, ...form.do.slice(1)] }));
    await act(() => hook.result.current.check());
    expect(h.drafts).toHaveLength(0);
    expect(hook.result.current.phase).toBe('edit');
    expect(hook.result.current.problems).toContainEqual(
      expect.objectContaining({ why: 'param_missing', param: 'light' }),
    );
  });

  it('reads the review again when it changed, and saves once when an answer was lost', async () => {
    const h = setup();
    const hook = await openEvening(h);
    act(() => hook.result.current.change({ ...hook.result.current.form, name: 'Evening once' }));
    await act(() => hook.result.current.check());
    const draft = hook.result.current.draft as string;
    const old = h.digestOf(draft);
    h.fake.shiftReviews();
    await act(() => hook.result.current.save(old));
    expect(hook.result.current.phase).toBe('review');
    expect(hook.result.current.reviewChanged).toBe(1);
    expect(hook.result.current.error).toMatch(/read it again/i);

    // The review read again; then the save's answer never comes, so it is tried again with the same request.
    const fresh = h.digestOf(draft);
    h.fake.loseNextSave();
    await act(() => hook.result.current.save(fresh));
    expect(hook.result.current.phase).toBe('review');
    expect(hook.result.current.error).toMatch(/didn’t confirm/);
    await act(() => hook.result.current.save(fresh));
    expect(hook.result.current.phase).toBe('saved');
    expect(hook.result.current.again).toBe(true);
    expect(h.fake.saves()).toBe(1);
  });

  it('starts nothing without an open session', () => {
    const h = setup(() => false);
    const closed: HomeAppApi = { ...h.app, reviewSession: () => null };
    const hook = renderHook(() => useHomeFlowEditor(closed, { locale: 'en' }), { wrapper: h.wrapper });
    act(() => hook.result.current.openNew());
    expect(hook.result.current.phase).toBe('unavailable');
    expect(hook.result.current.error).toMatch(/Reconnect/);
  });

  it('refuses to save an edit of a flow that is on', async () => {
    const h = setup();
    const hook = renderHook(() => useHomeFlowEditor(h.app, { locale: 'en' }), { wrapper: h.wrapper });
    await act(() => hook.result.current.openEdit(FAKE_FLOW_REFS.bath));
    await waitFor(() => expect(hook.result.current.canCheck).toBe(true));
    act(() => hook.result.current.change({ ...hook.result.current.form, name: 'Bath, renamed' }));
    await act(() => hook.result.current.check());
    await act(() => hook.result.current.save(h.digestOf(hook.result.current.draft as string)));
    expect(hook.result.current.phase).toBe('review');
    expect(hook.result.current.error).toMatch(/Switch it off first/);
  });
});

describe('removing a script', () => {
  it('names the flows that use it and changes nothing', async () => {
    const h = setup();
    const hook = renderHook(
      () => useHomeScriptRemove(h.app, { locale: 'en', rule: () => 'Bathroom light after a warm shower' }),
      { wrapper: h.wrapper },
    );
    await act(() => hook.result.current.remove({ script: FAKE_FLOW_REFS.light, name: 'Light', revision: 3 }));
    expect(hook.result.current.phase).toBe('idle');
    expect(hook.result.current.error).toContain('Bathroom light after a warm shower');
    expect(h.fake.scripts()).toHaveLength(2);
  });
});
