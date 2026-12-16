// @vitest-environment jsdom
/**
 * The familiar move-in in React (Home API 2.22): the start screens copied against the made-up home once each, the
 * status read a page at a time, compatibility patched into it, and a dashboard's taps routed while the home moves, each
 * command through Home Assistant sent once and never another way.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { type HomeCallName, homeAnswerOutput, MigrationStatus, MoveInRow } from '@whombat/home-api/v2';
import { MOVE_IN_EXAMPLES, MOVE_IN_ROWS } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type HomeAppApi, homeAppApi } from './api';
import type { DashAct } from './dashboardsReact';
import { useHomeDashboardAct } from './dashboardsReact';
import { createFakeHomeApp } from './fake';
import { createFakeMoveIn, FAKE_MOVE_IN_KEYS } from './fakeMoveIn';
import { applyHomeLiveMessage } from './live';
import { homeMoveInLight } from './moveInLight';
import {
  runHomeMoveInStarts,
  useHomeMoveInCompatibility,
  useHomeMoveInStarts,
  useHomeMoveInStatus,
  useHomeMoveInTaps,
} from './moveInReact';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './react';

function wrapperOf() {
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { qc, wrapper };
}

describe('the start screens against the made-up home', () => {
  it('never counts or opens an empty placeholder as a familiar start', async () => {
    const app: HomeAppApi = {
      call: (async () => ({
        dashboard: { id: 'hb_placeholderaaaaa', pages: [{ sections: [] }] },
        start: null,
        notCopied: [{ why: 'custom_card', what: 'Unknown' }],
      })) as HomeAppApi['call'],
    };
    const result = await runHomeMoveInStarts(
      app,
      {
        steps: [
          {
            kind: 'bring_in',
            path: 'lovelace',
            title: 'Overview',
            for: 'yours',
            input: { dashboard: 'lovelace', shared: false, startFor: 'me' },
            thenStart: false,
          },
        ],
      },
      null,
    );
    expect(result.copied).toEqual([]);
    expect(result.failed).toMatchObject([{ path: 'lovelace' }]);
    expect(result.start).toBeNull();
  });
  it('copies the household’s starts once, makes the owner’s theirs, and never copies one twice', async () => {
    const fake = createFakeHomeApp({ as: 'owner' });
    const api = homeAppApi(() => fake.connection.session());
    const sent: { call: string; input: unknown }[] = [];
    const app: HomeAppApi = {
      call: ((call: HomeCallName, input: unknown) => {
        if (call === 'dashboards.bringIn' || call === 'dashboards.start.set') sent.push({ call, input });
        return api.call(call, input as never);
      }) as HomeAppApi['call'],
    };
    const { wrapper } = wrapperOf();
    const hook = renderHook(() => useHomeMoveInStarts(app), { wrapper });
    await waitFor(() => expect(hook.result.current.plan).not.toBeNull());
    // Mara opened the wall tablet's dashboard first in Home Assistant; the admin and everyone else the default one.
    expect(hook.result.current.plan?.yours).toMatchObject({ path: 'dashboard-wall', from: 'yours' });
    expect(hook.result.current.plan?.keepsStart).toBe(false);

    act(() => hook.result.current.choose({ household: true }));
    await waitFor(() => expect(hook.result.current.choices.household).toBe(true));
    // Copy tapped twice: the second answers with the first, so nothing is copied twice.
    const [result, twice] = await act(() =>
      Promise.all([hook.result.current.run.mutateAsync(), hook.result.current.run.mutateAsync()]),
    );
    expect(twice).toBe(result);
    // The default one was brought in before: only the wall tablet's is copied, shared, for whoever opened it first.
    expect(sent).toEqual([
      {
        call: 'dashboards.bringIn',
        input: { dashboard: 'dashboard-wall', shared: true, startFor: 'matched' },
      },
    ]);
    const copy = result.copied[0]?.out.dashboard;
    expect(copy?.shared).toBe(true);
    expect(result.start).toBe(copy?.id);
    expect(result.failed).toEqual([]);

    // Read again: the copy is Mara's start and Home Assistant says it was brought in, so nothing is left to copy.
    await waitFor(() => expect(hook.result.current.plan?.keepsStart).toBe(true));
    expect(hook.result.current.plan?.steps).toEqual([]);
    expect(hook.result.current.names[copy?.id ?? '']).toBe(copy?.name);
  });
});

/* A made-up Home box that answers the move-in's calls from the contract's rows, with the gate named by its value. */
const ROWS = [
  MoveInRow.parse(MOVE_IN_ROWS.connected),
  MoveInRow.parse(MOVE_IN_ROWS.native),
  MoveInRow.parse({
    ...MOVE_IN_ROWS.readOnlySafety,
    native: { device: 'garden-gate', values: ['garden-gate.open'] },
  }),
];
const STATUS = MigrationStatus.parse(MOVE_IN_EXAMPLES.status.output);

function stub(control: (input: Record<string, unknown>) => Promise<unknown>) {
  const sent: { call: string; input: Record<string, unknown> }[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: Record<string, unknown>) => {
      sent.push({ call, input });
      if (call === 'migration.status') {
        const asked = new Set((input.values as string[] | undefined) ?? []);
        const rows = ROWS.filter((r) =>
          [...(r.native?.values ?? []), ...(r.dashboardValues ?? [])].some((v) => asked.has(v)),
        );
        return { ...STATUS, rows, next: null };
      }
      if (call === 'migration.control') return control(input);
      if (call === 'control') return { value: `${input.device}.${input.control}`, reading: null };
      throw new Error(`not in this test: ${call}`);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

const VALUES = [
  'bedroom-bedside-lamp.on',
  'bedroom-bedside-lamp.level',
  'kitchen-ceiling.on',
  'garden-gate.open',
];
const tap = (value: string, set: boolean | number): DashAct => {
  const device = value.slice(0, value.indexOf('.'));
  return { kind: 'control', target: { device, control: value.slice(device.length + 1), value }, value: set };
};

function taps(app: HomeAppApi, role: 'owner' | 'admin' = 'owner') {
  const { wrapper } = wrapperOf();
  return renderHook(
    () => {
      const moveIn = useHomeMoveInTaps(app, VALUES, role);
      return { moveIn, ...useHomeDashboardAct(app, undefined, moveIn) };
    },
    { wrapper },
  );
}

it('refreshes both tap routes and independence evidence on replacement without reading Home Assistant', () => {
  const qc = makeHomeBoxQueryClient();
  const routes = homeAppQueryKey('migration.status', { values: VALUES });
  const status = homeAppQueryKey('migration.status');
  const list = homeAppQueryKey('ha.dashboards');
  for (const key of [routes, status, list]) qc.setQueryData(key, {});
  applyHomeLiveMessage(qc, { kind: 'changed', what: ['devices', 'discovery'] });
  expect(qc.getQueryState(routes)?.isInvalidated).toBe(true);
  expect(qc.getQueryState(status)?.isInvalidated).toBe(true);
  expect(qc.getQueryState(list)?.isInvalidated).toBe(false);
  qc.clear();
});

describe('a dashboard’s taps while the home moves', () => {
  it('ages out the last command response on an open dashboard without asking again', async () => {
    let calls = 0;
    const row = MoveInRow.parse(MOVE_IN_ROWS.connected);
    const checked = Date.parse(STATUS.checked);
    const app: HomeAppApi = {
      call: (async () => {
        calls++;
        return {
          ...STATUS,
          rows: [
            {
              ...row,
              reading: {
                from: 'home_assistant',
                at: new Date(checked - 59_600).toISOString(),
                reading: { kind: 'on', on: true },
              },
            },
          ],
        };
      }) as HomeAppApi['call'],
    };
    const hook = taps(app);
    const reading = () => hook.result.current.moveIn?.rows.get('bedroom-bedside-lamp.on')?.reading;
    await waitFor(() => expect(reading()?.reading).toEqual({ kind: 'on', on: true }));
    await waitFor(() => expect(reading()).toBeNull());
    expect(calls).toBe(1);
    hook.unmount();
  });
  it('switches a light Home reaches only through Home Assistant by its key, once, and says when it isn’t confirmed', async () => {
    const { app, sent } = stub(async (input) => ({
      outcome: 'unconfirmed',
      request: input.request,
      key: input.key,
      sentAt: '2026-12-16T09:32:00+01:00',
      again: false,
    }));
    const hook = taps(app);
    await waitFor(() => expect(hook.result.current.moveIn).not.toBeNull());
    await act(() => hook.result.current.act('lamp', tap('bedroom-bedside-lamp.level', 60)));
    expect(hook.result.current.press).toEqual({ key: 'lamp', state: 'unconfirmed' });
    const controls = sent.filter((s) => s.call === 'migration.control');
    expect(controls).toHaveLength(1);
    expect(controls[0]?.input).toMatchObject({
      key: MOVE_IN_ROWS.connected.key,
      set: { control: 'brightness', percent: 60 },
    });
    expect(Object.keys(controls[0]?.input ?? {}).sort()).toEqual(['key', 'request', 'set']);
    expect(sent.some((s) => s.call === 'control')).toBe(false);
  });

  it('never turns a group action into individual Home Assistant commands', async () => {
    const { app, sent } = stub(async () => {
      throw new Error('not an individual tap');
    });
    const hook = taps(app);
    const targets = ['bedroom-bedside-lamp.on', 'kitchen-ceiling.on'].map((value) => ({
      target: { device: value.slice(0, value.indexOf('.')), control: 'on', value },
      value: false,
    }));
    await act(() => hook.result.current.act('all', { kind: 'controls', targets }));
    expect(sent.filter((s) => s.call === 'migration.control')).toHaveLength(0);
    expect(sent.filter((s) => s.call === 'control').map((s) => s.input.device)).toEqual(['kitchen-ceiling']);
    expect(hook.result.current.press).toMatchObject({ state: 'read_only' });
  });

  it('never sends a command through Home Assistant again when its answer is lost', async () => {
    const { app, sent } = stub(async () => {
      throw new HomeBoxV2Error({ code: 'unreachable', since: '2026-12-16T09:32:00+01:00' });
    });
    const hook = taps(app);
    await waitFor(() => expect(hook.result.current.moveIn).not.toBeNull());
    await act(() => hook.result.current.act('lamp', tap('bedroom-bedside-lamp.on', true)));
    expect(hook.result.current.press).toEqual({ key: 'lamp', state: 'unconfirmed' });
    expect(sent.filter((s) => s.call === 'migration.control')).toHaveLength(1);
    expect(sent.some((s) => s.call === 'control')).toBe(false);
  });

  it('says a refusal and reads the rows again, without trying Home’s own control instead', async () => {
    const { app, sent } = stub(async (input) => ({
      outcome: 'refused',
      request: input.request,
      key: input.key,
      why: 'compatibility_off',
    }));
    const hook = taps(app);
    await waitFor(() => expect(hook.result.current.moveIn).not.toBeNull());
    const reads = () => sent.filter((s) => s.call === 'migration.status').length;
    const before = reads();
    await act(() => hook.result.current.act('lamp', tap('bedroom-bedside-lamp.on', true)));
    expect(hook.result.current.press).toEqual({ key: 'lamp', state: 'refused', why: 'compatibility_off' });
    expect(sent.some((s) => s.call === 'control')).toBe(false);
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it('uses Home’s own control for a light Home reaches itself, and sends nothing for a gate', async () => {
    const { app, sent } = stub(async () => {
      throw new Error('never through Home Assistant');
    });
    const hook = taps(app);
    await waitFor(() => expect(hook.result.current.moveIn).not.toBeNull());
    await act(() => hook.result.current.act('kitchen', tap('kitchen-ceiling.on', false)));
    expect(sent.filter((s) => s.call === 'control').map((s) => s.input)).toMatchObject([
      { device: 'kitchen-ceiling', control: 'on', value: false },
    ]);
    await act(() => hook.result.current.act('gate', tap('garden-gate.open', true)));
    expect(hook.result.current.press).toEqual({
      key: 'gate',
      state: 'read_only',
      name: 'Garden gate',
      reasons: ['yaml_only', 'safety'],
    });
    expect(sent.filter((s) => s.call === 'control')).toHaveLength(1);
    expect(sent.some((s) => s.call === 'migration.control')).toBe(false);
  });

  it('dims a dashboard-only lamp from its power row and refreshes the command evidence', async () => {
    const ref = 'move-0123456789abcdef01234567.on';
    const level = 'move-0123456789abcdef01234567.level';
    const key = 'mk_hallpendantaaaaa';
    ROWS.push(
      MoveInRow.parse({ ...MOVE_IN_ROWS.connected, key, native: null, dashboardValues: [ref, level] }),
    );
    try {
      const { app, sent } = stub(async (input) => ({
        outcome: 'confirmed',
        request: input.request,
        key,
        reading: { kind: 'number', value: 60, unit: '%' },
        at: STATUS.checked,
        again: false,
      }));
      const { wrapper } = wrapperOf();
      const hook = renderHook(
        () => {
          const moveIn = useHomeMoveInTaps(app, [ref], 'owner');
          const moved = homeMoveInLight(
            {
              key: ref,
              name: 'Hall',
              room: null,
              on: false,
              level: null,
              dimmable: false,
              dim: null,
              switch: null,
              state: '',
            },
            moveIn?.rows.get(ref),
          );
          return { target: moved?.light.dim, ...useHomeDashboardAct(app, undefined, moveIn) };
        },
        { wrapper },
      );
      await waitFor(() => expect(hook.result.current.target?.value).toBe(level));
      const target = hook.result.current.target;
      if (!target) throw new Error('missing dimmer');
      const reads = () => sent.filter((s) => s.call === 'migration.status').length;
      const before = reads();
      await act(() => hook.result.current.act(ref, { kind: 'control', target, value: 60 }));
      expect(sent.filter((s) => s.call === 'migration.control').map((s) => s.input)).toMatchObject([
        { key, set: { control: 'brightness', percent: 60 } },
      ]);
      expect(sent.some((s) => s.call === 'control')).toBe(false);
      await waitFor(() => expect(reads()).toBeGreaterThan(before));
      hook.unmount();
    } finally {
      ROWS.pop();
    }
  });

  it('never sends a brought-in light’s dashboard reference itself, with or without its row', async () => {
    const ref = 'move-0123456789abcdef01234567.on';
    ROWS.push(
      MoveInRow.parse({
        ...MOVE_IN_ROWS.connected,
        key: 'mk_hallpendantaaaaa',
        name: 'Hall pendant',
        native: null,
        dashboardValues: [ref],
      }),
    );
    try {
      const { app, sent } = stub(async (input) => ({
        outcome: 'confirmed',
        request: input.request,
        key: input.key,
        reading: { kind: 'on', on: true },
        at: '2026-12-16T09:31:02+01:00',
        again: false,
      }));
      const { wrapper } = wrapperOf();
      const hook = renderHook(
        () => {
          const moveIn = useHomeMoveInTaps(app, [...VALUES, ref], 'owner');
          return { moveIn, ...useHomeDashboardAct(app, undefined, moveIn) };
        },
        { wrapper },
      );
      await waitFor(() => expect(hook.result.current.moveIn).not.toBeNull());
      await act(() => hook.result.current.act('hall', tap(ref, true)));
      expect(hook.result.current.press).toMatchObject({ key: 'hall', state: 'done' });
      expect(sent.filter((s) => s.call === 'migration.control').map((s) => s.input.key)).toEqual([
        'mk_hallpendantaaaaa',
      ]);
      // An admin has no route: the reference goes nowhere.
      const admin = taps(app, 'admin');
      await act(() => admin.result.current.act('hall', tap(ref, true)));
      expect(admin.result.current.press).toMatchObject({ state: 'read_only', reasons: [] });
      expect(sent.some((s) => s.call === 'control')).toBe(false);
    } finally {
      ROWS.pop();
    }
  });

  it('leaves an admin’s taps as they were: Home’s own control, no rows asked', async () => {
    const { app, sent } = stub(async () => {
      throw new Error('never through Home Assistant');
    });
    const hook = taps(app, 'admin');
    expect(hook.result.current.moveIn).toBeNull();
    await act(() => hook.result.current.act('lamp', tap('bedroom-bedside-lamp.on', true)));
    expect(sent.map((s) => s.call)).toEqual(['control']);
  });
});

describe('where each thing stands, a page at a time', () => {
  it('reads on from the page before, and puts compatibility as switched into every page', async () => {
    const pages: Record<string, unknown>[] = [];
    let compatibility = STATUS.compatibility;
    const app: HomeAppApi = {
      call: (async (call: string, input: Record<string, unknown>) => {
        if (call === 'migration.compatibility') {
          compatibility = { ...compatibility, enabled: input.enabled === true, since: STATUS.checked };
          return compatibility;
        }
        pages.push(input);
        return input.after
          ? { ...STATUS, compatibility, rows: [], next: null }
          : { ...STATUS, compatibility, rows: STATUS.rows.slice(0, 2), next: 'p2' };
      }) as HomeAppApi['call'],
    };
    const { wrapper } = wrapperOf();
    const hook = renderHook(
      () => ({
        status: useHomeMoveInStatus(app, { state: 'attention' }),
        compat: useHomeMoveInCompatibility(app),
      }),
      { wrapper },
    );
    await waitFor(() => expect(hook.result.current.status.data?.pages).toHaveLength(1));
    expect(hook.result.current.status.hasNextPage).toBe(true);
    await act(() => hook.result.current.status.fetchNextPage());
    expect(pages.slice(0, 2)).toEqual([{ state: 'attention' }, { state: 'attention', after: 'p2' }]);
    await act(() => hook.result.current.compat.mutateAsync(false));
    await waitFor(() =>
      expect(hook.result.current.status.data?.pages.every((p) => p.compatibility.enabled === false)).toBe(
        true,
      ),
    );
  });
});

describe('the made-up Home box’s move-in', () => {
  const move = {
    broughtIn: '2026-12-15T10:20:00+01:00',
    live: true,
    files: true,
    connected: true,
    paused: false,
    done: false,
  };
  const out = <N extends HomeCallName>(call: N, answer: { ok: boolean; output?: unknown }) => {
    expect(answer.ok).toBe(true);
    return homeAnswerOutput(call, answer.output);
  };

  it('keeps to the contract: pages, the owner’s compatibility and a control sent once by its key', async () => {
    const set: string[] = [];
    let state = { ...move };
    const fake = createFakeMoveIn({
      now: () => new Date('2026-12-16T09:30:00+01:00'),
      move: () => state,
      set: (value) => {
        set.push(value);
      },
    });
    const owner = { role: 'owner' as const, name: 'Mara Okafor' };
    const admin = { role: 'admin' as const, name: 'Ines Rahman' };
    const ask = (call: string, input: Record<string, unknown>, who: typeof owner | typeof admin) =>
      fake.answer(call, input, who) ?? Promise.reject(new Error(`not the move-in's: ${call}`));
    const page = out('migration.status', await ask('migration.status', { limit: 4 }, owner));
    expect(page.rows[0]?.state).toBe('attention');
    expect(page.next).not.toBeNull();
    const rest = out(
      'migration.status',
      await ask('migration.status', { limit: 4, after: page.next }, owner),
    );
    expect(page.rows.length + rest.rows.length).toBe(page.totals.things);
    expect(page.compatibility).toMatchObject({ enabled: false, available: true });

    const lamp = { key: FAKE_MOVE_IN_KEYS.bedroomLamp, set: { control: 'power', on: true } };
    const off = out(
      'migration.control',
      await ask('migration.control', { ...lamp, request: 'mvc-test0001' }, owner),
    );
    expect(off).toMatchObject({ outcome: 'refused', why: 'compatibility_off' });
    // Only the owner switches it, and an admin may not name values either.
    expect((await ask('migration.compatibility', { enabled: true }, admin)).ok).toBe(false);
    expect((await ask('migration.status', { values: ['bedroom-lamp.on'] }, admin)).ok).toBe(false);
    out('migration.compatibility', await ask('migration.compatibility', { enabled: true }, owner));
    const went = out(
      'migration.control',
      await ask('migration.control', { ...lamp, request: 'mvc-test0002' }, owner),
    );
    expect(went).toMatchObject({ outcome: 'confirmed', again: false, reading: { kind: 'on', on: true } });
    const again = out(
      'migration.control',
      await ask('migration.control', { ...lamp, request: 'mvc-test0002' }, owner),
    );
    expect(again).toMatchObject({ outcome: 'confirmed', again: true });
    expect(set).toEqual(['bedroom-lamp.on']);
    // A gate is never switched through Home Assistant; Shadow stops everything.
    const gate = {
      key: FAKE_MOVE_IN_KEYS.gardenGate,
      set: { control: 'power', on: true },
      request: 'mvc-test0003',
    };
    expect(out('migration.control', await ask('migration.control', gate, owner))).toMatchObject({
      why: 'safety',
    });
    state = { ...move, paused: true };
    expect(
      out('migration.control', await ask('migration.control', { ...lamp, request: 'mvc-test0004' }, owner)),
    ).toMatchObject({ why: 'paused' });
    const byValue = out(
      'migration.status',
      await ask('migration.status', { values: ['bedroom-lamp.on'] }, owner),
    );
    expect(byValue.rows.map((r) => r.key)).toEqual([FAKE_MOVE_IN_KEYS.bedroomLamp]);
    expect(byValue.rows[0]?.controls.every((c) => !c.now)).toBe(true);
    await ask('migration.compatibility', { enabled: false }, owner);
    expect(
      out('migration.compatibility', await ask('migration.compatibility', { enabled: true }, owner)),
    ).toMatchObject({
      enabled: false,
      available: false,
      why: 'paused',
    });
  });
});
