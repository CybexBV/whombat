// @vitest-environment jsdom
/**
 * The rehearsal's page state in React: one request at a time, only the newest answer counts, a lost answer is read
 * again and never resent, a dropped connection takes the actions away until a fresh read, and access ending drops
 * everything at once. The room's line keeps its own read.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createFakeHandover, FAKE_HANDOVER_ROOM, type FakeHandoverScenario } from './fakeHandover';
import {
  type HandoverRead,
  type HandoverStepInput,
  type HandoverStepResult,
  type HomeHandoverRehearsal,
  handoverReview,
} from './handover';
import { type HandoverSession, useHandoverRehearsal, useHandoverRoomNotice } from './handoverReact';

const OPEN: HandoverSession = { online: true, ended: false };

function setup(scenario: FakeHandoverScenario, session: HandoverSession = OPEN) {
  const fake = createFakeHandover({ scenario });
  const hook = renderHook((s: HandoverSession) => useHandoverRehearsal(fake, s), { initialProps: session });
  return { fake, hook };
}

const ready = async (hook: ReturnType<typeof setup>['hook']) => {
  await waitFor(() => expect(hook.result.current.page.status).toBe('ready'));
  const page = hook.result.current.page;
  if (page.status !== 'ready') throw new Error('not ready');
  return page.report;
};

/** A rehearsal whose answers wait until the test lets them through. */
function held(inner: HomeHandoverRehearsal) {
  const reads: (() => void)[] = [];
  const steps: (() => void)[] = [];
  const failing = { step: false };
  const sent: HandoverStepInput[] = [];
  const source: HomeHandoverRehearsal = {
    read: () =>
      new Promise<HandoverRead>((resolve, reject) => {
        reads.push(() => void inner.read().then(resolve, reject));
      }),
    step: (input) => {
      sent.push(input);
      return new Promise<HandoverStepResult>((resolve, reject) => {
        steps.push(() => (failing.step ? reject(new Error('lost')) : void inner.step(input).then(resolve)));
      });
    },
    room: (room) => inner.room(room),
  };
  return { source, reads, steps, failing, sent };
}

describe('useHandoverRehearsal', () => {
  it('reads once, then shows the report', async () => {
    const { fake, hook } = setup('interrupted');
    const report = await ready(hook);
    expect(report.groups[0]?.phase).toBe('interrupted');
    expect(fake.reads).toBe(1);
  });

  it('a second press while one is on its way sends nothing', async () => {
    const h = held(createFakeHandover({ scenario: 'interrupted' }));
    const hook = renderHook(() => useHandoverRehearsal(h.source, OPEN));
    await act(async () => h.reads.shift()?.());
    await ready(hook as never);
    let first: Promise<string> = Promise.resolve('');
    let second = '';
    await act(async () => {
      first = hook.result.current.act('check', 'lights');
      second = await hook.result.current.act('check', 'lights');
    });
    expect(second).toBe('ignored');
    expect(hook.result.current.busy).toBe('check');
    await act(async () => h.steps.shift()?.());
    expect(await first).toBe('done');
    expect(h.sent).toHaveLength(1);
    await waitFor(() => expect(hook.result.current.busy).toBeNull());
  });

  it('a lost answer is never sent again: the page reads what the rehearsal holds', async () => {
    const h = held(createFakeHandover({ scenario: 'interrupted' }));
    const hook = renderHook(() => useHandoverRehearsal(h.source, OPEN));
    await act(async () => h.reads.shift()?.());
    await ready(hook as never);
    h.failing.step = true;
    let outcome: Promise<string> = Promise.resolve('');
    act(() => {
      outcome = hook.result.current.act('check', 'lights');
    });
    await act(async () => h.steps.shift()?.());
    expect(await outcome).toBe('failed');
    expect(hook.result.current.page.status).toBe('loading');
    await act(async () => h.reads.shift()?.());
    await ready(hook as never);
    expect(h.sent).toHaveLength(1);
  });

  it('an answer to an older read is ignored', async () => {
    const h = held(createFakeHandover({ scenario: 'error' }));
    const hook = renderHook(() => useHandoverRehearsal(h.source, OPEN));
    // The first read fails; Try again reads once more and its answer wins.
    await act(async () => {
      const first = h.reads.shift();
      first?.();
    });
    await waitFor(() => expect(hook.result.current.page.status).toBe('error'));
    act(() => hook.result.current.retry());
    act(() => hook.result.current.retry());
    expect(h.reads).toHaveLength(1);
    await act(async () => h.reads.shift()?.());
    await ready(hook as never);
  });

  it('refuses an action the report doesn’t offer and a review that is out of date', async () => {
    const { fake, hook } = setup('active');
    const report = await ready(hook);
    await act(async () => {
      expect(
        await hook.result.current.act('review', 'lights', handoverReview(report, 'lights', Date.now())),
      ).toBe('ignored');
      expect(await hook.result.current.act('result', 'energy-climate')).toBe('ignored');
      expect(await hook.result.current.act('review', 'energy-climate', null)).toBe('stale');
      const old = handoverReview(report, 'energy-climate', Date.now() - 10 * 60_000);
      expect(await hook.result.current.act('review', 'energy-climate', old)).toBe('stale');
    });
    expect(fake.steps).toHaveLength(0);
    const review = handoverReview(report, 'energy-climate', Date.now());
    await act(async () => {
      expect(await hook.result.current.act('review', 'energy-climate', review)).toBe('done');
    });
    expect(fake.steps.map((s) => s.step)).toEqual(['handback']);
  });

  it('an outside change before the handback: out of date, still paused', async () => {
    const { hook } = setup('stale');
    let report = await ready(hook);
    await act(async () => {
      expect(await hook.result.current.act('check', 'lights')).toBe('done');
    });
    report = await ready(hook);
    const review = handoverReview(report, 'lights', Date.now());
    await act(async () => {
      expect(await hook.result.current.act('review', 'lights', review)).toBe('stale');
    });
    report = await ready(hook);
    expect(report.groups[0]).toMatchObject({ phase: 'interrupted', ready: false });
  });

  it('access ending at the handback drops the report', async () => {
    const { hook } = setup('revoking');
    await ready(hook);
    await act(async () => {
      await hook.result.current.act('check', 'lights');
    });
    const report = await ready(hook);
    await act(async () => {
      expect(
        await hook.result.current.act('review', 'lights', handoverReview(report, 'lights', Date.now())),
      ).toBe('refused');
    });
    expect(hook.result.current.page.status).toBe('lost');
  });

  it('the session ending access drops everything at once; a lost connection only takes the actions away', async () => {
    const { fake, hook } = setup('interrupted');
    await ready(hook);
    hook.rerender({ online: false, ended: false });
    expect(hook.result.current.online).toBe(false);
    await act(async () => {
      expect(await hook.result.current.act('check', 'lights')).toBe('ignored');
    });
    expect(hook.result.current.page.status).toBe('ready');
    // Opening again reads the rehearsal again before anything is offered.
    hook.rerender(OPEN);
    await ready(hook);
    expect(fake.reads).toBe(2);
    hook.rerender({ online: false, ended: true });
    expect(hook.result.current.page.status).toBe('lost');
    expect(hook.result.current.online).toBe(false);
  });

  it('an empty rehearsal reads once more on Check again', async () => {
    const { fake, hook } = setup('empty');
    await waitFor(() => expect(hook.result.current.page.status).toBe('empty'));
    act(() => hook.result.current.retry());
    await ready(hook);
    expect(fake.reads).toBe(2);
  });

  it('something that is not a dry-run report is never drawn', async () => {
    const { hook } = setup('invalid');
    await waitFor(() => expect(hook.result.current.page.status).toBe('invalid'));
    act(() => hook.result.current.retry());
    expect(hook.result.current.page.status).toBe('invalid');
  });
});

describe('useHandoverRoomNotice', () => {
  it('reads the room’s own line, never the report, and Check again only reads', async () => {
    const fake = createFakeHandover({ scenario: 'interrupted', owner: false });
    const hook = renderHook((s: HandoverSession) => useHandoverRoomNotice(fake, FAKE_HANDOVER_ROOM, s), {
      initialProps: OPEN,
    });
    await waitFor(() => expect(hook.result.current.notice?.state).toBe('paused'));
    await act(async () => {
      expect(await hook.result.current.check()).toBe('paused');
    });
    expect(fake.reads).toBe(0);
    expect(fake.steps).toHaveLength(0);
    hook.rerender({ online: true, ended: true });
    expect(hook.result.current.notice).toBeNull();
  });

  it('a failed read keeps the light and says its state is unknown', async () => {
    const inner = createFakeHandover({ scenario: 'interrupted' });
    let fail = false;
    const source: HomeHandoverRehearsal = {
      read: () => inner.read(),
      step: (input) => inner.step(input),
      room: (room) => (fail ? Promise.reject(new Error('no reply')) : inner.room(room)),
    };
    const hook = renderHook(() => useHandoverRoomNotice(source, FAKE_HANDOVER_ROOM, OPEN));
    await waitFor(() => expect(hook.result.current.notice?.state).toBe('paused'));
    fail = true;
    await act(async () => {
      expect(await hook.result.current.check()).toBe('failed');
    });
    expect(hook.result.current.notice).toMatchObject({ state: 'unknown', device: 'Reading lamp' });
  });
});
