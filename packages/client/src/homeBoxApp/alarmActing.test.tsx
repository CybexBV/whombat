// @vitest-environment jsdom
/** What each request takes: a touch on someone's own phone, their code where more people use the device. */

import { act, renderHook } from '@testing-library/react';
import type { AlarmStatus } from '@whombat/home-api/v2';
import { describe, expect, it, vi } from 'vitest';
import type { HomeAlarmRequest } from './alarm';
import { useHomeAlarmActing } from './alarmLiveReact';
import type { HomeAppApi } from './api';

const ARM: HomeAlarmRequest = { kind: 'arm', partition: 'house', mode: 'armed_away', bypass: [] };
const OMIT: HomeAlarmRequest = { ...ARM, bypass: ['window'] };
const OFF: HomeAlarmRequest = { kind: 'disarm', partition: 'house' };
const status = (proof: 'none' | 'passkey' | 'code', shared = proof === 'code') =>
  ({
    revision: 7,
    mine: { code: true, shared },
    partitions: [{ id: 'house', proof }],
  }) as unknown as AlarmStatus;

function acting(s: AlarmStatus, answer: { status: string; why?: string } = { status: 'done' }) {
  const asked: unknown[] = [];
  const api = {
    call: async (_name: string, input: unknown) => {
      asked.push(input);
      return { status: 'no_passkey' };
    },
  } as unknown as HomeAppApi;
  const send = vi.fn(async () => answer as never);
  const { result } = renderHook(() =>
    useHomeAlarmActing({ api, status: s, send, platform: { get: vi.fn() }, rpId: 'app.example.org' }),
  );
  return { result, asked, send, ask: (r: HomeAlarmRequest) => act(() => result.current.ask(r)) };
}

describe('what a request takes', () => {
  it('asks the touch for turning it off, also for leaving a zone out, and never for arming alone', async () => {
    const a = acting(status('passkey'));
    await a.ask(ARM);
    expect(a.asked).toEqual([]);
    expect(a.send).toHaveBeenCalledTimes(1);
    for (const r of [OMIT, OFF]) await a.ask(r);
    const touch = { for: { what: 'disarm', partition: 'house', revision: 7 }, rpId: 'app.example.org' };
    expect(a.asked).toEqual([touch, touch]);
    // Without a passkey nothing was sent, and no code is offered in its place.
    expect(a.send).toHaveBeenCalledTimes(1);
    expect(a.result.current.pad).toBeNull();
    expect(a.result.current.problem).toContain('passkey');
  });

  it('asks who and a code first on a shared device, also for an incident', async () => {
    for (const r of [
      OFF,
      OMIT,
      { ...OFF, kind: 'acknowledge' },
      { ...OFF, kind: 'reset' },
    ] as HomeAlarmRequest[]) {
      const a = acting(status('code'));
      await a.ask(r);
      expect(a.result.current.pad).toEqual(r);
      expect(a.send).not.toHaveBeenCalled();
      await act(() => a.result.current.submit('hp_mmmmmmmmmmmmmmmm', '482913'));
      expect(a.send).toHaveBeenCalledWith(r, { by: 'code', person: 'hp_mmmmmmmmmmmmmmmm', code: '482913' });
      expect(a.result.current.pad).toBeNull();
    }
    const own = acting(status('none'));
    await own.ask({ ...OFF, kind: 'acknowledge' } as HomeAlarmRequest);
    expect(own.send).toHaveBeenCalledTimes(1);
  });

  it('follows Home when it asks for more than it said', async () => {
    const code = acting(status('none'), { status: 'refused', why: 'code_needed' });
    await code.ask(OMIT);
    expect(code.result.current.pad).toEqual(OMIT);
    const touch = acting(status('none'), { status: 'refused', why: 'passkey_needed' });
    await touch.ask(OMIT);
    expect(touch.asked).toHaveLength(1);
  });
});
