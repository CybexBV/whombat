// @vitest-environment jsdom
/**
 * Incident alerts in React (Home API 2.30), with the contract's own examples: an answer is sent once per press and
 * only as the opened alert allows; one that got no reply goes again only on Send again, as the same answer; a reply
 * that comes back after the page moved to another Home box is dropped; a malformed ref is never sent; the alert and
 * the person's inputs are read again when the Home box says they changed; a refused consent reads the inputs again.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { HomeCallName, OpenedAlert, PresenceInputsOutput } from '@whombat/home-api/v2';
import {
  ALERT_REFS,
  INCIDENT_ALERT_ANSWERS,
  INCIDENT_ALERT_CALL_EXAMPLES,
  OPENED_CELLAR,
  PRESENCE_INPUT_REFS,
} from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import {
  homeAlertQueryKey,
  useHomeAlert,
  useHomeAlertReply,
  useHomePresenceInputs,
  useHomePresenceInputsSet,
} from './incidentAlertsReact';
import { applyHomeLiveMessage } from './live';
import { makeHomeBoxQueryClient } from './react';

const REF = ALERT_REFS.cellarOpen;
/** The cellar alert, with answers open for another hour by this device's clock. */
const cellar = (): OpenedAlert => ({
  ...(structuredClone(OPENED_CELLAR) as unknown as OpenedAlert),
  expires: new Date(Date.now() + 3_600_000).toISOString(),
});
const opened = (box = 'box-a') => ({ box, ref: REF, alert: cellar() });

type Answer = (input: Record<string, unknown>, n: number) => unknown;

function stub(answers: Partial<Record<HomeCallName, Answer>>) {
  const sent: { call: string; input: Record<string, unknown> }[] = [];
  const api: HomeAppApi = {
    call: (async (call: HomeCallName, input: Record<string, unknown>) => {
      sent.push({ call, input });
      const answer = answers[call];
      if (!answer) throw new Error(`unexpected call ${call}`);
      return answer(input, sent.filter((s) => s.call === call).length);
    }) as HomeAppApi['call'],
  };
  return { api, sent, of: (call: string) => sent.filter((s) => s.call === call) };
}

function wrapperOf() {
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { qc, wrapper };
}

afterEach(() => vi.restoreAllMocks());

describe('answering an alert', () => {
  it('sends one answer per press, only as the opened alert allows, and reads the alert again', async () => {
    const { api, of } = stub({
      'notify.alert.reply': () => INCIDENT_ALERT_CALL_EXAMPLES['notify.alert.reply'].output,
      'notify.alert.open': () => ({ status: 'alert', alert: { ...cellar(), actions: [], answered: true } }),
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({ alert: useHomeAlert(api, REF), reply: useHomeAlertReply(api, 'box-a', REF) }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.alert.data).toBeDefined());
    await act(async () => {
      expect((await result.current.reply.send(opened('box-b'), 'close_valve')).status).toBe('idle');
      expect((await result.current.reply.send(opened(), 'open_valve')).status).toBe('idle');
    });
    expect(of('notify.alert.reply')).toEqual([]);
    await act(async () => {
      await result.current.reply.send(opened(), 'close_valve');
    });
    expect(of('notify.alert.reply').map((s) => s.input)).toEqual([{ ref: REF, action: 'close_valve' }]);
    expect(result.current.reply.state).toEqual({ status: 'answered', action: 'close_valve', again: false });
    await waitFor(() => expect(of('notify.alert.open')).toHaveLength(2));
  });

  it('sends a lost answer again only on Send again, as the same answer, which the Home box takes once', async () => {
    const { api, of } = stub({
      'notify.alert.reply': (_input, n) => {
        if (n === 1) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
        return INCIDENT_ALERT_ANSWERS.again;
      },
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeAlertReply(api, 'box-a', REF), { wrapper });
    await act(async () => {
      await result.current.send(opened(), 'close_valve');
    });
    expect(result.current.state).toEqual({ status: 'lost', action: 'close_valve' });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(of('notify.alert.reply')).toHaveLength(1);
    await act(async () => {
      await result.current.retry(opened());
    });
    expect(of('notify.alert.reply').map((s) => s.input)).toEqual([
      { ref: REF, action: 'close_valve' },
      { ref: REF, action: 'close_valve' },
    ]);
    expect(result.current.state).toEqual({ status: 'answered', action: 'close_valve', again: true });
  });

  it('drops a reply that comes back after the page moved to another Home box', async () => {
    let release: (v: unknown) => void = () => {};
    const { api } = stub({
      'notify.alert.reply': () =>
        new Promise((r) => {
          release = r;
        }),
    });
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(({ box }) => useHomeAlertReply(api, box, REF), {
      wrapper,
      initialProps: { box: 'box-a' },
    });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.send(opened(), 'acknowledge');
    });
    rerender({ box: 'box-b' });
    await act(async () => {
      release(INCIDENT_ALERT_CALL_EXAMPLES['notify.alert.reply'].output);
      expect(await sent).toEqual({ status: 'idle' });
    });
    expect(result.current.state).toEqual({ status: 'idle' });
  });

  it('never sends a ref that isn’t one', async () => {
    const { api, sent } = stub({ 'notify.alert.open': () => INCIDENT_ALERT_ANSWERS.unknown });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeAlert(api, 'not-a-ref'), { wrapper });
    await act(async () => {});
    expect(result.current.wellFormed).toBe(false);
    expect(sent).toEqual([]);
  });

  it('reads an open alert again when the Home box says notify changed', async () => {
    const { api, of } = stub({ 'notify.alert.open': () => ({ status: 'alert', alert: cellar() }) });
    const { qc, wrapper } = wrapperOf();
    renderHook(() => useHomeAlert(api, REF), { wrapper });
    await waitFor(() => expect(qc.getQueryData(homeAlertQueryKey(REF))).toBeDefined());
    applyHomeLiveMessage(qc, { kind: 'changed', what: ['notify'] } as never);
    await waitFor(() => expect(of('notify.alert.open')).toHaveLength(2));
  });
});

describe('the person’s presence inputs', () => {
  const inputs = INCIDENT_ALERT_CALL_EXAMPLES['presence.inputs'].output as unknown as PresenceInputsOutput;

  it('keeps the Home box’s answer, and reads them again after a refusal or a change elsewhere', async () => {
    const { api, of } = stub({
      'presence.inputs': () => inputs,
      'presence.inputs.set': (_input, n) =>
        n === 1 ? INCIDENT_ALERT_CALL_EXAMPLES['presence.inputs.set'].output : INCIDENT_ALERT_ANSWERS.stale,
    });
    const { wrapper, qc } = wrapperOf();
    const { result } = renderHook(
      () => ({ read: useHomePresenceInputs(api), set: useHomePresenceInputsSet(api) }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.read.data?.revision).toBe(3));
    await act(async () => {
      await result.current.set.mutateAsync({ revision: 3, ref: PRESENCE_INPUT_REFS.tracker, consent: false });
    });
    await waitFor(() => expect(result.current.read.data?.revision).toBe(4));
    expect(result.current.read.data?.inputs[1]?.consent).toBe('revoked');
    expect(of('presence.inputs')).toHaveLength(1);
    await act(async () => {
      await result.current.set.mutateAsync({ revision: 4, ref: PRESENCE_INPUT_REFS.keypad, consent: false });
    });
    await waitFor(() => expect(of('presence.inputs')).toHaveLength(2));
    applyHomeLiveMessage(qc, { kind: 'changed', what: ['people'] } as never);
    await waitFor(() => expect(of('presence.inputs')).toHaveLength(3));
  });
});
