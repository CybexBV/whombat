// @vitest-environment jsdom
/**
 * Channel review and local push setup in React (Home API 2.25): an older box, anyone but the owner and a session
 * through a Whombat are never asked; what was read at home stays readable offline; lists read on and start over when
 * the call changed under them; a preview's token is sent once, by Confirm, to the box that gave it, and a confirmation
 * whose answer didn't come goes again only on Try again, with the same request and token, while the token holds.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { DeviceChannelsOutput, PushSetupOutput } from '@whombat/home-api/v2';
import {
  CHANNEL_EXAMPLES,
  CHANNEL_REFS,
  CHANNEL_SUMMARY,
  PUSH_EXAMPLES,
  PUSH_SUMMARY,
  SETUP_TOKENS,
} from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import {
  useHomeChannelTies,
  useHomeChannelWriter,
  useHomePushChange,
  useHomeSetup,
} from './channelSetupReact';
import { homeWriterPreviewInput } from './deviceChannels';
import { applyHomeLiveMessage } from './live';
import { homePushPreviewInput } from './pushSetup';
import { makeHomeBoxQueryClient } from './react';

type Input = { action: string; after?: string; confirm?: string; request?: string; [k: string]: unknown };
type Sent = Input & { call: string };

function stub(answer: (call: string, input: Input, n: number) => unknown) {
  const sent: Sent[] = [];
  const api: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'devices.channels' && call !== 'push.setup') throw new Error(`unexpected call ${call}`);
      sent.push({ call, ...input });
      return answer(call, input, sent.length);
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

/** The examples are read-only literals; the calls take what a page sends. */
const plain = <T,>(x: unknown): T => structuredClone(x) as T;

const V25 = { major: 2, minor: 25 } as const;
const AT_HOME = { version: V25, role: 'owner', route: 'home_network', connected: true } as const;
const checkedNow = () => new Date(Date.now() - 1000).toISOString();
const channelSummary = (revision = 41): DeviceChannelsOutput => ({
  status: 'summary',
  summary: { ...CHANNEL_SUMMARY, revision, checked: checkedNow() },
});
const pushSummary = (revision = 17): PushSetupOutput => ({
  status: 'summary',
  summary: {
    ...plain<Extract<PushSetupOutput, { status: 'summary' }>['summary']>(PUSH_SUMMARY),
    revision,
    checked: checkedNow(),
  },
});
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const landingPreview = (expires = inMinutes(5)) => ({ ...CHANNEL_EXAMPLES.writerPreview.output, expires });
const landingChoice = () =>
  homeWriterPreviewInput(CHANNEL_REFS.landingTie, 41, { kind: 'confirm', device: 'landing-lamp' });
const saved = (request: string, again = false) => ({
  ...CHANNEL_EXAMPLES.writerConfirm.output,
  request,
  again,
  summary: { ...CHANNEL_EXAMPLES.writerConfirm.output.summary, checked: checkedNow() },
});
const confirms = (sent: Sent[]) =>
  sent.filter((s) => s.action === 'writer.confirm' || s.action === 'confirm');

describe('who is asked', () => {
  it('never asks a box below 2.25, anyone but the owner, or through a Whombat', () => {
    const { api, sent } = stub(() => channelSummary());
    const { wrapper } = wrapperOf();
    const cases = [
      { ...AT_HOME, version: { major: 2, minor: 24 } },
      { ...AT_HOME, role: 'admin' },
      { ...AT_HOME, role: null },
      { ...AT_HOME, route: 'whombat' },
      { ...AT_HOME, connected: false },
    ] as const;
    for (const o of cases) {
      const { result, unmount } = renderHook(() => useHomeSetup(api, 'devices.channels', o), { wrapper });
      expect(result.current.mayAsk).toBe(false);
      expect(result.current.loading).toBe(false);
      expect(result.current.access.view).not.toBe('shown');
      unmount();
    }
    expect(sent).toEqual([]);
  });

  it('lets the owner choose at home, and keeps what it read there readable offline', async () => {
    const { api } = stub(() => channelSummary());
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      ({ connected }: { connected: boolean }) =>
        useHomeSetup(api, 'devices.channels', {
          ...AT_HOME,
          route: connected ? 'own_link' : null,
          connected,
        }),
      { wrapper, initialProps: { connected: true } },
    );
    await waitFor(() => expect(result.current.access).toMatchObject({ view: 'shown', choose: true }));
    rerender({ connected: false });
    expect(result.current.access).toMatchObject({ view: 'shown', choose: false, readOnly: 'offline' });
  });

  it('reads each call again when the parts it shows changed, and not for others', async () => {
    const { api, sent } = stub((call) => (call === 'push.setup' ? pushSummary() : channelSummary()));
    const { qc, wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({
        channels: useHomeSetup(api, 'devices.channels', AT_HOME),
        push: useHomeSetup(api, 'push.setup', AT_HOME),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.push.access.view).toBe('shown'));
    await waitFor(() => expect(result.current.channels.access.view).toBe('shown'));
    const count = (call: string) => sent.filter((s) => s.call === call).length;
    act(() => applyHomeLiveMessage(qc, { kind: 'changed', what: ['rules'] }));
    await waitFor(() => expect(count('devices.channels')).toBe(2));
    expect(count('push.setup')).toBe(1);
    act(() => applyHomeLiveMessage(qc, { kind: 'changed', what: ['discovery'] }));
    await waitFor(() => expect(count('push.setup')).toBe(2));
    expect(count('devices.channels')).toBe(2);
    act(() => applyHomeLiveMessage(qc, { kind: 'changed', what: ['devices'] }));
    await waitFor(() => expect(count('devices.channels')).toBe(3));
    await waitFor(() => expect(count('push.setup')).toBe(3));
  });
});

describe('lists a page at a time', () => {
  it('reads on with the cursor, and starts over when the call changed under it', async () => {
    let stale = true;
    const tie = CHANNEL_EXAMPLES.ties.output.ties[0];
    const other = CHANNEL_EXAMPLES.ties.output.ties[1];
    if (!tie || !other) throw new Error('two ties');
    const { api, sent } = stub((_call, input) => {
      if (input.action !== 'ties') return channelSummary();
      if (!input.after) return { status: 'ties', revision: 41, ties: [tie], next: 'p2' };
      if (stale) {
        stale = false;
        return { status: 'refused', why: 'stale', revision: 42 };
      }
      return { status: 'ties', revision: 41, ties: [other], next: null };
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeChannelTies(api, 41), { wrapper });
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    act(() => result.current.more());
    await waitFor(() => expect(result.current.restarted).toBe(true));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(sent.filter((s) => s.action === 'ties' && !s.after).length).toBeGreaterThanOrEqual(2);
    act(() => result.current.more());
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    expect(result.current.hasMore).toBe(false);
  });
});

describe('the owner’s writer choice', () => {
  it('sends a preview’s token once, by Confirm, with a request of its own', async () => {
    const { api, sent } = stub((_call, input) =>
      input.action === 'writer.preview'
        ? landingPreview()
        : input.action === 'writer.confirm'
          ? saved(input.request ?? '')
          : channelSummary(),
    );
    const { qc, wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeChannelWriter(api, 'box-a', 41), { wrapper });
    await act(() => result.current.preview(landingChoice()));
    expect(result.current.state).toMatchObject({ status: 'preview', held: true, lapsed: null });
    expect(result.current.mayConfirm).toBe(true);
    await act(() => result.current.confirm());
    expect(result.current.state.status).toBe('saved');
    await act(() => result.current.confirm());
    await act(() => result.current.retry());
    expect(confirms(sent)).toHaveLength(1);
    expect(confirms(sent)[0]).toMatchObject({ confirm: SETUP_TOKENS.landing });
    expect(confirms(sent)[0]?.request).toEqual(expect.any(String));
    const cached = qc.getQueryData<DeviceChannelsOutput>([
      'whombat',
      'homeBox',
      { call: 'devices.channels' },
      { action: 'summary' },
    ]);
    expect(cached).toMatchObject({ status: 'summary', summary: { revision: 42 } });
  });

  it('sends a lost confirmation again only on Try again, the same request and token, and takes `again`', async () => {
    let lose = true;
    const { api, sent } = stub((_call, input) => {
      if (input.action === 'writer.preview') return landingPreview();
      if (input.action !== 'writer.confirm') return channelSummary();
      if (lose) {
        lose = false;
        throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      }
      return saved(input.request ?? '', true);
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeChannelWriter(api, 'box-a', 41), { wrapper });
    await act(() => result.current.preview(landingChoice()));
    await act(() => result.current.confirm());
    expect(result.current.state.status).toBe('lost');
    expect(confirms(sent)).toHaveLength(1);
    await act(() => result.current.retry());
    expect(confirms(sent)).toHaveLength(2);
    expect(confirms(sent)[1]).toEqual(confirms(sent)[0]);
    expect(result.current.state).toMatchObject({ status: 'saved', saved: { again: true } });
  });

  it('keeps a lost confirmation for Try again after its page is gone', async () => {
    const { api, sent } = stub((_call, input) => {
      if (input.action === 'writer.preview') return landingPreview();
      throw new Error('connection dropped');
    });
    const { wrapper } = wrapperOf();
    const first = renderHook(() => useHomeChannelWriter(api, 'box-a', 41), { wrapper });
    await act(() => first.result.current.preview(landingChoice()));
    await act(() => first.result.current.confirm());
    first.unmount();
    const again = renderHook(() => useHomeChannelWriter(api, 'box-a', 41), { wrapper });
    expect(again.result.current.state.status).toBe('lost');
    await act(() => again.result.current.retry());
    expect(confirms(sent)).toHaveLength(2);
    expect(confirms(sent)[1]?.request).toBe(confirms(sent)[0]?.request);
  });

  it('never sends a lost token after it ran out: it reads again and says it’s unknown', async () => {
    const { api, sent } = stub((_call, input) => {
      if (input.action === 'writer.preview') return landingPreview(new Date(Date.now() + 80).toISOString());
      if (input.action === 'writer.confirm') throw new Error('connection dropped');
      return channelSummary();
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeChannelWriter(api, 'box-a', 41), { wrapper });
    await act(() => result.current.preview(landingChoice()));
    await act(() => result.current.confirm());
    expect(result.current.state.status).toBe('lost');
    await new Promise((r) => setTimeout(r, 120));
    await act(() => result.current.retry());
    expect(result.current.state.status).toBe('unknown');
    expect(confirms(sent)).toHaveLength(1);
  });

  it('stops offering Confirm when the token runs out or the call moved on, and sends nothing', async () => {
    const { api, sent } = stub(() => landingPreview(new Date(Date.now() + 80).toISOString()));
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      ({ revision }: { revision: number }) => useHomeChannelWriter(api, 'box-a', revision),
      { wrapper, initialProps: { revision: 41 } },
    );
    await act(() => result.current.preview(landingChoice()));
    await waitFor(() => expect(result.current.state).toMatchObject({ status: 'preview', lapsed: 'expired' }));
    await act(() => result.current.confirm());
    expect(confirms(sent)).toEqual([]);

    const moved = stub(() => landingPreview());
    const second = renderHook(
      ({ revision }: { revision: number }) => useHomeChannelWriter(moved.api, 'box-a', revision),
      { wrapper, initialProps: { revision: 41 } },
    );
    await act(() => second.result.current.preview(landingChoice()));
    second.rerender({ revision: 42 });
    await waitFor(() => expect(second.result.current.state).toMatchObject({ lapsed: 'moved' }));
    expect(second.result.current.mayConfirm).toBe(false);
    await act(() => second.result.current.confirm());
    expect(confirms(moved.sent)).toEqual([]);
    rerender({ revision: 41 });
  });

  it('forgets the token on Cancel and on another Home box', async () => {
    const { api, sent } = stub(() => landingPreview());
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      ({ box }: { box: string }) => useHomeChannelWriter(api, box, 41),
      {
        wrapper,
        initialProps: { box: 'box-a' },
      },
    );
    await act(() => result.current.preview(landingChoice()));
    act(() => result.current.cancel());
    expect(result.current.state.status).toBe('idle');
    await act(() => result.current.confirm());
    await act(() => result.current.preview(landingChoice()));
    rerender({ box: 'box-b' });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));
    await act(() => result.current.confirm());
    expect(confirms(sent)).toEqual([]);
  });

  it('lets a refusal go and reads again before the owner previews again', async () => {
    const { api, sent } = stub((_call, input) =>
      input.action === 'summary'
        ? channelSummary(43)
        : input.action === 'writer.preview'
          ? landingPreview()
          : { status: 'refused', why: 'stale', revision: 43 },
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({
        setup: useHomeSetup(api, 'devices.channels', AT_HOME),
        writer: useHomeChannelWriter(api, 'box-a', 41),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.setup.access.view).toBe('shown'));
    await act(() => result.current.writer.preview(landingChoice()));
    await act(() => result.current.writer.confirm());
    expect(result.current.writer.state).toMatchObject({ status: 'refused', why: 'stale', at: 'confirm' });
    await waitFor(() => expect(sent.filter((s) => s.action === 'summary')).toHaveLength(2));
    await act(() => result.current.writer.retry());
    expect(confirms(sent)).toHaveLength(1);
  });
});

describe('the owner’s push changes', () => {
  it('holds no token for a change that doesn’t fit, so nothing can be confirmed', async () => {
    const { api, sent } = stub(() => PUSH_EXAMPLES.addOverBudget.output);
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomePushChange(api, 'box-a', 17), { wrapper });
    await act(() =>
      result.current.preview(homePushPreviewInput(17, plain(PUSH_EXAMPLES.addOverBudget.input.change))),
    );
    expect(result.current.state).toMatchObject({ status: 'preview', held: false });
    expect(result.current.mayConfirm).toBe(false);
    await act(() => result.current.confirm());
    expect(confirms(sent)).toEqual([]);
  });

  it('confirms a key rotation once with the push call’s own confirmation', async () => {
    const { api, sent } = stub((_call, input) =>
      input.action === 'preview'
        ? { ...PUSH_EXAMPLES.keyRotatePreview.output, expires: inMinutes(5) }
        : { ...PUSH_EXAMPLES.keyRotateConfirm.output, request: input.request },
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomePushChange(api, 'box-a', 17), { wrapper });
    await act(() =>
      result.current.preview(homePushPreviewInput(17, plain(PUSH_EXAMPLES.keyRotatePreview.input.change))),
    );
    await act(() => result.current.confirm());
    expect(confirms(sent)).toEqual([
      expect.objectContaining({ call: 'push.setup', action: 'confirm', confirm: SETUP_TOKENS.keyRotate }),
    ]);
    expect(result.current.state.status).toBe('saved');
  });

  it('says a refused preview and holds nothing', async () => {
    const { api } = stub(() => PUSH_EXAMPLES.addAmbiguous.output);
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomePushChange(api, 'box-a', 17), { wrapper });
    await act(() =>
      result.current.preview(homePushPreviewInput(17, plain(PUSH_EXAMPLES.addAmbiguous.input.change))),
    );
    expect(result.current.state).toMatchObject({ status: 'refused', why: 'ambiguous', at: 'preview' });
    expect(result.current.mayConfirm).toBe(false);
  });
});
