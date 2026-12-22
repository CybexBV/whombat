// @vitest-environment jsdom
/** The hook against the made-up home: its box checks every call and keeps every review itself. */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { zipStored } from '@whombat/core/text';
import { encodeUtf8 } from '@whombat/core/text/utf8';
import type { HomeLiveMessage, KnxDevicesOutput } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { HomeAppSession, HomeLiveEvent } from '../homeBox/v2/session';
import type { HomeConnection, HomeConnectionState } from './connection';
import { createFakeHomeApp } from './fake';
import { knxDevicesWords, knxTakenPoints } from './knxDevices';
import { useKnxDevices } from './knxDevicesReact';
import { makeHomeBoxQueryClient } from './reactBase';

const w = knxDevicesWords('en');
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function setup(options: Parameters<typeof createFakeHomeApp>[0] = {}) {
  let ahead = 0;
  const now = () => new Date(Date.now() + ahead);
  const fake = createFakeHomeApp({ now, ...options });
  const start = fake.session.state();
  if (start.state !== 'open') throw new Error('Expected an open session');
  const sent: { action?: string; [key: string]: unknown }[] = [];
  /** Lets a test answer or fail one call itself. */
  const hook: { answer?: ((input: { action?: string }) => unknown) | undefined } = {};
  const session = {
    ...fake.session,
    box: 'linden',
    async call(name: never, input: never) {
      if (name === 'knx.devices') {
        sent.push(input);
        const own = await hook.answer?.(input);
        if (own) return own as KnxDevicesOutput;
      }
      return fake.session.call(name, input);
    },
  } as unknown as HomeAppSession;
  const { you, api, route } = start;
  const open = { phase: 'open', you, api, route, reach: null } as unknown as HomeConnectionState;
  const live = new Set<(event: HomeLiveEvent) => void>();
  fake.session.onLive((event) => {
    for (const listener of live) listener(event);
  });
  const connection = {
    box: 'linden',
    state: () => open,
    session: () => session,
    subscribe: () => () => {},
    onLive(listener: (event: HomeLiveEvent) => void) {
      live.add(listener);
      return () => live.delete(listener);
    },
  } as unknown as HomeConnection;
  const client = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  const view = renderHook(() => useKnxDevices({ box: 'linden', connection, role: you.role }), { wrapper });
  await waitFor(() => expect(view.result.current.access).not.toBe('checking'));
  return {
    k: () => view.result.current,
    sent: (action: string) => sent.filter((input) => input.action === action),
    hook,
    unmount: view.unmount,
    later: (ms: number) => {
      ahead += ms;
    },
    say: (message: HomeLiveMessage) =>
      act(async () => {
        for (const listener of live) listener({ type: 'message', message } as HomeLiveEvent);
      }),
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

async function fillBlind({ k }: Setup, name = 'Study blind') {
  act(() => k().startAdd());
  act(() => k().addDevice('blind', w));
  act(() => k().editDevice(0, { name, room: 'study' }));
  act(() => k().editPoint(0, 'move', { command: '2/0/4' }));
  act(() => k().editPoint(0, 'stop', { command: '2/5/4' }));
  act(() => k().addPoint(0, 'position'));
  act(() => k().editPoint(0, 'position', { feedback: '2/4/4', command: '2/3/4' }));
}
const mine = ({ k }: Setup) => k().status?.devices.find((d) => d.name === 'Study blind');

it('takes a blind from the form to working control, in three deliberate steps', async () => {
  const h = await setup();
  await fillBlind(h);
  await act(() => h.k().reviewDraft());
  expect(h.k().review).toMatchObject({ kind: 'add', devices: [{ name: 'Study blind' }] });
  expect(h.sent('apply')).toHaveLength(0);
  await act(() => h.k().confirm());
  expect(h.k()).toMatchObject({ notice: 'added', draft: null, review: null, latest: mine(h)?.device });
  const { device } = mine(h) ?? {};
  if (!device) throw new Error('Missing blind');
  await act(() => h.k().previewEnable(device));
  expect(h.k().review).toBeNull();

  h.later(1100);
  await act(() => h.k().refresh());
  await act(() => h.k().previewEnable(device));
  expect(h.k().review).toMatchObject({ kind: 'enable', points: ['move', 'stop', 'position'] });
  await act(() => h.k().choosePoint('stop', false));
  expect(h.k().review).toMatchObject({ points: ['position'], offered: ['move', 'stop', 'position'] });
  await act(() => h.k().choosePoint('position', false));
  expect(h.k().review).toMatchObject({ points: [] });
  await act(() => h.k().confirm());
  expect(h.sent('apply')).toHaveLength(1);
  await act(() => h.k().choosePoint('move', true));
  await act(() => h.k().confirm());
  expect(h.k().notice).toBe('enabled');
  expect(mine(h)).toMatchObject({
    points: [{ control: 'enabled' }, { control: 'enabled' }, { control: 'verified' }],
  });
  await act(() => h.k().previewDisable(device));
  await act(() => h.k().confirm());
  expect(h.k().notice).toBe('disabled');
});

it('changes and removes a device, and shows a conflict at its field without a review', async () => {
  const h = await setup();
  await fillBlind(h);
  await act(() => h.k().reviewDraft());
  await act(() => h.k().confirm());
  const { device = '' } = mine(h) ?? {};
  act(() => h.k().startChange(device));
  expect(h.k().draft).toMatchObject({ base: { device }, rows: [{ name: 'Study blind' }] });
  act(() => h.k().editPoint(0, 'stop', { command: 'x' }));
  await act(() => h.k().reviewDraft());
  expect(h.k()).toMatchObject({
    notice: 'conflict',
    issues: [{ at: 'stop', field: 'command' }],
    review: null,
  });
  act(() => h.k().editPoint(0, 'stop', { command: '2/5/5' }));
  expect(h.k().issues).toEqual([]);
  await act(() => h.k().reviewDraft());
  expect(h.k().review).toMatchObject({ kind: 'change', again: ['move', 'stop'], used: 0 });
  await act(() => h.k().confirm());
  expect(h.k().notice).toBe('changed');
  await act(() => h.k().previewRemove(device));
  await act(() => h.k().confirm());
  expect(h.k().notice).toBe('removed');
  expect(mine(h)).toBeUndefined();
});

it('explains a second device on the same address instead of offering control the box would refuse', async () => {
  const h = await setup();
  await fillBlind(h);
  await act(() => h.k().reviewDraft());
  await act(() => h.k().confirm());
  h.later(1100);
  await act(() => h.k().refresh());
  const first = mine(h)?.device ?? '';
  await act(() => h.k().previewEnable(first));
  await act(() => h.k().confirm());
  // The same shutters from a second place: allowed, and said.
  act(() => h.k().startAdd());
  act(() => h.k().addDevice('blind', w));
  act(() => h.k().editDevice(0, { name: 'Second blind' }));
  act(() => h.k().editPoint(0, 'move', { command: '2/0/4' }));
  act(() => h.k().editPoint(0, 'stop', { command: '2/5/4' }));
  await act(() => h.k().reviewDraft());
  expect(h.k().review).toMatchObject({ shared: [{ effect: 'drives', devices: [first] }, {}] });
  await act(() => h.k().confirm());
  h.later(1100);
  await act(() => h.k().refresh());
  const second = h.k().status?.devices.find((d) => d.name === 'Second blind');
  if (!second) throw new Error('Missing blind');
  expect(second).toMatchObject({ points: [{ control: 'verified', reading: null }, { control: 'verified' }] });
  expect(knxTakenPoints(h.k().status, second)).toMatchObject([{ by: first }, { by: first }]);
  const asked = h.sent('preview').length;
  await act(() => h.k().previewEnable(second.device));
  expect(h.sent('preview')).toHaveLength(asked);
  // The box says the same when this app couldn't see the other device.
  h.hook.answer = (input) =>
    input.action === 'status' && h.sent('status').length < 99
      ? { ...h.k().status, devices: [second], mapped: 1, imported: 0 }
      : undefined;
  await act(() => h.k().refresh());
  await act(() => h.k().previewEnable(second.device));
  expect(h.k()).toMatchObject({ notice: 'taken', review: null });
});

it('puts a use only the box refuses at its field', async () => {
  const h = await setup();
  await fillBlind(h);
  await act(() => h.k().reviewDraft());
  await act(() => h.k().confirm());
  act(() => h.k().startAdd());
  act(() => h.k().addDevice('light', w));
  act(() => h.k().editDevice(0, { name: 'Lamp' }));
  act(() => h.k().addPoint(0, 'level'));
  // The same kind of byte as the blind's position, but a dimmer.
  act(() => h.k().editPoint(0, 'level', { command: '2/3/4', feedback: '1/4/9' }));
  await act(() => h.k().reviewDraft());
  expect(h.sent('preview').length).toBeGreaterThan(1);
  expect(h.k()).toMatchObject({
    notice: 'conflict',
    issues: [{ at: 'level', field: 'command', why: 'unfit_use', device: mine(h)?.device }],
  });
});

it('opens on a wall button heard elsewhere, and shows one Home has by now', async () => {
  const h = await setup();
  act(() => h.k().startButton({ address: '6/1/9', scene: 4 }, w));
  expect(h.k().draft?.rows[0]?.keys[0]).toMatchObject({ address: '6/1/9', scenes: [{ number: '4' }] });
  act(() => h.k().editDevice(0, { name: 'Hall button' }));
  await act(() => h.k().reviewDraft());
  await act(() => h.k().confirm());
  const { latest } = h.k();
  act(() => h.k().startButton({ address: '6/1/9', scene: 5 }, w));
  expect(h.k()).toMatchObject({ draft: null, latest });
});

it('refuses a preview that is not what was asked, and never sends a lost change again', async () => {
  const h = await setup();
  await fillBlind(h);
  let other = true;
  h.hook.answer = (input) => {
    if (input.action !== 'preview' || !other) return undefined;
    const { change, revision } = input as never as { revision: string; change: { devices: object[] } };
    const devices = change.devices.map((d) => ({ ...d, name: 'Another blind' }));
    return {
      status: 'preview',
      revision,
      change: { ...change, devices },
      now: null,
      issues: [],
      shared: [],
      used: null,
      confirm: 'c7'.repeat(32),
      expires: new Date(Date.now() + 60_000).toISOString(),
    };
  };
  await act(() => h.k().reviewDraft());
  expect(h.k()).toMatchObject({ review: null, notice: 'stale' });
  expect(h.k().draft).not.toBeNull();
  other = false;
  await act(() => h.k().reviewDraft());
  h.hook.answer = (input) => {
    if (input.action === 'apply') throw new Error('Connection lost');
  };
  await act(() => h.k().confirm());
  expect(h.k()).toMatchObject({ notice: 'lost', review: null });
  await act(() => h.k().confirm());
  expect(h.sent('apply')).toHaveLength(1);
});

it('keeps what a person types while the home changes, but not a review of what is gone', async () => {
  const h = await setup();
  await fillBlind(h);
  await h.say({ kind: 'changed', what: ['devices'] });
  expect(h.k().draft?.rows[0]?.name).toBe('Study blind');
  await act(() => h.k().reviewDraft());
  await h.say({ kind: 'changed', what: ['devices'] });
  expect(h.k().review).not.toBeNull();
  h.hook.answer = (input) => input.action === 'status' && { ...h.k().status, revision: 'ff'.repeat(16) };
  await h.say({ kind: 'changed', what: ['rooms'] });
  await waitFor(() => expect(h.k()).toMatchObject({ review: null, notice: 'stale' }));
  expect(h.k().draft).not.toBeNull();
  await act(() => h.k().confirm());
  expect(h.sent('apply')).toHaveLength(0);
});

it('listens only while the finder is open, fills the field and tells the box to stop', async () => {
  const h = await setup();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  act(() => h.k().startAdd());
  act(() => h.k().addDevice('button', w));
  act(() => h.k().editKey(0, 1, { sends: 'scene' }));
  expect(h.sent('listen')).toHaveLength(0);
  act(() => void h.k().find({ index: 0, at: 1, field: 'address' }));
  for (let i = 0; i < 4; i++) await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(h.k().finder).toMatchObject({ state: 'listening', target: { at: 1 } });
  const scene = h.k().finder?.heard.find((row) => row.address === '6/1/9');
  if (!scene) throw new Error('Missing telegram');
  act(() => h.k().pickHeard(scene, w));
  expect(h.k().finder).toBeNull();
  expect(h.k().draft?.rows[0]?.keys[0]).toMatchObject({ address: '6/1/9', scenes: [{ number: '2' }] });
  expect(h.sent('listen_stop')).toHaveLength(1);
  const asked = h.sent('heard').length;
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(h.sent('heard')).toHaveLength(asked);
  act(() => void h.k().find({ index: 0, at: 1, field: 'address' }));
  await act(() => vi.advanceTimersByTimeAsync(0));
  h.unmount();
  expect(h.sent('listen_stop')).toHaveLength(2);
});

it('reads an ETS project once for every device added after it, and sends none of it by itself', async () => {
  const h = await setup();
  const xml = (body: string) =>
    encodeUtf8(`<KNX xmlns="http://knx.org/xml/project/21"><Project Id="P-0001">${body}</Project></KNX>`);
  const parts = zipStored([
    { path: 'P-0001/project.xml', bytes: xml('<ProjectInformation/>') },
    {
      path: 'P-0001/0.xml',
      bytes: xml(
        '<Installations><Installation><GroupAddresses><GroupRanges><GroupRange Name="Blinds"><GroupAddress Address="4100" Name="Garden" DatapointType="DPST-1-8"/></GroupRange></GroupRanges></GroupAddresses></Installation></Installations>',
      ),
    },
  ]);
  const bytes = Uint8Array.from(parts.flatMap((part) => [...part]));
  const calls = h.sent('preview').length;
  await act(() =>
    h.k().pickProject(async () => ({ name: 'home.knxproj', size: bytes.length, read: async () => bytes })),
  );
  const [group] = h.k().project?.groups ?? [];
  if (!group) throw new Error('Missing group');
  act(() => h.k().startAdd());
  act(() => h.k().addDevice('blind', w));
  act(() => h.k().pickGroup({ index: 0, at: 'move', field: 'command' }, group, w));
  expect(h.k().draft).toMatchObject({
    source: 'ets',
    rows: [{ points: [{ command: '2/0/4', dpt: '1.008' }, {}] }],
  });
  act(() => h.k().cancelDraft());
  expect(h.k().project?.groups).toHaveLength(1);
  expect(h.sent('preview')).toHaveLength(calls);
  await act(() => h.k().pickProject(async () => ({ name: 'home.zip', size: 1, read: async () => bytes })));
  expect(h.k().projectProblem).toBe('not_project');
});

it('stays closed for a member and for a box that maps lights only', async () => {
  expect((await setup({ as: 'member' })).k().access).toBe('forbidden');
  expect((await setup({ minor: 52 })).k().access).toBe('unsupported');
});
