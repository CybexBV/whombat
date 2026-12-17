import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { type HomeCallName, type PeerIdString, readHomeInviteLink } from '@whombat/home-api/v2';
import { generateIdentity, type Identity, memoryByteStreamPair } from '@whombat/secure-channel';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { joinHomeBoxByInviteOverPipe, joinHomeBoxOverPipe } from '../homeBox/v2/join';
import type { HomeLiveEvent } from '../homeBox/v2/session';
import { type HomeAppApi, homeAppApi } from './api';
import { createHomeConnection } from './connection';
import { WINDOW_ALERT } from './fakeIncidents';
import { FAKE_WORLD_HOME_LETTERS } from './fakeWorld';
import { fakeWorldStreamPipe } from './fakeWorldBox';
import { letters, session, start } from './fakeWorldTestSession';
import { type HomeOpenedAlert, homeAlertView, resolveHomePushTap } from './incidentAlerts';
import {
  seedHomeAlert,
  useHomeAlert,
  useHomeAlertReply,
  useHomePresenceInputs,
  useHomePresenceInputsSet,
} from './incidentAlertsReact';
import { makeHomeBoxQueryClient, useHomeConnectionState, useHomeLive } from './reactBase';

// Keep Node’s byte arrays for the sealed transport. Only the hook renderer needs a DOM.
beforeAll(async () => {
  const { JSDOM } = await vi.importActual<{ JSDOM: new () => { window: Window } }>('jsdom');
  const { window } = new JSDOM();
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', window.document);
  return () => {
    window.close();
    vi.unstubAllGlobals();
  };
});

const { ref, rule } = WINDOW_ALERT;
const tap = { kind: 'run', ref };
const notified = (event: HomeLiveEvent) =>
  event.type === 'message' && event.message.kind === 'changed' && event.message.what.includes('notify');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// Hold one request or result between the hook and the sealed call. Live messages still arrive.
function delayCall(app: HomeAppApi, name: HomeCallName, beforeSend = false) {
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const call = app.call;
  let received = false;
  app.call = async (method, input) => {
    if (method !== name || received) return call(method, input);
    const out = beforeSend ? null : await call(method, input);
    received = true;
    await wait;
    return out ?? call(method, input);
  };
  return { release, received: () => received };
}

async function phones() {
  const { box } = await start('fresh');
  const first = await generateIdentity();
  const joined = await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: first,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Jo West',
    joiner: { kind: 'phone', device: 'Blue phone' },
  });
  if (!joined.ok) throw Error('claim failed');
  let identity = first;
  let online = true;
  const connection = createHomeConnection({
    box: box.key,
    reach: () =>
      online ? [{ route: 'home_network', address: box.home().address, handle: box.home().handle }] : [],
    identity: async () => identity,
    appKind: 'phone',
    appVersion: '1.0.0',
    openRoute: async () => {
      const [mine, theirs] = memoryByteStreamPair();
      box.accept('app', theirs, 'app', 'home_network');
      return { ...fakeWorldStreamPipe(mine), route: 'home_network' };
    },
  });
  const app = homeAppApi(connection.session);
  const qc = makeHomeBoxQueryClient();
  onTestFinished(() => {
    connection.close();
    qc.clear();
    box.stop();
  });
  await expect.poll(() => connection.state().phase).toBe('open');
  const state = connection.state();
  if (state.phase !== 'open') throw Error('no session');
  const person = state.you.person;
  async function addPhone(role: 'owner' | 'member') {
    const code =
      role === 'owner'
        ? (await app.call('invites.make', { person, kind: 'app' })).link.code
        : readHomeInviteLink(await box.invite({ name: 'Sam Reed', role }))?.code;
    if (!code) throw Error('no invitation');
    const key = await generateIdentity();
    const added = await joinHomeBoxByInviteOverPipe({
      pipe: letters(box),
      appIdentity: key,
      expectedHomeBoxPeerId: box.key as PeerIdString,
      code,
      joiner: { kind: 'phone', device: 'Other phone' },
    });
    if (!added.ok) throw Error('invite failed');
    const phone = await session(box, key, 'home_network', 'phone');
    onTestFinished(() => phone.close());
    const live: HomeLiveEvent[] = [];
    phone.onLive((event) => live.push(event));
    return { key, phone, live };
  }
  async function connect(key: Identity | null) {
    online = key !== null;
    if (key) identity = key;
    act(() => connection.retry());
    await waitFor(() => expect(connection.state().phase).toBe(online ? 'open' : 'closed'));
  }
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  function inputs() {
    return renderHook(
      () => {
        const connected = useHomeConnectionState(connection).phase === 'open';
        useHomeLive(connection, qc);
        return { read: useHomePresenceInputs(app, connected), set: useHomePresenceInputsSet(app) };
      },
      { wrapper },
    );
  }
  function page() {
    return renderHook(
      () => {
        const connected = useHomeConnectionState(connection).phase === 'open';
        useHomeLive(connection, qc);
        const read = useHomeAlert(app, ref, connected);
        const reply = useHomeAlertReply(app, box.key, ref);
        const opened: HomeOpenedAlert | null =
          read.data?.status === 'alert' ? { box: box.key, ref, alert: read.data.alert } : null;
        return { read, reply, opened };
      },
      { wrapper },
    );
  }
  return { app, qc, first, version: state.api, addPhone, connect, page, inputs };
}

it('keeps acceptance, the first opening and the answer separate across three keyed phones', async () => {
  const h = await phones();
  const other = await h.addPhone('owner');
  const member = await h.addPhone('member');
  const runs = () => h.app.call('rules.runs', { rule });
  expect((await runs()).runs[0]?.notified).toMatchObject([{ reached: 1 }]);
  expect(other.live.filter(notified)).toHaveLength(0);

  const opened = await resolveHomePushTap(h.app, tap, h.version);
  expect(opened.place).toEqual({ to: 'alert', ref });
  seedHomeAlert(h.qc, ref, opened.opened);
  const calls = vi.spyOn(h.app, 'call');
  const { result } = h.page();
  expect(result.current.opened?.alert).toMatchObject({ urgency: 'urgent', answered: false });
  expect(calls).not.toHaveBeenCalled();
  await expect.poll(() => other.live.filter(notified)).toHaveLength(1);
  // Even with the same push ref the other phones cannot retrieve the contents.
  for (const { phone } of [other, member]) {
    const out = await resolveHomePushTap(
      homeAppApi(() => phone),
      tap,
      h.version,
    );
    expect(out.opened).toBeNull();
    expect(out.place.to).not.toBe('alert');
  }
  const alert = result.current.opened;
  const send = () => result.current.reply.send(alert, 'checking');
  const [first, second] = await act(() => Promise.all([send(), send()]));
  expect(first).toEqual({ status: 'answered', action: 'checking', again: false });
  expect(second).toEqual({ status: 'idle' });
  await waitFor(() => expect(result.current.opened?.alert.state).toBe('resolved'));
  // A repeat on the original device is idempotent and produces no extra live event.
  expect(await h.app.call('notify.alert.reply', { ref, action: 'checking' })).toMatchObject({
    status: 'answered',
    again: true,
  });
  await other.phone.call('me', {});
  await member.phone.call('me', {});
  expect(other.live.filter(notified)).toHaveLength(2);
  expect(member.live.filter(notified)).toEqual([]);
  expect(
    (await runs()).runs.filter((run) => run.because.by === 'when' && run.because.when.on === 'alert_answer'),
  ).toHaveLength(1);
});

it('does not seed a delayed tap from the old session after a different role signs in', async () => {
  const h = await phones();
  const member = await h.addPhone('member');
  const previous = await resolveHomePushTap(h.app, tap, h.version);
  const gate = delayCall(h.app, 'notify.alert.open');
  const opening = resolveHomePushTap(h.app, tap, h.version);
  await expect.poll(gate.received).toBe(true);
  await h.connect(member.key);
  gate.release();
  const out = await opening;
  expect(out.opened).toBeNull();
  seedHomeAlert(h.qc, ref, previous.opened);
  seedHomeAlert(h.qc, ref, out.opened);
  expect(h.qc.getQueryCache().getAll()).toHaveLength(0);
  const { result } = h.page();
  expect(result.current.opened).toBeNull();
  await waitFor(() => expect(result.current.read.data).toEqual({ status: 'unknown' }));
});

it('rechecks consent on reconnect even when the previous opening is still returning', async () => {
  const h = await phones();
  const other = await h.addPhone('owner');
  const gate = delayCall(h.app, 'notify.alert.open');
  const { result } = h.page();
  await expect.poll(gate.received).toBe(true);
  await h.connect(null);
  await other.phone.call('notify.settings.set', { rules: false });
  await h.connect(h.first);
  gate.release();
  await waitFor(() => expect(result.current.read.data).toEqual({ status: 'unknown' }));
  expect(result.current.opened).toBeNull();
});

it('drops a late acknowledgement on the same ref after switching away and back', async () => {
  const h = await phones();
  const member = await h.addPhone('member');
  const gate = delayCall(h.app, 'notify.alert.reply');
  const { result } = h.page();
  await waitFor(() => expect(result.current.opened).not.toBeNull());
  const old = result.current;
  let pending!: ReturnType<typeof old.reply.send>;
  act(() => {
    pending = old.reply.send(old.opened, 'acknowledge');
  });
  await expect.poll(gate.received).toBe(true);
  await h.connect(member.key);
  await waitFor(() => expect(result.current.read.data).toEqual({ status: 'unknown' }));
  const calls = vi.spyOn(h.app, 'call');
  expect(await act(() => old.reply.send(old.opened, 'checking'))).toEqual({ status: 'idle' });
  expect(calls).not.toHaveBeenCalled();
  expect(result.current.reply.state).toEqual({ status: 'idle' });
  await h.connect(h.first);
  await waitFor(() => expect(result.current.opened?.alert.answered).toBe(true));
  gate.release();
  expect(await act(() => pending)).toEqual({ status: 'idle' });
  expect(result.current.reply.state).toEqual({ status: 'idle' });
});

it('takes away answers that expired while offline and never queues a stale press', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const h = await phones();
  const { result } = h.page();
  await waitFor(() => expect(result.current.opened).not.toBeNull());
  const alert = result.current.opened;
  if (!alert) throw Error('missing alert');
  const calls = vi.spyOn(h.app, 'call');
  await h.connect(null);
  expect(await act(() => result.current.reply.send(alert, 'checking'))).toEqual({ status: 'idle' });
  vi.setSystemTime(new Date(alert.alert.expires));
  await h.connect(h.first);
  await waitFor(() => expect(result.current.opened?.alert.late).toBe(true));
  expect(homeAlertView(alert.alert).status).toBe('expired');
  expect(await act(() => result.current.reply.send(alert, 'checking'))).toEqual({ status: 'idle' });
  expect(calls.mock.calls.filter(([name]) => name === 'notify.alert.reply')).toHaveLength(0);
});

it('refuses an answer already in transit when another phone withdraws consent', async () => {
  const h = await phones();
  const other = await h.addPhone('owner');
  const gate = delayCall(h.app, 'notify.alert.reply', true);
  const { result } = h.page();
  await waitFor(() => expect(result.current.opened).not.toBeNull());
  let pending!: ReturnType<typeof result.current.reply.send>;
  act(() => {
    pending = result.current.reply.send(result.current.opened, 'checking');
  });
  await expect.poll(gate.received).toBe(true);
  await other.phone.call('notify.settings.set', { rules: false });
  await waitFor(() => expect(result.current.read.data).toEqual({ status: 'unknown' }));
  gate.release();
  expect(await act(() => pending)).toEqual({ status: 'refused', action: 'checking', why: 'unknown' });
  expect((await h.app.call('rules.runs', { rule })).runs[0]?.run).toBe(WINDOW_ALERT.run);
});

it('rechecks a withdrawal received during the very first opening', async () => {
  const h = await phones();
  const other = await h.addPhone('owner');
  const gate = delayCall(h.app, 'notify.alert.open');
  const { result } = h.page();
  await expect.poll(gate.received).toBe(true);
  await other.phone.call('notify.settings.set', { rules: false });
  // This response follows the settings event in the same sealed stream.
  await h.app.call('me', {});
  gate.release();
  await waitFor(() => expect(result.current.read.data).toEqual({ status: 'unknown' }));
});

it.each(['withdrawn', 'another person'])(
  'keeps a late presence consent out of the current inputs (%s)',
  async (change) => {
    const h = await phones();
    const other = await h.addPhone(change === 'withdrawn' ? 'owner' : 'member');
    await h.app.call('presence.share.set', { sharing: true });
    const gate = delayCall(h.app, 'presence.inputs.set');
    const { result } = h.inputs();
    await waitFor(() => expect(result.current.read.data?.sharing).toBe(true));
    const before = result.current.read.data;
    const row = before?.inputs[0];
    if (!before || !row) throw Error('missing input');
    let done!: Promise<unknown>;
    act(() => {
      done = result.current.set.mutateAsync({ revision: before.revision, ref: row.ref, consent: true });
    });
    await expect.poll(gate.received).toBe(true);
    if (change === 'withdrawn') {
      await other.phone.call('presence.share.set', { sharing: false });
    } else {
      await h.connect(other.key);
    }
    const current = await other.phone.call('presence.inputs', {});
    expect(current.inputs.every((r) => !r.counts)).toBe(true);
    await waitFor(() => expect(result.current.read.data).toEqual(current));
    await act(async () => {
      gate.release();
      await done;
    });
    await waitFor(() => expect(result.current.set.isPending).toBe(false));
    expect(result.current.read.data).toEqual(current);
  },
);
