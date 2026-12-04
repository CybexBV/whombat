/**
 * The House fixture world's later parts (`kind: 'later'`), as `docs/design-handoff/house/house.html` shows them with
 * Step set to later: scenes (Goedemorgen in the kitchen, Goedenavond for the whole house, and each room's All off),
 * People sharing Home or Away (one not sharing), the warm freezer as the one thing that needs a look, a camera still on
 * the driveway, and Whombat's own alarm. Wraps the seeded world, so the first milestone's views stay exactly as they
 * are. Made-up household only. `localStorage['whombat:fixture-house-alarm']` starts the alarm in another state
 * (`armed_away`, `pending`, `triggered`) for screenshots.
 */
import type {
  HouseActionBypassedSensor,
  HouseAlarmConfig,
  HouseAlarmRuntimeState,
  HouseAlarmSettingsResponse,
  HouseAlert,
  HouseCameraImage,
  HouseDoorSummary,
  HouseHaPlainSummary,
  HouseHelperOperation,
  HouseHelperView,
  HouseMyPresence,
  HouseOverview,
  HousePersonPresence,
  HousePresenceResponse,
  HouseRoomDetail,
  HouseRoomSceneSummary,
  HouseSceneAction,
  HouseSceneRunResult,
  HouseSequenceDefinition,
  HouseSettingsDeviceItem,
  HouseSettingsResponse,
  HouseSpot,
  HouseTile,
  ProjectedHouseDevice,
  ProjectedHouseScene,
  ThingWatch,
} from '@whombat/core';
import {
  allOffSceneId,
  applyHelperOperationTransition,
  doorActionsFor,
  formatHouseAlertCheckName,
  HOUSE_WATCH_CHECKS,
  initialHelperState,
} from '@whombat/core';
import { api, matchPath } from '@whombat/core/contracts';

/** The seeded world this wraps (`createHouseFixtureWorld({ kind: 'seeded' })`). */
export interface HouseFixtureBase {
  handle(req: Request): Promise<Response | null>;
  /** The house's own session ops the REST world doesn't serve (room screens); null for any other op. */
  session(op: string, input: unknown): { status: number; body: unknown } | null;
  setHaAnswering(next: boolean): void;
  exists(): boolean;
}

const HOUSE_ID = 'hse_fixture_thuis';
const HOUSE_THING = `house:${HOUSE_ID}`;
const ME = 'prn_mara';
const ALARM_DEVICE = 'hdv_whombat_alarm';
const ALARM_CAP = 'hcp_whombat_alarm';
const FREEZER_CAP = 'hcp_bijkeuken_freezer';
const FREEZER_DEVICE = 'hdv_hrm_bijkeuken_extra_hcp_bijkeuken_freezer';
const CAMERA_DEVICE = 'hdv_cam_oprit';
const CAMERA_CAP = 'hcp_cam_oprit';
const HA_SOURCE_ID = 'hsr_ha_thuis';
const STILL_PNG_BASE64 =
  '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';

function localIso(hour: number, minute: number): string {
  return new Date(2026, 11, 3, hour, minute, 0, 0).toISOString();
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function errJson(status: number, code: string, message: string, details?: Record<string, unknown>): Response {
  return json({ error: { code, message, ...(details ? { details } : {}) } }, status);
}

interface StoredScene {
  id: string;
  name: string;
  roomId: string | null;
  icon: string | null;
  position: number;
  actions: HouseSceneAction[];
}

/** What the fixture knows about the controls scenes use: names and kinds, as `house.room` gives them. */
const CONTROLS: Record<
  string,
  { deviceId: string; deviceName: string; kind: 'light' | 'cover'; roomId: string }
> = {
  hcp_keuken_l0: { deviceId: 'hdv_keuken_l0', deviceName: 'Spots', kind: 'light', roomId: 'hrm_keuken' },
  hcp_keuken_l1: { deviceId: 'hdv_keuken_l1', deviceName: 'Kookeiland', kind: 'light', roomId: 'hrm_keuken' },
  hcp_keuken_l2: { deviceId: 'hdv_keuken_l2', deviceName: 'Plint', kind: 'light', roomId: 'hrm_keuken' },
  hcp_woonkamer_l0: {
    deviceId: 'hdv_woonkamer_l0',
    deviceName: 'Hanglamp',
    kind: 'light',
    roomId: 'hrm_woonkamer',
  },
  hcp_woonkamer_l1: {
    deviceId: 'hdv_woonkamer_l1',
    deviceName: 'Leeslamp',
    kind: 'light',
    roomId: 'hrm_woonkamer',
  },
  hcp_woonkamer_l2: {
    deviceId: 'hdv_woonkamer_l2',
    deviceName: 'Wandlampen',
    kind: 'light',
    roomId: 'hrm_woonkamer',
  },
  hcp_woonkamer_c0: {
    deviceId: 'hdv_woonkamer_c0',
    deviceName: 'Gordijnen',
    kind: 'cover',
    roomId: 'hrm_woonkamer',
  },
};

function initialScenes(): StoredScene[] {
  return [
    {
      id: 'hsc_goedemorgen',
      name: 'Goedemorgen',
      roomId: 'hrm_keuken',
      icon: 'sun',
      position: 0,
      actions: [
        {
          deviceId: 'hdv_keuken_l0',
          capabilityId: 'hcp_keuken_l0',
          action: { kind: 'turn_on', brightness: 70 },
        },
        { deviceId: 'hdv_keuken_l1', capabilityId: 'hcp_keuken_l1', action: { kind: 'turn_on' } },
        {
          deviceId: 'hdv_woonkamer_c0',
          capabilityId: 'hcp_woonkamer_c0',
          action: { kind: 'set_cover', command: 'open' },
        },
      ],
    },
    {
      id: 'hsc_goedenavond',
      name: 'Goedenavond',
      roomId: null,
      icon: 'moon',
      position: 1,
      actions: [
        {
          deviceId: 'hdv_woonkamer_l0',
          capabilityId: 'hcp_woonkamer_l0',
          action: { kind: 'turn_on', brightness: 30 },
        },
        { deviceId: 'hdv_woonkamer_l2', capabilityId: 'hcp_woonkamer_l2', action: { kind: 'turn_off' } },
        { deviceId: 'hdv_keuken_l0', capabilityId: 'hcp_keuken_l0', action: { kind: 'turn_off' } },
        {
          deviceId: 'hdv_woonkamer_c0',
          capabilityId: 'hcp_woonkamer_c0',
          action: { kind: 'set_cover', command: 'close' },
        },
      ],
    },
  ];
}

function initialPeople(): HousePersonPresence[] {
  return [
    {
      principalId: ME,
      name: 'Mara Okafor',
      shortName: 'Mara',
      status: 'home',
      seenAt: localIso(18, 40),
      since: localIso(17, 55),
    },
    {
      principalId: 'prn_sam',
      name: 'Sam',
      status: 'home',
      seenAt: localIso(18, 38),
      since: localIso(16, 10),
    },
    {
      principalId: 'prn_anna',
      name: 'Anna',
      status: 'home',
      seenAt: localIso(18, 41),
      since: localIso(18, 2),
    },
    { principalId: 'prn_tijn', name: 'Tijn', status: 'not_sharing', seenAt: null, since: null },
    {
      principalId: 'prn_noor',
      name: 'Noor',
      status: 'away',
      seenAt: localIso(18, 30),
      since: localIso(15, 45),
    },
  ];
}

const FREEZER_ALERT: HouseAlert = {
  id: `house.cold_warm:${FREEZER_CAP}`,
  check: 'house.cold_warm',
  subjectId: FREEZER_CAP,
  subjectName: 'Freezer',
  tone: 'bad',
  urgent: false,
  roomId: 'hrm_bijkeuken',
  roomName: 'Bijkeuken',
  deviceId: FREEZER_DEVICE,
  capabilityId: FREEZER_CAP,
  sourceId: HA_SOURCE_ID,
  since: localIso(14, 20),
  temperature: -8,
  limitTemp: -12,
  tempUnit: 'C',
  coldKind: 'freezer',
};

const SENSOR_OPTIONS: HouseAlarmSettingsResponse['sensorOptions'] = [
  sensor('hcp_alarm_voordeur', 'hdv_alarm_voordeur', 'Voordeur', 'hrm_entree', 'Entree / Hal', 'door'),
  sensor('hcp_alarm_achterdeur', 'hdv_alarm_achterdeur', 'Achterdeur', 'hrm_keuken', 'Keuken', 'door'),
  sensor('hcp_alarm_hal', 'hdv_alarm_hal', 'Beweging hal', 'hrm_entree', 'Entree / Hal', 'motion'),
  sensor('hcp_alarm_raam', 'hdv_alarm_raam', 'Raam bijkeuken', 'hrm_bijkeuken', 'Bijkeuken', 'window', {
    active: true,
  }),
  sensor('hcp_alarm_schuur', 'hdv_alarm_schuur', 'Schuurdeur', 'hrm_tuinhuis', 'Tuinhuis', 'door', {
    available: false,
  }),
  sensor('hcp_alarm_rook', 'hdv_alarm_rook', 'Rookmelder zolder', 'hrm_zolder', 'Zolder', 'smoke', {
    safetyKind: 'smoke',
  }),
  sensor('hcp_alarm_lek', 'hdv_alarm_lek', 'Lekmelder bijkeuken', 'hrm_bijkeuken', 'Bijkeuken', 'moisture', {
    safetyKind: 'water_leak',
  }),
  sensor('hcp_alarm_regen', 'hdv_alarm_regen', 'Regensensor tuin', 'hrm_buiten', 'Buiten', 'moisture', {
    safetyKind: 'water_leak',
  }),
];

function sensor(
  capabilityId: string,
  deviceId: string,
  name: string,
  roomId: string,
  roomName: string,
  deviceClass: string,
  extra: {
    active?: boolean;
    available?: boolean;
    safetyKind?: 'smoke' | 'carbon_monoxide' | 'water_leak';
  } = {},
): HouseAlarmSettingsResponse['sensorOptions'][number] {
  return {
    deviceId,
    capabilityId,
    name,
    deviceName: name,
    roomId,
    roomName,
    deviceClass,
    engine: 'homeassistant',
    safetyKind: extra.safetyKind ?? null,
    available: extra.available ?? true,
    active: extra.active ?? false,
  };
}

function initialAlarmConfig(): HouseAlarmConfig {
  return {
    enabled: true,
    name: 'Alarm',
    sensors: [
      {
        deviceId: 'hdv_alarm_voordeur',
        capabilityId: 'hcp_alarm_voordeur',
        modes: ['armed_away', 'armed_night'],
        instant: false,
      },
      {
        deviceId: 'hdv_alarm_achterdeur',
        capabilityId: 'hcp_alarm_achterdeur',
        modes: ['armed_home', 'armed_away', 'armed_night'],
        instant: false,
      },
      { deviceId: 'hdv_alarm_hal', capabilityId: 'hcp_alarm_hal', modes: ['armed_away'], instant: false },
      {
        deviceId: 'hdv_alarm_raam',
        capabilityId: 'hcp_alarm_raam',
        modes: ['armed_away', 'armed_night'],
        instant: true,
      },
      {
        deviceId: 'hdv_alarm_schuur',
        capabilityId: 'hcp_alarm_schuur',
        modes: ['armed_away'],
        instant: false,
      },
    ],
    exitDelaySeconds: { armed_home: 0, armed_away: 30, armed_night: 0 },
    entryDelaySeconds: { armed_home: 0, armed_away: 30, armed_night: 0 },
    triggerDurationSeconds: 300,
    disarmAfterTrigger: false,
    sirens: [{ deviceId: 'hdv_sirene_hal', capabilityId: 'hcp_sirene_hal', durationSeconds: 300 }],
    notifyPrincipalIds: null,
    trial: false,
    haPanels: [],
    safetySensors: {
      smoke: true,
      carbonMonoxide: false,
      waterLeak: true,
      extraSensorIds: [],
      excludedSensorIds: ['hcp_alarm_regen'],
    },
  };
}

function initialRuntime(): HouseAlarmRuntimeState {
  let start: string | null = null;
  try {
    start = globalThis.localStorage?.getItem('whombat:fixture-house-alarm') ?? null;
  } catch {
    // Storage may be closed off; the alarm starts disarmed.
  }
  const base: HouseAlarmRuntimeState = {
    state: 'disarmed',
    targetMode: null,
    previousArmedMode: null,
    stateChangedAt: localIso(8, 5),
    deadlineAt: null,
    bypassedSensors: [],
    activeSensorIds: [],
    trigger: null,
    changedBy: null,
  };
  const trigger = {
    deviceId: 'hdv_alarm_achterdeur',
    capabilityId: 'hcp_alarm_achterdeur',
    sensorName: 'Achterdeur',
    roomId: 'hrm_keuken',
    roomName: 'Keuken',
    safetyKind: null,
    triggeredAt: new Date().toISOString(),
  };
  if (start === 'armed_away') {
    return {
      ...base,
      state: 'armed_away',
      targetMode: 'armed_away',
      bypassedSensors: [openRaam()],
    };
  }
  if (start === 'pending') {
    return {
      ...base,
      state: 'pending',
      targetMode: 'armed_away',
      previousArmedMode: 'armed_away',
      deadlineAt: new Date(Date.now() + 24_000).toISOString(),
      trigger,
    };
  }
  if (start === 'triggered') {
    return {
      ...base,
      state: 'triggered',
      targetMode: 'armed_away',
      previousArmedMode: 'armed_away',
      deadlineAt: new Date(Date.now() + 280_000).toISOString(),
      trigger,
    };
  }
  return base;
}

type RuntimeBypassed = HouseAlarmRuntimeState['bypassedSensors'][number];

function openRaam(): RuntimeBypassed {
  return {
    deviceId: 'hdv_alarm_raam',
    capabilityId: 'hcp_alarm_raam',
    name: 'Raam bijkeuken',
    roomId: 'hrm_bijkeuken',
    roomName: 'Bijkeuken',
    reason: 'open',
  };
}

function initialHelpers(): HouseHelperView[] {
  const now = Date.parse(localIso(18, 40));
  return [
    {
      definition: { kind: 'mode', id: 'hhp_guests', name: 'Guests', initial: false },
      state: { kind: 'mode', on: false, changedAt: now },
    },
    {
      definition: {
        kind: 'select',
        id: 'hhp_house_mode',
        name: 'House mode',
        options: ['Home', 'Away', 'Night', 'Guest'],
        initial: 'Home',
      },
      state: { kind: 'select', option: 'Home', changedAt: now },
    },
    {
      definition: {
        kind: 'number',
        id: 'hhp_door_opens',
        name: 'Front door opens today',
        min: 0,
        max: 50,
        step: 1,
        initial: 0,
      },
      state: { kind: 'number', value: 4, changedAt: now },
    },
    {
      definition: {
        kind: 'timer',
        id: 'hhp_hall_timer',
        name: 'Hallway light timer',
        defaultDurationSeconds: 300,
      },
      state: {
        kind: 'timer',
        status: 'running',
        durationSeconds: 300,
        endsAt: Date.now() + 180_000,
        remainingMs: 180_000,
        changedAt: now,
      },
    },
    {
      definition: {
        kind: 'text',
        id: 'hhp_daily_note',
        name: 'Front door note',
        minLength: 0,
        maxLength: 80,
        initial: '',
      },
      state: { kind: 'text', value: 'Bin day tomorrow', changedAt: now },
    },
    {
      definition: {
        kind: 'datetime',
        id: 'hhp_wake_time',
        name: 'Morning wake time',
        mode: 'time',
        initial: '07:00',
      },
      state: { kind: 'datetime', value: '07:00', changedAt: now },
    },
    {
      definition: {
        kind: 'schedule',
        id: 'hhp_morning_heat',
        name: 'Morning heating',
        blocks: [
          { day: 1, from: '06:30', to: '08:30' },
          { day: 2, from: '06:30', to: '08:30' },
          { day: 3, from: '06:30', to: '08:30' },
          { day: 4, from: '06:30', to: '08:30' },
          { day: 5, from: '06:30', to: '08:30' },
          { day: 6, from: '08:00', to: '10:30' },
          { day: 0, from: '08:00', to: '10:30' },
        ],
      },
      state: { kind: 'schedule', on: true, changedAt: now },
    },
  ];
}

function initialSequences(): {
  sequences: HouseSequenceDefinition[];
  summaries: Record<string, HouseHaPlainSummary>;
} {
  const bedtime: HouseSequenceDefinition = {
    id: 'hsq_bedtime',
    name: 'Bedtime',
    revision: 1,
    mode: 'restart',
    maxRunsPerHour: 30,
    steps: [
      {
        kind: 'capability',
        deviceId: 'hdv_woonkamer_c0',
        capabilityId: 'hcp_woonkamer_c0',
        command: { kind: 'set_cover', command: 'close' },
        onError: 'continue',
      },
      {
        kind: 'if',
        conditions: [{ kind: 'helper', helperId: 'hhp_guests', check: 'mode', is: false }],
        // biome-ignore lint/suspicious/noThenProperty: HouseIfAction schema field
        then: [
          {
            kind: 'capability',
            deviceId: 'hdv_woonkamer_l0',
            capabilityId: 'hcp_woonkamer_l0',
            command: { kind: 'turn_off' },
            onError: 'continue',
          },
          {
            kind: 'capability',
            deviceId: 'hdv_keuken_l0',
            capabilityId: 'hcp_keuken_l0',
            command: { kind: 'turn_off' },
            onError: 'continue',
          },
        ],
        else: [
          {
            kind: 'capability',
            deviceId: 'hdv_woonkamer_l1',
            capabilityId: 'hcp_woonkamer_l1',
            command: { kind: 'turn_on', brightness: 20 },
            onError: 'continue',
          },
        ],
      },
      {
        kind: 'helper',
        helperId: 'hhp_house_mode',
        operation: { op: 'select_option', option: 'Night' },
        onError: 'continue',
      },
    ],
  };

  const morningCoffee: HouseSequenceDefinition = {
    id: 'hsq_morning_coffee',
    name: 'Morning coffee',
    revision: 1,
    mode: 'ignore',
    maxRunsPerHour: 20,
    steps: [
      {
        kind: 'capability',
        deviceId: 'hdv_keuken_l0',
        capabilityId: 'hcp_keuken_l0',
        command: { kind: 'turn_on', brightness: 70 },
        onError: 'continue',
      },
      {
        kind: 'capability',
        deviceId: 'hdv_keuken_l1',
        capabilityId: 'hcp_keuken_l1',
        command: { kind: 'turn_on' },
        onError: 'continue',
      },
      {
        kind: 'wait',
        seconds: 120,
      },
      {
        kind: 'helper',
        helperId: 'hhp_door_opens',
        operation: { op: 'number_reset' },
        onError: 'continue',
      },
    ],
  };

  return {
    sequences: [bedtime, morningCoffee],
    summaries: {
      [bedtime.id]: {
        triggers: [],
        conditions: [],
        steps: [
          {
            kind: 'capability',
            targetName: 'Gordijnen (Woonkamer)',
            command: { kind: 'set_cover', command: 'close' },
          },
          {
            kind: 'branch',
            first: true,
            conditions: [{ kind: 'helper', helperName: 'Guests', check: 'mode', is: false }],
          },
          {
            kind: 'capability',
            depth: 1,
            targetName: 'Hanglamp (Woonkamer)',
            command: { kind: 'turn_off' },
          },
          {
            kind: 'capability',
            depth: 1,
            targetName: 'Spots (Keuken)',
            command: { kind: 'turn_off' },
          },
          { kind: 'otherwise' },
          {
            kind: 'capability',
            depth: 1,
            targetName: 'Leeslamp (Woonkamer)',
            command: { kind: 'turn_on', brightness: 20 },
          },
          {
            kind: 'helper',
            helperName: 'House mode',
            operation: { op: 'select_option', option: 'Night' },
          },
        ],
      },
      [morningCoffee.id]: {
        triggers: [],
        conditions: [],
        steps: [
          {
            kind: 'capability',
            targetName: 'Spots (Keuken)',
            command: { kind: 'turn_on', brightness: 70 },
          },
          {
            kind: 'capability',
            targetName: 'Kookeiland (Keuken)',
            command: { kind: 'turn_on' },
          },
          { kind: 'wait', seconds: 120 },
          {
            kind: 'helper',
            helperName: 'Front door opens today',
            operation: { op: 'number_reset' },
          },
        ],
      },
    },
  };
}

/** Wraps the seeded world with scenes, People, alerts, a camera still and the alarm. */
export function withHouseLaterFixtures(base: HouseFixtureBase): HouseFixtureBase {
  let scenes = initialScenes();
  let helpers = initialHelpers();
  const seededSequences = initialSequences();
  let nextSceneNumber = 1;
  let people = initialPeople();
  let mySharing = true;
  let myBackgroundAllowed = true;
  let spot: HouseSpot | null = { lat: 52.09, lon: 5.12, radiusM: 150, label: 'Thuis' };
  let freezerWatch: { kind: 'freezer' | 'fridge'; maxTemp: number; unit: 'C' | 'F' } | null = {
    kind: 'freezer',
    maxTemp: -12,
    unit: 'C',
  };
  let alarmConfig = initialAlarmConfig();
  let alarmRevision = 3;
  let runtime = initialRuntime();
  let forYouExtra: HouseTile[] | null = null;
  const watchOff = new Set<string>([
    'house.low_battery',
    'house.device_offline',
    'house.door_open',
    'house.warning',
  ]);

  /** Moves the alarm on when its delay ran out while nobody looked. */
  const settleAlarm = () => {
    if (runtime.state === 'arming' && runtime.deadlineAt && Date.parse(runtime.deadlineAt) <= Date.now()) {
      runtime = { ...runtime, state: runtime.targetMode ?? 'armed_away', deadlineAt: null };
    }
  };

  const me = (): HouseMyPresence => {
    const row = people.find((p) => p.principalId === ME);
    const status = mySharing ? (row?.status ?? 'unknown') : 'not_sharing';
    return {
      sharing: mySharing,
      status,
      seenAt: mySharing ? (row?.seenAt ?? null) : null,
      since: mySharing ? (row?.since ?? null) : null,
      backgroundAllowed: myBackgroundAllowed,
      unknownReason: status === 'unknown' ? 'no_report' : null,
    };
  };

  const roomsWithLights = async (): Promise<Array<{ id: string; name: string }>> => {
    const res = await base.handle(new Request('http://fixture/api/v1/burrows/x/house/overview'));
    if (!res?.ok) return [];
    const overview = (await res.json()) as HouseOverview;
    return overview.groups.flatMap((g) =>
      g.rooms.filter((r) => r.lightsTotal > 0).map((r) => ({ id: r.id, name: r.name })),
    );
  };

  const roomNames = async (): Promise<Map<string, string>> => {
    const res = await base.handle(new Request('http://fixture/api/v1/burrows/x/house/overview'));
    if (!res?.ok) return new Map();
    const overview = (await res.json()) as HouseOverview;
    return new Map(overview.groups.flatMap((g) => g.rooms.map((r) => [r.id, r.name] as const)));
  };

  const projectScene = (s: StoredScene, names: Map<string, string>): ProjectedHouseScene => ({
    id: s.id,
    name: s.name,
    roomId: s.roomId,
    roomName: s.roomId ? (names.get(s.roomId) ?? null) : null,
    icon: s.icon,
    position: s.position,
    actionCount: s.actions.length,
    canAct: true,
    stale: false,
    actions: s.actions.map((a) => {
      const c = CONTROLS[a.capabilityId];
      return {
        deviceId: a.deviceId,
        deviceName: c?.deviceName ?? 'Lamp',
        capabilityId: a.capabilityId,
        capabilityKind: c?.kind ?? 'light',
        capabilityName: c?.deviceName ?? 'Lamp',
        action: a.action,
      };
    }),
  });

  const allOffScenes = async (): Promise<ProjectedHouseScene[]> =>
    (await roomsWithLights()).map((room, i) => ({
      id: allOffSceneId(room.id),
      name: 'All off',
      roomId: room.id,
      roomName: room.name,
      icon: null,
      position: 1000 + i,
      builtIn: 'all_off',
      actionCount: 1,
      canAct: true,
      stale: false,
      actions: [],
    }));

  const summaryOf = (s: ProjectedHouseScene): HouseRoomSceneSummary => {
    const { actions: _actions, ...rest } = s;
    return rest;
  };

  const sceneTile = (s: ProjectedHouseScene): HouseTile => ({
    kind: 'scene',
    sceneId: s.id,
    name: s.name,
    roomId: s.roomId,
    roomName: s.roomName,
    icon: s.icon,
    ...(s.builtIn ? { builtIn: s.builtIn } : {}),
    actionCount: s.actionCount,
    canAct: true,
    stale: false,
  });

  const alarmDoor = (): HouseDoorSummary => {
    settleAlarm();
    return {
      deviceId: ALARM_DEVICE,
      capabilityId: ALARM_CAP,
      roomId: null,
      roomName: null,
      name: alarmConfig.name,
      doorKind: 'alarm',
      open: null,
      locked: null,
      alarmState: runtime.state,
      alarmTargetMode: runtime.targetMode,
      alarmDeadlineAt: runtime.deadlineAt,
      alarmBypassedNames: runtime.bypassedSensors.map((b) => b.name),
      alarmTriggerSensor: runtime.trigger?.sensorName ?? null,
      alarmTriggerRoom: runtime.trigger?.roomName ?? null,
      isWhombatAlarm: true,
      needsCode: false,
      available: true,
      stale: false,
      canAct: true,
      actions: doorActionsFor({ doorKind: 'alarm', supportsArmNight: true }),
    };
  };

  const cameraDevice = (): ProjectedHouseDevice => ({
    id: CAMERA_DEVICE,
    placement: 'room',
    roomId: 'hrm_buiten',
    name: 'Oprit',
    deviceClass: 'everyday',
    available: true,
    stale: false,
    extraReadingCount: 0,
    capabilities: [
      {
        id: CAMERA_CAP,
        kind: 'camera',
        name: 'Oprit',
        available: true,
        readOnly: true,
        canAct: false,
        meta: { deviceClass: null, unit: null, min: null, max: null, step: null, matter: true },
        state: { available: true, stale: false, lastChanged: null },
      },
    ],
  });

  const alarmSettings = (): HouseAlarmSettingsResponse => {
    settleAlarm();
    return {
      houseId: HOUSE_ID,
      deviceId: ALARM_DEVICE,
      capabilityId: ALARM_CAP,
      revision: alarmRevision,
      config: alarmConfig,
      runtime,
      sensorOptions: SENSOR_OPTIONS,
      sirenOptions: [
        {
          deviceId: 'hdv_sirene_hal',
          capabilityId: 'hcp_sirene_hal',
          name: 'Sirene hal',
          deviceName: 'Sirene hal',
          roomId: 'hrm_entree',
          roomName: 'Entree / Hal',
          engine: 'homeassistant',
          available: true,
        },
      ],
      recipientOptions: [
        { principalId: ME, name: 'Mara Okafor', role: 'owner', hasAlerts: true },
        { principalId: 'prn_anna', name: 'Anna', role: 'member', hasAlerts: true },
        { principalId: 'prn_tijn', name: 'Tijn', role: 'member', hasAlerts: false },
      ],
    };
  };

  const thingWatch = (): ThingWatch => ({
    mayChange: true,
    checks: HOUSE_WATCH_CHECKS.map((c) => ({
      check: c.check,
      name: formatHouseAlertCheckName(c.check, 'en'),
      nature: c.nature,
      on: !watchOff.has(c.check),
      perItem: c.perItem,
      exceptions: [],
    })),
  });

  async function handle(req: Request): Promise<Response | null> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = req.method.toUpperCase();
    // Read the body once up front: the seeded world reads the request's own body after this.
    let sentBody: Record<string, unknown> = {};
    if (method !== 'GET') {
      try {
        sentBody = (await req.clone().json()) as Record<string, unknown>;
      } catch {
        sentBody = {};
      }
    }
    const body = async (): Promise<Record<string, unknown>> => sentBody;

    if (method === 'GET' && matchPath(api.house.scenes.path, path)) {
      const names = await roomNames();
      const roomId = url.searchParams.get('roomId');
      const builtIn = url.searchParams.get('includeBuiltIn') !== 'false';
      let list = [...scenes].sort((a, b) => a.position - b.position).map((s) => projectScene(s, names));
      if (builtIn) list = [...list, ...(await allOffScenes())];
      if (roomId) list = list.filter((s) => s.roomId === roomId);
      return json({
        houseId: HOUSE_ID,
        revision: 1,
        liveVersion: 1,
        serverStartId: 'srv_fixture_house',
        scenes: list,
        totalScenes: list.length,
        nextCursor: null,
      });
    }

    if (method === 'POST' && matchPath(api.house['scene.set'].path, path)) {
      const b = await body();
      const actions = (Array.isArray(b.actions) ? b.actions : []) as HouseSceneAction[];
      const seen = new Set<string>();
      for (const a of actions) {
        if (seen.has(a.capabilityId))
          return errJson(400, 'bad_request', 'Duplicate', { code: 'duplicate_action' });
        seen.add(a.capabilityId);
      }
      const name = typeof b.name === 'string' ? b.name.trim() : '';
      const roomId = typeof b.roomId === 'string' ? b.roomId : null;
      const existing = typeof b.sceneId === 'string' ? scenes.find((s) => s.id === b.sceneId) : undefined;
      let saved: StoredScene;
      if (existing) {
        saved = { ...existing, name, roomId: b.roomId === undefined ? existing.roomId : roomId, actions };
        scenes = scenes.map((s) => (s.id === existing.id ? saved : s));
      } else {
        saved = {
          id: `hsc_fixture_${nextSceneNumber++}`,
          name,
          roomId,
          icon: null,
          position: scenes.length,
          actions,
        };
        scenes = [...scenes, saved];
      }
      return json({ scene: projectScene(saved, await roomNames()), revision: 2 });
    }

    if (method === 'POST' && matchPath(api.house['scene.remove'].path, path)) {
      const b = await body();
      const id = typeof b.sceneId === 'string' ? b.sceneId : '';
      if (id.startsWith('hsc_alloff_'))
        return errJson(400, 'bad_request', 'Built in', { code: 'built_in_scene' });
      scenes = scenes.filter((s) => s.id !== id);
      if (forYouExtra) forYouExtra = forYouExtra.filter((t) => !(t.kind === 'scene' && t.sceneId === id));
      return json({ removed: true, sceneId: id, revision: 2 });
    }

    if (method === 'POST' && matchPath(api.house['scene.run'].path, path)) {
      const b = await body();
      const id = typeof b.sceneId === 'string' ? b.sceneId : '';
      const stored = scenes.find((s) => s.id === id);
      const results: HouseSceneRunResult['results'] = [];
      for (const [i, a] of (stored?.actions ?? []).entries()) {
        if (a.action.kind === 'turn_on' || a.action.kind === 'turn_off') {
          await base.handle(
            new Request('http://fixture/api/v1/burrows/x/house/act', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                deviceId: a.deviceId,
                capabilityId: a.capabilityId,
                action: { kind: a.action.kind },
              }),
            }),
          );
        }
        results.push({
          actionId: `hac_fixture_${i}`,
          deviceId: a.deviceId,
          capabilityId: a.capabilityId,
          outcome: 'done',
        });
      }
      const out: HouseSceneRunResult = { sceneId: id, outcome: 'done', results };
      return json(out);
    }

    if (method === 'GET' && matchPath(api.house['automations.helpers'].path, path)) {
      return json({ helpers });
    }

    if (method === 'POST' && matchPath(api.house['automations.helperSet'].path, path)) {
      const b = await body();
      const action = b.action;
      if (action === 'operate' && typeof b.helperId === 'string' && b.operation) {
        const idx = helpers.findIndex((h) => h.definition.id === b.helperId);
        if (idx === -1) return errJson(404, 'not_found', 'Helper not found', { code: 'not_found' });
        const current = helpers[idx] as HouseHelperView;
        const { next } = applyHelperOperationTransition(
          current.definition,
          current.state,
          b.operation as HouseHelperOperation,
          Date.now(),
        );
        const updated: HouseHelperView = { definition: current.definition, state: next ?? current.state };
        helpers = helpers.map((h, i) => (i === idx ? updated : h));
        return json({ helper: updated });
      }
      if (action === 'upsert' && b.definition && typeof b.definition === 'object') {
        const def = b.definition as HouseHelperView['definition'];
        const existing = helpers.find((h) => h.definition.id === def.id);
        const updated: HouseHelperView = {
          definition: def,
          state:
            existing && existing.state.kind === def.kind
              ? existing.state
              : initialHelperState(def, Date.now()),
        };
        helpers = existing
          ? helpers.map((h) => (h.definition.id === def.id ? updated : h))
          : [...helpers, updated];
        return json({ helper: updated });
      }
      if (action === 'remove' && typeof b.helperId === 'string') {
        helpers = helpers.filter((h) => h.definition.id !== b.helperId);
        return json({ helper: null, removed: true });
      }
      return errJson(400, 'bad_request', 'Invalid helper action');
    }

    if (method === 'GET' && matchPath(api.house['automations.sequences'].path, path)) {
      return json({
        sequences: seededSequences.sequences,
        summaries: seededSequences.summaries,
      });
    }

    if (method === 'GET' && matchPath(api.house.presence.path, path)) {
      const res: HousePresenceResponse = { houseId: HOUSE_ID, spot, me: me(), people };
      return json(res);
    }

    if (method === 'POST' && matchPath(api.house['presence.set'].path, path)) {
      const b = await body();
      const sharing = typeof b.sharing === 'boolean' ? b.sharing : mySharing;
      // Like the box: Home or Away only while sharing, and turning sharing on waits for the phone's first report.
      if (!sharing && (b.state === 'home' || b.state === 'away')) {
        return errJson(400, 'bad_request', 'Turn on presence sharing before reporting Home or Away.', {
          code: 'not_sharing',
        });
      }
      if (typeof b.backgroundAllowed === 'boolean') myBackgroundAllowed = b.backgroundAllowed;
      const turnedOn = sharing && !mySharing;
      mySharing = sharing;
      people = people.map((p) => {
        if (p.principalId !== ME) return p;
        if (!sharing) return { ...p, status: 'not_sharing', seenAt: null, since: null };
        if (b.state === 'home' || b.state === 'away') {
          const seenAt = typeof b.seenAt === 'string' ? b.seenAt : new Date().toISOString();
          return {
            ...p,
            status: b.state,
            seenAt,
            since: p.status === b.state ? (p.since ?? seenAt) : seenAt,
            unknownReason: null,
          };
        }
        return turnedOn
          ? { ...p, status: 'unknown', seenAt: null, since: null, unknownReason: 'no_report' }
          : p;
      });
      return json({ me: me() });
    }

    if (method === 'GET' && matchPath(api.house.image.path, path)) {
      const image: HouseCameraImage = {
        capabilityId: CAMERA_CAP,
        deviceId: CAMERA_DEVICE,
        contentType: 'image/png',
        data: STILL_PNG_BASE64,
        etag: 'fixture-still-1',
        takenAt: localIso(18, 41),
      };
      return json(image);
    }

    if (method === 'GET' && matchPath(api.house['alarm.get'].path, path)) {
      return json(alarmSettings());
    }

    if (method === 'PUT' && matchPath(api.house['alarm.set'].path, path)) {
      const b = await body();
      if (typeof b.revision === 'number' && b.revision !== alarmRevision) {
        return errJson(409, 'conflict', 'Stale', { code: 'stale' });
      }
      const config = b.config as HouseAlarmConfig | undefined;
      if (config) {
        if (!config.enabled && runtime.state !== 'disarmed') {
          return errJson(409, 'conflict', 'Not disarmed', { code: 'alarm_not_disarmed' });
        }
        alarmConfig = config;
        alarmRevision += 1;
      }
      return json(alarmSettings());
    }

    if (method === 'POST' && matchPath(api.house.door.path, path)) {
      const b = await body();
      if (b.capabilityId === ALARM_CAP) {
        const command = (b.action as { command?: string } | undefined)?.command;
        if (command === 'disarm') {
          runtime = {
            ...runtime,
            state: 'disarmed',
            targetMode: null,
            deadlineAt: null,
            bypassedSensors: [],
            trigger: null,
          };
          return json({ actionId: 'hac_fixture_alarm', outcome: 'done' });
        }
        const mode =
          command === 'arm_home' ? 'armed_home' : command === 'arm_night' ? 'armed_night' : 'armed_away';
        const exit = alarmConfig.exitDelaySeconds[mode];
        const bypassed: RuntimeBypassed[] =
          mode === 'armed_home'
            ? []
            : [
                openRaam(),
                {
                  deviceId: 'hdv_alarm_schuur',
                  capabilityId: 'hcp_alarm_schuur',
                  name: 'Schuurdeur',
                  roomId: 'hrm_tuinhuis',
                  roomName: 'Tuinhuis',
                  reason: 'offline',
                },
              ];
        runtime = {
          ...runtime,
          state: exit > 0 ? 'arming' : mode,
          targetMode: mode,
          deadlineAt: exit > 0 ? new Date(Date.now() + exit * 1000).toISOString() : null,
          bypassedSensors: bypassed.filter((s) => s.reason === 'open'),
          trigger: null,
        };
        const told: HouseActionBypassedSensor[] = bypassed.map(({ roomId: _roomId, ...rest }) => rest);
        return json({ actionId: 'hac_fixture_alarm', outcome: 'done', bypassedSensors: told });
      }
    }

    if (method === 'POST' && matchPath(api.house['devices.set'].path, path)) {
      const b = await body();
      const cold = b.coldWatch as { capabilityId?: string; watch?: typeof freezerWatch } | undefined;
      if (cold?.capabilityId === FREEZER_CAP) {
        freezerWatch = cold.watch ?? null;
        return json({ device: freezerItem(), removed: false });
      }
    }

    if (method === 'PUT' && matchPath(api.house['rooms.set'].path, path)) {
      const b = await body();
      if (b.spot !== undefined) spot = (b.spot as HouseSpot | null) ?? null;
    }

    const thing = matchPath(api.things.watch.path, path);
    if (thing && thing.thing === HOUSE_THING) {
      if (method === 'POST') {
        const b = await body();
        if (typeof b.check === 'string') {
          if (b.watched === false) watchOff.add(b.check);
          else watchOff.delete(b.check);
        }
      }
      return json(thingWatch());
    }

    const res = await base.handle(req);
    if (!res?.ok) return res;

    if (method === 'GET' && matchPath(api.house.overview.path, path)) {
      const overview = (await res.json()) as HouseOverview;
      const names = await roomNames();
      if (!forYouExtra) {
        const evening = scenes.find((s) => s.id === 'hsc_goedenavond');
        forYouExtra = evening ? [sceneTile(projectScene(evening, names))] : [];
      }
      const liveExtra = forYouExtra
        .map((t) => (t.kind === 'scene' ? scenes.find((s) => s.id === t.sceneId) : undefined))
        .filter((s): s is StoredScene => Boolean(s))
        .map((s) => sceneTile(projectScene(s, names)));
      const forYou = [...overview.forYou, ...liveExtra].map((t) =>
        t.kind === 'room' && t.roomId === 'hrm_bijkeuken' ? { ...t, alert: FREEZER_ALERT } : t,
      );
      const out: HouseOverview = {
        ...overview,
        summary: { ...overview.summary, needsLookCount: 1 },
        forYou,
        groups: overview.groups.map((g) => ({
          ...g,
          rooms: g.rooms.map((r) => (r.id === 'hrm_bijkeuken' ? { ...r, alerts: [FREEZER_ALERT] } : r)),
        })),
        doors: [alarmDoor(), ...(overview.doors ?? [])],
        people,
        alerts: [FREEZER_ALERT],
      };
      return json(out);
    }

    if (method === 'PUT' && matchPath(api.house['forYou.set'].path, path)) {
      // The seeded world keeps rooms, devices and doors; scene tiles are kept here.
      const sent = ((await body()).tiles ?? []) as Array<{ kind: string; sceneId?: string }>;
      const names = await roomNames();
      forYouExtra = sent
        .filter((t) => t.kind === 'scene')
        .map((t) => scenes.find((s) => s.id === t.sceneId))
        .filter((s): s is StoredScene => Boolean(s))
        .map((s) => sceneTile(projectScene(s, names)));
      return res;
    }

    const roomMatch = method === 'GET' ? matchPath(api.house.room.path, path) : null;
    if (roomMatch) {
      const detail = (await res.json()) as HouseRoomDetail;
      const roomId = roomMatch.roomId ?? '';
      const names = await roomNames();
      const own = scenes.filter((s) => s.roomId === roomId).map((s) => summaryOf(projectScene(s, names)));
      const allOff = (await allOffScenes()).filter((s) => s.roomId === roomId).map(summaryOf);
      const out: HouseRoomDetail = {
        ...detail,
        devices: roomId === 'hrm_buiten' ? [...detail.devices, cameraDevice()] : detail.devices,
        scenes: [...own, ...allOff],
        alerts: roomId === 'hrm_bijkeuken' ? [FREEZER_ALERT] : [],
        room: roomId === 'hrm_bijkeuken' ? { ...detail.room, alerts: [FREEZER_ALERT] } : detail.room,
      };
      return json(out);
    }

    if (method === 'GET' && matchPath(api.house.settings.path, path)) {
      const settings = (await res.json()) as HouseSettingsResponse;
      return json({ ...settings, spot, houseThingId: HOUSE_THING });
    }

    if (method === 'GET' && matchPath(api.house.devices.path, path)) {
      const page = (await res.json()) as {
        devices: HouseSettingsDeviceItem[];
        nextCursor: string | null;
        total: number;
      };
      if ((url.searchParams.get('filter') ?? 'all') !== 'all') return json(page);
      const devices = [freezerItem(), ...page.devices];
      return json({ ...page, devices, total: devices.length });
    }

    return res;
  }

  function freezerItem(): HouseSettingsDeviceItem {
    return {
      id: FREEZER_DEVICE,
      name: 'Vriezer',
      nameKey: null,
      nameNumber: null,
      placement: 'room',
      roomId: 'hrm_bijkeuken',
      deviceClass: 'everyday',
      ownerSetClass: false,
      needsClass: false,
      hidden: false,
      available: true,
      ambiguous: false,
      unregistered: false,
      gone: false,
      missingSince: null,
      climateLimits: null,
      engine: 'homeassistant',
      sourceId: HA_SOURCE_ID,
      capabilityCount: 1,
      primaryKinds: ['sensor'],
      pairedContactId: null,
      temperatureCapabilities: [{ capabilityId: FREEZER_CAP, name: 'Freezer', coldWatch: freezerWatch }],
    };
  }

  return { handle, session: base.session, setHaAnswering: base.setHaAnswering, exists: base.exists };
}
