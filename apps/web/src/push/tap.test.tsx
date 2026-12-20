import { act, renderHook, waitFor } from '@testing-library/react';
import type { WhombatClient } from '@whombat/client';
import { type KnownAppliance, pushFromCode, resolvePushRef } from '@whombat/client/managed';
import type { ApplianceSession, ConnectionState } from '@whombat/client/session';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readPushTap, resolvePushFromDevice } from '../managed/webPush';
import { pushPath, useOpenTap } from './openTap';
import {
  listenForPushTaps,
  type PendingTap,
  pushSender,
  signInNext,
  signingInForTap,
  usePendingTap,
} from './tap';

vi.mock('@whombat/client/managed', async (load) => ({
  ...(await load<typeof import('@whombat/client/managed')>()),
  resolvePushRef: vi.fn(),
}));

const endpoint = 'https://push.example.com/test';
const ref = 'r'.repeat(22);
const path = `/?push=message&ref=${ref}`;
const from = pushFromCode(endpoint, 'box-a');
const tap = { ref, search: path.slice(1), kind: 'message', device: 'box-a' };

afterEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('selecting the sender', () => {
  it('keeps the short code on a retry for matching names on distinct enrolled pins, even with an address', () => {
    const name = 'Workshop '.repeat(7).trim();
    const a: KnownAppliance = {
      name,
      device: 'box-a',
      orgId: 'org',
      enrolled: true,
      pinSource: 'claim',
      kitPending: false,
      peerId: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH',
      ownAddress: 'https://workshop.whombat.app/',
    };
    const b = { ...a, device: 'box-b', peerId: '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur' };
    localStorage.setItem('whombat:push', JSON.stringify({ address: endpoint }));
    history.replaceState(null, '', `${path}&from=${from}`);
    const { result, rerender } = renderHook((other) => usePendingTap([a, other]), { initialProps: b });
    expect(result.current).toMatchObject({ device: a.device, ref, senderLabel: `UWY56 · ${name}` });
    rerender({ ...b, enrolled: false });
    expect(result.current?.senderLabel).toBeUndefined();
    rerender({ ...b, peerId: a.peerId });
    expect(result.current?.senderLabel).toBeUndefined();
  });

  it('prefers the real device identifier and rejects ambiguous or invalid senders', () => {
    const aliases = { b: 'box-a', c: 'box-a' };
    expect(resolvePushFromDevice(endpoint, from, ['b', 'box-a'], aliases)).toBe('box-a');
    expect(resolvePushFromDevice(endpoint, from, ['b', 'c'], aliases)).toBeNull();
    const enrolled = [{ enrolled: true, device: 'box-a' }] as KnownAppliance[];
    expect(pushSender(enrolled, tap.search)).toBe('box-a');
    expect(pushSender([...enrolled, ...enrolled], tap.search)).toBeNull();
    expect(pushSender(enrolled, `${tap.search}&from=${from}`)).toBeNull();
    for (const extra of ['&from=', '&from=other', `&ref=${ref}`, `&from=${from}&from=${from}`])
      expect(readPushTap(tap.search + extra)).toBeNull();
  });

  it('keeps a tap through sign-in without forwarding the page’s other fields or direct box data', () => {
    const next = `${path}&from=${from}`;
    history.replaceState(null, '', `${next}&box=elsewhere&next=/login&token=secret`);
    expect(signingInForTap()).toBe(true);
    expect(signInNext(location)).toBe(next);
    history.replaceState(null, '', '/?push=direct&ref=ntf_2&burrow=hq');
    expect(signingInForTap()).toBe(true);
    expect(signInNext(location)).toBeUndefined();
    history.replaceState(null, '', '/settings?tab=security');
    expect(signingInForTap()).toBe(false);
    expect(signInNext(location)).toBe('/settings?tab=security');
  });

  it('opens the exact reply or approval and keeps only local, known pages for issues', () => {
    expect(
      pushPath(
        { type: 'message', in: { type: 'chat', id: 'cnv_1' }, messageId: 'msg_3', threadRootId: 'msg_1' },
        'hq',
      ),
    ).toBe('/chats/cnv_1?thread=msg_1&burrow=hq#msg_3');
    expect(pushPath({ type: 'message', in: { type: 'dm' }, messageId: 'msg_1' }, 'hq')).toBe(
      '/chat?thread=msg_1&burrow=hq#msg_1',
    );
    expect(pushPath({ type: 'approval', in: { type: 'chat', id: 'cnv_1' }, number: 42 }, 'hq')).toBe(
      '/chats/cnv_1?approval=42&burrow=hq',
    );
    for (const url of [
      '//example.com/things/one',
      'javascript:alert(1)',
      '/auth/verify#token=secret',
      '/login',
      '/add-device',
    ])
      expect(pushPath({ type: 'external', url }, 'hq')).toBeNull();
    expect(pushPath({ type: 'external', url: '/needs-you?item=incident_2&box=other' }, 'hq')).toBe(
      '/inbox?item=incident_2&burrow=hq',
    );
    expect(pushPath({ type: 'external', url: '/things/server%3Aone?box=other' }, 'hq')).toBe(
      '/things/server%3Aone?burrow=hq',
    );
    expect(pushPath({ type: 'external', url: '/settings?section=devices&box=other#remote-help' }, 'hq')).toBe(
      '/settings?tab=appliance&section=devices&burrow=hq#remote-help',
    );
  });

  it('accepts only live clicks for this product and replaces a still pending click', () => {
    const workers = new EventTarget();
    vi.stubGlobal('navigator', { serviceWorker: workers });
    const off = listenForPushTaps();
    const postMessage = vi.fn();
    const offer = (path: string, origin = location.origin, until = Date.now() + 1000) => {
      workers.dispatchEvent(
        Object.assign(new Event('message'), {
          origin,
          ports: [{ postMessage }],
          data: { type: 'notification-tap', product: 'whombat', path, until },
        }),
      );
    };
    history.replaceState(null, '', '/chat');
    const before = history.length;
    offer(path, 'https://example.com');
    offer(path, location.origin, Date.now() - 10);
    offer(`/homebox${tap.search}`);
    offer(`https://example.com/${tap.search}`);
    expect(location.pathname).toBe('/chat');
    offer(`${path}&box=other&next=/login`);
    expect(location.search).toBe(tap.search);
    offer(path.replace(ref, 's'.repeat(22)));
    expect(postMessage.mock.calls.filter(([reply]) => reply === 'accepted')).toHaveLength(2);
    expect(history.length).toBe(before + 1);
    expect(location.search).toContain('s'.repeat(22));
    history.replaceState(null, '', '/homebox/box-b');
    offer(path);
    expect(location.pathname).toBe('/homebox/box-b');
    expect(postMessage).toHaveBeenLastCalledWith('declined');
    history.replaceState(null, '', '/c/claim-code');
    offer(path);
    expect(location.pathname).toBe('/c/claim-code');
    off?.();
  });
});

const open = (id = 'alex') => ({ status: 'open', info: { account: { id } } }) as ConnectionState;
const resolved = { to: 'link', burrow: 'hq', link: { type: 'run', number: 7 } } as const;
function deferredAnswer() {
  let resolve!: (value: typeof resolved) => void;
  const promise = new Promise<typeof resolved>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('a pending notification', () => {
  function pending() {
    let state: ConnectionState = open();
    const session = { state: () => state, reconnectNow: vi.fn() } as unknown as ApplianceSession;
    history.replaceState({}, '', path);
    const hook = renderHook((tap: PendingTap) => useOpenTap(tap, session, state), {
      initialProps: tap,
      wrapper: StrictMode,
    });
    return {
      ...hook,
      session,
      change(next: ConnectionState) {
        state = next;
        hook.rerender(tap);
      },
    };
  }

  it('keeps the click through Strict Mode, reconnect and a failed lookup, then retries once', async () => {
    const pendingAnswer = deferredAnswer();
    const lookup = vi
      .mocked(resolvePushRef)
      .mockReturnValueOnce(pendingAnswer.promise)
      .mockResolvedValueOnce({ to: 'inbox', missing: false })
      .mockResolvedValueOnce(resolved);
    const app = pending();
    await waitFor(() => expect(lookup).toHaveBeenCalledOnce());
    app.change({ status: 'reconnecting', reason: 'appliance_offline', attempt: 1, retryAt: Date.now() });
    await act(async () => pendingAnswer.resolve(resolved));
    expect(location.search).toBe(tap.search);
    act(() => app.result.current.retry());
    expect(app.session.reconnectNow).toHaveBeenCalledOnce();
    app.change(open());
    await waitFor(() => expect(app.result.current.failed).toBe(true));
    act(() => app.result.current.retry());
    await waitFor(() => expect(location.pathname).toBe('/runs/7'));
    expect(location.search).toBe('?burrow=hq');
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it('does not send a pending tap to another account after a reconnect', async () => {
    const answer = deferredAnswer();
    const lookup = vi.mocked(resolvePushRef).mockReturnValue(answer.promise);
    const app = pending();
    await waitFor(() => expect(lookup).toHaveBeenCalledOnce());
    app.change(open('bea'));
    await waitFor(() => expect(location.pathname).toBe('/inbox'));
    await act(async () => answer.resolve(resolved));
    expect(lookup).toHaveBeenCalledOnce();
    expect(location.pathname).toBe('/inbox');
  });

  it('ignores a late reply after Back, even before React observes the change', async () => {
    const answer = deferredAnswer();
    const lookup = vi.mocked(resolvePushRef).mockReturnValue(answer.promise);
    pending();
    await waitFor(() => expect(lookup).toHaveBeenCalled());
    history.replaceState({}, '', '/feedback');
    await act(async () => answer.resolve(resolved));
    expect(location.pathname).toBe('/feedback');
  });

  it('looks up a box-direct notification by id on its registered box, even after adding another', async () => {
    const search = '?push=direct&ref=ntf_2&burrow=hq';
    const boxes = ['box-a', 'box-b'].map((device) => ({ enrolled: true, device })) as KnownAppliance[];
    expect(pushSender(boxes, search)).toBeNull();
    localStorage.setItem('whombat:box-push:box-b', 'registered');
    expect(pushSender(boxes, search)).toBe('box-b');
    expect(pushSender(boxes.slice(0, 1), search, true)).toBe('box-a');
    const inbox = vi.fn(async () => ({
      sections: [
        {
          items: [
            { id: 'ntf_1', link: { type: 'run', number: 9 } },
            { id: 'ntf_2', link: resolved.link },
          ],
        },
      ],
    }));
    const client = { notifications: { inbox } } as unknown as WhombatClient;
    const state = open();
    const session = { state: () => state } as ApplianceSession;
    history.replaceState(null, '', `/${search}`);
    const direct = { device: 'box-b', ref: 'ntf_2', burrow: 'hq', search };
    renderHook(() => useOpenTap(direct, session, state, client));
    await waitFor(() => expect(location.pathname).toBe('/runs/7'));
    expect(inbox).toHaveBeenCalledOnce();
    expect(resolvePushRef).not.toHaveBeenCalled();
  });

  it('falls back to the Inbox when the box cannot name an exact item', async () => {
    vi.mocked(resolvePushRef).mockResolvedValue({ to: 'by_kind' });
    const app = pending();
    await waitFor(() => expect(location.pathname).toBe('/inbox'));
    expect(app.result.current.missing).toBe(true);
  });
});
