// @vitest-environment jsdom
/**
 * A phone's battery sharing in React (Home API 2.27): a start or a stop is sent once per press, a lost one goes again
 * only on Try again with the same request, another Home box drops it from the page, a report measures the phone at
 * the moment it is sent and carries only what the sharing grants, and reports run only while this phone's sharing
 * holds, the app is in the front and the session is open.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { AppSensorBinding } from '@whombat/home-api/v2';
import { APP_SENSOR_EXAMPLES, APP_SENSOR_MARA, APP_SENSOR_REFS } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import type { HomeAppSensorChoice } from './appSensors';
import {
  HOME_APP_SENSOR_REPORT_EVERY_MS,
  useHomeAppSensorChange,
  useHomeAppSensorReport,
  useHomeAppSensorsMine,
  useHomeAppSensorUpkeep,
} from './appSensorsReact';
import { applyHomeLiveMessage } from './live';
import { makeHomeBoxQueryClient } from './react';

type Input = { action: string; request?: string; [k: string]: unknown };

function stub(answer: (input: Input, n: number) => unknown) {
  const sent: Input[] = [];
  const api: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'app.sensors') throw new Error(`unexpected call ${call}`);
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

const week: HomeAppSensorChoice = {
  sensors: ['battery_level', 'battery_charging'],
  audience: 'household',
  days: 7,
};
const nowBinding = (over: Partial<AppSensorBinding> = {}): AppSensorBinding => ({
  ...(structuredClone(APP_SENSOR_MARA) as unknown as AppSensorBinding),
  since: new Date(Date.now() - 60_000).toISOString(),
  expires: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  ...over,
});
const binds = (sent: Input[]) => sent.filter((s) => s.action === 'bind');

afterEach(() => {
  vi.useRealTimers();
});

describe('starting and stopping', () => {
  it('sends a start once per press, as chosen, and reads the sharings again', async () => {
    const { api, sent } = stub((input) =>
      input.action === 'bind'
        ? { ...APP_SENSOR_EXAMPLES.bind.output, request: input.request }
        : APP_SENSOR_EXAMPLES.mine.output,
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({ change: useHomeAppSensorChange(api, 'box-a'), mine: useHomeAppSensorsMine(api) }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.mine.data?.status).toBe('mine'));
    await act(() => result.current.change.bind(week));
    expect(result.current.change.state).toMatchObject({ status: 'bound', again: false });
    expect(binds(sent)).toEqual([
      expect.objectContaining({
        sensors: ['battery_level', 'battery_charging'],
        audience: 'household',
        days: 7,
      }),
    ]);
    await waitFor(() => expect(sent.filter((s) => s.action === 'mine')).toHaveLength(2));
    // A second press is a second request.
    await act(() => result.current.change.bind(week));
    expect(binds(sent)[1]?.request).not.toBe(binds(sent)[0]?.request);
  });

  it('sends a lost start again only on Try again, with the same request', async () => {
    let lose = true;
    const { api, sent } = stub((input) => {
      if (input.action !== 'bind') return APP_SENSOR_EXAMPLES.mine.output;
      if (lose) {
        lose = false;
        throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      }
      return { ...APP_SENSOR_EXAMPLES.bindAgain.output, request: input.request };
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeAppSensorChange(api, 'box-a'), { wrapper });
    await act(() => result.current.bind(week));
    expect(result.current.state.status).toBe('lost');
    act(() => result.current.dismiss());
    expect(result.current.state.status).toBe('lost');
    await act(() => result.current.retry());
    expect(binds(sent)).toHaveLength(2);
    expect(binds(sent)[1]).toEqual(binds(sent)[0]);
    expect(result.current.state).toMatchObject({ status: 'bound', again: true });
  });

  it('keeps a lost stop for Try again after the page is gone, and not on another Home box', async () => {
    const { api, sent } = stub(() => {
      throw new Error('connection dropped');
    });
    const { wrapper } = wrapperOf();
    const first = renderHook(() => useHomeAppSensorChange(api, 'box-a'), { wrapper });
    await act(() => first.result.current.revoke(APP_SENSOR_REFS.maraBinding));
    first.unmount();
    const other = renderHook(() => useHomeAppSensorChange(api, 'box-b'), { wrapper });
    expect(other.result.current.state.status).toBe('idle');
    await act(() => other.result.current.retry());
    expect(sent).toHaveLength(1);
    const again = renderHook(() => useHomeAppSensorChange(api, 'box-a'), { wrapper });
    expect(again.result.current.state).toMatchObject({ status: 'lost', change: { kind: 'revoke' } });
    await act(() => again.result.current.retry());
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  it('says a refusal and holds nothing to send again', async () => {
    const { api, sent } = stub(() => APP_SENSOR_EXAMPLES.bindBrowser.output);
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeAppSensorChange(api, 'box-a'), { wrapper });
    await act(() => result.current.bind(week));
    expect(result.current.state).toMatchObject({ status: 'refused', why: 'not_phone' });
    await act(() => result.current.retry());
    expect(binds(sent)).toHaveLength(1);
  });

  it('reads the sharings again when the person’s own part changed', async () => {
    const { api, sent } = stub(() => APP_SENSOR_EXAMPLES.mine.output);
    const { qc, wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeAppSensorsMine(api), { wrapper });
    await waitFor(() => expect(result.current.data?.status).toBe('mine'));
    act(() => applyHomeLiveMessage(qc, { kind: 'changed', what: ['you'] }));
    await waitFor(() => expect(sent).toHaveLength(2));
  });
});

describe('this phone’s reports', () => {
  it('measures at the moment it sends, and sends only what the sharing grants', async () => {
    const { api, sent } = stub(() => APP_SENSOR_EXAMPLES.report.output);
    const { wrapper } = wrapperOf();
    const measure = vi.fn(() => ({ percent: 64, charging: true }));
    const levelOnly = nowBinding({ sensors: ['battery_level'] });
    const { result } = renderHook(() => useHomeAppSensorReport(api, levelOnly, measure), { wrapper });
    expect(measure).not.toHaveBeenCalled();
    await act(() => result.current.send());
    expect(measure).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([
      expect.objectContaining({
        action: 'report',
        readings: [expect.objectContaining({ sensor: 'battery_level' })],
      }),
    ]);
    expect(result.current.state.status).toBe('reported');
  });

  it('sends nothing without this phone’s sharing, or when the phone measured nothing', async () => {
    const { api, sent } = stub(() => APP_SENSOR_EXAMPLES.report.output);
    const { wrapper } = wrapperOf();
    const measure = vi.fn(() => null);
    const none = renderHook(() => useHomeAppSensorReport(api, null, measure), { wrapper });
    await act(() => none.result.current.send());
    expect(measure).not.toHaveBeenCalled();
    const own = nowBinding();
    const empty = renderHook(() => useHomeAppSensorReport(api, own, measure), { wrapper });
    await act(() => empty.result.current.send());
    expect(empty.result.current.state.status).toBe('nothing');
    const other = renderHook(() => useHomeAppSensorReport(api, { ...own, thisOne: false }, measure), {
      wrapper,
    });
    measure.mockClear();
    await act(() => other.result.current.send());
    expect(measure).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it.each(['stop', 'replace', 'session', 'unmount'] as const)(
    'discards an unfinished battery read after %s',
    async (change) => {
      const { api, sent } = stub(() => APP_SENSOR_EXAMPLES.report.output);
      const { wrapper } = wrapperOf();
      const own = nowBinding();
      let finish!: (value: { percent: number; charging: boolean }) => void;
      const measure = () =>
        new Promise<{ percent: number; charging: boolean }>((resolve) => {
          finish = resolve;
        });
      type Props = { session: HomeAppApi | null; binding: AppSensorBinding | null };
      const initialProps: Props = { session: api, binding: own };
      const view = renderHook(
        ({ session, binding }: Props) => useHomeAppSensorReport(session, binding, measure),
        { wrapper, initialProps },
      );
      const original = view.result.current.send;
      let pending!: ReturnType<typeof original>;
      act(() => {
        pending = original();
      });
      if (change === 'unmount') view.unmount();
      else
        view.rerender({
          session: change === 'session' ? null : api,
          binding:
            change === 'stop'
              ? null
              : change === 'session'
                ? own
                : { ...own, binding: 'as_otherphoneaaaaaa' },
        });
      await act(async () => {
        finish({ percent: 55, charging: true });
        await pending;
      });
      expect(sent).toEqual([]);
      if (change !== 'unmount') expect(view.result.current.state.status).toBe('idle');
    },
  );

  it('says an ended sharing’s refusal', async () => {
    const { api } = stub(() => APP_SENSOR_EXAMPLES.reportEnded.output);
    const { wrapper } = wrapperOf();
    const own = nowBinding();
    const { result } = renderHook(
      () => useHomeAppSensorReport(api, own, () => ({ percent: 12, charging: false })),
      { wrapper },
    );
    await act(() => result.current.send());
    expect(result.current.state).toEqual({ status: 'refused', why: 'ended' });
  });
});

describe('reports in the front only', () => {
  it('reports when the app comes to the front, then every quarter hour, and stops in the background', () => {
    vi.useFakeTimers();
    const send = vi.fn(async () => undefined);
    type Props = { foreground: boolean; connected: boolean; bound: string | null };
    const initialProps: Props = { foreground: false, connected: true, bound: APP_SENSOR_REFS.maraBinding };
    const { rerender, unmount } = renderHook((p: Props) => useHomeAppSensorUpkeep({ send, ...p }), {
      initialProps,
    });
    expect(send).not.toHaveBeenCalled();
    rerender({ foreground: true, connected: true, bound: APP_SENSOR_REFS.maraBinding });
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(HOME_APP_SENSOR_REPORT_EVERY_MS);
    expect(send).toHaveBeenCalledTimes(2);
    rerender({ foreground: false, connected: true, bound: APP_SENSOR_REFS.maraBinding });
    vi.advanceTimersByTime(HOME_APP_SENSOR_REPORT_EVERY_MS * 4);
    expect(send).toHaveBeenCalledTimes(2);
    rerender({ foreground: true, connected: false, bound: APP_SENSOR_REFS.maraBinding });
    rerender({ foreground: true, connected: true, bound: null });
    vi.advanceTimersByTime(HOME_APP_SENSOR_REPORT_EVERY_MS * 2);
    expect(send).toHaveBeenCalledTimes(2);
    unmount();
    expect(HOME_APP_SENSOR_REPORT_EVERY_MS).toBe(15 * 60_000);
  });
});
