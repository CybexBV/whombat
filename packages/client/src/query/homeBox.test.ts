import { QueryClient } from '@tanstack/query-core';
import type {
  BoxStatus,
  Compare,
  DevicePage,
  DevicesList,
  Energy,
  HomeBoxSettings,
  Overview,
  RoomPage,
} from '@whombat/home-api';
import { CALL_EXAMPLES } from '@whombat/home-api/examples';
import { describe, expect, it } from 'vitest';
import { createFakeHomeBox, fakeHomeBoxApi } from '../homeBox/fake';
import { HOME_BOX_STATUS_KEY, homeBoxQueryKey } from '../homeBox/react';
import { createCalmRefetches } from './calm';
import { invalidateForResync } from './connect';
import { applyHomeBoxMessage, clearHomeBoxCache } from './homeBox';

const AT = '2026-12-12T14:35:00+01:00';

describe('applyHomeBoxMessage — live cache patching and unpair cleanup', () => {
  it('clears every cached Home section read and marks status unpaired on pairing: false', async () => {
    const qc = new QueryClient();
    const box = createFakeHomeBox({ world: 'paired', now: () => new Date(AT) });
    const api = fakeHomeBoxApi(box);

    qc.setQueryData(HOME_BOX_STATUS_KEY, await api.call('box.status', {}));
    qc.setQueryData(homeBoxQueryKey('overview'), await api.call('overview', {}));
    qc.setQueryData(
      homeBoxQueryKey('room', { room: 'kitchen' }),
      await api.call('room', { room: 'kitchen' }),
    );
    qc.setQueryData(homeBoxQueryKey('devices', {}), await api.call('devices', {}));
    qc.setQueryData(
      homeBoxQueryKey('device', { device: 'kitchen-thermostat' }),
      await api.call('device', { device: 'kitchen-thermostat' }),
    );
    qc.setQueryData(homeBoxQueryKey('energy'), await api.call('energy', {}));
    qc.setQueryData(homeBoxQueryKey('compare', {}), await api.call('compare', {}));
    qc.setQueryData(homeBoxQueryKey('settings'), await api.call('settings', {}));

    expect(applyHomeBoxMessage(qc, { kind: 'pairing', paired: false })).toBe(true);

    expect(qc.getQueryData<BoxStatus>(HOME_BOX_STATUS_KEY)).toEqual({ paired: false });
    expect(qc.getQueryData(homeBoxQueryKey('overview'))).toBeUndefined();
    expect(qc.getQueryData(homeBoxQueryKey('room', { room: 'kitchen' }))).toBeUndefined();
    expect(qc.getQueryData(homeBoxQueryKey('devices', {}))).toBeUndefined();
    expect(qc.getQueryData(homeBoxQueryKey('device', { device: 'kitchen-thermostat' }))).toBeUndefined();
    expect(qc.getQueryData(homeBoxQueryKey('energy'))).toBeUndefined();
    expect(qc.getQueryData(homeBoxQueryKey('compare', {}))).toBeUndefined();
    expect(qc.getQueryData(homeBoxQueryKey('settings'))).toBeUndefined();
  });

  it('shows everyone when an owner pauses control (Home API 1.2)', async () => {
    const api = fakeHomeBoxApi(createFakeHomeBox({ world: 'paired', now: () => new Date(AT) }));
    const qc = new QueryClient();
    qc.setQueryData(homeBoxQueryKey('overview'), await api.call('overview', {}));
    const pause = { kind: 'control', paused: true, since: AT, by: 'Mara Okafor' };
    expect(applyHomeBoxMessage(qc, pause)).toBe(true);
    expect(qc.getQueryData<Overview>(homeBoxQueryKey('overview'))?.pause).toEqual({
      paused: true,
      since: AT,
      by: 'Mara Okafor',
    });
  });

  it('patches link unreachable in place without discarding cached Home values', async () => {
    const qc = new QueryClient();
    const box = createFakeHomeBox({ world: 'paired', now: () => new Date(AT) });
    const api = fakeHomeBoxApi(box);

    qc.setQueryData(HOME_BOX_STATUS_KEY, await api.call('box.status', {}));
    qc.setQueryData(homeBoxQueryKey('overview'), await api.call('overview', {}));
    qc.setQueryData(
      homeBoxQueryKey('room', { room: 'kitchen' }),
      await api.call('room', { room: 'kitchen' }),
    );

    applyHomeBoxMessage(qc, { kind: 'link', state: 'unreachable', since: AT });

    expect(qc.getQueryData<BoxStatus>(HOME_BOX_STATUS_KEY)).toMatchObject({
      paired: true,
      link: { state: 'unreachable', since: AT },
    });
    expect(qc.getQueryData<Overview>(homeBoxQueryKey('overview'))?.floors.length).toBeGreaterThan(0);
    expect(qc.getQueryState(homeBoxQueryKey('overview'))?.isInvalidated).toBe(false);
    expect(qc.getQueryState(homeBoxQueryKey('room', { room: 'kitchen' }))?.isInvalidated).toBe(false);

    // Reconnecting marks Home reads stale so they catch up.
    applyHomeBoxMessage(qc, { kind: 'link', state: 'connected', since: AT });
    expect(qc.getQueryData<BoxStatus>(HOME_BOX_STATUS_KEY)).toMatchObject({
      paired: true,
      link: { state: 'connected', since: AT },
    });
    expect(qc.getQueryState(homeBoxQueryKey('overview'))?.isInvalidated).toBe(true);
  });

  it('patches live values synchronously across device, room, devices, energy, and overview', async () => {
    const qc = new QueryClient();
    let clockMs = Date.parse(AT);
    const calm = createCalmRefetches(() => clockMs, 1000);
    const box = createFakeHomeBox({ world: 'paired', now: () => new Date(clockMs) });
    const api = fakeHomeBoxApi(box);

    qc.setQueryData(homeBoxQueryKey('overview'), await api.call('overview', {}));
    qc.setQueryData(
      homeBoxQueryKey('room', { room: 'kitchen' }),
      await api.call('room', { room: 'kitchen' }),
    );
    qc.setQueryData(homeBoxQueryKey('devices', {}), await api.call('devices', {}));
    qc.setQueryData(
      homeBoxQueryKey('device', { device: 'kitchen-thermostat' }),
      await api.call('device', { device: 'kitchen-thermostat' }),
    );
    qc.setQueryData(homeBoxQueryKey('energy'), await api.call('energy', {}));

    const nextAt = '2026-12-12T14:36:00+01:00';
    clockMs = Date.parse(nextAt);

    applyHomeBoxMessage(
      qc,
      {
        kind: 'values',
        at: nextAt,
        changes: [
          {
            value: 'kitchen-thermostat.temperature',
            device: 'kitchen-thermostat',
            reading: { kind: 'number', value: 22.4, unit: '°C' },
            compare: 'differs',
          },
          {
            value: 'kitchen-ceiling.on',
            device: 'kitchen-ceiling',
            reading: { kind: 'on', on: false },
            compare: 'matches',
          },
          {
            value: 'victron-gx.using',
            device: 'victron-gx',
            reading: { kind: 'number', value: 2450, unit: 'W' },
            compare: 'matches',
          },
          {
            value: 'car-charger.state',
            device: 'car-charger',
            reading: { kind: 'state', state: 'charging' },
            compare: 'matches',
          },
          {
            value: 'car-charger.power',
            device: 'car-charger',
            reading: { kind: 'number', value: 7400, unit: 'W' },
            compare: 'matches',
          },
          {
            value: 'utility-room-heat-pump.power',
            device: 'utility-room-heat-pump',
            reading: { kind: 'number', value: 1120, unit: 'W' },
            compare: 'matches',
          },
          {
            value: 'garden-gate.open',
            device: 'garden-gate',
            reading: { kind: 'open', open: true },
            compare: 'matches',
          },
        ],
      },
      calm,
    );

    // Device detail updated immediately.
    const devicePage = qc.getQueryData<DevicePage>(
      homeBoxQueryKey('device', { device: 'kitchen-thermostat' }),
    );
    expect(devicePage?.values[0]).toMatchObject({
      id: 'kitchen-thermostat.temperature',
      reading: { kind: 'number', value: 22.4, unit: '°C' },
      since: nextAt,
      compare: 'differs',
    });
    expect(devicePage?.device.compare).toBe('differs');
    expect(devicePage?.comparison?.matchNow).toBe(3);

    // Room page rows + tiles + card facts updated immediately.
    const roomPage = qc.getQueryData<RoomPage>(homeBoxQueryKey('room', { room: 'kitchen' }));
    expect(roomPage?.tiles.temperature?.now).toBe(22.4);
    expect(roomPage?.room.temperature).toBe(22.4);
    expect(roomPage?.tiles.lights).toMatchObject({ on: 2, of: 4, since: nextAt });
    expect(roomPage?.room.facts.find((f) => f.fact === 'lights')).toEqual({ fact: 'lights', on: 2, of: 4 });

    // Devices list rows updated immediately.
    const devices = qc.getQueryData<DevicesList>(homeBoxQueryKey('devices', {}));
    const thermoRow = devices?.rows.find((r) => r.id === 'kitchen-thermostat');
    expect(thermoRow?.main?.reading).toEqual({ kind: 'number', value: 22.4, unit: '°C' });
    expect(thermoRow?.compare).toBe('differs');

    // Energy page updated immediately.
    const energy = qc.getQueryData<Energy>(homeBoxQueryKey('energy'));
    expect(energy?.now.using).toBe(2450);
    expect(energy?.charger).toMatchObject({ state: 'charging', watts: 7400 });
    expect(energy?.shellys.find((s) => s.device === 'utility-room-heat-pump')?.watts).toBe(1120);

    // Overview stands_out fact patched immediately + overview calmly invalidated.
    const overview = qc.getQueryData<Overview>(homeBoxQueryKey('overview'));
    const garden = overview?.floors.flatMap((f) => f.rooms).find((r) => r.id === 'garden');
    const gateFact = garden?.facts.find((f) => f.fact === 'stands_out' && f.device === 'garden-gate');
    expect(gateFact).toMatchObject({ reading: { kind: 'open', open: true }, compare: 'matches' });
    expect(qc.getQueryState(homeBoxQueryKey('overview'))?.isInvalidated).toBe(true);
  });

  it('patches a devices read kept in pages, and a read of another shape never keeps the values from the rest', async () => {
    const qc = new QueryClient();
    const api = fakeHomeBoxApi(createFakeHomeBox({ world: 'paired', now: () => new Date(AT) }));
    const list = await api.call('devices', {});
    const pagedKey = homeBoxQueryKey('devices', { for: 'alarm' });
    const oddKey = homeBoxQueryKey('devices', { names: true });
    qc.setQueryData(pagedKey, { pages: [list], pageParams: [null] });
    qc.setQueryData(oddKey, list.rows);
    qc.setQueryData(homeBoxQueryKey('devices', { for: 'empty' }), null);
    qc.setQueryData(homeBoxQueryKey('energy'), await api.call('energy', {}));

    const nextAt = '2026-12-12T14:36:00+01:00';
    const changes = [
      {
        value: 'kitchen-dining-table.on',
        device: 'kitchen-dining-table',
        reading: { kind: 'on' as const, on: true },
        compare: 'matches' as const,
      },
      {
        value: 'victron-gx.using',
        device: 'victron-gx',
        reading: { kind: 'number' as const, value: 2450, unit: 'W' },
        compare: 'matches' as const,
      },
    ];
    expect(applyHomeBoxMessage(qc, { kind: 'values', at: nextAt, changes })).toBe(true);

    const paged = qc.getQueryData<{ pages: DevicesList[] }>(pagedKey);
    const table = paged?.pages[0]?.rows.find((r) => r.id === 'kitchen-dining-table');
    expect(table?.main?.reading).toEqual({ kind: 'on', on: true });
    expect(qc.getQueryData(oddKey)).toBe(list.rows);
    expect(qc.getQueryData<Energy>(homeBoxQueryKey('energy'))?.now.using).toBe(2450);
  });

  it('patches compare counts and box metadata in place, handles changed, and skips unknown kinds', async () => {
    const qc = new QueryClient();
    const box = createFakeHomeBox({ world: 'paired', now: () => new Date(AT) });
    const api = fakeHomeBoxApi(box);
    qc.setQueryData<BoxStatus>(HOME_BOX_STATUS_KEY, await api.call('box.status', {}));
    qc.setQueryData<Overview>(homeBoxQueryKey('overview'), await api.call('overview', {}));
    qc.setQueryData<Compare>(homeBoxQueryKey('compare', {}), await api.call('compare', {}));
    qc.setQueryData<HomeBoxSettings>(homeBoxQueryKey('settings'), await api.call('settings', {}));

    applyHomeBoxMessage(qc, {
      kind: 'compare',
      toExplain: 1,
      values: { total: 312, match: 311, differ: 1 },
      cleanInARow: 4,
    });
    expect(qc.getQueryData<Overview>(homeBoxQueryKey('overview'))?.compare).toEqual({ toExplain: 1 });
    expect(qc.getQueryData<Compare>(homeBoxQueryKey('compare', {}))?.values).toEqual({
      total: 312,
      match: 311,
      differ: 1,
    });
    expect(qc.getQueryData<Compare>(homeBoxQueryKey('compare', {}))?.check.cleanInARow).toBe(4);
    expect(
      qc.getQueryData<Compare>(homeBoxQueryKey('compare', {}))?.week.find((d) => d.state === 'today')
        ?.toExplain,
    ).toBe(1);

    applyHomeBoxMessage(qc, {
      kind: 'box',
      version: '0.2.0',
      updates: 'available',
      lastBackup: { at: AT, bytes: 300_000_000 },
    });
    expect(qc.getQueryData<BoxStatus>(HOME_BOX_STATUS_KEY)).toMatchObject({
      paired: true,
      homeBox: { version: '0.2.0' },
    });
    expect(qc.getQueryData<HomeBoxSettings>(homeBoxQueryKey('settings'))).toMatchObject({
      homeBox: { version: '0.2.0' },
      updates: { state: 'available' },
      backups: { last: { at: AT, bytes: 300_000_000 } },
    });

    // `changed` invalidates only affected scopes.
    applyHomeBoxMessage(qc, { kind: 'changed', what: ['settings'] });
    expect(qc.getQueryState(homeBoxQueryKey('settings'))?.isInvalidated).toBe(true);

    // Unknown future message kind is ignored cleanly.
    expect(applyHomeBoxMessage(qc, { kind: 'future_feature', extra: 1 })).toBe(true);
    // Malformed known kind returns false without throwing.
    expect(applyHomeBoxMessage(qc, { kind: 'values' })).toBe(false);

    // Resync on `homebox:<burrowId>` invalidates Home section queries.
    const qc2 = new QueryClient();
    qc2.setQueryData(homeBoxQueryKey('overview'), CALL_EXAMPLES.overview.output);
    qc2.setQueryData(homeBoxQueryKey('room', { room: 'kitchen' }), CALL_EXAMPLES.room.output);
    invalidateForResync(qc2, { reason: 'reconnect', topics: ['homebox:brw_hq'] });
    expect(qc2.getQueryState(homeBoxQueryKey('overview'))?.isInvalidated).toBe(true);
    expect(qc2.getQueryState(homeBoxQueryKey('room', { room: 'kitchen' }))?.isInvalidated).toBe(true);

    clearHomeBoxCache(qc2);
    expect(qc2.getQueryData(homeBoxQueryKey('overview'))).toBeUndefined();
  });

  it('keeps setting the Home box up current: new settings, new devices, Compare’s counts and a new backup', () => {
    const qc = new QueryClient();
    const keys = [
      'sources',
      'shadow.check',
      'shadow.week',
      'compare.mapping',
      'backups',
      'settings',
    ] as const;
    const fresh = () => {
      for (const call of keys) qc.setQueryData(homeBoxQueryKey(call), {});
    };
    const stale = () => keys.filter((call) => qc.getQueryState(homeBoxQueryKey(call))?.isInvalidated);

    fresh();
    applyHomeBoxMessage(qc, { kind: 'changed', what: ['settings'] });
    expect(stale()).toEqual(['sources', 'shadow.check', 'settings']);

    fresh();
    applyHomeBoxMessage(qc, { kind: 'changed', what: ['devices'] });
    expect(stale()).toEqual(['shadow.check', 'compare.mapping']);

    fresh();
    applyHomeBoxMessage(qc, {
      kind: 'compare',
      toExplain: 1,
      values: { total: 312, match: 311, differ: 1 },
      cleanInARow: 3,
    });
    expect(stale()).toEqual(['shadow.week']);

    fresh();
    applyHomeBoxMessage(qc, {
      kind: 'box',
      version: '0.1.0',
      updates: 'up_to_date',
      lastBackup: { at: AT, bytes: 1 },
    });
    expect(stale()).toEqual(['backups']);
  });
});
