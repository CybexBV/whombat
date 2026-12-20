// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import {
  type ConnectorActionRow,
  ConnectorRow,
  type DiscoveredDevice,
  type HomeRole,
  type HomeRoute,
} from '@whombat/home-api/v2';
import {
  AIR_GRADIENT_REF,
  CALL_EXAMPLES,
  CONNECTOR_CALL_EXAMPLES,
  CONNECTOR_DEVICE_ROW,
  CONNECTOR_LIVE_EXAMPLES,
  CONNECTOR_MORE,
  DISCOVERED_2_9,
} from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomeAppSession, HomeLiveEvent } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { HOME_CONNECTOR_MANAGE_WORDS } from '../i18n/messages/homeConnectorManage';
import type { HomeConnection, HomeConnectionState } from './connection';
import type { ConnectorManageHome, ConnectorManagePanel } from './connectorManage';
import { useConnectorManage } from './connectorManageReact';
import { makeHomeBoxQueryClient } from './reactBase';

const target = DISCOVERED_2_9.wled;
const press = CONNECTOR_CALL_EXAMPLES['connectors.install'].output;
const fields = CONNECTOR_LIVE_EXAMPLES.connector_setup.setup;
const added = CONNECTOR_CALL_EXAMPLES['connectors.setup.step'].output;
const connector = AIR_GRADIENT_REF.id;
const original = CONNECTOR_CALL_EXAMPLES.connectors.output.connectors[1];
const device = CONNECTOR_DEVICE_ROW;
const found = (items: DiscoveredDevice[] = [target], next: string | null = null) => ({
  scanning: false,
  lastScanAt: null,
  shellyPushUrl: null,
  items,
  next,
});
const rule = CALL_EXAMPLES.rules.output.rules[0];
const indirect = CALL_EXAMPLES.rules.output.rules[1];
const scene = {
  ...CALL_EXAMPLES.scenes.output.scenes[0],
  usedBy: [rule.rule],
  sets: [{ device: device.id, control: 'display', value: 30 }],
};
const impact = {
  device: device.id,
  channels: [device.main.id, device.more[0].id],
  rules: [rule.rule],
  scenes: [scene.scene],
  sharedWith: [],
  favourites: [],
  history: [],
};
const helper = {
  helper: 'warm',
  name: 'Warm',
  value: 'helper.warm',
  spec: {
    kind: 'derived',
    of: { op: 'threshold', input: device.main.id, above: 24, below: 22, staleAfter: 600 },
  },
  reading: null,
  text: null,
  endsAt: null,
  problem: null,
  revision: 1,
  usedBy: [indirect.rule],
  usedByMore: 0,
  imported: null,
};
const devices = {
  rows: [device],
  total: 1,
  next: null,
  counts: { all: 1, differs: 0, makers: [{ maker: 'connector', count: 1 }] },
};

type Input = Record<string, unknown>;
type Options = {
  role?: HomeRole;
  minor?: number;
  route?: HomeRoute;
  locale?: string;
  answer?: (call: string, input: Input) => unknown;
};

function pending<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

function stand(options: Options = {}) {
  const box = 'linden';
  const role = options.role ?? 'owner';
  const route = options.route ?? 'home_network';
  const api = { major: 2, minor: options.minor ?? 47 };
  const you = { role, person: 'mara', name: 'Mara' };
  const open = { phase: 'open', route, api, you, reach: null } as const;
  let state: HomeConnectionState = open;
  const listeners = new Set<() => void>();
  const live = new Set<(event: HomeLiveEvent) => void>();
  const calls: { name: string; input: Input }[] = [];
  const home = { row: ConnectorRow.parse(original), count: 0 };
  const call = async (name: string, input: Input) => {
    calls.push({ name, input });
    const answer = options.answer?.(name, input);
    if (answer !== undefined) return answer;
    switch (name) {
      case 'connectors':
        return { connectors: [home.row], code: { used: 0, max: 4 } };
      case 'discovery':
        return found();
      case 'connectors.install':
        return press;
      case 'connectors.setup.step':
        return home.count++ ? added : fields;
      case 'connectors.permission.set':
        home.row = ConnectorRow.parse({
          ...home.row,
          actions: home.row.actions.map((a) =>
            a.action === input.action ? { ...a, permission: input.permission } : a,
          ),
        });
        return home.row;
      case 'devices':
        return devices;
      case 'devices.impact':
        return impact;
      case 'rules.helpers':
        return { status: 'helpers', helpers: [helper], next: null };
      case 'rules.workshop':
        return { status: 'helpers', helpers: [], next: null };
      case 'scenes':
        return { scenes: [scene], total: 1, next: null };
      case 'rules':
        return {
          rules: [input.after ? indirect : rule],
          total: 2,
          next: input.after ? null : 'o1',
        };
      case 'connectors.remove':
        return { removed: true, devices: 1 };
      default:
        throw new Error(name);
    }
  };
  const makeSession = () =>
    ({
      box,
      call,
      state: () => ({ state: 'open', api, you, route, way: 'phone' }),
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
  const here = { box, role, connection };
  const hook = renderHook((home: ConnectorManageHome | null) => useConnectorManage(home, options.locale), {
    initialProps: here,
    wrapper,
  });
  const panel = <K extends ConnectorManagePanel['kind']>(kind: K) => {
    const current = hook.result.current?.panel;
    expect(current?.kind).toBe(kind);
    return current as Extract<ConnectorManagePanel, { kind: K }>;
  };
  return {
    ...hook,
    here,
    home,
    calls,
    panel,
    client,
    inputs: (name: string) => calls.filter((c) => c.name === name).map((c) => c.input),
    emit: (event: HomeLiveEvent) =>
      act(() => {
        for (const listener of live) listener(event);
      }),
    replace: () => {
      session = makeSession();
    },
    disconnect: () =>
      act(() => {
        session = null;
        state = { phase: 'connecting' };
        for (const listener of listeners) listener();
      }),
    offer: (item: DiscoveredDevice = target) => act(() => hook.result.current?.install(item)),
    close: () => act(() => hook.result.current?.close()),
    async begin() {
      act(() => hook.result.current?.install(target));
      await act(() => panel('install').submit());
    },
    async manage() {
      await act(async () => {
        await hook.result.current?.manage(connector);
      });
    },
    async review() {
      await this.manage();
      await act(async () => {
        await panel('installed').reviewRemoval?.();
      });
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('access and equipment', () => {
  it('keeps the established calls on 2.9 and never needs a directory flag or learning', async () => {
    for (const minor of [9, 46, 47]) {
      const h = stand({ minor, role: 'admin' });
      h.offer();
      expect(h.calls).toEqual([]);
      const form = h.panel('install');
      const place = { name: 'Kitchen', room: 'kitchen' };
      await act(async () => {
        await Promise.all([form.submit(place), form.submit(place)]);
      });
      expect(h.calls.map((c) => c.name)).toEqual(['discovery', 'connectors.install']);
      expect(h.calls[1]?.input).toEqual({ discovery: target.id, ...place });
      h.unmount();
    }
  });

  it('withholds management from members, older boxes and mismatched roles or homes', () => {
    for (const options of [{ role: 'member' }, { minor: 8 }] as const) {
      const h = stand(options);
      expect(h.result.current).toBeNull();
      expect(h.calls).toEqual([]);
    }
    const h = stand();
    const old = h.result.current;
    h.rerender({ ...h.here, role: 'admin' });
    expect(h.result.current).toBeNull();
    h.rerender({ ...h.here, box: 'other' });
    expect(h.result.current).toBeNull();
    act(() => old?.install(target));
    expect(h.calls).toEqual([]);
  });

  it('refuses learning, built-ins and equipment already in use', () => {
    const h = stand();
    for (const item of [
      DISCOVERED_2_9.airGradient,
      { ...target, maker: 'hue' },
      { ...target, state: 'ignored' },
      { ...target, state: 'added' },
      { ...target, existingDevice: 'strip' },
    ] as const) {
      h.offer(item);
      h.panel('error');
      h.close();
    }
    expect(h.calls).toEqual([]);
  });

  it('uses the exact discovery on a later page and refuses a changed address', async () => {
    const h = stand({
      answer(name, input) {
        if (name !== 'discovery') return;
        return input.after
          ? found([{ ...target, address: '10.100.20.21' }])
          : found([DISCOVERED_2_9.airGradient], 'more');
      },
    });
    await h.begin();
    expect(h.inputs('discovery')).toHaveLength(2);
    expect(h.inputs('connectors.install')).toEqual([]);
    expect(h.panel('error').title).toBe(h.result.current?.words.changed);
  });

  it('never sends after a session change or close during discovery', async () => {
    for (const exit of ['replace', 'close', 'unmount'] as const) {
      const read = pending<ReturnType<typeof found>>();
      const h = stand({ answer: (name) => (name === 'discovery' ? read.promise : undefined) });
      h.offer();
      const page = h.panel('install');
      let work: Promise<void> | undefined;
      act(() => {
        work = page.submit();
      });
      h[exit]();
      await act(async () => {
        read.finish(found());
        await work;
      });
      expect(h.inputs('connectors.install')).toEqual([]);
    }
  });

  it('leaves Link untouched and directs only the owner to Settings when a download needs it', async () => {
    for (const role of ['owner', 'admin'] as const) {
      const h = stand({
        role,
        locale: 'nl-NL',
        answer(name) {
          if (name === 'connectors.install')
            throw new HomeBoxV2Error({ code: 'connector', problem: 'link_off' });
        },
      });
      await h.begin();
      expect(h.panel('error').settings).toBe(role === 'owner');
      expect(h.panel('error').title).toContain('eigen Link');
      expect(h.inputs('ownLink.set')).toEqual([]);
    }
  });
});

describe('signed setup', () => {
  it('asks for a button and then only the current secret, clearing the form each time', async () => {
    const h = stand();
    const invalidate = vi.spyOn(h.client, 'invalidateQueries');
    await h.begin();
    const button = h.panel('step');
    expect(button.remaining).toContain('30');
    await act(async () => {
      await button.submit?.();
    });
    const pin = h.panel('step');
    expect(pin.key).not.toBe(button.key);
    expect(pin.fields).toMatchObject([{ key: 'pin', secret: true, digits: 4 }]);
    await act(async () => {
      await button.submit?.();
      await pin.submit?.({ pin: 'abcd' });
    });
    expect(h.panel('step').error).toBeTruthy();
    await act(async () => {
      await h.panel('step').submit?.({ pin: '4711', stale: 'no' });
    });
    expect(h.inputs('connectors.setup.step')).toHaveLength(1);
    expect(invalidate).not.toHaveBeenCalled();
    await act(async () => {
      await h.panel('step').submit?.({ pin: '4711' });
    });
    expect(h.panel('added').devices[0]?.id).toBe(added.added[0].id);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: [expect.anything(), 'homeBox', { call: 'connectors.directory' }],
    });
    expect(h.inputs('connectors.setup.step')).toEqual([
      { setup: press.setup, answers: {} },
      { setup: press.setup, answers: { pin: '4711' } },
    ]);
    expect(JSON.stringify(h.result.current)).not.toContain('4711');
    expect(h.client.getMutationCache().getAll()).toEqual([]);
    expect(h.client.getQueryCache().getAll()).toEqual([]);
  });

  it('keeps secrets off the wire when the device, access or prompt changes during the last read', async () => {
    for (const change of ['address', 'role', 'prompt', 'discovery', 'close'] as const) {
      const read = pending<ReturnType<typeof found>>();
      let checking = false;
      const h = stand({
        answer(name) {
          if (name === 'connectors.install') return { ...fields, index: 1 };
          if (name === 'discovery' && checking) return read.promise;
        },
      });
      await h.begin();
      const page = h.panel('step');
      checking = true;
      let work: Promise<void> | undefined;
      act(() => {
        work = page.submit?.({ pin: '4711' });
      });
      if (change === 'role') h.emit({ type: 'message', seq: 1, message: { kind: 'changed', what: ['you'] } });
      if (change === 'prompt')
        h.emit({ type: 'message', seq: 1, message: { kind: 'connector_setup', setup: press } });
      if (change === 'discovery')
        h.emit({ type: 'message', seq: 1, message: { kind: 'changed', what: ['discovery'] } });
      if (change === 'close') h.close();
      await act(async () => {
        read.finish(change === 'address' ? found([{ ...target, address: '10.100.20.21' }]) : found());
        await work;
        await page.submit?.({ pin: '4711' });
      });
      expect(h.inputs('connectors.setup.step')).toEqual([]);
      expect(JSON.stringify(h.result.current)).not.toContain('4711');
      if (change === 'role' || change === 'close') expect(h.result.current?.panel).toBeNull();
      else expect(h.panel('error').title).toBe(h.result.current?.words.changed);
      h.unmount();
    }
  });

  it('expires the setup even when a secret was entered before the final check finished', async () => {
    vi.useFakeTimers();
    const read = pending<ReturnType<typeof found>>();
    let checking = false;
    const h = stand({
      answer(name) {
        if (name === 'connectors.install') return { ...fields, index: 1 };
        if (name === 'discovery' && checking) return read.promise;
      },
    });
    await h.begin();
    checking = true;
    await act(async () => {
      const work = h.panel('step').submit?.({ pin: '4711' });
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      read.finish(found());
      await work;
    });
    expect(h.inputs('connectors.setup.step')).toEqual([]);
    expect(h.panel('error').detail).toBe(h.result.current?.words.ended);
  });

  it('requires explicit confirmation and a masked exact code, then advances the wait once', async () => {
    vi.useFakeTimers();
    const h = stand({
      answer(name) {
        if (name === 'connectors.install')
          return { ...press, of: 3, step: { kind: 'confirm', text: 'Check the plug' } };
        if (name !== 'connectors.setup.step') return;
        switch (h.inputs(name).length) {
          case 1:
            return { ...fields, of: 3, step: { kind: 'code_on_device', digits: 8 } };
          case 2:
            return { ...fields, index: 3, of: 3, step: { kind: 'wait', label: 'Checking' } };
          default:
            return added;
        }
      },
    });
    await h.begin();
    expect(h.panel('step').detail).toContain('plug');
    expect(h.inputs('connectors.setup.step')).toEqual([]);
    await act(async () => {
      await h.panel('step').submit?.();
    });
    expect(h.panel('step').fields[0]).toMatchObject({ key: 'code', secret: true, digits: 8 });
    await act(async () => {
      await h.panel('step').submit?.({ code: '1234' });
    });
    expect(h.panel('step').error).toBeTruthy();
    await act(async () => {
      await h.panel('step').submit?.({ code: '00001234' });
    });
    expect(h.panel('step').submit).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    h.panel('added');
    expect(h.inputs('connectors.setup.step').map((i) => i.answers)).toEqual([{}, { code: '00001234' }, {}]);
  });

  it('handles Home’s numbered choice when the selected connector adds its own steps', async () => {
    const h = stand({
      answer(name) {
        if (name === 'connectors.install')
          return {
            ...press,
            of: 1,
            step: {
              kind: 'fields',
              fields: [{ key: 'choice', secret: false, label: '1 Strip, 2 Lamp', pattern: '^[1-2]$' }],
            },
          };
        if (name === 'connectors.setup.step') return { ...fields, connector: AIR_GRADIENT_REF };
      },
    });
    await h.begin();
    await act(async () => {
      await h.panel('step').submit?.({ choice: '3' });
    });
    expect(h.inputs('connectors.setup.step')).toEqual([]);
    await act(async () => {
      await h.panel('step').submit?.({ choice: '2' });
    });
    expect(h.panel('step').connector).toBe(AIR_GRADIENT_REF.title);
  });

  it('expires the physical button, rejects the old press and starts again with a new review', async () => {
    vi.useFakeTimers();
    const h = stand();
    await h.begin();
    const old = h.panel('step');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(h.panel('step').remaining).toContain('29');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_000);
      await old.submit?.();
    });
    expect(h.panel('error').detail).toBe(h.result.current?.words.setupProblem.timed_out);
    act(() => h.panel('error').again?.());
    h.panel('install');
    expect(h.inputs('connectors.install')).toHaveLength(1);
    expect(h.inputs('connectors.setup.step')).toEqual([]);
  });

  it('does not repeat a lost wait or advance a wait after dismissal or disconnection', async () => {
    vi.useFakeTimers();
    for (const exit of ['close', 'disconnect', 'lost'] as const) {
      const h = stand({
        answer(name) {
          if (name === 'connectors.install')
            return { ...press, of: 1, step: { kind: 'wait', label: 'Wait' } };
          if (name === 'connectors.setup.step') throw new Error('lost');
        },
      });
      await h.begin();
      if (exit !== 'lost') h[exit]();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(h.inputs('connectors.setup.step')).toHaveLength(exit === 'lost' ? 1 : 0);
      if (exit === 'lost') expect(h.panel('error').again).toBeNull();
      else expect(h.result.current?.panel ?? null).toBeNull();
      h.unmount();
    }
  });

  it('discards a stale step or a changed live prompt and never displays thrown secrets', async () => {
    for (const outcome of ['sequence', 'token', 'secret', 'live'] as const) {
      const h = stand({
        answer(name) {
          if (name === 'connectors.install') return { ...fields, index: 1 };
          if (name !== 'connectors.setup.step') return;
          if (outcome === 'secret') throw new Error('4711');
          return outcome === 'sequence' ? press : { ...fields, setup: 'cs_abcdefgh' };
        },
      });
      await h.begin();
      const step = h.panel('step');
      if (outcome === 'live')
        h.emit({ type: 'message', seq: 1, message: { kind: 'connector_setup', setup: press } });
      await act(async () => {
        await step.submit?.({ pin: '4711' });
        await step.submit?.({ pin: '4711' });
      });
      expect(h.inputs('connectors.setup.step')).toHaveLength(outcome === 'live' ? 0 : 1);
      expect(h.panel('error').again).toBeNull();
      expect(JSON.stringify(h.result.current)).not.toContain('4711');
    }
  });

  it('supports direct addition and a terminal device refusal without assuming a successful install', async () => {
    for (const reply of [added, CONNECTOR_MORE.setupFailed]) {
      const h = stand({ answer: (name) => (name === 'connectors.install' ? reply : undefined) });
      await h.begin();
      if (reply.state === 'done') expect(h.panel('added').devices).toHaveLength(1);
      else expect(h.panel('error').again).toBeTypeOf('function');
    }
  });

  it('never claims success for an incomplete or contradictory addition', async () => {
    for (const rows of [[], [...added.added, ...added.added], [device]]) {
      const h = stand({
        answer: (name) => (name === 'connectors.install' ? { ...added, added: rows } : undefined),
      });
      await h.begin();
      expect(h.panel('error').title).toBe(h.result.current?.words.lost);
      expect(h.panel('error').again).toBeNull();
      h.unmount();
    }
  });
});

describe('action permissions', () => {
  it('only offers Allowed from Ask me after the three confirmations and Home’s offer', async () => {
    const cases: [Partial<ConnectorActionRow>, boolean][] = [
      [{ permission: 'off' }, false],
      [{ confirmedUses: 2 }, false],
      [{ allowedOffered: false }, false],
      [{}, true],
    ];
    for (const [changes, allowed] of cases) {
      const h = stand({ role: 'admin' });
      h.home.row.actions = [{ ...original.actions[0], ...changes }];
      await h.manage();
      const action = h.panel('installed').actions[0];
      expect(action?.confirmedUses).toBe(changes.confirmedUses ?? original.actions[0].confirmedUses);
      expect(action?.choices.map((choice) => choice.permission)).toEqual(
        allowed ? ['off', 'ask', 'allowed'] : ['off', 'ask'],
      );
      expect(action?.choices.find((choice) => choice.selected)?.permission).toBe(changes.permission ?? 'ask');
      expect(h.inputs('connectors.permission.set')).toEqual([]);
      h.unmount();
    }
  });

  it('sends one permission only after a fresh check and shows the returned choice', async () => {
    const h = stand({ locale: 'nl-NL' });
    await h.manage();
    const page = h.panel('installed');
    expect(page.learning).toBe(true);
    const allow = page.actions[0]?.choices.find((choice) => choice.permission === 'allowed');
    expect(allow?.label).toBe('Toegestaan');
    await act(async () => {
      await Promise.all([allow?.run(), allow?.run()]);
    });
    expect(h.inputs('connectors')).toHaveLength(2);
    expect(h.inputs('connectors.permission.set')).toEqual([
      { connector, action: original.actions[0].action, permission: 'allowed' },
    ]);
    const selected = h.panel('installed').actions[0]?.choices.find((choice) => choice.selected);
    expect(selected?.permission).toBe('allowed');
    await act(async () => {
      await selected?.run();
      await page.actions[0]?.choices[0]?.run();
    });
    expect(h.inputs('connectors.permission.set')).toHaveLength(1);
  });

  it('does not send a stale permission change, repeat a refusal or expose controls for built-ins', async () => {
    const h = stand({
      role: 'admin',
      answer(name) {
        if (name === 'connectors.permission.set')
          throw new HomeBoxV2Error({ code: 'not_allowed', need: 'owner' });
      },
    });
    await h.manage();
    h.home.row.version = '2.0.0';
    await act(async () => {
      await h.panel('installed').actions[0]?.choices[2]?.run();
    });
    expect(h.panel('error').title).toBe(h.result.current?.words.changed);
    expect(h.inputs('connectors.permission.set')).toEqual([]);
    h.close();
    h.home.row.actions = [{ ...original.actions[0], permission: 'off' }];
    await h.manage();
    await act(async () => {
      await h.panel('installed').actions[0]?.choices[1]?.run();
    });
    expect(h.panel('error').title).toBe(h.result.current?.words.owner);
    expect(h.inputs('connectors.permission.set')).toHaveLength(1);
    h.close();
    h.home.row.origin = 'built_in';
    await h.manage();
    h.panel('error');
  });

  it('links to existing repair only for compatible learned connectors', async () => {
    for (const options of [{ minor: 20 }, { route: 'whombat' }, { minor: 47 }] as const) {
      const h = stand(options);
      await h.manage();
      expect(h.panel('installed').learning).toBe('minor' in options && options.minor === 47);
      h.close();
      h.home.row.origin = 'catalog';
      await h.manage();
      expect(h.panel('installed').learning).toBe(false);
      h.unmount();
    }
  });
});

describe('reviewing the effect of removal', () => {
  it('names devices, scenes, derived helpers and routines across pages, then checks again before one removal', async () => {
    const h = stand({ role: 'admin' });
    await h.review();
    const page = h.panel('remove');
    expect(page.impact).toEqual({
      devices: [{ id: device.id, name: device.name, roomName: device.roomName }],
      routines: [rule, indirect].map(({ rule: id, name, on }) => ({ id, name, on })),
      scenes: [{ id: scene.scene, name: scene.name }],
      helpers: [{ id: helper.value, name: helper.name }],
    });
    expect(h.inputs('connectors.remove')).toEqual([]);
    await act(async () => {
      await Promise.all([page.confirm(), page.confirm()]);
    });
    h.panel('removed');
    expect(h.inputs('devices.impact')).toEqual([{ device: device.id }, { device: device.id }]);
    expect(h.inputs('rules')).toHaveLength(4);
    expect(h.inputs('connectors.remove')).toEqual([{ connector }]);
  });

  it('follows device pages and deduplicates routines referring to several devices', async () => {
    const extra = { ...device, id: 'guest-air', name: 'Air', main: null, more: [] };
    const h = stand({
      answer(name, input) {
        if (name === 'devices')
          return {
            ...devices,
            total: 2,
            rows: [input.after ? extra : device],
            counts: { ...devices.counts, all: 2, makers: [{ maker: 'connector', count: 2 }] },
            next: input.after ? null : 'o1',
          };
        if (name === 'devices.impact' && input.device === extra.id)
          return { ...impact, device: extra.id, channels: ['guest-air.humidity'], scenes: [] };
      },
    });
    h.home.row.devices = 2;
    await h.review();
    const review = h.panel('remove');
    expect(review.impact.devices.map((d) => d.id)).toEqual([device.id, extra.id]);
    expect(review.impact.routines).toHaveLength(2);
    expect(h.inputs('devices.impact')).toHaveLength(2);
    await act(() => review.back());
    await act(() => review.confirm());
    h.panel('installed');
    expect(h.inputs('connectors.remove')).toEqual([]);
  });

  it('includes chained helpers even when the last one appears first', async () => {
    const downstream = {
      ...helper,
      helper: 'warmer',
      value: 'helper.warmer',
      name: 'Warmer',
      spec: { ...helper.spec, of: { ...helper.spec.of, input: helper.value } },
    };
    const h = stand({
      answer(name, input) {
        if (name === 'rules.helpers')
          return {
            status: 'helpers',
            helpers: [input.after ? { ...helper, usedBy: [] } : downstream],
            next: input.after ? null : 'more',
          };
      },
    });
    await h.review();
    expect(h.panel('remove').impact.helpers.map((row) => row.id)).toEqual([downstream.value, helper.value]);
    expect(h.panel('remove').impact.routines.map((row) => row.id)).toContain(indirect.rule);
  });

  it('does not offer an unchecked removal on older boxes or when the route cannot read helpers', async () => {
    for (const options of [{ minor: 12 }, { route: 'whombat' }] as const) {
      const h = stand(options);
      await h.manage();
      expect(h.panel('installed').reviewRemoval).toBeNull();
      expect(h.panel('installed').removalBlocked).toBeTruthy();
      expect(h.calls.map((c) => c.name)).toEqual(['connectors']);
      h.unmount();
    }
    for (const minor of [13, 21, 28, 29]) {
      const h = stand({ minor });
      await h.review();
      h.panel('remove');
      expect(h.inputs('rules.workshop')).toHaveLength(minor >= 21 && minor < 29 ? 1 : 0);
      expect(h.inputs('rules.helpers')).toHaveLength(minor >= 29 ? 1 : 0);
      h.unmount();
    }
  });

  it.each([
    ['devices', { ...devices, total: 2 }],
    ['devices', { ...devices, counts: { ...devices.counts, makers: [{ maker: 'connector', count: 2 }] } }],
    ['devices', { ...devices, rows: [], total: 0 }],
    ['devices', { ...devices, rows: [{ ...device, connector: undefined }] }],
    ['devices', { ...devices, rows: [device, device], total: 2 }],
    ['devices.impact', { ...impact, device: 'wrong', channels: [] }],
    ['devices.impact', { ...impact, channels: [] }],
    ['devices.impact', { ...impact, sharedWith: ['another-device'] }],
    ['devices.impact', { ...impact, scenes: [] }],
    ['devices.impact', { ...impact, rules: ['hr_aaaaaaaaaaaaaaaa'] }],
    ['rules.helpers', { status: 'helpers', helpers: [{ ...helper, usedByMore: 1 }], next: null }],
    ['rules', { rules: [rule], total: 1, next: null }],
    ['rules', { rules: [rule], total: 20, next: 'same' }],
    ['scenes', { scenes: [], total: 0, next: null }],
  ] as const)('refuses incomplete or inconsistent %s', async (missing, reply) => {
    const h = stand({ answer: (name) => (name === missing ? reply : undefined) });
    await h.review();
    expect(h.panel('error').title).toBe(h.result.current?.words.incomplete);
    expect(h.inputs('connectors.remove')).toEqual([]);
  });

  it('refuses when a routine changed since review, a connector was replaced, or fresh reads fail', async () => {
    for (const change of ['rule', 'connector', 'unavailable', 'live', 'role', 'session'] as const) {
      let confirming = false;
      const h = stand({
        answer(name, input) {
          if (!confirming) return;
          if (change === 'rule' && name === 'rules' && input.after)
            return { rules: [{ ...indirect, on: !indirect.on }], total: 2, next: null };
          if (change === 'unavailable' && name === 'devices.impact') throw new Error('offline');
        },
      });
      await h.review();
      const page = h.panel('remove');
      confirming = true;
      if (change === 'connector') h.home.row.since = '2026-12-20T13:12:00Z';
      if (change === 'live')
        h.emit({ type: 'message', seq: 1, message: { kind: 'changed', what: ['rules'] } });
      if (change === 'role') h.rerender({ ...h.here, role: 'member' });
      if (change === 'session') h.replace();
      await act(() => page.confirm());
      expect(h.inputs('connectors.remove')).toEqual([]);
      h.unmount();
    }
  });

  it('never retries a removal whose reply was lost', async () => {
    const h = stand({
      answer(name) {
        if (name === 'connectors.remove') throw new Error('lost');
      },
    });
    await h.review();
    const page = h.panel('remove');
    await act(() => page.confirm());
    expect(h.panel('error').title).toBe(h.result.current?.words.lost);
    expect(h.panel('error').again).toBeNull();
    await act(() => page.confirm());
    expect(h.inputs('connectors.remove')).toHaveLength(1);
  });

  it('refuses a different device with the same name and connector count after review', async () => {
    let replaced = false;
    const h = stand({
      answer(name) {
        if (name === 'scenes') return { scenes: [], total: 0, next: null };
        if (name === 'devices' && replaced)
          return { ...devices, rows: [{ ...device, id: 'guest-air', main: null, more: [] }] };
        if (name === 'devices.impact')
          return replaced
            ? { ...impact, device: 'guest-air', channels: ['guest-air.humidity'], scenes: [] }
            : { ...impact, scenes: [] };
        if (name === 'rules.helpers') return { status: 'helpers', helpers: [], next: null };
      },
    });
    await h.review();
    const page = h.panel('remove');
    replaced = true;
    await act(() => page.confirm());
    expect(h.panel('error').title).toBe(h.result.current?.words.changed);
    expect(h.inputs('connectors.remove')).toEqual([]);
  });
});

it('keeps all English and Dutch labels and placeholders in step', () => {
  const { en, nl } = HOME_CONNECTOR_MANAGE_WORDS;
  expect(Object.keys(en).sort()).toEqual(Object.keys(nl).sort());
  const slots = (text: unknown) =>
    JSON.stringify(text)
      .match(/\{\w+\}/g)
      ?.sort() ?? [];
  for (const key of Object.keys(en)) expect(slots(nl[key])).toEqual(slots(en[key]));
});
