// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { type HouseAlarmSettingsResponse, type HouseDoorSummary, newId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { HOUSE_ALARM_MINOR } from '@whombat/protocol/session';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../http/errors';
import { endpointKey } from '../query/keys';
import { WhombatClientProvider } from '../react/context';
import { fakeClient } from '../test/session';
import {
  alarmActionKey,
  alarmErrorKey,
  alarmRemainingSeconds,
  alarmSafetySensorRows,
  alarmSensorIdsForMode,
  alarmSkippedNames,
  alarmStateKey,
  findAlarmDoor,
  formatHouseDoorState,
  HOUSE_ALARM_DELAY_STEPS,
  houseAlarmArmNotice,
  houseAlarmCardView,
  houseAlarmConfigForOptions,
  houseAlarmDelayLength,
  houseAlarmDuration,
  houseAlarmErrorWord,
  houseAlarmSensorLine,
  houseAlarmSettingsAvailable,
  houseAlarmStep,
  houseAlarmTileDoor,
  houseAlarmSummaryLine,
  houseAlarmUrgent,
  houseAlarmWords,
  isAlarmDisarmCommand,
  withAlarmAllRecipients,
  withAlarmExtraSafetySensor,
  withAlarmRecipient,
  withAlarmSensorInstant,
  withAlarmSensorMode,
  withAlarmSiren,
  withSafetySensorCounted,
} from './index';
import {
  rememberAlarmNotReporting,
  useHouseAlarmCardView,
  useHouseAlarmCommand,
  useHouseAlarmSave,
  useHouseAlarmSettings,
} from './react';

const BURROW = 'burrow-hq';
const HOUSE_ID = newId('house');
const ALARM_DEV_ID = newId('houseDevice');
const ALARM_CAP_ID = newId('houseCapability');
const SENSOR_DEV_ID = newId('houseDevice');
const SENSOR_CAP_ID = newId('houseCapability');

function sampleSettings(): HouseAlarmSettingsResponse {
  return {
    houseId: HOUSE_ID,
    deviceId: ALARM_DEV_ID,
    capabilityId: ALARM_CAP_ID,
    revision: 1,
    config: {
      enabled: true,
      name: 'House alarm',
      sensors: [
        {
          deviceId: SENSOR_DEV_ID,
          capabilityId: SENSOR_CAP_ID,
          modes: ['armed_away', 'armed_night'],
          instant: false,
        },
      ],
      sirens: [],
      exitDelaySeconds: { armed_home: 0, armed_away: 30, armed_night: 0 },
      entryDelaySeconds: { armed_home: 30, armed_away: 30, armed_night: 15 },
      triggerDurationSeconds: 300,
      disarmAfterTrigger: false,
      safetySensors: {
        smoke: true,
        carbonMonoxide: true,
        waterLeak: true,
        extraSensorIds: [],
        excludedSensorIds: [],
      },
      notifyPrincipalIds: null,
    },
    runtime: {
      state: 'disarmed',
      targetMode: null,
      previousArmedMode: null,
      stateChangedAt: '2026-12-03T10:00:00.000Z',
      deadlineAt: null,
      bypassedSensors: [],
      activeSensorIds: [],
      trigger: null,
      changedBy: null,
    },
    sensorOptions: [
      {
        deviceId: SENSOR_DEV_ID,
        capabilityId: SENSOR_CAP_ID,
        deviceName: 'Front door',
        name: 'Front door',
        roomId: null,
        roomName: 'Hallway',
        deviceClass: 'door',
        engine: 'homeassistant',
        safetyKind: null,
        available: true,
        active: false,
      },
    ],
    sirenOptions: [],
    recipientOptions: [],
  };
}

function seedMe(queryClient: QueryClient, role: 'owner' | 'member') {
  const meId = newId('principal');
  queryClient.setQueryData(endpointKey(api.me.get, {}), {
    account: {
      id: newId('account'),
      email: 'mara@example.com',
      name: 'Mara',
      title: '',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    memberships: [
      {
        burrowId: newId('burrow'),
        burrowSlug: BURROW,
        burrowName: 'Home',
        principalId: meId,
        role,
        ...(role === 'member' ? { access: 'work' as const, admin: false } : {}),
      },
    ],
    preferences: { theme: 'system', timeZone: null },
  });
}

describe('house alarm pure helpers and EN/NL i18n copy', () => {
  it('checks minor gating, locates built-in alarm door, computes countdown, and maps error codes', () => {
    expect(
      houseAlarmSettingsAvailable({ protocol: { major: 5, minor: HOUSE_ALARM_MINOR - 1 }, owner: true }),
    ).toBe(false);
    expect(
      houseAlarmSettingsAvailable({ protocol: { major: 5, minor: HOUSE_ALARM_MINOR }, owner: false }),
    ).toBe(false);
    expect(
      houseAlarmSettingsAvailable({ protocol: { major: 5, minor: HOUSE_ALARM_MINOR }, owner: true }),
    ).toBe(true);

    const door = findAlarmDoor({
      doors: [
        {
          deviceId: ALARM_DEV_ID,
          capabilityId: ALARM_CAP_ID,
          name: 'House alarm',
          roomId: null,
          roomName: null,
          doorKind: 'alarm',
          isWhombatAlarm: true,
          open: false,
          locked: null,
          alarmState: 'disarmed',
          available: true,
          stale: false,
          canAct: true,
          needsCode: false,
          actions: [
            { kind: 'arm_home', asksFirst: false },
            { kind: 'arm_away', asksFirst: false },
            { kind: 'arm_night', asksFirst: false },
            { kind: 'disarm', asksFirst: true },
          ],
        },
      ],
    });
    expect(door?.deviceId).toBe(ALARM_DEV_ID);
    expect(alarmRemainingSeconds('2026-12-03T10:00:30.000Z', Date.parse('2026-12-03T10:00:11.400Z'))).toBe(
      19,
    );
    expect(alarmRemainingSeconds(null, Date.now())).toBeNull();
    expect(isAlarmDisarmCommand('disarm')).toBe(true);
    expect(isAlarmDisarmCommand('arm_away')).toBe(false);
    expect(alarmStateKey('armed_night')).toBe('houseAlarm.states.armed_night');
    expect(alarmActionKey('arm_night')).toBe('houseAlarm.actions.arm_night');
    expect(alarmSensorIdsForMode(sampleSettings().config, 'armed_night')).toEqual([SENSOR_CAP_ID]);
    expect(alarmSensorIdsForMode(sampleSettings().config, 'armed_home')).toEqual([]);

    const apiErr = new ApiError(
      400,
      'bad_request',
      'Invalid sensor',
      {},
      'house.alarm.set',
      {},
      {
        code: 'invalid_sensor',
      },
    );
    expect(alarmErrorKey(apiErr)).toBe('houseAlarm.errors.invalid_sensor');
    expect(alarmErrorKey(new Error('network'))).toBe('houseAlarm.errors.failed');
  });

  it('resolves EN and NL translations cleanly', () => {
    const en = houseAlarmWords('en');
    const nl = houseAlarmWords('nl');
    expect(en.states.armed_away).toBe('Armed away');
    expect(nl.states.armed_away).toBe('Ingeschakeld weg');
    expect(en.confirmDisarm.title).toContain('Disarm');
    expect(nl.confirmDisarm.title).toContain('uitschakelen');
    expect(en.bypassed(1, { names: 'Kitchen window' })).toContain('Kitchen window');
    expect(nl.bypassed(2, { names: 'Keukenraam, Voordeur' })).toContain('Keukenraam');
  });
});

async function openSession(client: ReturnType<typeof fakeClient>) {
  if (client.session.state().status === 'open') return;
  await new Promise<void>((resolve) => {
    const off = client.session.onState((s) => {
      if (s.status === 'open') {
        off();
        resolve();
      }
    });
    client.session.connect();
  });
}

describe('sensors left out at arming and safety sensors the owner leaves out', () => {
  it('splits skipped sensors into open and not reporting, each with its words', () => {
    const names = alarmSkippedNames([
      { deviceId: SENSOR_DEV_ID, capabilityId: SENSOR_CAP_ID, name: 'Front door', roomName: null },
      {
        deviceId: SENSOR_DEV_ID,
        capabilityId: SENSOR_CAP_ID,
        name: 'Shed door',
        roomName: null,
        reason: 'offline',
      },
      {
        deviceId: SENSOR_DEV_ID,
        capabilityId: SENSOR_CAP_ID,
        name: 'Back window',
        roomName: null,
        reason: 'open',
      },
    ]);
    expect(names).toEqual({ open: ['Front door', 'Back window'], offline: ['Shed door'] });
    expect(alarmSkippedNames(undefined)).toEqual({ open: [], offline: [] });
    for (const locale of ['en', 'nl']) {
      const words = houseAlarmWords(locale);
      expect(words.bypassedOffline(1, { names: 'Shed door' })).toContain('Shed door');
      expect(words.bypassedOffline(2, { names: 'Shed door, Back window' })).toContain('Back window');
      expect(words.sections.safetySensors.length).toBeGreaterThan(0);
    }
  });

  it('lists the sensors a switched-on safety check uses and lets the owner leave one out', () => {
    const settings = sampleSettings();
    const leak = newId('houseCapability');
    const smoke = newId('houseCapability');
    const option = settings.sensorOptions[0];
    if (!option) throw new Error('no sensor option');
    const options = [
      option,
      {
        ...option,
        capabilityId: leak,
        name: 'Garden rain sensor',
        deviceClass: 'moisture',
        safetyKind: 'water_leak' as const,
      },
      {
        ...option,
        capabilityId: smoke,
        name: 'Hall smoke',
        deviceClass: 'smoke',
        safetyKind: 'smoke' as const,
      },
    ];
    const config = { ...settings.config, safetySensors: { ...settings.config.safetySensors, smoke: false } };

    const rows = alarmSafetySensorRows(options, config);
    expect(rows.map((r) => [r.option.capabilityId, r.counts])).toEqual([[leak, true]]);

    const leftOut = withSafetySensorCounted(config, leak, false);
    expect(leftOut.safetySensors.excludedSensorIds).toEqual([leak]);
    expect(alarmSafetySensorRows(options, leftOut).map((r) => r.counts)).toEqual([false]);
    expect(withSafetySensorCounted(leftOut, leak, true).safetySensors.excludedSensorIds).toEqual([]);
  });
});

describe('changing the alarm settings', () => {
  it('adds a sensor with one mode, toggles its modes and drops it when none is left', () => {
    const settings = sampleSettings();
    const option = settings.sensorOptions[0];
    if (!option) throw new Error('no sensor option');
    const other = { deviceId: newId('houseDevice'), capabilityId: newId('houseCapability') };

    const added = withAlarmSensorMode(settings.config, other, 'armed_home');
    expect(added.sensors.find((s) => s.capabilityId === other.capabilityId)).toMatchObject({
      modes: ['armed_home'],
      instant: false,
    });

    const homeToo = withAlarmSensorMode(settings.config, option, 'armed_home');
    expect(homeToo.sensors[0]?.modes).toEqual(['armed_away', 'armed_night', 'armed_home']);

    const noAway = withAlarmSensorMode(settings.config, option, 'armed_away');
    const none = withAlarmSensorMode(noAway, option, 'armed_night');
    expect(none.sensors).toEqual([]);

    expect(withAlarmSensorInstant(settings.config, option.capabilityId).sensors[0]?.instant).toBe(true);
  });

  it('adds and removes sirens, people and extra safety sensors', () => {
    const { config } = sampleSettings();
    const siren = { deviceId: newId('houseDevice'), capabilityId: newId('houseCapability') };
    const withSiren = withAlarmSiren(config, siren);
    expect(withSiren.sirens).toEqual([{ ...siren, durationSeconds: 300 }]);
    expect(withAlarmSiren(withSiren, siren).sirens).toEqual([]);

    const mara = newId('principal');
    const tijn = newId('principal');
    const options = [
      { principalId: mara, hasAlerts: true },
      { principalId: tijn, hasAlerts: false },
    ];
    // Picking starts from everyone who gets alerts now, so nobody is dropped by the switch itself.
    const picked = withAlarmAllRecipients(config, options, false);
    expect(picked.notifyPrincipalIds).toEqual([mara]);
    expect(withAlarmRecipient(picked, mara).notifyPrincipalIds).toEqual([]);
    expect(withAlarmRecipient(picked, tijn).notifyPrincipalIds).toEqual([mara, tijn]);
    expect(withAlarmAllRecipients(picked, options, true).notifyPrincipalIds).toBeNull();

    const extra = withAlarmExtraSafetySensor(config, SENSOR_CAP_ID);
    expect(extra.safetySensors.extraSensorIds).toEqual([SENSOR_CAP_ID]);
    expect(withAlarmExtraSafetySensor(extra, SENSOR_CAP_ID).safetySensors.extraSensorIds).toEqual([]);
  });

  it('drops picks that left the lists when the editor opens, so Save goes through', () => {
    const data = sampleSettings();
    const gone = newId('houseCapability');
    const sirenId = newId('houseCapability');
    const anna = newId('principal');
    const tijn = newId('principal');
    const stale = {
      ...data,
      config: {
        ...data.config,
        sensors: [
          ...data.config.sensors,
          {
            deviceId: newId('houseDevice'),
            capabilityId: gone,
            modes: ['armed_away' as const],
            instant: false,
          },
        ],
        sirens: [{ deviceId: newId('houseDevice'), capabilityId: sirenId }],
        notifyPrincipalIds: [anna, tijn],
        safetySensors: {
          ...data.config.safetySensors,
          extraSensorIds: [gone],
          excludedSensorIds: [gone, SENSOR_CAP_ID],
        },
      },
      recipientOptions: [
        { principalId: anna, name: 'Anna', role: 'member' as const, hasAlerts: true },
        { principalId: tijn, name: 'Tijn', role: 'member' as const, hasAlerts: false },
      ],
    } as HouseAlarmSettingsResponse;
    const loaded = houseAlarmConfigForOptions(stale);
    expect(loaded.sensors.map((s) => s.capabilityId)).toEqual([SENSOR_CAP_ID]);
    expect(loaded.sirens).toEqual([]);
    expect(loaded.notifyPrincipalIds).toEqual([anna]);
    expect(loaded.safetySensors.extraSensorIds).toEqual([]);
    expect(loaded.safetySensors.excludedSensorIds).toEqual([SENSOR_CAP_ID]);
    // Nothing else changes, and “everyone with Alerts” stays everyone.
    expect(loaded.exitDelaySeconds).toEqual(data.config.exitDelaySeconds);
    expect(houseAlarmConfigForOptions(data)).toEqual(data.config);
  });

  it('keeps a sensor and a siren that only aren’t reporting right now', () => {
    const data = sampleSettings();
    const sirenId = newId('houseCapability');
    const sensor = data.sensorOptions[0];
    if (!sensor) throw new Error('no sensor in the sample');
    const quiet = {
      ...data,
      config: {
        ...data.config,
        sirens: [{ deviceId: newId('houseDevice'), capabilityId: sirenId }],
        safetySensors: { ...data.config.safetySensors, extraSensorIds: [SENSOR_CAP_ID] },
      },
      // What the server offers while the source is switched off: the picks stay listed, as not reporting.
      sensorOptions: [{ ...sensor, available: false }],
      sirenOptions: [
        {
          deviceId: newId('houseDevice'),
          capabilityId: sirenId,
          name: 'Siren',
          deviceName: 'Siren',
          roomId: null,
          roomName: null,
          engine: 'homeassistant' as const,
          available: false,
        },
      ],
    } as HouseAlarmSettingsResponse;
    expect(houseAlarmConfigForOptions(quiet)).toEqual(quiet.config);
  });

  it('steps delays within the list and names sensors and errors in both languages', () => {
    expect(houseAlarmStep(HOUSE_ALARM_DELAY_STEPS, 30, 1)).toBe(45);
    expect(houseAlarmStep(HOUSE_ALARM_DELAY_STEPS, 30, -1)).toBe(20);
    expect(houseAlarmStep(HOUSE_ALARM_DELAY_STEPS, 0, -1)).toBe(0);
    expect(houseAlarmStep(HOUSE_ALARM_DELAY_STEPS, 600, 1)).toBe(600);
    // A value between two steps goes to the nearest step that way.
    expect(houseAlarmStep(HOUSE_ALARM_DELAY_STEPS, 25, 1)).toBe(30);

    const option = sampleSettings().sensorOptions[0];
    if (!option) throw new Error('no sensor option');
    for (const locale of ['en', 'nl']) {
      expect(houseAlarmSensorLine(option, locale)).toContain('Hallway');
      expect(houseAlarmSensorLine({ ...option, available: false }, locale)).toContain('Hallway');
      expect(houseAlarmSensorLine({ ...option, roomName: null, deviceName: 'Contact 3' }, locale)).toBe(
        'Contact 3',
      );
      const stale = new ApiError(409, 'conflict', 'Stale', {}, 'house.alarm.set', {}, { code: 'stale' });
      expect(houseAlarmErrorWord(stale, locale)).toBe(houseAlarmWords(locale).errors.stale);
      expect(houseAlarmErrorWord(new Error('x'), locale)).toBe(houseAlarmWords(locale).errors.failed);
    }
  });
});

describe('house alarm React hooks', () => {
  it('gates useHouseAlarmSettings on the alarm minor and owner role', async () => {
    const alarmUrls: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      if (String(url).includes('/house/alarm')) alarmUrls.push(String(url));
      return new Response(JSON.stringify(sampleSettings()), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    // 1. Below HOUSE_ALARM_MINOR: does not fetch alarm settings.
    const olderClient = fakeClient(fetchFn, { fake: { protocolMinor: HOUSE_ALARM_MINOR - 1 } });
    await openSession(olderClient);
    const qcOld = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    seedMe(qcOld, 'owner');
    const wrapOld = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={olderClient} queryClient={qcOld} connect={false}>
        {children}
      </WhombatClientProvider>
    );
    const oldHook = renderHook(() => useHouseAlarmSettings(BURROW), { wrapper: wrapOld });
    expect(oldHook.result.current.available).toBe(false);
    expect(alarmUrls).toEqual([]);

    // 2. Member on the alarm minor: does not fetch owner settings.
    const memberClient = fakeClient(fetchFn, { fake: { protocolMinor: HOUSE_ALARM_MINOR } });
    await openSession(memberClient);
    const qcMember = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    seedMe(qcMember, 'member');
    const wrapMember = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={memberClient} queryClient={qcMember} connect={false}>
        {children}
      </WhombatClientProvider>
    );
    const memberHook = renderHook(() => useHouseAlarmSettings(BURROW), { wrapper: wrapMember });
    expect(memberHook.result.current.available).toBe(false);
    expect(alarmUrls).toEqual([]);

    // 3. Owner on the alarm minor: loads alarm settings cleanly.
    const ownerClient = fakeClient(fetchFn, { fake: { protocolMinor: HOUSE_ALARM_MINOR } });
    await openSession(ownerClient);
    const qcOwner = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    seedMe(qcOwner, 'owner');
    const wrapOwner = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={ownerClient} queryClient={qcOwner} connect={false}>
        {children}
      </WhombatClientProvider>
    );
    const ownerHook = renderHook(() => useHouseAlarmSettings(BURROW), { wrapper: wrapOwner });
    expect(ownerHook.result.current.available).toBe(true);
    await waitFor(() => expect(ownerHook.result.current.data?.houseId).toBe(HOUSE_ID));
    expect(alarmUrls).toHaveLength(1);
  });

  it('saves settings via house.alarm.set and sends arm/disarm via house.door without retry', async () => {
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      requests.push({ url: String(url), method: init?.method ?? 'GET', body });
      if (String(url).includes('/house/alarm')) {
        return new Response(JSON.stringify({ ...sampleSettings(), revision: 2 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          actionId: newId('houseAction'),
          outcome: 'done',
          bypassedSensors: [
            { deviceId: SENSOR_DEV_ID, capabilityId: SENSOR_CAP_ID, name: 'Front door', roomName: 'Hallway' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const client = fakeClient(fetchFn, { fake: { protocolMinor: HOUSE_ALARM_MINOR } });
    await openSession(client);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seedMe(qc, 'owner');
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} queryClient={qc} connect={false}>
        {children}
      </WhombatClientProvider>
    );

    const saveHook = renderHook(() => useHouseAlarmSave(BURROW), { wrapper });
    await act(async () => {
      const res = await saveHook.result.current.mutateAsync({
        revision: 1,
        config: sampleSettings().config,
      });
      expect(res.status).toBe('ok');
      if (res.status === 'ok') expect(res.data.revision).toBe(2);
    });

    const cached = qc.getQueryData<HouseAlarmSettingsResponse>(
      endpointKey(api.house['alarm.get'], { params: { burrow: BURROW } }),
    );
    expect(cached?.revision).toBe(2);

    const cmdHook = renderHook(() => useHouseAlarmCommand(BURROW), { wrapper });
    await act(async () => {
      const res = await cmdHook.result.current.mutateAsync({
        deviceId: ALARM_DEV_ID,
        capabilityId: ALARM_CAP_ID,
        command: 'arm_away',
      });
      expect(res.status).toBe('ok');
      if (res.status === 'ok') {
        expect(res.data.bypassedSensors?.[0]?.name).toBe('Front door');
      }
    });

    expect(requests.at(-1)?.url).toContain('/house/door');
    expect(requests.at(-1)?.body).toEqual({
      deviceId: ALARM_DEV_ID,
      capabilityId: ALARM_CAP_ID,
      action: { kind: 'door', command: 'arm_away' },
    });
  });
});

describe('houseAlarmCardView', () => {
  const door = {
    alarmState: 'disarmed' as string | null,
    alarmDeadlineAt: null,
    alarmBypassedNames: [] as string[],
    alarmTriggerSensor: null,
    alarmTriggerRoom: null,
    actions: [
      { kind: 'arm_home' as const, asksFirst: false },
      { kind: 'arm_away' as const, asksFirst: false },
      { kind: 'arm_night' as const, asksFirst: false },
      { kind: 'disarm' as const, asksFirst: true },
    ],
    canAct: true,
    stale: false,
    available: true,
  };

  it('offers arming while disarmed and only disarm once armed', () => {
    const off = houseAlarmCardView(door, 0, 'en');
    expect(off.tone).toBe('calm');
    expect(off.actions.map((a) => a.kind)).toEqual(['arm_away', 'arm_home', 'arm_night']);
    const on = houseAlarmCardView(
      { ...door, alarmState: 'armed_away', alarmBypassedNames: ['Raam'] },
      0,
      'en',
    );
    expect(on.actions).toEqual([expect.objectContaining({ kind: 'disarm', asksFirst: true })]);
    expect(on.notes.join(' ')).toContain('Raam');
  });

  it('builds an alarm tile on For you from its real row, and from nothing when the row is missing', () => {
    const row: HouseDoorSummary = {
      ...door,
      deviceId: 'hdv_alarm',
      capabilityId: 'hcp_alarm',
      roomId: null,
      roomName: null,
      name: 'Alarm',
      doorKind: 'alarm',
      open: null,
      locked: null,
      alarmState: 'triggered',
      needsCode: false,
    };
    const tile = {
      kind: 'door' as const,
      deviceId: row.deviceId,
      capabilityId: row.capabilityId,
      name: row.name,
      doorKind: 'alarm' as const,
      open: null,
      locked: null,
      available: true,
      stale: false,
      canAct: true,
      actions: row.actions,
    };
    const found = houseAlarmCardView(houseAlarmTileDoor(tile, [row]), 0, 'en');
    expect(found.actions).toEqual([expect.objectContaining({ kind: 'disarm', asksFirst: true })]);
    const missing = houseAlarmCardView(houseAlarmTileDoor(tile, []), 0, 'en');
    expect(missing.state).toBe('unknown');
    expect(missing.actions).toEqual([]);
  });

  it('counts down the entry delay and names the sensor that set it off', () => {
    const now = Date.parse('2026-12-03T18:00:00.000Z');
    const pending = houseAlarmCardView(
      {
        ...door,
        alarmState: 'pending',
        alarmDeadlineAt: '2026-12-03T18:00:24.000Z',
        alarmTriggerSensor: 'Achterdeur',
        alarmTriggerRoom: 'Keuken',
      },
      now,
      'en',
    );
    expect(pending.tone).toBe('warn');
    expect(pending.secondsLeft).toBe(24);
    expect(pending.line).toContain('24');
    expect(pending.notes.join(' ')).toContain('Achterdeur');
    expect(houseAlarmCardView({ ...door, alarmState: 'triggered' }, now, 'en').tone).toBe('bad');
    expect(houseAlarmCardView({ ...door, stale: true }, now, 'en').disabled).toBe(true);
  });

  it('never says Disarmed for a state nobody reported, and offers nothing then', () => {
    for (const alarmState of [null, '', 'unknown', 'unavailable', 'something_new']) {
      const view = houseAlarmCardView({ ...door, alarmState }, 0, 'en');
      expect(view.state, String(alarmState)).toBe('unknown');
      expect(view.line).toBe('Not known right now');
      expect(view.actions).toEqual([]);
      expect(
        formatHouseDoorState(
          { ...door, doorKind: 'alarm', alarmState, open: null, locked: null, needsCode: false },
          'en',
        ),
      ).toBe('Unknown');
    }
    expect(houseAlarmCardView({ ...door, alarmState: null }, 0, 'nl').line).toBe('Nu niet bekend');
  });

  it('shows a bridged alarm’s other armed kinds as armed, with only Disarm', () => {
    // A Home Assistant panel reports these; Whombat's own alarm never does.
    const bridged = { ...door, actions: door.actions.filter((a) => a.kind !== 'arm_night') };
    for (const [alarmState, line] of [
      ['armed_vacation', 'Armed vacation'],
      ['armed_custom_bypass', 'Armed custom'],
    ] as const) {
      const view = houseAlarmCardView({ ...bridged, alarmState, alarmBypassedNames: ['Raam'] }, 0, 'en');
      expect(view.state).toBe(alarmState);
      expect(view.line).toBe(line);
      expect(view.tone).toBe('calm');
      expect(view.actions.map((a) => a.kind)).toEqual(['disarm']);
      expect(view.notes.join(' ')).toContain('Raam');
    }
    expect(
      formatHouseDoorState(
        {
          ...door,
          doorKind: 'alarm',
          alarmState: 'armed_custom_bypass',
          open: null,
          locked: null,
          needsCode: false,
        },
        'en',
      ),
    ).toBe('Armed custom');
  });

  it('shows arming and disarming as on their way', () => {
    const arming = houseAlarmCardView({ ...door, alarmState: 'arming', alarmDeadlineAt: null }, 0, 'en');
    expect(arming.tone).toBe('warn');
    expect(arming.line).toBe('Arming');
    expect(arming.secondsLeft).toBeNull();
    expect(arming.actions.map((a) => a.kind)).toEqual(['disarm']);
    const disarming = houseAlarmCardView(
      { ...door, alarmState: 'disarming', alarmBypassedNames: ['Raam'] },
      0,
      'en',
    );
    expect(disarming.tone).toBe('warn');
    expect(disarming.line).toBe('Disarming');
    expect(disarming.actions).toEqual([]);
    expect(disarming.notes).toEqual([]);
    expect(houseAlarmCardView({ ...door, alarmState: 'disarming' }, 0, 'nl').line).toBe('Uitschakelen');
  });

  it('says times in minutes and seconds, and never repeats a row’s name under it', () => {
    expect(houseAlarmDuration(30, 'en')).toBe('30 s');
    expect(houseAlarmDuration(300, 'en')).toBe('5 min');
    expect(houseAlarmDuration(3600, 'nl')).toBe('60 min');
    expect(houseAlarmDuration(90, 'en')).toBe('1 min 30 s');
    const now = Date.parse('2026-12-03T18:00:00.000Z');
    const leaving = houseAlarmCardView(
      { ...door, alarmState: 'arming', alarmDeadlineAt: '2026-12-03T18:01:30.000Z' },
      now,
      'en',
    );
    expect(leaving.line).toContain('1 min 30 s');
    const sensor = { name: 'Voordeur', deviceName: 'Voordeur', roomName: 'Entree / Hal', available: true };
    expect(houseAlarmSensorLine(sensor, 'en')).toBe('Entree / Hal');
    expect(houseAlarmSensorLine({ ...sensor, roomName: null }, 'en')).toBe('');
    expect(houseAlarmSensorLine({ ...sensor, deviceName: 'Aqara deur', roomName: null }, 'en')).toBe(
      'Aqara deur',
    );
    expect(houseAlarmSensorLine({ ...sensor, roomName: null, available: false }, 'en')).toBe('Not reporting');
  });

  it('never counts down from more than the delay’s full length', () => {
    // The phone's clock runs two minutes behind the box's.
    const now = Date.parse('2026-12-03T17:58:00.000Z');
    const arming = {
      ...door,
      alarmState: 'arming',
      alarmTargetMode: 'armed_away' as const,
      alarmDeadlineAt: '2026-12-03T18:00:30.000Z',
      isWhombatAlarm: true,
    };
    const settings = sampleSettings();
    expect(houseAlarmDelayLength(arming, null)).toBe(600);
    expect(houseAlarmDelayLength(arming, settings)).toBe(30);
    const exact = {
      ...settings,
      runtime: {
        ...settings.runtime,
        stateChangedAt: '2026-12-03T18:00:10.000Z',
        deadlineAt: arming.alarmDeadlineAt,
      },
    };
    expect(houseAlarmDelayLength(arming, exact)).toBe(20);
    expect(houseAlarmDelayLength({ ...arming, isWhombatAlarm: false }, settings)).toBeNull();
    const view = houseAlarmCardView(arming, now, 'en', { delaySeconds: 30 });
    expect(view.secondsLeft).toBe(30);
    expect(houseAlarmCardView(arming, now, 'en').secondsLeft).toBe(150);
  });

  it('puts an alarm first only while it sounds or waits to be disarmed', () => {
    for (const [alarmState, urgent] of [
      ['arming', false],
      ['pending', true],
      ['triggered', true],
      ['armed_away', false],
      ['disarmed', false],
      [null, false],
    ] as const) {
      expect(houseAlarmUrgent({ doorKind: 'alarm', alarmState }), String(alarmState)).toBe(urgent);
    }
    expect(houseAlarmUrgent({ doorKind: 'lock', alarmState: 'triggered' })).toBe(false);
  });

  it('names a sounding alarm in the summary line', () => {
    expect(houseAlarmSummaryLine([{ doorKind: 'alarm', alarmState: 'triggered' }], 'en')).toBe(
      'Alarm is sounding',
    );
    expect(houseAlarmSummaryLine([{ doorKind: 'alarm', alarmState: 'pending' }], 'nl')).not.toBeNull();
    expect(houseAlarmSummaryLine([{ doorKind: 'alarm', alarmState: 'arming' }], 'en')).toBeNull();
    expect(houseAlarmSummaryLine([{ doorKind: 'lock', alarmState: 'triggered' }], 'en')).toBeNull();
  });

  it('never says “0 s” once a delay has run out', () => {
    const deadline = '2026-12-04T10:00:00.000Z';
    const at = Date.parse(deadline) + 2_000;
    const arming = houseAlarmCardView({ ...door, alarmState: 'arming', alarmDeadlineAt: deadline }, at, 'en');
    expect(arming.secondsLeft).toBe(0);
    expect(arming.line).toBe('Arming…');
    const entry = houseAlarmCardView({ ...door, alarmState: 'pending', alarmDeadlineAt: deadline }, at, 'en');
    expect(entry.line).not.toContain('0 s');
  });

  it('keeps silent sensors named on the card until the alarm is off', () => {
    const armed = houseAlarmCardView({ ...door, alarmState: 'armed_away' }, 0, 'en', {
      notReporting: ['Schuurdeur'],
    });
    expect(armed.notes).toContain('Not reporting: Schuurdeur');
    const off = houseAlarmCardView({ ...door, alarmState: 'disarmed' }, 0, 'en', {
      notReporting: ['Schuurdeur'],
    });
    expect(off.notes).toEqual([]);
  });

  it('remembers silent sensors from the arm answer and forgets them once disarmed', async () => {
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    const client = fakeClient(async () => new Response('{}', { status: 404 }));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} queryClient={qc} connect={false}>
        {children}
      </WhombatClientProvider>
    );
    const summary = {
      ...door,
      deviceId: ALARM_DEV_ID,
      capabilityId: ALARM_CAP_ID,
      roomId: null,
      roomName: null,
      name: 'Alarm',
      doorKind: 'alarm' as const,
      open: null,
      locked: null,
      needsCode: false,
      isWhombatAlarm: true,
    } as unknown as HouseDoorSummary;
    const hook = renderHook(({ d }: { d: HouseDoorSummary }) => useHouseAlarmCardView(d, 'en'), {
      wrapper,
      initialProps: { d: summary },
    });
    act(() => {
      rememberAlarmNotReporting(ALARM_CAP_ID, [
        { deviceId: 'd1', capabilityId: 'c1', name: 'Raam', roomName: null, reason: 'open' },
        { deviceId: 'd2', capabilityId: 'c2', name: 'Schuurdeur', roomName: null, reason: 'offline' },
      ]);
    });
    // Right after Arm the page may still say Disarmed: nothing shows and nothing is forgotten.
    expect(hook.result.current.notes).toEqual([]);
    hook.rerender({ d: { ...summary, alarmState: 'armed_away' } });
    expect(hook.result.current.notes).toContain('Not reporting: Schuurdeur');
    // A change of state refreshes the alarm settings' “Now” line.
    expect(invalidate).toHaveBeenCalled();
    hook.rerender({ d: { ...summary, alarmState: 'disarmed' } });
    hook.rerender({ d: { ...summary, alarmState: 'armed_home' } });
    expect(hook.result.current.notes).toEqual([]);
  });

  it('refreshes the alarm settings when a card drawn anew in its new place sees the state changed', () => {
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    const client = fakeClient(async () => new Response('{}', { status: 404 }));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} queryClient={qc} connect={false}>
        {children}
      </WhombatClientProvider>
    );
    const at = (alarmState: string) =>
      ({
        ...door,
        deviceId: ALARM_DEV_ID,
        capabilityId: 'hcp_alarm_moving',
        roomId: null,
        roomName: null,
        name: 'Alarm',
        doorKind: 'alarm',
        open: null,
        locked: null,
        needsCode: false,
        alarmState,
      }) as unknown as HouseDoorSummary;
    // Counting down it sits at the top of the page; armed it is back in Doors, in a card of its own.
    renderHook(() => useHouseAlarmCardView(at('arming'), 'en'), { wrapper }).unmount();
    invalidate.mockClear();
    const armed = renderHook(() => useHouseAlarmCardView(at('armed_away'), 'en'), { wrapper });
    expect(invalidate).toHaveBeenCalled();
    armed.unmount();
    // Drawn again with nothing changed: no refresh.
    invalidate.mockClear();
    renderHook(() => useHouseAlarmCardView(at('armed_away'), 'en'), { wrapper }).unmount();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('names what arming left out and what is not reporting', () => {
    const notice = houseAlarmArmNotice(
      [
        { deviceId: 'd1', capabilityId: 'c1', name: 'Raam bijkeuken', roomName: null, reason: 'open' },
        { deviceId: 'd2', capabilityId: 'c2', name: 'Schuurdeur', roomName: null, reason: 'offline' },
      ],
      'en',
    );
    expect(notice).toContain('Raam bijkeuken');
    expect(notice).toContain('Schuurdeur');
    expect(houseAlarmArmNotice([], 'en')).toBeNull();
  });
});
