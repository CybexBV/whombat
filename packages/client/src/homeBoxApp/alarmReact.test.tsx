// @vitest-environment jsdom
/**
 * The local alarm in React (Home API 2.34), over Willow Lane, an invented home: the alarm read only where Home speaks
 * it; a person's request sent once at the revision held and only while that answer still offers it; a refusal or a
 * lost answer reads the alarm again and sends nothing again; an answer that comes after the session changed is
 * dropped; and the owner's review saved with its token while it holds, never after, and dropped with the session.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { AlarmSetupPreview, AlarmStatus, AlarmStatusBase } from '@whombat/home-api/v2';
import { alarmStatusFor } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { homeAlarmAccess } from './alarm';
import { useHomeAlarm, useHomeAlarmRequest, useHomeAlarmSetupChange } from './alarmReact';
import type { HomeAppApi } from './api';
import { makeHomeBoxQueryClient } from './react';

type Sent = { call: string; input: Record<string, unknown> };

function stub(answer: (call: string, input: Record<string, unknown>) => unknown) {
  const sent: Sent[] = [];
  const api: HomeAppApi = {
    call: (async (call: string, input: Record<string, unknown>) => {
      sent.push({ call, input });
      return answer(call, input);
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

const SANNE = 'hp_sannewillowlanea';
const V34 = { major: 2, minor: 34 };

function status(checked = new Date().toISOString()): AlarmStatus {
  const base: AlarmStatusBase = {
    status: 'alarm',
    revision: 41,
    setupRevision: 3,
    operation: 'shadow',
    outputs: 'disconnected',
    fault: null,
    fenced: false,
    checked,
    partitions: [
      {
        id: 'main',
        name: 'House',
        modes: ['armed_away'],
        phase: 'disarmed',
        mode: null,
        since: checked,
        deadline: null,
        sirenUntil: null,
        audible: false,
        bypassed: [],
        maxBypass: 0,
        remoteDisarm: false,
        blocking: [],
        lockedUntil: null,
      },
    ],
    zones: [
      {
        id: 'back_door',
        name: 'Back door',
        partition: 'main',
        type: 'entry_exit',
        modes: ['armed_away'],
        bypassable: false,
      },
    ],
    sirens: [],
    access: [
      {
        id: 'garden_gate',
        name: 'Garden gate',
        kind: 'gate',
        partition: null,
        armRequiresSecured: false,
        remoteRelease: true,
        secured: 'secured',
        lockedUntil: null,
      },
    ],
    latches: [],
    gaps: null,
  };
  return alarmStatusFor(base, [{ person: SANNE, arm: ['main'], disarm: [], access: ['garden_gate'] }], {
    person: SANNE,
    role: 'member',
  });
}

const member = homeAlarmAccess(V34, { role: 'member', route: 'home_network', connected: true });
const ARM = { kind: 'arm', partition: 'main', mode: 'armed_away', bypass: [] } as const;

describe('reading the alarm', () => {
  it('asks nothing below 2.34 or while offline, and reads it at 2.34', async () => {
    const { api, sent } = stub(() => status());
    const { wrapper } = wrapperOf();
    const opts = { role: 'member' as const, route: 'home_network' as const, person: SANNE };
    renderHook(() => useHomeAlarm(api, { ...opts, version: { major: 2, minor: 33 }, connected: true }), {
      wrapper,
    });
    renderHook(() => useHomeAlarm(api, { ...opts, version: V34, connected: false }), { wrapper });
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toEqual([]);
    const { result } = renderHook(() => useHomeAlarm(api, { ...opts, version: V34, connected: true }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.status?.status).toBe('alarm'));
    expect(sent.map((s) => s.call)).toEqual(['alarm']);
  });
});

describe('a person’s requests', () => {
  it('sends once at the revision held, and reads the alarm again after a refusal without asking again', async () => {
    const { api, sent } = stub((call) =>
      call === 'alarm' ? status() : { status: 'refused', why: 'stale', items: [], revision: 42 },
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeAlarmRequest(api, { box: 'hb_willow', session: 's1' }), {
      wrapper,
    });
    await act(async () => {
      await result.current.send(ARM, { status: status(), access: member });
    });
    expect(result.current.state).toMatchObject({ status: 'refused', why: 'stale' });
    expect(sent.filter((s) => s.call === 'alarm.arm')).toEqual([
      { call: 'alarm.arm', input: { revision: 41, partition: 'main', mode: 'armed_away', bypass: [] } },
    ]);
  });

  it('says a lost answer as unknown and never sends it again by itself', async () => {
    const { api, sent } = stub((call) => {
      if (call === 'alarm.access.release') throw new Error('the session dropped');
      return status();
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeAlarmRequest(api, { box: 'hb_willow', session: 's1' }), {
      wrapper,
    });
    await act(async () => {
      await result.current.send(
        { kind: 'release', access: 'garden_gate' },
        { status: status(), access: member },
      );
    });
    expect(result.current.state.status).toBe('lost');
    await new Promise((r) => setTimeout(r, 30));
    expect(sent.filter((s) => s.call === 'alarm.access.release')).toHaveLength(1);
  });

  it('sends nothing when the answer held is too old or the right isn’t theirs', async () => {
    const { api, sent } = stub(() => status());
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeAlarmRequest(api, { box: 'hb_willow', session: 's1' }), {
      wrapper,
    });
    const old = status(new Date(Date.now() - 45_000).toISOString());
    await act(async () => {
      await result.current.send(ARM, { status: old, access: member });
    });
    expect(result.current.state.status).toBe('not_offered');
    await act(async () => {
      await result.current.send({ kind: 'disarm', partition: 'main' }, { status: status(), access: member });
    });
    expect(sent.some((s) => s.call.startsWith('alarm.'))).toBe(false);
  });

  it('asks one at a time and drops an answer that comes after the session changed', async () => {
    let release: (v: unknown) => void = () => {};
    const { api, sent } = stub((call) =>
      call === 'alarm.arm' ? new Promise((r) => (release = r)) : status(),
    );
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      ({ session }: { session: string }) => useHomeAlarmRequest(api, { box: 'hb_willow', session }),
      { wrapper, initialProps: { session: 's1' } },
    );
    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.send(ARM, { status: status(), access: member });
    });
    await act(async () => {
      await result.current.send(ARM, { status: status(), access: member });
    });
    expect(sent.filter((s) => s.call === 'alarm.arm')).toHaveLength(1);
    rerender({ session: 's2' });
    await act(async () => {
      release({ status: 'done', revision: 42 });
      await first;
    });
    expect(result.current.state.status).toBe('idle');
  });

  it('says a Home error as failed: nothing happened', async () => {
    const { api } = stub((call) => {
      if (call === 'alarm.arm') throw new HomeBoxV2Error({ code: 'not_allowed', need: 'admin' });
      return status();
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeAlarmRequest(api, { box: 'hb_willow', session: 's1' }), {
      wrapper,
    });
    await act(async () => {
      await result.current.send(ARM, { status: status(), access: member });
    });
    expect(result.current.state.status).toBe('failed');
  });
});

describe('the owner’s setup', () => {
  const preview = (expires: string | null): AlarmSetupPreview => ({
    status: 'preview',
    revision: 3,
    change: 'save',
    ready: true,
    digest: 'b'.repeat(64),
    issues: [],
    notes: [],
    owns: [],
    frees: [],
    grants: [],
    clears: { latches: 0, lockouts: 0, evidence: false },
    armed: [],
    confirm: expires ? 'c'.repeat(64) : null,
    expires,
  });

  it('saves what Home reviewed with its token, switched off, and never sends a token that ran out', async () => {
    const held = preview(new Date(Date.now() + 120_000).toISOString());
    const { api, sent } = stub((call) =>
      call === 'alarm.setup.preview'
        ? held
        : { status: 'saved', change: 'save', revision: 4, digest: 'b'.repeat(64), operation: 'off' },
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeAlarmSetupChange(api, { box: 'hb_willow', session: 's1' }), {
      wrapper,
    });
    await act(async () => {
      await result.current.preview(3, null);
    });
    expect(result.current.state).toMatchObject({ status: 'preview', draft: null });
    expect(sent[0]).toEqual({ call: 'alarm.setup.preview', input: { from: 'undo', revision: 3 } });
    await act(async () => {
      await result.current.save(held);
    });
    expect(result.current.state).toEqual({ status: 'saved', change: 'save' });
    expect(sent[1]).toEqual({ call: 'alarm.setup.save', input: { revision: 3, confirm: 'c'.repeat(64) } });
    await act(async () => {
      await result.current.save(preview(new Date(Date.now() - 1).toISOString()));
    });
    expect(result.current.state).toMatchObject({ status: 'refused', why: 'expired' });
    expect(sent.filter((s) => s.call === 'alarm.setup.save')).toHaveLength(1);
  });

  it('drops a review with the session, and switches at the revision and digest seen', async () => {
    const { api, sent } = stub((call) =>
      call === 'alarm.setup.preview'
        ? preview(new Date(Date.now() + 120_000).toISOString())
        : { status: 'set', revision: 3, operation: 'shadow' },
    );
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      ({ session }: { session: string | null }) =>
        useHomeAlarmSetupChange(api, { box: 'hb_willow', session }),
      { wrapper, initialProps: { session: 's1' as string | null } },
    );
    await act(async () => {
      await result.current.preview(3, null);
    });
    expect(result.current.state.status).toBe('preview');
    rerender({ session: null });
    expect(result.current.state.status).toBe('idle');
    rerender({ session: 's1' });
    await act(async () => {
      await result.current.operation(3, 'd'.repeat(64), 'shadow');
    });
    expect(result.current.state).toEqual({ status: 'switched', operation: 'shadow' });
    expect(sent.at(-1)).toEqual({
      call: 'alarm.operation',
      input: { revision: 3, digest: 'd'.repeat(64), operation: 'shadow' },
    });
  });
});
