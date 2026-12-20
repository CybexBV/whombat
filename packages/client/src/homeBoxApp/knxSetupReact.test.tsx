// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { zipStored } from '@whombat/core/text';
import { encodeUtf8 } from '@whombat/core/text/utf8';
import {
  type HomeRole,
  KNX_MAPPING_BATCH,
  type KnxMappedLight,
  type KnxMappingChange,
  KnxMappingInput,
  KnxMappingOutput,
} from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomeAppSession, HomeLiveEvent } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeConnection, HomeConnectionState } from './connection';
import { ETS_PROJECT_MAX_BYTES } from './etsProject';
import { type KnxSetupStatus, knxFeedbackText, knxSetupSupported, knxSetupWords } from './knxSetup';
import { type KnxSetupHome, useKnxSetup } from './knxSetupReact';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './reactBase';

const gateway = {
  id: 'knx:hall',
  name: 'Hall',
  address: '10.100.0.5',
  maker: 'knx',
  state: 'needs_step',
  hardwareId: 'hall',
};
const lamp = { name: 'Desk lamp', room: 'study', dpt: '1.001', command: '2/0/1', feedback: '2/1/1' } as const;
const saved: KnxMappedLight = { ...lamp, device: 'desk', source: 'manual', control: 'waiting' };
const imported: KnxMappedLight = {
  ...saved,
  device: 'hall',
  name: 'Hall',
  source: 'imported',
  command: '1/0/1',
  feedback: '1/1/1',
  control: 'enabled',
};
const revision = 'ab'.repeat(16);
const changed = 'cd'.repeat(16);
const token = '31'.repeat(32);
const add = { kind: 'add', source: 'manual', lights: [lamp] } satisfies KnxMappingChange;
const preview = (change: KnxMappingChange = add) => ({
  status: 'preview',
  revision,
  change,
  enable: null,
  conflicts: [],
  confirm: token,
  expires: new Date(Date.now() + 300_000).toISOString(),
});

function status(...lights: KnxMappedLight[]): KnxSetupStatus {
  return {
    status: 'status',
    revision,
    interface: '10.100.0.2',
    tunnel: 'connected',
    lights,
    next: null,
    mapped: lights.length,
    imported: lights.filter((row) => row.source === 'imported').length,
  };
}

function device(light = saved, reading: unknown = { kind: 'on', on: true }) {
  return {
    device: { id: light.device, maker: 'knx', kind: 'light' },
    source: {
      via: 'knx',
      interface: '10.100.0.2',
      sends: 'nothing',
      groups: [{ value: 'desk.on', address: light.feedback, type: light.dpt }],
    },
    values: [
      { id: 'desk.other', reading: { kind: 'on', on: false } },
      { id: 'desk.on', reading, since: new Date().toISOString() },
    ],
  };
}

type Input = Record<string, unknown>;

/** The session owns all calls, including a picker or preview that finishes after the form closed. */
async function setup(
  options: {
    role?: HomeRole;
    minor?: number;
    advertised?: boolean;
    status?: KnxSetupStatus;
    answer?: (call: string, input: Input) => unknown;
  } = {},
) {
  const box = 'linden';
  const role = options.role ?? 'admin';
  const you = { role, person: 'mara', name: 'Mara' };
  const api = { major: 2, minor: options.minor ?? 47 };
  const open = { phase: 'open', route: 'home_network', reach: null, you, api } as const;
  let state: HomeConnectionState = open;
  const listeners = new Set<() => void>();
  const live = new Set<(event: HomeLiveEvent) => void>();
  const sent: { call: string; input: Input }[] = [];
  const home = {
    role,
    advertised: options.advertised ?? true,
    status: options.status ?? status(imported),
    gateway: { ...gateway },
  };
  const call = async (call: string, input: Input) => {
    sent.push({ call, input });
    if (call === 'knx.mapping') KnxMappingInput.parse(input);
    const reply = await options.answer?.(call, input);
    if (reply !== undefined) return call === 'knx.mapping' ? KnxMappingOutput.parse(reply) : reply;
    if (call === 'connectors') return home.advertised ? { setup: { knx: true } } : {};
    if (call === 'overview')
      return { floors: [{ name: 'First floor', rooms: [{ id: 'study', name: 'Study' }] }] };
    if (call === 'discovery' || call === 'discovery.scan')
      return { items: [home.gateway, { maker: 'hue' }], lastScanAt: null };
    if (call === 'discovery.addManual') {
      if (!input.testOnly)
        home.status = { ...home.status, interface: String(input.address), tunnel: 'waiting' };
      return { reachable: true, problem: null };
    }
    if (call === 'discovery.add') {
      home.status = { ...home.status, interface: home.gateway.address, tunnel: 'full' };
      return { needsAttention: [{ need: 'knx_tunnel_full' }] };
    }
    if (call === 'knx.mapping') {
      if (input.action === 'status') return KnxMappingOutput.parse(home.status);
      if (input.action === 'preview')
        return KnxMappingOutput.parse(preview(input.change as KnxMappingChange));
    }
    throw new Error(call);
  };
  const makeSession = () =>
    ({
      box,
      call,
      state: () => ({
        state: 'open',
        api,
        you: { ...you, role: home.role },
        route: open.route,
        way: 'phone',
      }),
    }) as unknown as HomeAppSession;
  let session: HomeAppSession | null = makeSession();
  const connection = {
    box,
    state: () => state,
    session: () => session,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onLive(listener) {
      live.add(listener);
      return () => live.delete(listener);
    },
    retry() {},
    async signInWithPasskey() {
      return 'open';
    },
    close() {},
  } satisfies HomeConnection;
  const client = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  const hook = renderHook((here: KnxSetupHome | null) => useKnxSetup(here), {
    initialProps: { box, connection, role },
    wrapper,
  });
  const result = hook.result;
  const settled = () => waitFor(() => expect(result.current.busy).toBeNull());
  await settled();
  return {
    ...hook,
    home,
    sent,
    client,
    settled,
    get form() {
      return result.current;
    },
    calls: (name: string) => sent.filter(({ call }) => call === name).map(({ input }) => input),
    mapping: (action: string) =>
      sent
        .filter(({ call, input }) => call === 'knx.mapping' && input.action === action)
        .map(({ input }) => input),
    changed(what: 'devices' | 'settings' | 'rooms' | 'you' | 'gap' = 'devices') {
      act(() => {
        for (const receive of live)
          receive(
            what === 'gap'
              ? { type: 'read_again', why: 'gap' }
              : { type: 'message', seq: 1, message: { kind: 'changed', what: [what] } },
          );
      });
    },
    disconnect() {
      act(() => {
        session = null;
        state = { phase: 'closed', why: 'unreachable', since: new Date().toISOString(), retryAt: null };
        for (const listener of listeners) listener();
      });
    },
    reconnect() {
      act(() => {
        session = makeSession();
        state = { ...open };
        for (const listener of listeners) listener();
      });
    },
    draft() {
      act(() => {
        result.current.startManual();
        result.current.editRow(0, lamp);
      });
    },
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('KNX access, tunnel and mappings', () => {
  it('asks only supported boxes in the open session of an owner or admin', async () => {
    for (const options of [{ role: 'member' as const }, { minor: 46 }]) {
      const h = await setup(options);
      act(() => h.form.startManual());
      await act(() => h.form.scan());
      expect(h.sent).toEqual([]);
    }
    const older = await setup({ advertised: false });
    expect(older.form.access).toBe('unsupported');
    expect(older.sent.map(({ call }) => call)).toEqual(['connectors']);
    expect(knxSetupSupported({ major: 2, minor: 47 }, { setup: { knx: true } }, 'owner')).toBe(true);
    expect(knxSetupSupported({ major: 2, minor: 48 }, { setup: {} }, 'admin')).toBe(false);
  });

  it('uses the checked manual address only on confirm and never mistakes a probe for a tunnel', async () => {
    const h = await setup({ role: 'owner', status: { ...status(), interface: null, tunnel: 'not_set' } });
    expect(h.form.canMap).toBe(false);
    act(() => h.form.setAddress('203.0.113.7'));
    await act(() => h.form.previewInterface());
    expect(h.form.notice).toBe('invalid_address');
    act(() => h.form.setAddress(' 10.100.0.7 '));
    await act(() => h.form.previewInterface());
    expect(h.form.review).toMatchObject({ kind: 'interface', address: '10.100.0.7', previous: null });
    expect(h.calls('discovery.addManual')).toEqual([{ maker: 'knx', address: '10.100.0.7', testOnly: true }]);
    expect(h.form.canMap).toBe(false);
    const old = h.form.confirm;
    act(() => h.form.setAddress('10.100.0.8'));
    await act(() => h.form.previewInterface());
    await act(old);
    expect(h.calls('discovery.addManual')).toHaveLength(2);
    const directory = homeAppQueryKey('connectors.directory', { session: 'test', role: 'owner' });
    h.client.setQueryData(directory, { connections: [] });
    const save = h.form.confirm;
    await act(async () => {
      await Promise.all([save(), save()]);
    });
    expect(h.client.getQueryState(directory)?.isInvalidated).toBe(true);
    expect(h.calls('discovery.addManual').slice(2)).toEqual([
      { maker: 'knx', address: '10.100.0.8', testOnly: false },
    ]);
    expect(h.form.status).toMatchObject({ interface: '10.100.0.8', tunnel: 'waiting', mapped: 0 });
    expect(h.form.canMap).toBe(false);
  });

  it('checks a discovered interface again before replacing the current one and keeps imported devices', async () => {
    const h = await setup();
    await act(h.form.scan);
    expect(h.form.found).toEqual([gateway]);
    await act(() => h.form.previewInterface(gateway.id));
    expect(h.form.review).toMatchObject({ previous: '10.100.0.2', address: gateway.address });
    h.home.gateway = { ...gateway, address: '10.100.0.6' };
    await act(h.form.confirm);
    expect(h.form.notice).toBe('stale');
    expect(h.calls('discovery.add')).toHaveLength(0);
    await act(() => h.form.previewInterface(gateway.id));
    await act(h.form.confirm);
    expect(h.calls('discovery.add')).toEqual([{ items: [{ id: gateway.id }] }]);
    expect(h.form.status).toMatchObject({ tunnel: 'full', mapped: 1, imported: 1, lights: [imported] });
    expect(h.form.canMap).toBe(false);
    act(h.form.startManual);
    expect(h.form.draft).toBeNull();
  });

  it('does not reset an active gateway but can turn a disabled one back on', async () => {
    const h = await setup({ status: { ...status(imported), interface: gateway.address } });
    await act(() => h.form.previewInterface(gateway.id));
    expect(h.form.review).toBeNull();
    expect(h.form.notice).toBe('already_set');
    h.home.status = { ...h.home.status, tunnel: 'off', revision: changed };
    await act(h.form.refresh);
    await act(() => h.form.previewInterface(gateway.id));
    expect(h.form.review?.kind).toBe('interface');
    await act(h.form.confirm);
    expect(h.calls('discovery.add')).toHaveLength(1);
    expect(h.form.notice).toBe('saved');
  });

  it('reports an interface that changed again while the save was in flight', async () => {
    const h = await setup({
      answer: (call) => (call === 'discovery.add' ? { needsAttention: [] } : undefined),
    });
    await act(() => h.form.previewInterface(gateway.id));
    await act(h.form.confirm);
    expect(h.form.notice).toBe('stale');
    expect(h.form.status?.interface).toBe('10.100.0.2');
  });

  it('starts paging over on a changed revision and never offers control for an import', async () => {
    let n = 0;
    const h = await setup({
      answer: (call, input) => {
        if (call !== 'knx.mapping') return;
        ++n;
        return {
          ...status(input.after ? saved : imported),
          mapped: 3,
          imported: 2,
          next: input.after ? null : imported.device,
          revision: n === 1 ? revision : changed,
        };
      },
    });
    expect(h.mapping('status').map((x) => x.after)).toEqual([undefined, 'hall', undefined, 'hall']);
    expect(h.form.status).toMatchObject({ revision: changed, lights: [imported, saved], mapped: 3 });
    await act(() => h.form.refreshFeedback('hall'));
    await act(() => h.form.previewEnable('hall'));
    expect(h.calls('device')).toEqual([]);
    expect(h.mapping('preview')).toEqual([]);
  });

  it('stops at a repeated cursor and shows no partial list', async () => {
    const h = await setup({ status: { ...status(imported), next: 'hall' } });
    expect(h.mapping('status')).toHaveLength(2);
    expect(h.form.access).toBe('failed');
    expect(h.form.status).toBeNull();
  });
});

describe('KNX light reviews', () => {
  it('checks rooms, addresses and cross-row duplicates before sending any of the batch', async () => {
    const h = await setup();
    expect(h.form.rooms).toEqual([{ id: 'study', name: 'Study', floor: 'First floor' }]);
    act(() => {
      h.form.startManual();
      h.form.editRow(0, { room: 'gone', feedback: '01/0/0', command: '31/8/1' });
      h.form.addRow();
      h.form.editRow(1, { ...lamp, command: '0/0/0', feedback: '' });
      h.form.addRow();
      h.form.editRow(2, { ...lamp, command: lamp.feedback });
      h.form.addRow();
      h.form.editRow(3, { ...lamp, command: '1/0/1' });
    });
    await act(() => h.form.previewAdd());
    expect(h.form.issues.map((x) => x.why)).toEqual(
      expect.arrayContaining([
        'name',
        'unknown_room',
        'unsupported_dpt',
        'invalid_feedback',
        'invalid_command',
        'reserved_address',
        'missing_feedback',
        'same_address',
        'in_use',
      ]),
    );
    expect(h.form.issues.filter((x) => x.why === 'duplicate').map((x) => x.index)).toEqual([2, 3]);
    expect(h.mapping('preview')).toEqual([]);
    act(() => {
      for (let i = 0; i < KNX_MAPPING_BATCH; i++) h.form.addRow();
    });
    expect(h.form.canAddRow).toBe(false);
    expect(h.form.draft?.rows).toHaveLength(KNX_MAPPING_BATCH);
  });

  it('blocks the whole batch when Home finds another claim, even with a token', async () => {
    const conflict = { index: 0, why: 'in_use', address: lamp.command, device: 'imported-blind' };
    const h = await setup({
      answer: (_, input) =>
        input.action === 'preview' ? { ...preview(), conflicts: [conflict] } : undefined,
    });
    h.draft();
    await act(() => h.form.previewAdd());
    expect(h.form.issues).toEqual([conflict]);
    expect(h.form.review).toBeNull();
    await act(h.form.confirm);
    expect(h.mapping('apply')).toEqual([]);
  });

  it('saves only once from the exact visible review, then reads the waiting light back', async () => {
    const h = await setup({
      answer: (_, input) => {
        if (input.action !== 'apply') return;
        h.home.status = { ...status(imported, saved), revision: changed };
        return { status: 'applied', revision: changed, lights: [saved] };
      },
    });
    h.draft();
    await act(() => h.form.previewAdd());
    expect(h.form.review).toEqual(add);
    expect(h.mapping('apply')).toEqual([]);
    const cancelled = h.form.confirm;
    act(h.form.cancelReview);
    await act(() => h.form.previewAdd());
    await act(cancelled);
    expect(h.mapping('apply')).toEqual([]);
    const confirm = h.form.confirm;
    await act(async () => {
      await Promise.all([confirm(), confirm()]);
    });
    expect(h.mapping('apply')).toEqual([{ action: 'apply', revision, confirm: token }]);
    expect(h.form.status?.lights).toEqual([imported, saved]);
    expect(h.form.draft).toBeNull();
    expect(h.form.canEnable('desk')).toBe(false);
    expect(h.client.getMutationCache().getAll()).toHaveLength(0);
    expect(h.calls('control')).toEqual([]);
  });

  it('rechecks the actual feedback group and asks separately before enabling control', async () => {
    const verified = { ...saved, control: 'verified' } as const;
    const enabled = { ...saved, control: 'enabled' } as const;
    const enable = { kind: 'enable', device: 'desk' } as const;
    const h = await setup({
      status: status(saved),
      answer: (call, input) => {
        if (call === 'device') return device();
        if (input.action === 'preview') return { ...preview(enable), enable: verified };
        if (input.action === 'apply') return { status: 'applied', revision: changed, lights: [enabled] };
      },
    });
    await act(() => h.form.refreshFeedback('desk'));
    expect(h.form.feedback?.value).toEqual({ kind: 'on', on: true });
    expect(h.form.canEnable('desk')).toBe(false);
    h.home.status = status(verified);
    await act(h.form.refresh);
    await act(() => h.form.previewEnable('desk'));
    expect(h.mapping('preview')).toEqual([]);
    await act(() => h.form.refreshFeedback('desk'));
    expect(h.form.canEnable('desk')).toBe(true);
    await act(() => h.form.previewEnable('desk'));
    expect(h.mapping('preview')).toEqual([{ action: 'preview', revision, change: enable }]);
    expect(h.form.review).toMatchObject({ kind: 'enable', light: verified, feedback: { device: 'desk' } });
    expect(h.mapping('apply')).toEqual([]);
    h.home.status = { ...status(enabled), revision: changed };
    await act(h.form.confirm);
    expect(h.mapping('apply')).toHaveLength(1);
    expect(h.form.notice).toBe('enabled');
    expect(h.form.canEnable('desk')).toBe(false);
    expect(h.calls('control')).toEqual([]);
  });

  it('never promotes an unrelated reading or a preview for another command', async () => {
    const dimmer = { ...saved, dpt: '5.001', control: 'verified' } as const;
    let reading: unknown = { kind: 'on', on: true };
    const h = await setup({
      status: status(dimmer),
      answer: (call, input) => {
        if (call === 'device') return device(dimmer, reading);
        if (input.action === 'preview')
          return { ...preview({ kind: 'enable', device: 'desk' }), enable: { ...dimmer, command: '2/0/2' } };
      },
    });
    await act(() => h.form.refreshFeedback('desk'));
    expect(h.form.canEnable('desk')).toBe(false);
    reading = { kind: 'number', value: 45, unit: '%' };
    await act(() => h.form.refreshFeedback('desk'));
    expect(knxFeedbackText(h.form.feedback?.value ?? null, 'nl')).toContain('45');
    await act(() => h.form.previewEnable('desk'));
    expect(h.form.review).toBeNull();
    expect(h.form.notice).toBe('stale');
  });
});

function pending<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

describe('KNX live changes during setup', () => {
  const verified = { ...saved, control: 'verified' } as const;
  const enable = { kind: 'enable', device: 'desk' } as const;

  async function observed() {
    const page = device(verified);
    const h = await setup({
      status: status(verified),
      answer: (call, input) => {
        if (call === 'device') return page;
        if (input.action === 'preview') return { ...preview(enable), enable: verified };
        if (input.action === 'apply') {
          const light = { ...saved, control: 'enabled' } as const;
          h.home.status = { ...status(light), revision: changed };
          return { status: 'applied', revision: changed, lights: [light] };
        }
      },
    });
    await act(() => h.form.refreshFeedback('desk'));
    expect(h.form.canEnable('desk')).toBe(true);
    return { h, page };
  }

  it('keeps the observed group and the same one-use review through unrelated live changes', async () => {
    const { h } = await observed();
    const feedback = h.form.feedback;
    h.changed('settings');
    await h.settled();
    expect(h.form.feedback).toBe(feedback);
    expect(h.form.canEnable('desk')).toBe(true);
    await act(() => h.form.previewEnable('desk'));
    const { review, confirm } = h.form;
    expect(review?.kind).toBe('enable');
    for (const kind of ['devices', 'rooms'] as const) {
      h.changed(kind);
      expect(h.form.review).toBe(review);
      await h.settled();
      expect(h.form.review).toBe(review);
      expect(h.form.feedback).toBe(feedback);
    }
    expect(h.calls('connectors')).toHaveLength(4);
    expect(h.calls('overview')).toHaveLength(4);
    expect(h.mapping('preview')).toHaveLength(1);
    await act(confirm);
    await act(confirm);
    expect(h.mapping('apply')).toEqual([{ action: 'apply', revision, confirm: token }]);
    expect(h.form.notice).toBe('enabled');
  });

  it.each([
    ['new revision', { ...status(verified), revision: changed }],
    ['lost tunnel', { ...status(verified), tunnel: 'waiting' }],
    ['different interface', { ...status(verified), interface: gateway.address }],
    ['expired verification', status(saved)],
    ['changed command', status({ ...verified, command: '2/0/2' })],
    ['different light', status({ ...verified, device: 'other' })],
  ] as const)('discards feedback and refuses the old button on a %s', async (_, next) => {
    const { h } = await observed();
    await act(() => h.form.previewEnable('desk'));
    const approve = h.form.confirm;
    h.home.status = next;
    h.changed();
    await h.settled();
    expect(h.form.feedback).toBeNull();
    expect(h.form.review).toBeNull();
    await act(approve);
    expect(h.mapping('apply')).toEqual([]);
  });

  it('requires a new observation when the wall reading changed under the same revision', async () => {
    const { h, page } = await observed();
    await act(() => h.form.previewEnable('desk'));
    const approve = h.form.confirm;
    page.values = device(verified, { kind: 'on', on: false }).values;
    h.changed();
    await h.settled();
    expect(h.form.feedback).toBeNull();
    expect(h.form.review).toBeNull();
    await act(approve);
    expect(h.mapping('apply')).toEqual([]);
  });

  it('never promotes an old reading when Home later verifies the group', async () => {
    const page = device();
    const h = await setup({
      status: status(saved),
      answer: (call) => (call === 'device' ? page : undefined),
    });
    await act(() => h.form.refreshFeedback('desk'));
    expect(h.form.feedback?.value).toBeTruthy();
    h.home.status = status(verified);
    h.changed();
    await h.settled();
    expect(h.form.canEnable('desk')).toBe(false);
    await act(() => h.form.previewEnable('desk'));
    expect(h.mapping('preview')).toEqual([]);
  });

  it('keeps a batch only while its room still has one matching name and floor', async () => {
    const study = { id: 'study', name: 'Study' };
    const floor = { name: 'First floor', rooms: [study] };
    const h = await setup({ answer: (call) => (call === 'overview' ? { floors: [floor] } : undefined) });
    h.draft();
    await act(() => h.form.previewAdd());
    const { review, confirm } = h.form;
    floor.rooms.push({ id: 'hall', name: 'Hall' });
    h.changed('rooms');
    await h.settled();
    expect(h.form.rooms).toHaveLength(2);
    expect(h.form.review).toBe(review);
    floor.name = 'Second floor';
    h.changed('rooms');
    await h.settled();
    expect(h.form.review).toBeNull();
    await act(confirm);
    expect(h.mapping('apply')).toEqual([]);
    await act(() => h.form.previewAdd());
    expect(h.form.review?.kind).toBe('add');
    floor.rooms.push(study);
    h.changed('rooms');
    await h.settled();
    expect(h.form.review).toBeNull();
  });

  it('keeps a discovered interface review only for the same equipment', async () => {
    const h = await setup();
    await act(() => h.form.previewInterface(gateway.id));
    const { review, confirm } = h.form;
    h.changed();
    await h.settled();
    expect(h.form.review).toBe(review);
    h.home.gateway = { ...gateway, hardwareId: 'other' };
    h.changed();
    await h.settled();
    expect(h.form.review).toBeNull();
    await act(confirm);
    expect(h.calls('discovery.add')).toEqual([]);
  });

  it.each(['you', 'gap'] as const)('forgets the review immediately on %s', async (kind) => {
    const { h } = await observed();
    await act(() => h.form.previewEnable('desk'));
    const approve = h.form.confirm;
    h.changed(kind);
    expect(h.form.review).toBeNull();
    await h.settled();
    expect(h.form.feedback).toBeNull();
    await act(approve);
    expect(h.mapping('apply')).toEqual([]);
  });

  it('cannot revive an old approval after losing and regaining the role', async () => {
    const { h } = await observed();
    await act(() => h.form.previewEnable('desk'));
    const approve = h.form.confirm;
    const calls = h.sent.length;
    h.home.role = 'member';
    h.changed('you');
    expect(h.form).toMatchObject({ feedback: null, review: null, status: null });
    expect(h.sent).toHaveLength(calls);
    h.home.role = 'admin';
    await act(approve);
    expect(h.mapping('apply')).toEqual([]);
  });

  it('ignores a late successful check after a newer event withdraws KNX support', async () => {
    const first = pending<KnxSetupStatus>();
    let checking = false;
    const h = await setup({
      answer: (_, input) => (checking && input.action === 'status' ? first.promise : undefined),
    });
    h.draft();
    await act(() => h.form.previewAdd());
    const approve = h.form.confirm;
    checking = true;
    await act(async () => h.changed());
    expect(h.mapping('status')).toHaveLength(2);
    h.home.advertised = false;
    h.changed('settings');
    await h.settled();
    await act(async () => first.finish(status(imported)));
    expect(h.form).toMatchObject({ access: 'unsupported', review: null, draft: null, status: null });
    await act(approve);
    expect(h.mapping('status')).toHaveLength(2);
    expect(h.mapping('apply')).toEqual([]);
  });

  it('drops all setup data when a live read is refused', async () => {
    let revoked = false;
    const h = await setup({
      answer: (call) => {
        if (revoked && call === 'discovery') throw new HomeBoxV2Error({ code: 'not_allowed', need: 'admin' });
      },
    });
    h.draft();
    await act(() => h.form.previewAdd());
    const approve = h.form.confirm;
    revoked = true;
    h.changed();
    await h.settled();
    expect(h.form).toMatchObject({ access: 'forbidden', review: null, draft: null, status: null });
    await act(approve);
    expect(h.mapping('apply')).toEqual([]);
  });

  it('does not save an interface using a final check overtaken by a live change', async () => {
    const check = pending<KnxSetupStatus>();
    let reads = 0;
    const h = await setup({
      answer: (_, input) => (input.action === 'status' && ++reads === 2 ? check.promise : undefined),
    });
    await act(() => h.form.previewInterface(gateway.id));
    const approve = h.form.confirm;
    let saving: Promise<void> | undefined;
    act(() => {
      saving = approve();
    });
    h.home.status = { ...status(imported), revision: changed, interface: '10.100.0.4' };
    h.changed('settings');
    await act(async () => {
      check.finish(status(imported));
      await saving;
    });
    await h.settled();
    await act(approve);
    expect(h.calls('discovery.add')).toEqual([]);
    expect(h.form.status).toEqual(h.home.status);
    expect(h.form.review).toBeNull();
  });

  it('repeats only the read if Home changes again while reading back a save', async () => {
    const first = pending<KnxSetupStatus>();
    let reads = 0;
    const h = await setup({
      answer: (_, input) => {
        if (input.action === 'status' && ++reads === 2) return first.promise;
        if (input.action === 'apply') {
          h.changed();
          return { status: 'applied', revision: changed, lights: [saved] };
        }
      },
    });
    h.draft();
    await act(() => h.form.previewAdd());
    const approve = h.form.confirm;
    let saving: Promise<void> | undefined;
    await act(async () => {
      saving = approve();
    });
    expect(reads).toBe(2);
    h.home.status = { ...status(imported, saved), revision: changed, tunnel: 'waiting' };
    h.changed('settings');
    await act(async () => {
      first.finish({ ...status(imported, saved), revision: changed });
      await saving;
      await approve();
    });
    expect(h.form.status).toEqual(h.home.status);
    expect(h.form.notice).toBe('added');
    expect(h.mapping('apply')).toHaveLength(1);
  });

  it('rechecks a preview overtaken by a live change before offering it', async () => {
    const first = pending<ReturnType<typeof preview>>();
    const h = await setup({
      answer: (_, input) => (input.action === 'preview' ? first.promise : undefined),
    });
    h.draft();
    let result: Promise<void> | undefined;
    act(() => {
      result = h.form.previewAdd();
    });
    h.changed();
    expect(h.form.review).toBeNull();
    await act(async () => {
      first.finish(preview());
      await result;
    });
    await h.settled();
    expect(h.mapping('status')).toHaveLength(2);
    expect(h.mapping('preview')).toHaveLength(1);
    expect(h.form.review).toEqual(add);
    expect(h.mapping('apply')).toEqual([]);
  });

  it('still checks access when editing interrupts an outstanding preview and its follow-up read', async () => {
    const first = pending<ReturnType<typeof preview>>();
    const next = pending<KnxSetupStatus>();
    let reads = 0;
    const h = await setup({
      answer: (_, input) => {
        if (input.action === 'preview') return first.promise;
        if (input.action === 'status' && ++reads === 2) return next.promise;
      },
    });
    h.draft();
    let previewing: Promise<void> | undefined;
    act(() => {
      previewing = h.form.previewAdd();
    });
    h.changed();
    await act(async () => first.finish(preview()));
    expect(reads).toBe(2);
    h.home.advertised = false;
    act(() => h.form.editRow(0, { name: 'Other lamp' }));
    await act(async () => {
      next.finish(status(imported));
      await previewing;
    });
    await h.settled();
    expect(h.form).toMatchObject({ access: 'unsupported', review: null, draft: null, status: null });
    expect(h.mapping('apply')).toEqual([]);
  });

  it('blocks confirm during revalidation and never restores a cancelled or edited review', async () => {
    const next = pending<KnxSetupStatus>();
    let checking = false;
    const h = await setup({
      answer: (_, input) => (checking && input.action === 'status' ? next.promise : undefined),
    });
    h.draft();
    await act(() => h.form.previewAdd());
    const { review, confirm, cancelReview } = h.form;
    checking = true;
    h.changed();
    expect(h.form.review).toBe(review);
    await act(confirm);
    expect(h.mapping('apply')).toEqual([]);
    act(cancelReview);
    act(() => h.form.editRow(0, { name: 'Other lamp' }));
    next.finish(status(imported));
    await h.settled();
    expect(h.form.review).toBeNull();
    expect(h.form.draft?.rows[0]?.name).toBe('Other lamp');
    await act(confirm);
    expect(h.mapping('apply')).toEqual([]);
  });

  it('never extends the approval deadline, even when the live read is still pending', async () => {
    const check = pending<KnxSetupStatus>();
    let slow = false;
    const h = await setup({
      answer: (_, input) => (slow && input.action === 'status' ? check.promise : undefined),
    });
    vi.useFakeTimers();
    h.draft();
    await act(() => h.form.previewAdd());
    const { review, confirm } = h.form;
    act(() => {
      vi.advanceTimersByTime(299_000);
    });
    await act(async () => h.changed());
    expect(h.form.review).toBe(review);
    slow = true;
    await act(async () => h.changed());
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(h.form).toMatchObject({ review: null, notice: 'expired' });
    await act(async () => check.finish(status(imported)));
    expect(h.form.review).toBeNull();
    await act(confirm);
    expect(h.mapping('apply')).toEqual([]);
  });
});

describe('one approval in one open Home session', () => {
  it('discards late previews after an edit and never accepts a different room in a reply', async () => {
    const first = pending<ReturnType<typeof preview>>();
    let n = 0;
    const h = await setup({
      answer: (_, input) => {
        if (input.action === 'preview') return n++ === 0 ? first.promise : preview();
      },
    });
    h.draft();
    let result: Promise<void> | undefined;
    act(() => {
      result = h.form.previewAdd();
    });
    act(() => h.form.editRow(0, { room: null }));
    await act(async () => {
      first.finish(preview());
      await result;
    });
    expect(h.form.review).toBeNull();
    expect(h.form.draft?.rows[0]?.room).toBeNull();
    await act(() => h.form.previewAdd());
    expect(h.form.notice).toBe('stale');
    expect(h.form.review).toBeNull();
    expect(h.mapping('apply')).toEqual([]);
  });

  it('forgets the review on disconnect and checks the capability again on reconnect', async () => {
    const h = await setup();
    h.draft();
    await act(() => h.form.previewAdd());
    const held = h.form.confirm;
    h.disconnect();
    expect(h.form).toMatchObject({ access: 'offline', review: null, draft: null, status: null });
    h.home.advertised = false;
    h.reconnect();
    await h.settled();
    expect(h.form.access).toBe('unsupported');
    await act(held);
    expect(h.mapping('apply')).toEqual([]);
    expect(h.mapping('status')).toHaveLength(1);
  });

  it('drops the current approval on a changed revision and clears the form when access is revoked', async () => {
    let revoked = false;
    const h = await setup({
      answer: (_, input) => {
        if (revoked && input.action === 'preview')
          throw new HomeBoxV2Error({ code: 'not_allowed', need: 'admin' });
      },
    });
    h.draft();
    await act(() => h.form.previewAdd());
    const approve = h.form.confirm;
    h.home.status = { ...h.home.status, revision: changed };
    h.changed();
    await h.settled();
    expect(h.form.review).toBeNull();
    expect(h.form.status?.revision).toBe(changed);
    await act(approve);
    expect(h.mapping('apply')).toEqual([]);
    revoked = true;
    await act(() => h.form.previewAdd());
    expect(h.form).toMatchObject({ access: 'forbidden', review: null, draft: null, status: null });
  });

  it('expires a visible approval, and checks again on a tap before the timer ran', async () => {
    const h = await setup();
    vi.useFakeTimers();
    h.draft();
    await act(() => h.form.previewAdd());
    expect(h.form.review?.kind).toBe('add');
    act(() => {
      vi.advanceTimersByTime(300_000);
    });
    expect(h.form).toMatchObject({ notice: 'expired', review: null });
    await act(() => h.form.previewAdd());
    vi.setSystemTime(Date.now() + 301_000);
    await act(h.form.confirm);
    expect(h.form.notice).toBe('expired');
    expect(h.mapping('apply')).toEqual([]);
  });

  it('reads back a lost apply without replaying and consumes a refused approval too', async () => {
    for (const lost of [true, false]) {
      const h = await setup({
        answer: (_, input) => {
          if (input.action !== 'apply') return;
          if (!lost) return { status: 'refused', revision: changed, why: 'stale' };
          h.home.status = { ...status(saved), revision: changed };
          throw new Error('dropped');
        },
      });
      h.draft();
      await act(() => h.form.previewAdd());
      const confirm = h.form.confirm;
      await act(confirm);
      await act(confirm);
      expect(h.mapping('apply')).toHaveLength(1);
      expect(h.mapping('status')).toHaveLength(2);
      expect(h.form.review).toBeNull();
      expect(h.form.notice).toBe(lost ? 'lost' : 'stale');
      if (lost) expect(h.form.status?.lights).toEqual([saved]);
    }
  });

  it('does not continue the interface change if the form closes during the final check', async () => {
    const check = pending<KnxSetupStatus>();
    let checks = 0;
    const h = await setup({
      answer: (_, input) => {
        if (input.action === 'status' && ++checks === 2) return check.promise;
      },
    });
    await act(() => h.form.previewInterface(gateway.id));
    let result: Promise<void> | undefined;
    act(() => {
      result = h.form.confirm();
    });
    h.unmount();
    check.finish(status(imported));
    await result;
    expect(h.calls('discovery.add')).toHaveLength(0);
  });
});

/** Synthetic ETS groups only. No project names or file contents should appear in captured calls. */
function localFile(protectedProject = false) {
  function document(body: string) {
    return encodeUtf8(
      `<KNX xmlns="http://knx.org/xml/project/21"><Project Id="P-0001">${body}</Project></KNX>`,
    );
  }
  const groups = [
    [2049, 1],
    [4097, 1],
    [4353, 1],
    [4354, 5],
    [4355, 1],
    [4355, 1],
    [4356, 9],
  ]
    .map(
      ([address, type]) =>
        `<GroupAddress Address="${address}" Name="private-label" DatapointType="DPST-${type}-1"/>`,
    )
    .join('');
  const bytes = Uint8Array.from(
    zipStored([
      {
        path: 'P-0001/project.xml',
        bytes: document(`<ProjectInformation Name="private-home" Protected="${protectedProject}"/>`),
      },
      {
        path: 'P-0001/0.xml',
        bytes: document(
          `<Installations><Installation><GroupAddresses><GroupRanges><GroupRange>${groups}</GroupRange></GroupRanges></GroupAddresses></Installation></Installations>`,
        ),
      },
    ]).flatMap((part) => Array.from(part)),
  );
  return {
    name: 'private-project.knxproj',
    size: bytes.length,
    read: vi.fn(async (limit: number) => bytes.subarray(0, limit)),
  };
}

describe('ETS on this device', () => {
  it('offers no guessed direction, marks duplicates and sends just the explicitly chosen point', async () => {
    const h = await setup();
    const file = localFile();
    const before = h.sent.length;
    await act(() => h.form.pickProject(async () => file));
    expect(file.read).toHaveBeenCalledWith(ETS_PROJECT_MAX_BYTES + 1);
    expect(h.sent).toHaveLength(before);
    expect(h.form.draft?.rows).toEqual([{ name: '', room: null, dpt: null, command: '', feedback: '' }]);
    expect(h.form.draft?.skipped).toBe(1);
    expect(h.form.draft?.candidates[0]).toMatchObject({ address: '1/0/1', alreadyMapped: true });
    expect(h.form.draft?.candidates.filter((c) => c.duplicate)).toHaveLength(3);
    act(() => h.form.editRow(0, { feedback: '2/1/1', name: lamp.name, room: lamp.room }));
    expect(h.form.draft?.rows[0]).toMatchObject({ dpt: '1.001', command: '' });
    for (const [command, why] of [
      ['1/0/1', 'in_use'],
      ['2/1/3', 'duplicate'],
      ['2/1/2', 'mismatch'],
      ['2/1/9', 'not_in_project'],
    ] as const) {
      act(() => h.form.editRow(0, { command }));
      await act(() => h.form.previewAdd());
      expect(h.form.issues.map((x) => x.why)).toContain(why);
    }
    expect(h.sent).toHaveLength(before);
    act(() => h.form.editRow(0, { command: lamp.command }));
    await act(() => h.form.previewAdd());
    expect(h.mapping('preview')).toEqual([
      { action: 'preview', revision, change: { ...add, source: 'ets' } },
    ]);
    expect(h.mapping('apply')).toEqual([]);
    expect(JSON.stringify(h.sent)).not.toContain('private-');
    act(() => h.form.editRow(0, { feedback: '2/1/2' }));
    expect(h.form.review).toBeNull();
    expect(h.form.draft?.rows[0]).toMatchObject({ command: '', dpt: '5.001' });
    await act(() => h.form.previewAdd());
    expect(h.form.review).toMatchObject({ kind: 'add', lights: [{ command: null, feedback: '2/1/2' }] });
    act(h.form.cancelDraft);
    expect(h.form.draft).toBeNull();
    expect(h.client.getQueryCache().getAll()).toHaveLength(0);
  });

  it('never sends protected projects, picker errors or late selections', async () => {
    const h = await setup();
    const before = h.sent.length;
    await act(() => h.form.pickProject(async () => localFile(true)));
    expect(h.form.projectProblem).toBe('protected');
    await act(() =>
      h.form.pickProject(async () => {
        throw new Error('private-path');
      }),
    );
    expect(h.form.projectProblem).toBe('unreadable');
    expect(JSON.stringify(h.form)).not.toContain('private-');
    const chosen = pending<ReturnType<typeof localFile>>();
    const file = localFile();
    let result: Promise<void> | undefined;
    act(() => {
      result = h.form.pickProject(() => chosen.promise);
    });
    h.disconnect();
    await act(async () => {
      chosen.finish(file);
      await result;
    });
    expect(file.read).not.toHaveBeenCalled();
    expect(h.form.draft).toBeNull();
    expect(h.sent).toHaveLength(before);
  });

  it('renders the same choices and warnings in both languages', () => {
    const en = knxSetupWords('en');
    const nl = knxSetupWords('nl');
    expect(en.mapped(2)).toContain('2');
    expect(nl.mapped(1)).toContain('1');
    expect(nl.ets.problem.protected).toContain('beveiligd');
    expect(nl.confirmEnable).not.toBe(en.confirmEnable);
    expect(nl.issue.mismatch).not.toBe(en.issue.mismatch);
  });
});
