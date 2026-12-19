// @vitest-environment jsdom
/**
 * The assistant on the Home machine in React (Home API 2.47), over the stand-in Home box: nothing is read for anyone but
 * the owner; the status is read once and again only when the owner asks; a code comes only from an approval at home at
 * the revision seen, lives in the hook alone, and goes when it runs out, when the owner puts it away and when the
 * session changes; refusals, lost and stray answers are said and nothing is sent again by itself.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import {
  createFakeAssistantHost,
  FAKE_ASSISTANT_HOST_CODE,
  fakeAssistantHostStatus,
} from './assistantHostFake';
import { HOME_ASSISTANT_HOST_TICK, useHomeAssistantHost } from './assistantHostReact';
import { makeHomeBoxQueryClient } from './reactBase';

const START = Date.parse('2026-12-19T10:00:00Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  HOME_ASSISTANT_HOST_TICK.ms = 10;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  HOME_ASSISTANT_HOST_TICK.ms = 1_000;
});

function hook(box: ReturnType<typeof createFakeAssistantHost>, qc = makeHomeBoxQueryClient()) {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { ...renderHook(() => useHomeAssistantHost(box.connection), { wrapper }), qc };
}

const statusReads = (box: ReturnType<typeof createFakeAssistantHost>) =>
  box.calls.filter((c) => c.action === 'status').length;
const approvals = (box: ReturnType<typeof createFakeAssistantHost>) =>
  box.calls.filter((c) => c.action === 'authorize');

async function read(box: ReturnType<typeof createFakeAssistantHost>) {
  const view = hook(box);
  await waitFor(() => expect(view.result.current.status).not.toBeNull());
  return view;
}

describe('who it reads for', () => {
  it('reads nothing for an admin, a member or a Home box below 2.47', async () => {
    for (const box of [
      createFakeAssistantHost({ status: fakeAssistantHostStatus('available'), role: 'admin' }),
      createFakeAssistantHost({ status: fakeAssistantHostStatus('available'), role: 'member' }),
      createFakeAssistantHost({ status: fakeAssistantHostStatus('available'), minor: 46 }),
    ]) {
      const { result } = hook(box);
      await act(async () => {});
      expect(result.current.place === 'unavailable' || result.current.place === 'older').toBe(true);
      expect(result.current.status).toBeNull();
      expect(box.calls).toEqual([]);
    }
  });

  it('reads the status once, and again only when the owner asks', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('running') });
    const { result } = await read(box);
    expect(result.current.place).toBe('approve');
    await act(async () => {
      vi.setSystemTime(START + 10 * 60_000);
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(statusReads(box)).toBe(1);
    act(() => result.current.check());
    await waitFor(() => expect(statusReads(box)).toBe(2));
  });

  it('shows the status away from home but approves nothing there', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('available'), route: 'own_link' });
    const { result } = await read(box);
    expect(result.current.place).toBe('status');
    expect(result.current.mayApprove('install')).toBe(false);
    await act(() => result.current.authorize('install', result.current.status?.revision ?? null));
    expect(approvals(box)).toEqual([]);
  });
});

describe('a code', () => {
  it('comes for the step at the revision seen, with the install’s disclosure, and is kept nowhere but the hook', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('available', { internet: true }) });
    const { result, qc } = await read(box);
    const seen = result.current.status?.revision ?? null;
    await act(() => result.current.authorize('install', seen));
    expect(approvals(box)).toEqual([
      { action: 'authorize', purpose: 'install', revision: seen, disclosure: 1, internet: true },
    ]);
    const step = result.current.step;
    expect(step.step).toBe('code');
    if (step.step !== 'code') return;
    expect(step.code.code).toBe(FAKE_ASSISTANT_HOST_CODE);
    expect(
      JSON.stringify(
        qc
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain(FAKE_ASSISTANT_HOST_CODE);
    // Nothing is read or asked again while it shows.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(box.calls.length).toBe(2);
  });

  it('clears a first setup that didn’t finish with its own approval, and never keeps it off', async () => {
    const box = createFakeAssistantHost({
      status: fakeAssistantHostStatus('failed', { failure: 'storage' }),
    });
    const { result } = await read(box);
    expect(result.current.mayApprove('discard')).toBe(true);
    expect(result.current.mayApprove('disable')).toBe(false);
    const seen = result.current.status?.revision ?? null;
    await act(() => result.current.authorize('disable', seen));
    expect(approvals(box)).toEqual([]);
    await act(() => result.current.authorize('discard', seen));
    expect(approvals(box)).toEqual([{ action: 'authorize', purpose: 'discard', revision: seen }]);
    const step = result.current.step;
    expect(step.step === 'code' && step.code.purpose).toBe('discard');
  });

  it('goes when it runs out, and nothing is asked again', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('running') });
    const { result } = await read(box);
    await act(() => result.current.authorize('stop', result.current.status?.revision ?? null));
    expect(result.current.step.step).toBe('code');
    await act(async () => {
      vi.setSystemTime(START + 301_000);
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(result.current.step).toEqual({ step: 'idle', said: { kind: 'expired' } });
    expect(approvals(box).length).toBe(1);
  });

  it('goes the moment the session changes', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('running') });
    const { result } = await read(box);
    await act(() => result.current.authorize('disable', result.current.status?.revision ?? null));
    expect(result.current.step.step).toBe('code');
    act(() => box.reopen());
    await waitFor(() => expect(result.current.step).toEqual({ step: 'idle', said: { kind: 'session' } }));
  });

  it('goes when the owner puts it away, and the status is read once to show where the step stands', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('running') });
    const { result } = await read(box);
    await act(() => result.current.authorize('stop', result.current.status?.revision ?? null));
    act(() => result.current.hide());
    expect(result.current.step).toEqual({ step: 'idle', said: { kind: 'hidden' } });
    await waitFor(() => expect(statusReads(box)).toBe(2));
    expect(result.current.status?.pending?.purpose).toBe('stop');
  });
});

describe('what doesn’t give a code', () => {
  it('a status that moved on since the owner read it: said, read again, nothing sent', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('available') });
    const { result } = await read(box);
    await act(() => result.current.authorize('install', 'c4d5e6f708192a3b4c5d6e7f8091a2b3'));
    expect(approvals(box)).toEqual([]);
    expect(result.current.step).toEqual({ step: 'idle', said: { kind: 'refused', why: 'stale' } });
    await waitFor(() => expect(statusReads(box)).toBe(2));
  });

  it('the Home box’s refusal: said, and the status read again when it moved on', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('available') });
    const { result } = await read(box);
    const seen = result.current.status?.revision ?? null;
    box.report({ state: 'available' });
    await act(() => result.current.authorize('install', seen));
    expect(result.current.step).toEqual({ step: 'idle', said: { kind: 'refused', why: 'stale' } });
    await waitFor(() => expect(result.current.status?.revision).toBe(box.status().revision));
    expect(approvals(box).length).toBe(1);
  });

  it('an answer for another step or revision: dropped with its code', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('running') });
    const { result } = await read(box);
    const seen = result.current.status?.revision ?? '';
    box.answerWith(() => ({
      status: 'authorized',
      purpose: 'disable',
      code: '123456',
      expires: new Date(START + 60_000).toISOString(),
      attempts: 5,
      revision: seen,
    }));
    await act(() => result.current.authorize('stop', seen));
    expect(result.current.step).toEqual({ step: 'idle', said: { kind: 'bad' } });
  });

  it('a lost answer: said, and nothing is sent again', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('running') });
    const { result } = await read(box);
    box.answerWith(() => new HomeBoxV2Error({ code: 'unreachable', since: new Date(START).toISOString() }));
    await act(() => result.current.authorize('stop', result.current.status?.revision ?? null));
    expect(result.current.step).toEqual({ step: 'idle', said: { kind: 'lost' } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(approvals(box).length).toBe(1);
  });

  it('a step the state doesn’t offer: nothing is sent', async () => {
    const box = createFakeAssistantHost({ status: fakeAssistantHostStatus('running') });
    const { result } = await read(box);
    expect(result.current.mayApprove('start')).toBe(false);
    await act(() => result.current.authorize('start', result.current.status?.revision ?? null));
    expect(approvals(box)).toEqual([]);
  });
});
