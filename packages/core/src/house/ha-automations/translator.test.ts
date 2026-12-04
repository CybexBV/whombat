/**
 * Home Assistant → Whombat House translation, checked against the documented Home Assistant automation forms
 * on a made-up house: each config either becomes the expected house program or stays in Home Assistant with
 * the expected reason.
 */
import { describe, expect, it } from 'vitest';
import type { HouseCapabilityMeta, HouseCapabilityState } from '../../domain/house.js';
import type {
  HouseHaMigrationSnapshot,
  RawHaStoredAutomation,
  RawHaStoredHelper,
  RawHaStoredScene,
  RawHaStoredScript,
} from '../../domain/house-ha-automations.js';
import {
  HouseAutomationEngine,
  type HouseAutomationRunEvent,
  type HouseEngineClock,
  type HouseEngineTimerHandle,
  type HouseEngineTimers,
} from '../automations/engine.js';
import { evaluateHouseCondition } from '../automations/evaluate.js';
import {
  type HouseAutomationCapabilityInfo,
  type HouseAutomationCondition,
  HouseAutomationEntry,
  type HouseAutomationStep,
  HouseSequenceDefinition,
  nestedStepLists,
} from '../automations/model.js';
import { projectHouseHaProposal, projectHouseHaProposalDetail } from './proposal.js';
import { translateHaMigrationSnapshot } from './translator.js';
import { buildHouseHaLookupIndex, type HouseHaTranslationContext } from './types.js';

const NOW = Date.UTC(2026, 11, 4, 9, 0, 0);

function meta(overrides: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta {
  return { deviceClass: null, unit: null, min: null, max: null, step: null, ...overrides };
}

function cap(
  slug: string,
  entityId: string,
  overrides: Partial<HouseAutomationCapabilityInfo> = {},
): HouseAutomationCapabilityInfo {
  return {
    deviceId: `hdv_${slug}`,
    capabilityId: `hcp_${slug}`,
    deviceName: slug.replace(/_/g, ' '),
    capabilityName: slug.replace(/_/g, ' '),
    roomName: null,
    entityId,
    engine: 'homeassistant',
    placement: 'room',
    deviceClass: 'everyday',
    ownerSetClass: false,
    available: true,
    readOnly: false,
    kind: 'light',
    seenWith: 'see',
    actedWith: 'use',
    meta: meta(),
    ...overrides,
  };
}

const CAPS: HouseAutomationCapabilityInfo[] = [
  cap('living_lamp', 'light.living_lamp', { roomName: 'Living room' }),
  cap('living_tv', 'media_player.living_tv', { kind: 'media', roomName: 'Living room' }),
  cap('hall_light', 'light.hall_light', { roomName: 'Hall' }),
  cap('hall_motion', 'binary_sensor.hall_motion', {
    kind: 'binary',
    roomName: 'Hall',
    actedWith: 'none',
    readOnly: true,
    meta: meta({ deviceClass: 'motion' }),
  }),
  cap('front_door', 'lock.front_door', {
    kind: 'lock',
    roomName: 'Hall',
    seenWith: 'doors',
    actedWith: 'doors',
    deviceClass: 'door',
    meta: meta({ doorKind: 'lock' }),
  }),
  cap('garage_door', 'cover.garage_door', {
    kind: 'cover',
    seenWith: 'doors',
    actedWith: 'doors',
    deviceClass: 'door',
    meta: meta({ deviceClass: 'garage', doorKind: 'cover' }),
  }),
  cap('bedroom_blind', 'cover.bedroom_blind', {
    kind: 'cover',
    roomName: 'Bedroom',
    meta: meta({ deviceClass: 'blind', supportsPosition: true }),
  }),
  cap('bedroom_heating', 'climate.bedroom', {
    kind: 'climate',
    roomName: 'Bedroom',
    meta: meta({ min: 7, max: 30, step: 0.5, hvacModes: ['off', 'heat'] }),
  }),
  cap('outdoor_temp', 'sensor.outdoor_temperature', {
    kind: 'sensor',
    actedWith: 'none',
    readOnly: true,
    meta: meta({ deviceClass: 'temperature', unit: '°C' }),
  }),
  cap('kitchen_remote', 'event.kitchen_remote', {
    kind: 'button',
    actedWith: 'none',
    readOnly: true,
    meta: meta({
      haDomain: 'event',
      eventTypes: ['initial_press', 'short_release', 'long_press', 'long_release'],
    }),
  }),
  cap('coffee_maker', 'switch.coffee_maker', { kind: 'switch', meta: meta({ deviceClass: 'outlet' }) }),
  // A switch the owner keeps to themselves.
  cap('mystery_switch', 'switch.mystery', {
    kind: 'switch',
    seenWith: 'owner',
    actedWith: 'owner',
    deviceClass: 'owner',
    ownerSetClass: true,
  }),
  // A switch nobody marked: everyday.
  cap('pond_pump', 'switch.pond_pump', { kind: 'switch' }),
  cap('hall_siren', 'siren.hall_siren', {
    kind: 'switch',
    seenWith: 'owner',
    actedWith: 'owner',
    isSiren: true,
    meta: meta({ haDomain: 'siren' }),
  }),
  cap('home_alarm', 'alarm_control_panel.home_alarm', {
    kind: 'alarm',
    seenWith: 'doors',
    actedWith: 'doors',
    meta: meta({ doorKind: 'alarm' }),
  }),
];

const ROOMS = [
  { id: 'hrm_living', groupId: 'hgp_ground', name: 'Living room', externalAreaId: 'living_room' },
  { id: 'hrm_hall', groupId: 'hgp_ground', name: 'Hall', externalAreaId: 'hall' },
  { id: 'hrm_bedroom', groupId: 'hgp_first', name: 'Bedroom', externalAreaId: 'bedroom' },
];

function ctx(overrides: Partial<HouseHaTranslationContext> = {}): HouseHaTranslationContext {
  return {
    capabilities: CAPS,
    devices: [
      { deviceId: 'hdv_kitchen_remote', roomId: null, deviceExternalId: 'dev_remote', entityId: null },
      { deviceId: 'hdv_hall_motion', roomId: 'hrm_hall', deviceExternalId: 'dev_motion', entityId: null },
      { deviceId: 'hdv_living_lamp', roomId: 'hrm_living', deviceExternalId: 'dev_lamp', entityId: null },
    ],
    rooms: ROOMS,
    groups: [
      { id: 'hgp_ground', name: 'Ground floor', externalFloorId: 'ground' },
      { id: 'hgp_first', name: 'First floor', externalFloorId: 'first' },
    ],
    people: [
      {
        haUserId: 'u_alex',
        haPersonEntityId: 'person.alex',
        haName: 'Alex',
        principalId: 'prn_alex',
        confirmed: true,
      },
      {
        haUserId: 'u_sam',
        haPersonEntityId: 'person.sam',
        haName: 'Sam',
        principalId: 'prn_sam',
        confirmed: true,
      },
    ],
    houseClimateLimits: null,
    houseTempUnit: 'C',
    timeZone: 'Europe/Amsterdam',
    nowMs: NOW,
    ...overrides,
  };
}

const HELPERS: RawHaStoredHelper[] = [
  {
    entityId: 'input_boolean.guest_mode',
    entryId: null,
    kind: 'input_boolean',
    name: 'Guest mode',
    state: 'on',
    attributes: {},
  },
  {
    entityId: 'input_number.target_lux',
    entryId: null,
    kind: 'input_number',
    name: 'Target light',
    state: '300',
    attributes: { min: 0, max: 1000, step: 10, unit_of_measurement: 'lx' },
  },
  {
    entityId: 'input_select.day_night',
    entryId: null,
    kind: 'input_select',
    name: 'Day or night',
    state: 'Night',
    attributes: { options: ['Day', 'Night'] },
  },
  {
    entityId: 'input_select.season',
    entryId: null,
    kind: 'input_select',
    name: 'Season',
    state: 'Winter',
    attributes: { options: ['Spring', 'Summer', 'Winter'] },
  },
  {
    entityId: 'timer.hall_timer',
    entryId: null,
    kind: 'timer',
    name: 'Hall timer',
    state: 'idle',
    attributes: { duration: '0:05:00' },
  },
  { entityId: 'counter.visits', entryId: null, kind: 'counter', name: 'Visits', state: '3', attributes: {} },
];

const SCRIPTS: RawHaStoredScript[] = [
  {
    entityId: 'script.movie_time',
    alias: 'Movie time',
    configReadable: true,
    config: {
      sequence: [
        { action: 'light.turn_off', target: { entity_id: 'light.living_lamp' } },
        { action: 'media_player.turn_on', target: { entity_id: 'media_player.living_tv' } },
      ],
    },
  },
  {
    entityId: 'script.let_guest_in',
    alias: 'Let guest in',
    configReadable: true,
    config: { sequence: [{ service: 'lock.unlock', entity_id: 'lock.front_door' }] },
  },
  {
    entityId: 'script.ping',
    alias: 'Ping',
    configReadable: true,
    config: { sequence: [{ action: 'script.pong' }] },
  },
  {
    entityId: 'script.pong',
    alias: 'Pong',
    configReadable: true,
    config: { sequence: [{ action: 'script.ping' }] },
  },
];

const SCENES: RawHaStoredScene[] = [
  {
    entityId: 'scene.evening',
    haSceneId: '1700000000001',
    name: 'Evening',
    configReadable: true,
    stateEntityIds: ['light.living_lamp'],
    config: {
      id: '1700000000001',
      name: 'Evening',
      entities: { 'light.living_lamp': { state: 'on', brightness: 128 } },
    },
  },
];

/** Entity registry ids as Home Assistant's editor stores them in device triggers, conditions and actions. */
const REGISTRY_IDS: Record<string, string> = {
  '0a1b2c3d4e5f60718293a4b5c6d7e8f9': 'binary_sensor.hall_motion',
  '1b2c3d4e5f60718293a4b5c6d7e8f90a': 'light.living_lamp',
  '2c3d4e5f60718293a4b5c6d7e8f90a1b': 'switch.coffee_maker',
};
const REG_MOTION = '0a1b2c3d4e5f60718293a4b5c6d7e8f9';
const REG_LAMP = '1b2c3d4e5f60718293a4b5c6d7e8f90a';
const REG_COFFEE = '2c3d4e5f60718293a4b5c6d7e8f90a1b';

function automation(id: string, config: Record<string, unknown>, enabled = true): RawHaStoredAutomation {
  return {
    entityId: `automation.${id}`,
    haAutomationId: `ha_${id}`,
    alias: id.replace(/_/g, ' '),
    enabled,
    configReadable: true,
    config: { id: `ha_${id}`, alias: id.replace(/_/g, ' '), ...config },
  };
}

function snapshot(automations: RawHaStoredAutomation[]): HouseHaMigrationSnapshot {
  return {
    haVersion: '2026.11.0',
    readWithAdminToken: true,
    missingParts: [],
    automations,
    scripts: SCRIPTS,
    scenes: SCENES,
    helpers: HELPERS,
    areaNames: { living_room: 'Living room', hall: 'Hall', bedroom: 'Bedroom' },
    areaFloorIds: {},
    areaLabels: {},
    entityNames: {},
    entityAreaIds: {},
    entityLabels: { 'light.living_lamp': ['cosy'], 'light.hall_light': ['cosy'] },
    deviceLabels: {},
    entityRegistryIds: REGISTRY_IDS,
  };
}

function one(config: Record<string, unknown>, context = ctx()) {
  const bundle = translateHaMigrationSnapshot(snapshot([automation('under_test', config)]), context);
  const tr = bundle.automations[0];
  if (!tr) throw new Error('no automation translated');
  return { tr, bundle };
}

function reasonCodes(config: Record<string, unknown>): string[] {
  return one(config).tr.reasons.map((r) => r.code);
}

/** Home Assistant's `if`/`then`/`else` action, built from entries so no object literal carries a `then` key. */
function haIf(conditions: unknown[], thenSteps: unknown[], elseSteps?: unknown[]): Record<string, unknown> {
  return Object.fromEntries([
    ['if', conditions],
    ['then', thenSteps],
    ...(elseSteps ? [['else', elseSteps]] : []),
  ]);
}

const MOTION_TRIGGER = { platform: 'state', entity_id: 'binary_sensor.hall_motion', to: 'on' };
const LAMP_ON = { service: 'light.turn_on', target: { entity_id: 'light.living_lamp' } };
const LAMP_OFF = { service: 'light.turn_off', target: { entity_id: 'light.living_lamp' } };

/** The paths a branch or loop step holds, each with what its steps do (a command, or the step's kind). */
function paths(step: HouseAutomationStep | undefined): Array<[string, string[]]> {
  if (!step) return [];
  return nestedStepLists(step).map((list) => [
    list.key,
    list.steps.map((st) => (st.kind === 'capability' ? st.command.kind : st.kind)),
  ]);
}

describe('Home Assistant triggers', () => {
  it('translates a classic state trigger and light action', () => {
    const { tr } = one({ trigger: MOTION_TRIGGER, action: LAMP_ON });
    expect(tr.status).toBe('can_move');
    expect(tr.haSourceId).toBe('ha_under_test');
    expect(tr.program?.triggers).toEqual([
      { kind: 'state', deviceId: 'hdv_hall_motion', capabilityId: 'hcp_hall_motion', to: 'on' },
    ]);
    expect(tr.program?.steps).toEqual([
      {
        kind: 'capability',
        deviceId: 'hdv_living_lamp',
        capabilityId: 'hcp_living_lamp',
        command: { kind: 'turn_on' },
        onError: 'stop',
        skipUnavailable: true,
      },
    ]);
    expect(tr.program?.mode).toBe('ignore');
  });

  it('reads the plural 2024.10 forms the same way', () => {
    const { tr } = one({
      triggers: [
        { trigger: 'state', entity_id: ['binary_sensor.hall_motion'], to: 'on', for: { minutes: 2 } },
      ],
      conditions: [{ condition: 'state', entity_id: 'light.hall_light', state: 'off' }],
      actions: [
        { action: 'light.turn_on', target: { entity_id: 'light.hall_light' }, data: { brightness_pct: 40 } },
      ],
    });
    expect(tr.status).toBe('can_move');
    expect(tr.program?.triggers[0]).toMatchObject({ kind: 'state', forSeconds: 120 });
    expect(tr.program?.conditions).toEqual([
      { kind: 'state', deviceId: 'hdv_hall_light', capabilityId: 'hcp_hall_light', is: 'off' },
    ]);
    expect(tr.program?.steps[0]).toMatchObject({ command: { kind: 'turn_on', brightness: 40 } });
  });

  it('translates numeric_state with a hold time', () => {
    const { tr } = one({
      trigger: {
        platform: 'numeric_state',
        entity_id: 'sensor.outdoor_temperature',
        below: 3,
        for: '00:10:00',
      },
      action: {
        service: 'climate.set_temperature',
        target: { entity_id: 'climate.bedroom' },
        data: { temperature: 19 },
      },
    });
    expect(tr.status).toBe('can_move');
    expect(tr.program?.triggers[0]).toMatchObject({ kind: 'numeric', below: 3, forSeconds: 600 });
    expect(tr.program?.steps[0]).toMatchObject({ command: { kind: 'set_temperature', temperature: 19 } });
  });

  it('turns a time trigger into a daily schedule in the house time zone', () => {
    const { tr } = one({ trigger: { platform: 'time', at: '07:30:00' }, action: LAMP_ON });
    expect(tr.status).toBe('can_move');
    expect(tr.program?.triggers[0]).toMatchObject({
      kind: 'schedule',
      schedule: { kind: 'cron', expr: '30 7 * * *' },
      timeZone: 'Europe/Amsterdam',
    });
  });

  it('rounds a time with seconds and says so', () => {
    const { tr } = one({ trigger: { platform: 'time', at: '07:30:15' }, action: LAMP_ON });
    expect(tr.status).toBe('can_move_with_changes');
    expect(tr.changes.map((c) => c.code)).toContain('time_seconds_rounded');
  });

  it('keeps a dynamic sensor time in Home Assistant and maps an input_datetime helper time', () => {
    expect(
      reasonCodes({ trigger: { platform: 'time', at: 'sensor.next_alarm' }, action: LAMP_ON }),
    ).toContain('dynamic_time_trigger');
    expect(
      reasonCodes({ trigger: { platform: 'time', at: 'input_datetime.missing_wake_up' }, action: LAMP_ON }),
    ).toContain('unmapped_entity');
  });

  it('turns a minute time_pattern into a cron schedule and refuses seconds', () => {
    const { tr } = one({ trigger: { platform: 'time_pattern', minutes: '/15' }, action: LAMP_ON });
    expect(tr.program?.triggers[0]).toMatchObject({ schedule: { kind: 'cron', expr: '*/15 * * * *' } });
    expect(reasonCodes({ trigger: { platform: 'time_pattern', seconds: '/30' }, action: LAMP_ON })).toContain(
      'sub_minute_time_pattern',
    );
  });

  it('translates a sun trigger with a negative offset', () => {
    const { tr } = one({
      trigger: { platform: 'sun', event: 'sunset', offset: '-00:30:00' },
      action: LAMP_ON,
    });
    expect(tr.program?.triggers[0]).toEqual({ kind: 'sun', event: 'sunset', offsetMinutes: -30 });
  });

  it('turns zone and person triggers into Whombat presence', () => {
    const arrive = one({
      trigger: { platform: 'zone', entity_id: 'person.alex', zone: 'zone.home', event: 'enter' },
      action: LAMP_ON,
    }).tr;
    expect(arrive.status).toBe('can_move_with_changes');
    expect(arrive.program?.triggers[0]).toEqual({ kind: 'presence', event: 'arrives', personId: 'prn_alex' });
    expect(arrive.changes.map((c) => c.code)).toContain('presence_uses_whombat_sharing');

    const leave = one({
      trigger: { platform: 'state', entity_id: 'person.sam', to: 'not_home' },
      action: LAMP_ON,
    }).tr;
    expect(leave.program?.triggers[0]).toEqual({ kind: 'presence', event: 'leaves', personId: 'prn_sam' });

    const empty = one({
      trigger: { platform: 'state', entity_id: 'zone.home', to: '0' },
      action: LAMP_ON,
    }).tr;
    expect(empty.program?.triggers[0]).toEqual({ kind: 'presence', event: 'everyone_away' });
  });

  it('keeps zones other than home and unknown people in Home Assistant', () => {
    expect(
      reasonCodes({
        trigger: { platform: 'zone', entity_id: 'person.alex', zone: 'zone.work', event: 'leave' },
        action: LAMP_ON,
      }),
    ).toContain('non_home_zone');
    expect(
      reasonCodes({ trigger: { platform: 'state', entity_id: 'person.robin', to: 'home' }, action: LAMP_ON }),
    ).toContain('unmapped_person');
  });

  it('maps a timer event to the house helper and keeps custom events in Home Assistant', () => {
    const { tr } = one({
      trigger: {
        platform: 'event',
        event_type: 'timer.finished',
        event_data: { entity_id: 'timer.hall_timer' },
      },
      action: { service: 'light.turn_off', entity_id: 'light.hall_light' },
    });
    expect(tr.changes.map((ch) => ch.code)).toEqual(['helper_copied']);
    expect(tr.program?.triggers[0]).toMatchObject({ kind: 'helper', change: 'timer', event: 'finished' });
    expect(tr.dependencies).toEqual([{ kind: 'helper', haEntityId: 'timer.hall_timer' }]);
    expect(
      reasonCodes({ trigger: { platform: 'event', event_type: 'my_party_started' }, action: LAMP_ON }),
    ).toContain('unsupported_event_trigger');
  });

  it('translates mapped button presses, keeps unmapped ones in Home Assistant, and reads a motion device trigger through its registry id', () => {
    const remote = one({
      trigger: {
        platform: 'device',
        device_id: 'dev_remote',
        domain: 'hue',
        type: 'short_release',
        subtype: 'turn_on',
      },
      action: LAMP_ON,
    }).tr;
    expect(remote.status).toBe('can_move');
    expect(remote.program?.triggers[0]).toMatchObject({
      kind: 'event',
      deviceId: 'hdv_kitchen_remote',
      capabilityId: 'hcp_kitchen_remote',
      eventKind: 'short_release',
    });

    const hueEv = one({
      trigger: {
        platform: 'event',
        event_type: 'hue_event',
        event_data: { device_id: 'dev_remote', subtype: 1, type: 'initial_press' },
      },
      action: LAMP_ON,
    }).tr;
    expect(hueEv.status).toBe('can_move');
    expect(hueEv.program?.triggers[0]).toMatchObject({
      kind: 'event',
      deviceId: 'hdv_kitchen_remote',
      eventKind: 'initial_press',
    });

    expect(
      reasonCodes({
        trigger: {
          platform: 'event',
          event_type: 'shelly.click',
          event_data: { channel: 2 },
        },
        action: LAMP_ON,
      }),
    ).toEqual(['button_press_not_brought_over']);

    const motion = one({
      trigger: {
        platform: 'device',
        device_id: 'dev_motion',
        entity_id: REG_MOTION,
        domain: 'binary_sensor',
        type: 'motion',
      },
      action: LAMP_ON,
    }).tr;
    expect(motion.program?.triggers[0]).toMatchObject({
      kind: 'state',
      deviceId: 'hdv_hall_motion',
      to: 'on',
    });
  });

  it('refuses a device trigger whose registry id is unknown or missing instead of picking a part', () => {
    const base = { platform: 'device', device_id: 'dev_motion', domain: 'binary_sensor', type: 'motion' };
    expect(
      reasonCodes({ trigger: { ...base, entity_id: 'ffffffffffffffffffffffffffffffff' }, action: LAMP_ON }),
    ).toEqual(['unknown_registry_entry']);
    expect(reasonCodes({ trigger: base, action: LAMP_ON })).toEqual(['unmapped_device']);
  });

  it('keeps a time trigger’s weekdays in the schedule', () => {
    const { tr } = one({
      triggers: [{ trigger: 'time', at: '06:30:00', weekday: ['mon', 'tue', 'wed', 'thu', 'fri'] }],
      actions: LAMP_ON,
    });
    expect(tr.status).toBe('can_move');
    expect(tr.program?.triggers[0]).toMatchObject({
      kind: 'schedule',
      schedule: { kind: 'cron', expr: '30 6 * * 1,2,3,4,5' },
    });
    expect(
      reasonCodes({ triggers: [{ trigger: 'time', at: '06:30:00', weekday: 'someday' }], actions: LAMP_ON }),
    ).toContain('unsupported_trigger');
  });

  it('keeps a person trigger naming another zone, and turns home and away into both events', () => {
    expect(
      reasonCodes({
        trigger: { platform: 'state', entity_id: 'person.alex', to: ['home', 'work'] },
        action: LAMP_ON,
      }),
    ).toEqual(['non_home_zone']);
    expect(
      reasonCodes({
        trigger: { platform: 'state', entity_id: 'person.alex', from: 'work', to: 'home' },
        action: LAMP_ON,
      }),
    ).toEqual(['non_home_zone']);
    const both = one({
      trigger: { platform: 'state', entity_id: 'person.alex', to: ['home', 'not_home'] },
      action: LAMP_ON,
    }).tr;
    expect(both.program?.triggers.map((t) => (t.kind === 'presence' ? t.event : t.kind))).toEqual([
      'arrives',
      'leaves',
    ]);
  });

  it('keeps unknown trigger platforms and wildcard state triggers in Home Assistant', () => {
    expect(reasonCodes({ trigger: { platform: 'webhook', webhook_id: 'x' }, action: LAMP_ON })).toContain(
      'unsupported_trigger',
    );
    expect(
      reasonCodes({ trigger: { platform: 'state', entity_id: 'light.hall_light' }, action: LAMP_ON }),
    ).toContain('wildcard_state_trigger');
  });

  it('skips a trigger switched off in Home Assistant', () => {
    const { tr } = one({
      trigger: [MOTION_TRIGGER, { platform: 'sun', event: 'sunrise', enabled: false }],
      action: LAMP_ON,
    });
    expect(tr.program?.triggers).toHaveLength(1);
    const allOff = one({ trigger: [{ ...MOTION_TRIGGER, enabled: false }], action: LAMP_ON }).tr;
    expect(allOff.status).toBe('stays_in_ha');
    expect(allOff.reasons.map((r) => r.code)).toContain('empty_triggers');
  });
});

describe('Home Assistant conditions', () => {
  it('translates simple template comparisons and keeps real templates in Home Assistant', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      condition: [{ condition: 'template', value_template: "{{ is_state('light.hall_light', 'off') }}" }],
      action: LAMP_ON,
    });
    expect(tr.status).not.toBe('stays_in_ha');
    expect(tr.program?.conditions[0]).toMatchObject({ kind: 'state', deviceId: 'hdv_hall_light' });

    expect(
      reasonCodes({
        trigger: MOTION_TRIGGER,
        condition: [
          {
            condition: 'template',
            value_template: '{{ now().hour in [7, 8] and states.light | count > 2 }}',
          },
        ],
        action: LAMP_ON,
      }),
    ).toContain('unsupported_template');
  });

  it('translates time, sun and logical conditions', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      condition: [
        { condition: 'time', after: '22:00:00', before: '06:00:00', weekday: ['mon', 'tue'] },
        { condition: 'sun', after: 'sunset', after_offset: '-01:00:00' },
        {
          condition: 'or',
          conditions: [
            { condition: 'state', entity_id: 'input_boolean.guest_mode', state: 'on' },
            { condition: 'numeric_state', entity_id: 'sensor.outdoor_temperature', below: 10 },
          ],
        },
        { not: [{ condition: 'state', entity_id: 'media_player.living_tv', state: 'playing' }] },
      ],
      action: LAMP_ON,
    });
    expect(tr.changes.map((ch) => ch.code)).toEqual(['helper_copied']);
    const [time, sun, any, not] = tr.program?.conditions ?? [];
    // An overnight window on weekdays becomes two one-sided windows on the same days (Home Assistant checks today).
    expect(time).toEqual({
      kind: 'any',
      conditions: [
        { kind: 'time', after: '22:00', days: [1, 2], timeZone: 'Europe/Amsterdam' },
        { kind: 'time', before: '06:00', days: [1, 2], timeZone: 'Europe/Amsterdam' },
      ],
    });
    expect(sun).toMatchObject({ kind: 'sun', after: 'sunset', afterOffsetMinutes: -60 });
    expect(any).toMatchObject({ kind: 'any' });
    expect(not).toMatchObject({ kind: 'not' });
  });

  it('needs every person home for a zone condition naming several people', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      condition: { condition: 'zone', entity_id: ['person.alex', 'person.sam'], zone: 'zone.home' },
      action: LAMP_ON,
    });
    expect(tr.program?.conditions[0]).toMatchObject({ kind: 'all' });
  });

  it('translates trigger-id conditions into House trigger conditions', () => {
    const { tr } = one({
      trigger: { ...MOTION_TRIGGER, id: 'motion' },
      condition: { condition: 'trigger', id: 'motion' },
      action: LAMP_ON,
    });
    expect(tr.status).toBe('can_move');
    expect(tr.program?.triggers[0]?.id).toBe('motion');
    expect(tr.program?.conditions).toEqual([{ kind: 'trigger', ids: ['motion'] }]);
  });

  it('leaves out a condition switched off in Home Assistant', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      condition: [{ condition: 'state', entity_id: 'light.hall_light', state: 'off', enabled: false }],
      action: LAMP_ON,
    });
    expect(tr.status).toBe('can_move');
    expect(tr.program?.conditions).toEqual([]);
  });

  it('keeps an or whose every branch is switched off in Home Assistant', () => {
    expect(
      reasonCodes({
        trigger: MOTION_TRIGGER,
        condition: {
          condition: 'or',
          conditions: [{ condition: 'state', entity_id: 'light.hall_light', state: 'off', enabled: false }],
        },
        action: LAMP_ON,
      }),
    ).toContain('unsupported_condition');
  });
});

describe('Home Assistant actions', () => {
  it('turns delays into waits and lifts a leading condition', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      action: [
        { condition: 'state', entity_id: 'input_boolean.guest_mode', state: 'off' },
        LAMP_ON,
        { delay: { minutes: 5 } },
        { service: 'light.turn_off', target: { entity_id: 'light.living_lamp' } },
      ],
    });
    expect(tr.changes.map((ch) => ch.code)).toEqual(['helper_copied']);
    expect(tr.program?.conditions[0]).toMatchObject({ kind: 'helper', check: 'mode', is: false });
    expect(tr.program?.steps.map((s) => s.kind)).toEqual(['capability', 'wait', 'capability']);
    expect(tr.program?.steps[1]).toEqual({ kind: 'wait', seconds: 300 });
  });

  it('turns a check between actions into a condition step that ends the automation quietly', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      action: [LAMP_ON, { condition: 'state', entity_id: 'light.hall_light', state: 'on' }, LAMP_ON],
    });
    expect(tr.reasons).toEqual([]);
    expect(tr.program?.steps.map((s) => s.kind)).toEqual(['capability', 'condition', 'capability']);
    expect(tr.program?.steps[1]).toMatchObject({
      conditions: [{ kind: 'state', deviceId: 'hdv_hall_light', is: 'on' }],
    });
  });

  it('flattens a lone if without else and brings if/else over as a branch', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      action: [haIf([{ condition: 'state', entity_id: 'light.hall_light', state: 'off' }], [LAMP_ON])],
    });
    expect(tr.status).toBe('can_move_with_changes');
    expect(tr.changes.map((c) => c.code)).toContain('single_branch_flattened');
    expect(tr.program?.conditions).toHaveLength(1);

    const both = one({
      trigger: MOTION_TRIGGER,
      action: [
        haIf([{ condition: 'state', entity_id: 'light.hall_light', state: 'off' }], [LAMP_ON], [LAMP_OFF]),
      ],
    }).tr;
    expect(both.reasons).toEqual([]);
    expect(both.program?.conditions).toEqual([]);
    const step = both.program?.steps[0];
    expect(step).toMatchObject({
      kind: 'if',
      conditions: [{ kind: 'state', deviceId: 'hdv_hall_light', is: 'off' }],
    });
    expect(paths(step)).toEqual([
      ['then', ['turn_on']],
      ['else', ['turn_off']],
    ]);
  });

  it('keeps a wait on a template, stop and variables in Home Assistant', () => {
    expect(
      reasonCodes({ trigger: MOTION_TRIGGER, action: [{ wait_template: '{{ true }}' }, LAMP_ON] }),
    ).toContain('unsupported_action_wait_template');
    expect(reasonCodes({ trigger: MOTION_TRIGGER, action: [LAMP_ON, { stop: 'done' }] })).toContain(
      'unsupported_action_stop',
    );
    expect(reasonCodes({ trigger: MOTION_TRIGGER, action: [{ variables: { a: 1 } }, LAMP_ON] })).toContain(
      'unsupported_action_variables',
    );
  });

  it('repeats a number of times, and while or until a check holds with a round limit', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      action: {
        repeat: {
          count: 3,
          sequence: [{ service: 'light.toggle', entity_id: 'light.hall_light' }, { delay: 1 }],
        },
      },
    });
    expect(tr.status).toBe('can_move');
    expect(tr.program?.steps).toEqual([
      {
        kind: 'repeat',
        count: 3,
        steps: [expect.objectContaining({ kind: 'capability' }), { kind: 'wait', seconds: 1 }],
      },
    ]);
    const whileOn = one({
      trigger: MOTION_TRIGGER,
      action: {
        repeat: {
          while: [{ condition: 'state', entity_id: 'light.hall_light', state: 'on' }],
          sequence: [LAMP_ON, { delay: 5 }],
        },
      },
    }).tr;
    expect(whileOn.status).toBe('can_move_with_changes');
    expect(whileOn.changes.map((ch) => ch.code)).toEqual(['repeat_rounds_limited']);
    expect(whileOn.program?.steps[0]).toMatchObject({
      kind: 'repeat',
      while: [{ kind: 'state', deviceId: 'hdv_hall_light', is: 'on' }],
    });
    const until = one({
      trigger: MOTION_TRIGGER,
      action: {
        repeat: { until: "{{ is_state('light.hall_light', 'off') }}", sequence: [LAMP_ON, { delay: 5 }] },
      },
    }).tr;
    expect(until.program?.steps[0]).toMatchObject({
      kind: 'repeat',
      until: [{ kind: 'state', deviceId: 'hdv_hall_light', is: 'off' }],
    });
  });

  it('serialises parallel actions without waits and refuses those with waits', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      action: { parallel: [LAMP_ON, { service: 'light.turn_on', entity_id: 'light.hall_light' }] },
    });
    expect(tr.changes.map((c) => c.code)).toContain('parallel_serialized');
    expect(tr.program?.steps).toHaveLength(2);
    expect(
      reasonCodes({
        trigger: MOTION_TRIGGER,
        action: { parallel: [{ sequence: [{ delay: 5 }, LAMP_ON] }, LAMP_ON] },
      }),
    ).toContain('unsupported_action_parallel_with_wait');
  });

  it('translates covers, climate, media and notify calls', () => {
    const { tr } = one({
      trigger: { platform: 'sun', event: 'sunrise' },
      action: [
        {
          action: 'cover.set_cover_position',
          target: { entity_id: 'cover.bedroom_blind' },
          data: { position: 60 },
        },
        { action: 'media_player.turn_off', target: { entity_id: 'media_player.living_tv' } },
        { action: 'notify.mobile_app_phone', data: { title: 'Morning', message: 'The blinds are open.' } },
      ],
    });
    expect(tr.status).toBe('can_move_with_changes');
    expect(tr.program?.steps[0]).toMatchObject({ command: { kind: 'set_cover', position: 60 } });
    expect(tr.program?.steps[1]).toMatchObject({ command: { kind: 'turn_off' } });
    expect(tr.program?.steps[2]).toMatchObject({ kind: 'notify', title: 'Morning' });
    expect(tr.changes.map((c) => c.code)).toContain('notify_routed_to_house_alerts');
  });

  it('keeps services the house has no action for in Home Assistant', () => {
    expect(
      reasonCodes({
        trigger: MOTION_TRIGGER,
        action: { action: 'media_player.shuffle_set', entity_id: 'media_player.living_tv' },
      }),
    ).toContain('unsupported_service');
    expect(
      reasonCodes({ trigger: MOTION_TRIGGER, action: { action: 'tts.speak', data: { message: 'hi' } } }),
    ).toContain('unsupported_service');
    expect(
      reasonCodes({
        trigger: MOTION_TRIGGER,
        action: { action: 'homeassistant.turn_on', entity_id: 'input_number.target_lux' },
      }),
    ).toContain('unsupported_service');
  });

  it('expands an area target into the room’s lights and says so', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      action: { action: 'light.turn_off', target: { area_id: 'living_room' } },
    });
    expect(tr.status).toBe('can_move_with_changes');
    expect(tr.changes).toEqual([expect.objectContaining({ code: 'area_target_expanded', count: 1 })]);
    expect(tr.program?.steps[0]).toMatchObject({ deviceId: 'hdv_living_lamp' });
  });

  it('skips an action switched off in Home Assistant', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      action: [LAMP_ON, { service: 'lock.unlock', entity_id: 'lock.front_door', enabled: false }],
    });
    expect(tr.status).toBe('can_move');
    expect(tr.program?.steps).toHaveLength(1);
  });

  it('works helpers, scripts and scenes through their Whombat copies', () => {
    const { tr } = one({
      trigger: { platform: 'state', entity_id: 'input_select.day_night', to: 'Night' },
      action: [
        { action: 'input_boolean.turn_off', target: { entity_id: 'input_boolean.guest_mode' } },
        {
          action: 'input_number.set_value',
          target: { entity_id: 'input_number.target_lux' },
          data: { value: 120 },
        },
        { action: 'timer.start', target: { entity_id: 'timer.hall_timer' }, data: { duration: '00:02:00' } },
        { action: 'script.movie_time' },
        { scene: 'scene.evening' },
      ],
    });
    expect(new Set(tr.changes.map((ch) => ch.code))).toEqual(new Set(['helper_copied']));
    expect(tr.changes).toHaveLength(4);
    expect(tr.program?.triggers[0]).toMatchObject({ kind: 'helper', change: 'mode', to: true });
    expect(tr.program?.steps.map((s) => s.kind)).toEqual(['helper', 'helper', 'helper', 'sequence', 'scene']);
    expect(tr.dependencies.map((d) => `${d.kind}:${d.haEntityId}`).sort()).toEqual([
      'helper:input_boolean.guest_mode',
      'helper:input_number.target_lux',
      'helper:input_select.day_night',
      'helper:timer.hall_timer',
      'scene:scene.evening',
      'script:script.movie_time',
    ]);
  });

  it('keeps blueprints, unreadable configs and unknown entities in Home Assistant', () => {
    expect(reasonCodes({ use_blueprint: { path: 'motion_light.yaml', input: {} } })).toContain(
      'blueprint_not_expandable',
    );
    expect(
      reasonCodes({
        trigger: MOTION_TRIGGER,
        action: { service: 'light.turn_on', entity_id: 'light.attic' },
      }),
    ).toContain('unmapped_entity');
    const unreadable = translateHaMigrationSnapshot(
      snapshot([{ ...automation('x', {}), configReadable: false, config: null }]),
      ctx(),
    ).automations[0];
    expect(unreadable?.reasons.map((r) => r.code)).toEqual(['config_unreadable']);
  });

  it('simplifies queued and parallel modes and says so', () => {
    const { tr } = one({ mode: 'queued', trigger: MOTION_TRIGGER, action: LAMP_ON });
    expect(tr.program?.mode).toBe('ignore');
    expect(tr.changes).toEqual([expect.objectContaining({ code: 'mode_simplified', from: 'queued' })]);
    expect(one({ mode: 'restart', trigger: MOTION_TRIGGER, action: LAMP_ON }).tr.program?.mode).toBe(
      'restart',
    );
  });
});

describe('the safety allowlist', () => {
  function refusal(action: Record<string, unknown>, trigger: Record<string, unknown> = MOTION_TRIGGER) {
    const { tr } = one({ trigger, action });
    expect(tr.status).toBe('stays_in_ha');
    expect(tr.program).toBeNull();
    const r = tr.reasons.find((x) => x.code === 'allowlist_refused');
    return r?.allowlistCode;
  }

  it('never brings over an automation that unlocks a door', () => {
    expect(refusal({ service: 'lock.unlock', entity_id: 'lock.front_door' })).toBe('unlock_not_allowed');
    expect(refusal({ action: 'lock.open', target: { entity_id: 'lock.front_door' } })).toBe(
      'unlock_not_allowed',
    );
  });

  it('never brings over one that opens or closes a garage door', () => {
    expect(refusal({ service: 'cover.open_cover', entity_id: 'cover.garage_door' })).toBe('door_not_allowed');
    expect(refusal({ service: 'cover.close_cover', entity_id: 'cover.garage_door' })).toBe(
      'door_not_allowed',
    );
  });

  it('brings over arming and disarming an alarm without a code, and locking', () => {
    const disarm = one({
      trigger: MOTION_TRIGGER,
      action: { service: 'alarm_control_panel.alarm_disarm', entity_id: 'alarm_control_panel.home_alarm' },
    }).tr;
    expect(disarm.status).toBe('can_move');
    expect(disarm.program?.steps[0]).toMatchObject({
      kind: 'capability',
      deviceId: 'hdv_home_alarm',
      command: { kind: 'door', command: 'disarm' },
    });
    expect(
      one({ trigger: MOTION_TRIGGER, action: { service: 'lock.lock', entity_id: 'lock.front_door' } }).tr
        .status,
    ).toBe('can_move');
    expect(
      one({
        trigger: MOTION_TRIGGER,
        action: {
          service: 'alarm_control_panel.alarm_arm_away',
          entity_id: 'alarm_control_panel.home_alarm',
        },
      }).tr.status,
    ).toBe('can_move');
  });

  it('refuses switches the owner keeps, climate mode changes and sirens outside an alarm', () => {
    expect(refusal({ service: 'switch.turn_on', entity_id: 'switch.mystery' })).toBeDefined();
    expect(
      refusal({ service: 'climate.set_hvac_mode', entity_id: 'climate.bedroom', data: { hvac_mode: 'off' } }),
    ).toBe('climate_mode_not_allowed');
    expect(refusal({ service: 'siren.turn_on', entity_id: 'siren.hall_siren' })).toBeDefined();
  });

  it('names the House device a refusal is about, so the owner can mark it where the reason shows', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      action: { service: 'switch.turn_on', entity_id: 'switch.mystery' },
    });
    expect(tr.reasons.find((r) => r.code === 'allowlist_refused')).toMatchObject({
      allowlistCode: 'owner_only_capability',
      deviceId: 'hdv_mystery_switch',
      entityId: 'switch.mystery',
    });
  });

  it('brings over an automation that switches a switch nobody marked', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      action: { service: 'switch.turn_on', entity_id: 'switch.pond_pump' },
    });
    expect(tr.reasons.map((r) => r.code)).not.toContain('allowlist_refused');
    expect(tr.program).not.toBeNull();
  });

  it('keeps an automation calling a script that unlocks in Home Assistant', () => {
    const { tr, bundle } = one({ trigger: MOTION_TRIGGER, action: { service: 'script.let_guest_in' } });
    expect(bundle.scriptByEntityId.get('script.let_guest_in')?.reasons[0]).toMatchObject({
      code: 'allowlist_refused',
      allowlistCode: 'unlock_not_allowed',
    });
    expect(tr.status).toBe('stays_in_ha');
    expect(tr.reasons.map((r) => r.code)).toContain('dependency_stays_in_ha');
  });

  it('refuses a Home Assistant script Whombat doesn’t know', () => {
    expect(refusal({ service: 'script.turn_on', target: { entity_id: 'script.not_read' } })).toBe(
      'ha_scene_or_script_not_allowed',
    );
  });
});

describe('scripts, scenes and helpers', () => {
  const bundle = translateHaMigrationSnapshot(snapshot([]), ctx());

  it('turns a script into a named sequence', () => {
    const s = bundle.scriptByEntityId.get('script.movie_time');
    expect(s?.status).toBe('can_move');
    expect(s?.sequence?.name).toBe('Movie time');
    expect(s?.sequence?.steps).toHaveLength(2);
  });

  it('keeps scripts that call each other in a loop in Home Assistant', () => {
    expect(bundle.scriptByEntityId.get('script.ping')?.status).toBe('stays_in_ha');
    expect(bundle.scriptByEntityId.get('script.pong')?.status).toBe('stays_in_ha');
  });

  it('turns a scene into a Whombat scene', () => {
    const sc = bundle.sceneByEntityId.get('scene.evening');
    expect(sc?.status).not.toBe('stays_in_ha');
    expect(sc?.scene?.actions[0]).toMatchObject({
      deviceId: 'hdv_living_lamp',
      command: { kind: 'turn_on' },
    });
  });

  it('brings helpers over with their current value', () => {
    const guest = bundle.helperByEntityId.get('input_boolean.guest_mode');
    expect(guest?.definition).toMatchObject({ kind: 'mode', initial: true });
    expect(guest?.initialState).toMatchObject({ kind: 'mode', on: true });

    const lux = bundle.helperByEntityId.get('input_number.target_lux');
    expect(lux?.definition).toMatchObject({
      kind: 'number',
      min: 0,
      max: 1000,
      step: 10,
      unit: 'lx',
      initial: 300,
    });
    expect(lux?.summary.helperCurrent).toEqual({ kind: 'number', value: 300, unit: 'lx' });

    const dayNight = bundle.helperByEntityId.get('input_select.day_night');
    expect(dayNight?.status).toBe('can_move_with_changes');
    expect(dayNight?.selectOptionMap).toEqual({ off: 'Day', on: 'Night', first: 'Day' });
    expect(dayNight?.initialState).toMatchObject({ kind: 'mode', on: true });

    const timer = bundle.helperByEntityId.get('timer.hall_timer');
    expect(timer?.definition).toMatchObject({ kind: 'timer', defaultDurationSeconds: 300 });

    const season = bundle.helperByEntityId.get('input_select.season');
    expect(season?.status).toBe('can_move_with_changes');
    expect(season?.definition).toMatchObject({
      kind: 'select',
      options: ['Spring', 'Summer', 'Winter'],
    });
    const visits = bundle.helperByEntityId.get('counter.visits');
    expect(visits?.status).toBe('can_move_with_changes');
    expect(visits?.definition).toMatchObject({ kind: 'number', step: 1 });
  });
});

describe('the proposal', () => {
  const automations = [
    automation('hall_motion_light', { trigger: MOTION_TRIGGER, action: LAMP_ON }),
    automation('queued_light', { mode: 'queued', trigger: MOTION_TRIGGER, action: LAMP_ON }),
    automation('open_for_guests', {
      trigger: MOTION_TRIGGER,
      action: { service: 'lock.unlock', entity_id: 'lock.front_door' },
    }),
  ];

  it('counts what can move, with changes, and what stays', () => {
    const res = projectHouseHaProposal(snapshot(automations), ctx(), [], { kind: 'automation' });
    expect(res.counts?.automations).toMatchObject({
      canMove: 1,
      canMoveWithChanges: 1,
      staysInHa: 1,
      total: 3,
    });
    expect(res.items.map((i) => i.status)).toEqual(['can_move', 'can_move_with_changes', 'stays_in_ha']);
    const stays = res.items.find((i) => i.status === 'stays_in_ha');
    expect(stays?.topReasonCode).toBe('allowlist_refused');
    expect(stays?.topAllowlistCode).toBe('unlock_not_allowed');
  });

  it('filters by status and pages with a cursor', () => {
    const res = projectHouseHaProposal(snapshot(automations), ctx(), [], {
      status: 'stays_in_ha',
      kind: 'automation',
    });
    expect(res.items).toHaveLength(1);
    const page1 = projectHouseHaProposal(snapshot(automations), ctx(), [], { kind: 'automation', limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = projectHouseHaProposal(snapshot(automations), ctx(), [], {
      kind: 'automation',
      limit: 2,
      cursor: page1.nextCursor,
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
  });

  it('keeps a page of many automations under the byte budget', () => {
    const many = Array.from({ length: 200 }, (_, i) =>
      automation(`light_${i}_${'x'.repeat(60)}`, {
        trigger: MOTION_TRIGGER,
        action: [LAMP_ON, LAMP_ON, LAMP_ON],
      }),
    );
    const res = projectHouseHaProposal(snapshot(many), ctx(), [], { limit: 50 });
    expect(JSON.stringify(res.items).length + JSON.stringify(res.counts).length).toBeLessThan(48 * 1024);
    expect(res.nextCursor).not.toBeNull();
  });

  it('shows one automation’s full translation on its page', () => {
    const detail = projectHouseHaProposalDetail(
      snapshot(automations),
      ctx(),
      [],
      'automation',
      'automation.queued_light',
    );
    expect(detail?.program?.mode).toBe('ignore');
    expect(detail?.changes.map((c) => c.code)).toEqual(['mode_simplified']);
    expect(detail?.summary.steps[0]).toMatchObject({ kind: 'capability', command: { kind: 'turn_on' } });
  });

  it('keeps the Whombat ids of items already brought over', () => {
    const imported = {
      whombatId: 'hhp_kept',
      itemKind: 'helper' as const,
      haEntityId: 'input_boolean.guest_mode',
      haSourceId: null,
      name: 'Guest mode',
      enabled: false,
      revision: 1,
      haStillEnabled: false,
      bothOn: false,
      bothOnSince: null,
      haSwitchedOffAt: null,
      importedAt: new Date(NOW).toISOString(),
      updatedAt: new Date(NOW).toISOString(),
    };
    const detail = projectHouseHaProposalDetail(
      snapshot([]),
      ctx(),
      [imported],
      'helper',
      'input_boolean.guest_mode',
    );
    expect(detail?.helper?.definition.id).toBe('hhp_kept');
    expect(detail?.imported?.whombatId).toBe('hhp_kept');
  });
});

describe('what would behave differently in Whombat is refused or named', () => {
  const MOTION_ON = { trigger: 'state', entity_id: 'binary_sensor.hall_motion', to: 'on' };
  const LAMP = { action: 'light.turn_on', target: { entity_id: 'light.living_lamp' } };

  it('acts on the relay a device action names by registry id, and never guesses one', () => {
    const named = one({
      triggers: [MOTION_ON],
      actions: [{ device_id: 'dev_kitchen', entity_id: REG_COFFEE, domain: 'switch', type: 'turn_on' }],
    }).tr;
    expect(named.program?.steps[0]).toMatchObject({
      deviceId: 'hdv_coffee_maker',
      command: { kind: 'turn_on' },
    });
    expect(
      reasonCodes({
        triggers: [MOTION_ON],
        actions: [
          {
            device_id: 'dev_lamp',
            entity_id: 'abababababababababababababababab',
            domain: 'light',
            type: 'turn_on',
          },
        ],
      }),
    ).toEqual(['unknown_registry_entry']);
    expect(
      reasonCodes({
        triggers: [MOTION_ON],
        actions: [{ device_id: 'dev_lamp', domain: 'light', type: 'turn_on' }],
      }),
    ).toEqual(['unmapped_device']);
    // A setting Whombat can't carry over keeps a device action in Home Assistant too.
    expect(
      reasonCodes({
        triggers: [MOTION_ON],
        actions: [
          { device_id: 'dev_lamp', entity_id: REG_LAMP, domain: 'light', type: 'turn_on', flash: 'long' },
        ],
      }),
    ).toEqual(['unsupported_service_option']);
  });

  it('refuses settings it would drop and names a transition it leaves out', () => {
    const refused = (action: Record<string, unknown>) =>
      one({ triggers: [MOTION_ON], actions: [action] }).tr.reasons.map((r) => `${r.code}:${r.detail ?? ''}`);
    expect(refused({ ...LAMP, data: { rgbww_color: [255, 0, 0, 80, 40] } })).toEqual([
      'unsupported_service_option:rgbww_color',
    ]);
    expect(refused({ ...LAMP, data: { profile: 'relax' } })).toEqual(['unsupported_service_option:profile']);
    expect(
      refused({
        action: 'switch.turn_on',
        target: { entity_id: 'switch.coffee_maker' },
        data: { percentage: 40 },
      }),
    ).toEqual(['unsupported_service_option:percentage']);
    expect(
      refused({ action: 'siren.turn_on', target: { entity_id: 'siren.hall_siren' }, data: { tone: 'fire' } }),
    ).toEqual(['unsupported_service_option:tone']);

    const fade = one({
      triggers: [MOTION_ON],
      actions: [
        { action: 'light.turn_off', target: { entity_id: 'light.living_lamp' }, data: { transition: 5 } },
      ],
    }).tr;
    expect(fade.status).toBe('can_move_with_changes');
    expect(fade.changes.map((ch) => ch.code)).toEqual(['light_transition_omitted']);
    const scene = one({
      triggers: [MOTION_ON],
      actions: [{ action: 'scene.turn_on', target: { entity_id: 'scene.evening' }, data: { transition: 3 } }],
    }).tr;
    expect(scene.changes.map((ch) => ch.code)).toEqual(['light_transition_omitted']);
  });

  it('keeps a device condition’s hold time', () => {
    const { tr } = one({
      triggers: [{ trigger: 'state', entity_id: 'binary_sensor.hall_motion', to: 'off' }],
      conditions: [
        {
          condition: 'device',
          device_id: 'dev_motion',
          entity_id: REG_MOTION,
          domain: 'binary_sensor',
          type: 'is_no_motion',
          for: { minutes: 10 },
        },
      ],
      actions: [{ action: 'light.turn_off', target: { entity_id: 'light.living_lamp' } }],
    });
    expect(tr.program?.conditions[0]).toEqual({
      kind: 'state',
      deviceId: 'hdv_hall_motion',
      capabilityId: 'hcp_hall_motion',
      is: 'off',
      forSeconds: 600,
    });
  });

  it('lifts a check from a nested block only when that block is the whole automation', () => {
    const nested = { sequence: [{ condition: 'state', entity_id: 'light.hall_light', state: 'off' }, LAMP] };
    // Elsewhere the check ends only its block in Home Assistant: the rest of the block runs only when it holds.
    const before = one({ triggers: [MOTION_ON], actions: [nested, LAMP] }).tr;
    expect(before.reasons).toEqual([]);
    expect(before.program?.conditions).toEqual([]);
    expect(before.program?.steps.map((st) => st.kind)).toEqual(['if', 'capability']);
    expect(paths(before.program?.steps[0])).toEqual([['then', ['turn_on']]]);
    const only = one({ triggers: [MOTION_ON], actions: [nested] }).tr;
    expect(only.status).toBe('can_move');
    expect(only.program?.conditions[0]).toMatchObject({
      kind: 'state',
      deviceId: 'hdv_hall_light',
      is: 'off',
    });
  });

  it('checks the weekday of an overnight window the way Home Assistant does', () => {
    const { tr } = one({
      triggers: [MOTION_ON],
      conditions: [{ condition: 'time', after: '22:00:00', before: '06:00:00', weekday: ['fri', 'sat'] }],
      actions: [LAMP],
    });
    const cond = tr.program?.conditions[0] as HouseAutomationCondition;
    const at = (iso: string) =>
      evaluateHouseCondition(cond, {
        nowMs: Date.parse(iso),
        spot: null,
        presence: new Map(),
        getCapabilityState: () => undefined,
        getHelperState: () => undefined,
      });
    // Home Assistant: inside the window and today is Friday or Saturday (Amsterdam is UTC+1 in December).
    expect(at('2026-12-04T22:00:00Z')).toBe(true); // Friday 23:00
    expect(at('2026-12-04T02:00:00Z')).toBe(true); // Friday 03:00
    expect(at('2026-12-05T02:00:00Z')).toBe(true); // Saturday 03:00
    expect(at('2026-12-06T02:00:00Z')).toBe(false); // Sunday 03:00
    expect(at('2026-12-03T22:00:00Z')).toBe(false); // Thursday 23:00
    expect(at('2026-12-04T12:00:00Z')).toBe(false); // Friday 13:00
    expect(
      reasonCodes({
        triggers: [MOTION_ON],
        conditions: [{ condition: 'time', after: '06:00', before: '06:00' }],
        actions: [LAMP],
      }),
    ).toEqual(['unsupported_condition']);
  });

  it('warns that Home Assistant turns an original with initial_state back on', () => {
    const { tr } = one({ initial_state: true, triggers: [MOTION_ON], actions: [LAMP] });
    expect(tr.status).toBe('can_move_with_changes');
    expect(tr.changes.map((ch) => ch.code)).toEqual(['ha_turns_it_back_on']);
  });

  it('names a helper copy on the helper, with what stays in Home Assistant using it', () => {
    const bundle = translateHaMigrationSnapshot(
      snapshot([
        automation('guest_lamp', {
          triggers: [{ trigger: 'state', entity_id: 'input_boolean.guest_mode', to: 'on' }],
          actions: [LAMP],
        }),
        automation('guest_unlock', {
          triggers: [{ trigger: 'state', entity_id: 'input_boolean.guest_mode', to: 'on' }],
          actions: [{ action: 'lock.unlock', target: { entity_id: 'lock.front_door' } }],
        }),
      ]),
      ctx(),
    );
    const guest = bundle.helperByEntityId.get('input_boolean.guest_mode');
    expect(guest?.status).toBe('can_move_with_changes');
    expect(guest?.changes).toEqual([
      expect.objectContaining({ code: 'helper_copied', names: ['guest unlock'] }),
    ]);
    const lamp = bundle.automationByEntityId.get('automation.guest_lamp');
    expect(lamp?.changes).toEqual([
      expect.objectContaining({ code: 'helper_copied', targetName: 'Guest mode' }),
    ]);
  });

  it('stops at a failure unless Home Assistant goes on, and refuses that on a whole block', () => {
    const steps = one({
      triggers: [MOTION_ON],
      actions: [LAMP, { ...LAMP, continue_on_error: true }, { scene: 'scene.evening' }],
    }).tr.program?.steps;
    expect(steps?.map((st) => ('onError' in st ? st.onError : null))).toEqual(['stop', 'continue', 'stop']);
    expect(steps?.every((st) => 'skipUnavailable' in st && st.skipUnavailable === true)).toBe(true);
    expect(
      reasonCodes({ triggers: [MOTION_ON], actions: [{ sequence: [LAMP, LAMP], continue_on_error: true }] }),
    ).toEqual(['unsupported_action']);
  });

  it('runs a started script in line only when nothing after it would wait for it or stop with it', () => {
    const script = (slug: string, alias: string, sequence: unknown[]): RawHaStoredScript => ({
      entityId: `script.${slug}`,
      alias,
      configReadable: true,
      config: { sequence },
    });
    const TV_OFF = { action: 'media_player.turn_off', target: { entity_id: 'media_player.living_tv' } };
    const extra = [
      script('slow_fade', 'Slow fade', [
        LAMP,
        { delay: { minutes: 1 } },
        { action: 'light.turn_off', target: LAMP.target },
      ]),
      script('tv_off', 'TV off', [TV_OFF]),
      script('tv_off_anyway', 'TV off anyway', [{ ...TV_OFF, continue_on_error: true }]),
    ];
    const translate = (actions: unknown[]) => {
      const snap = snapshot([automation('under_test', { triggers: [MOTION_ON], actions })]);
      return translateHaMigrationSnapshot({ ...snap, scripts: [...SCRIPTS, ...extra] }, ctx()).automations[0];
    };
    const start = (slug: string) => ({ action: 'script.turn_on', target: { entity_id: `script.${slug}` } });
    expect(translate([start('slow_fade'), LAMP])?.reasons.map((r) => r.code)).toEqual(['script_start_waits']);
    // Good night: in Home Assistant the lamp goes off even when the TV fails; Whombat would stop the whole run there.
    const goodNight = translate([start('tv_off'), { action: 'light.turn_off', target: LAMP.target }]);
    expect(goodNight?.reasons).toEqual([
      expect.objectContaining({
        code: 'script_start_can_stop',
        entityId: 'script.tv_off',
        targetName: 'TV off',
      }),
    ]);
    expect(goodNight?.program).toBeNull();
    const last = translate([LAMP, start('tv_off')]);
    expect(last?.changes.map((ch) => ch.code)).toEqual(['script_started_in_line']);
    expect(last?.program?.steps[1]).toMatchObject({ kind: 'sequence', onError: 'continue' });
    const quick = translate([start('tv_off_anyway'), LAMP]);
    expect(quick?.reasons).toEqual([]);
    expect(quick?.changes.map((ch) => ch.code)).toEqual(['script_started_in_line']);
  });

  it('selects an option by its place in the list', () => {
    const steps = (service: string) =>
      one({
        triggers: [MOTION_ON],
        actions: [{ action: service, target: { entity_id: 'input_select.day_night' } }],
      }).tr.program?.steps[0];
    // Day or night: Day is first and is the “off” side; Night is last.
    expect(steps('input_select.select_first')).toMatchObject({ operation: { op: 'mode_off' } });
    expect(steps('input_select.select_last')).toMatchObject({ operation: { op: 'mode_on' } });
    expect(
      reasonCodes({
        triggers: [MOTION_ON],
        actions: [
          {
            action: 'input_select.select_next',
            target: { entity_id: 'input_select.day_night' },
            data: { cycle: false },
          },
        ],
      }),
    ).toEqual(['unsupported_service']);
  });

  it('takes a numeric template only when it means the same as Whombat’s check', () => {
    const withTemplate = (value_template: string) =>
      one({ triggers: [MOTION_ON], conditions: [{ condition: 'template', value_template }], actions: [LAMP] })
        .tr;
    const above = withTemplate("{{ states('sensor.outdoor_temperature') | float(0) > 25 }}");
    expect(above.program?.conditions[0]).toMatchObject({ kind: 'numeric', above: 25 });
    for (const refused of [
      "{{ states('sensor.outdoor_temperature') | float(0) < 5 }}",
      "{{ states('sensor.outdoor_temperature') | int > -5 }}",
      "{{ states('sensor.outdoor_temperature') | int > 25.5 }}",
      "{{ states('sensor.outdoor_temperature') | int(30) > 25 }}",
      "{{ states('sensor.outdoor_temperature') > 25 }}",
    ]) {
      expect(
        withTemplate(refused).reasons.map((r) => r.code),
        refused,
      ).toEqual(['unsupported_template']);
    }
    expect(
      withTemplate("{{ state_attr('climate.bedroom', 'current_temperature') > 18 }}").program?.conditions[0],
    ).toMatchObject({ kind: 'numeric', above: 18 });
  });

  it('keeps a dim light on and names a brightness Whombat rounds', () => {
    const turnOn = (data: Record<string, unknown>) =>
      one({ triggers: [MOTION_ON], actions: [{ ...LAMP, data }] }).tr;
    const dim = turnOn({ brightness: 1 });
    expect(dim.program?.steps[0]).toMatchObject({ command: { kind: 'turn_on', brightness: 1 } });
    expect(dim.changes).toContainEqual(
      expect.objectContaining({
        code: 'brightness_rounded',
        entityId: 'light.living_lamp',
        from: '1/255',
        to: '1 %',
      }),
    );
    // 128 of 255 is what Home Assistant sets for 50 %, so nothing changes.
    const half = turnOn({ brightness: 128 });
    expect(half.program?.steps[0]).toMatchObject({ command: { brightness: 50 } });
    expect(half.changes.map((ch) => ch.code)).not.toContain('brightness_rounded');
    expect(turnOn({ brightness_pct: 0.4 }).program?.steps[0]).toMatchObject({ command: { brightness: 1 } });
    const refused: Array<[Record<string, unknown>, string]> = [
      [{ brightness_pct: 150 }, 'brightness_pct'],
      [{ color_temp_kelvin: 500 }, 'color_temp_kelvin'],
      [{ rgb_color: [255, 0] }, 'rgb_color'],
      [{ rgb_color: [300, 0, 0] }, 'rgb_color'],
      [{ rgb_color: [255, 0, 0], color_temp_kelvin: 2700 }, 'color'],
    ];
    for (const [data, detail] of refused) {
      expect(turnOn(data).reasons, JSON.stringify(data)).toContainEqual(
        expect.objectContaining({ code: 'unsupported_service_option', detail }),
      );
    }
    const scene = translateHaMigrationSnapshot(
      {
        ...snapshot([]),
        scenes: [
          {
            entityId: 'scene.night_light',
            haSceneId: '1700000000002',
            name: 'Night light',
            configReadable: true,
            stateEntityIds: ['light.hall_light'],
            config: {
              id: '1700000000002',
              name: 'Night light',
              entities: { 'light.hall_light': { state: 'on', brightness: 1 } },
            },
          },
        ],
      },
      ctx(),
    ).scenes[0];
    expect(scene?.scene?.actions[0]).toMatchObject({ command: { kind: 'turn_on', brightness: 1 } });
    expect(scene?.changes.map((ch) => ch.code)).toContain('brightness_rounded');
  });

  it('splits a brightness limit the way Home Assistant does, or names the change', () => {
    const limit = (cfg: Record<string, unknown>) =>
      one({
        triggers: [
          { trigger: 'numeric_state', entity_id: 'light.living_lamp', attribute: 'brightness', ...cfg },
        ],
        actions: [LAMP],
      }).tr;
    // Below 129 of 255 is 0…128, which read up to 50 %; 129 reads 51 %.
    const exact = limit({ below: 129 });
    expect(exact.program?.triggers[0]).toMatchObject({ kind: 'numeric', attribute: 'brightness', below: 51 });
    expect(exact.changes.map((ch) => ch.code)).not.toContain('brightness_rounded');
    // 99 and 100 of 255 both read 39 %, so no percent splits them.
    const below100 = limit({ below: 100 });
    expect(below100.program?.triggers[0]).toMatchObject({ below: 39 });
    expect(below100.changes).toContainEqual(
      expect.objectContaining({ code: 'brightness_rounded', from: 'below 100/255', to: 'below 39 %' }),
    );
    expect(limit({ above: 0 }).program?.triggers[0]).toMatchObject({ above: 0 });
  });

  it('refuses a notification whose phone settings Whombat’s alerts can’t keep, and names harmless ones', () => {
    const notify = (data: Record<string, unknown>) =>
      one({
        triggers: [MOTION_ON],
        actions: [
          { action: 'notify.mobile_app_alex_phone', data: { message: 'Someone is at the door.', ...data } },
        ],
      }).tr;
    const refusedFor = (data: Record<string, unknown>) =>
      notify(data).reasons.find((r) => r.code === 'unsupported_service_option')?.detail;
    expect(
      refusedFor({ data: { push: { sound: { name: 'default', critical: 1, volume: 1 } }, ttl: 0 } }),
    ).toBe('push');
    expect(refusedFor({ data: { ttl: 0, priority: 'high' } })).toBe('ttl');
    expect(refusedFor({ data: { image: '/media/local/door.jpg' } })).toBe('image');
    expect(refusedFor({ data: { actions: [{ action: 'LOCK', title: 'Lock it' }] } })).toBe('actions');
    expect(refusedFor({ target: ['alex_phone'] })).toBe('target');
    expect(refusedFor({ message: 'clear_notification', data: { tag: 'door' } })).toBe(
      'message:clear_notification',
    );
    const tagged = notify({ data: { tag: 'door', group: 'house' } });
    expect(tagged.reasons).toEqual([]);
    expect(tagged.program?.steps[0]).toMatchObject({ kind: 'notify', message: 'Someone is at the door.' });
    expect(tagged.changes).toContainEqual(
      expect.objectContaining({ code: 'notify_detail_omitted', names: ['tag', 'group'] }),
    );
  });

  it('takes a zero hold or wait as none, as the editor writes an empty one', () => {
    const ZERO = { hours: 0, minutes: 0, seconds: 0 };
    const held = one({ triggers: [{ ...MOTION_ON, for: ZERO }], actions: [LAMP] }).tr;
    expect(held.reasons).toEqual([]);
    expect(held.program?.triggers[0]).not.toHaveProperty('forSeconds');
    const waited = one({
      triggers: [MOTION_ON],
      actions: [
        LAMP,
        { delay: { ...ZERO, milliseconds: 0 } },
        { action: 'light.turn_off', target: LAMP.target },
      ],
    }).tr;
    expect(waited.reasons).toEqual([]);
    expect(waited.program?.steps.map((st) => st.kind)).toEqual(['capability', 'capability']);
    const timer = one({
      triggers: [MOTION_ON],
      actions: [
        { action: 'timer.start', target: { entity_id: 'timer.hall_timer' }, data: { duration: ZERO } },
      ],
    }).tr;
    expect(timer.reasons).toEqual([]);
    expect(timer.program?.steps[0]).toMatchObject({ operation: { op: 'timer_start' } });
    expect(timer.program?.steps[0]).not.toHaveProperty('operation.durationSeconds');
  });
});

describe('what a dry run on a real Home Assistant found', () => {
  const MOTION_ON = { trigger: 'state', entity_id: 'binary_sensor.hall_motion', to: 'on' };
  const LAMP = { action: 'light.turn_on', target: { entity_id: 'light.living_lamp' } };

  it('brings a plain Telegram message over as a house alert, and keeps the rest of Telegram there', () => {
    const telegram = (data: Record<string, unknown>) =>
      one({ triggers: [MOTION_ON], actions: [{ action: 'telegram_bot.send_message', data }] }).tr;
    const leak = telegram({ title: 'Leak', message: 'Leak under the sink' });
    expect(leak.status).toBe('can_move_with_changes');
    expect(leak.program?.steps).toEqual([
      { kind: 'notify', title: 'Leak', message: 'Leak under the sink', severity: 'alert' },
    ]);
    expect(leak.changes).toContainEqual(
      expect.objectContaining({ code: 'notify_routed_to_house_alerts', from: 'telegram_bot.send_message' }),
    );
    for (const extra of [
      { target: [123456789] },
      { parse_mode: 'html' },
      { inline_keyboard: ['Open:/open'] },
      { disable_notification: true },
    ]) {
      expect(telegram({ message: 'Leak', ...extra }).reasons, JSON.stringify(extra)).toContainEqual(
        expect.objectContaining({ code: 'unsupported_service_option', detail: Object.keys(extra)[0] }),
      );
    }
    expect(
      reasonCodes({ triggers: [MOTION_ON], actions: [{ action: 'telegram_bot.send_photo', data: {} }] }),
    ).toEqual(['unsupported_service']);
  });

  it('reads the sun being below or above the horizon as night and day', () => {
    const night = one({
      triggers: [MOTION_ON],
      conditions: [{ condition: 'state', entity_id: 'sun.sun', state: 'below_horizon' }],
      actions: [LAMP],
    }).tr;
    expect(night.reasons).toEqual([]);
    expect(night.program?.conditions).toEqual([
      { kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 },
    ]);
    const sunrise = one({
      triggers: [{ trigger: 'state', entity_id: 'sun.sun', to: 'above_horizon' }],
      actions: [LAMP],
    }).tr;
    expect(sunrise.program?.triggers).toEqual([{ kind: 'sun', event: 'sunrise', offsetMinutes: 0 }]);
    // A hold on the sun's state means something else: it stays as it was.
    expect(
      reasonCodes({
        triggers: [{ trigger: 'state', entity_id: 'sun.sun', to: 'below_horizon', for: { minutes: 10 } }],
        actions: [LAMP],
      }),
    ).toEqual(['unmapped_entity']);
  });

  it('skips an area Home Assistant has nothing of that kind in, and refuses only when nothing is left', () => {
    const lightsOff = (areas: string[], snap: Partial<HouseHaMigrationSnapshot> = {}) => {
      const base = snapshot([
        automation('under_test', {
          triggers: [MOTION_ON],
          actions: [{ action: 'light.turn_off', target: { area_id: areas } }],
        }),
      ]);
      return translateHaMigrationSnapshot({ ...base, ...snap }, ctx()).automations[0];
    };
    // The bedroom exists but has no lights, in Home Assistant either.
    const both = lightsOff(['living_room', 'bedroom']);
    expect(both?.reasons).toEqual([]);
    expect(both?.program?.steps).toEqual([
      expect.objectContaining({ deviceId: 'hdv_living_lamp', command: { kind: 'turn_off' } }),
    ]);
    expect(both?.changes).toContainEqual(
      expect.objectContaining({ code: 'area_target_expanded', entityId: 'living_room' }),
    );
    expect(lightsOff(['bedroom'])?.reasons.map((r) => r.code)).toEqual(['unmapped_area']);
    // A light Home Assistant has there that Whombat doesn't know would be missed.
    expect(
      lightsOff(['living_room', 'bedroom'], {
        entityAreaIds: { 'light.example_bedside': 'bedroom' },
      })?.reasons.map((r) => r.code),
    ).toEqual(['unmapped_area']);
    // Without the entity registry the read can't tell.
    expect(
      lightsOff(['living_room', 'bedroom'], { missingParts: ['entities'] })?.reasons.map((r) => r.code),
    ).toEqual(['unmapped_area']);
  });

  it('names that Home Assistant starts an automation off at every restart', () => {
    const { tr } = one({
      initial_state: false,
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [LAMP],
    });
    expect(tr.status).toBe('can_move_with_changes');
    expect(tr.changes).toContainEqual(expect.objectContaining({ code: 'ha_starts_it_off' }));
  });

  it('translates a mapped event.* button trigger and keeps an unmapped one as a button press', () => {
    const triggers = [{ trigger: 'state', entity_id: 'event.example_wall_button_1' }];
    expect(reasonCodes({ triggers, actions: [LAMP] })).toEqual(['button_press_not_brought_over']);
    const mapped = one({
      triggers: [{ trigger: 'state', entity_id: 'event.kitchen_remote' }],
      actions: [LAMP],
    }).tr;
    expect(mapped.status).toBe('can_move');
    expect(mapped.program?.triggers[0]).toEqual({
      kind: 'event',
      deviceId: 'hdv_kitchen_remote',
      capabilityId: 'hcp_kitchen_remote',
    });
  });

  it('arms the alarm for the night', () => {
    const { tr } = one({
      triggers: [{ trigger: 'time', at: '23:30' }],
      actions: [
        {
          action: 'alarm_control_panel.alarm_arm_night',
          target: { entity_id: 'alarm_control_panel.home_alarm' },
        },
      ],
    });
    expect(tr.reasons).toEqual([]);
    expect(tr.program?.steps[0]).toMatchObject({
      deviceId: 'hdv_home_alarm',
      command: { kind: 'door', command: 'arm_night' },
    });
  });

  it('keeps an automation with a Home Assistant start trigger there', () => {
    expect(
      reasonCodes({ triggers: [MOTION_ON, { trigger: 'homeassistant', event: 'start' }], actions: [LAMP] }),
    ).toContain('unsupported_trigger');
  });
});

describe('branches, waits and loops', () => {
  const HALL_ON = { condition: 'state', entity_id: 'light.hall_light', state: 'on' };
  const MOTION_SEEN = { condition: 'state', entity_id: 'binary_sensor.hall_motion', state: 'on' };
  const HALL_TOGGLE = { action: 'light.toggle', target: { entity_id: 'light.hall_light' } };
  const UNLOCK = { action: 'lock.unlock', target: { entity_id: 'lock.front_door' } };
  const translate = (action: unknown[]) => one({ trigger: MOTION_TRIGGER, action }).tr;

  it('brings choose over with its options in order and its default', () => {
    const tr = translate([
      {
        choose: [
          { conditions: [HALL_ON], sequence: [LAMP_ON] },
          { conditions: "{{ is_state('binary_sensor.hall_motion', 'on') }}", sequence: [HALL_TOGGLE] },
        ],
        default: [LAMP_OFF],
      },
    ]);
    expect(tr.reasons).toEqual([]);
    const step = tr.program?.steps[0];
    expect(step).toMatchObject({
      kind: 'choose',
      options: [
        { conditions: [{ kind: 'state', deviceId: 'hdv_hall_light', is: 'on' }] },
        { conditions: [{ kind: 'state', deviceId: 'hdv_hall_motion', is: 'on' }] },
      ],
    });
    expect(paths(step)).toEqual([
      ['options[0].steps', ['turn_on']],
      ['options[1].steps', ['toggle']],
      ['default', ['turn_off']],
    ]);
    // An option without checks always runs, so the options after it never do.
    const always = translate([
      {
        choose: [
          { conditions: [HALL_ON], sequence: [LAMP_ON] },
          { conditions: [], sequence: [LAMP_OFF] },
          { conditions: [MOTION_SEEN], sequence: [HALL_TOGGLE] },
        ],
      },
    ]);
    expect(paths(always.program?.steps[0])).toEqual([
      ['options[0].steps', ['turn_on']],
      ['default', ['turn_off']],
    ]);
  });

  it('keeps a choose with more options than Whombat allows in Home Assistant', () => {
    const options = Array.from({ length: 11 }, () => ({ conditions: [HALL_ON], sequence: [LAMP_ON] }));
    expect(translate([{ choose: options }]).reasons).toEqual([
      expect.objectContaining({ code: 'unsupported_action_choose', detail: '11' }),
    ]);
  });

  it('names an empty or unreadable choose option as its own reason', () => {
    const codes = (choose: unknown[]) => translate([LAMP_ON, { choose }]).reasons.map((r) => r.code);
    expect(
      codes([
        { conditions: [HALL_ON], sequence: [] },
        { conditions: [MOTION_SEEN], sequence: [LAMP_OFF] },
      ]),
    ).toEqual(['choose_option_empty']);
    expect(codes(['not an option', { conditions: [HALL_ON], sequence: [LAMP_OFF] }])).toEqual([
      'choose_option_unreadable',
    ]);
  });

  it('ends only the block a check sits in, as Home Assistant does', () => {
    const tr = translate([
      haIf([HALL_ON], [LAMP_OFF], [MOTION_SEEN, LAMP_ON, HALL_TOGGLE]),
      { repeat: { count: 2, sequence: [HALL_TOGGLE, HALL_ON, { delay: 1 }] } },
      LAMP_ON,
    ]);
    expect(tr.reasons).toEqual([]);
    const [ifStep, loop, last] = tr.program?.steps ?? [];
    expect(paths(ifStep)).toEqual([
      ['then', ['turn_off']],
      ['else', ['if']],
    ]);
    const elsePath = ifStep && nestedStepLists(ifStep)[1]?.steps[0];
    expect(elsePath).toMatchObject({ conditions: [{ deviceId: 'hdv_hall_motion', is: 'on' }] });
    expect(paths(elsePath)).toEqual([['then', ['turn_on', 'toggle']]]);
    expect(paths(loop)).toEqual([['steps', ['toggle', 'if']]]);
    expect(last).toMatchObject({ kind: 'capability', command: { kind: 'turn_on' } });
  });

  it('turns a check at the top of a script into a condition step', () => {
    const script: RawHaStoredScript = {
      entityId: 'script.hall_check',
      alias: 'Hall check',
      configReadable: true,
      config: { sequence: [HALL_ON, LAMP_ON] },
    };
    const bundle = translateHaMigrationSnapshot({ ...snapshot([]), scripts: [...SCRIPTS, script] }, ctx());
    expect(bundle.scriptByEntityId.get('script.hall_check')?.sequence?.steps.map((st) => st.kind)).toEqual([
      'condition',
      'capability',
    ]);
  });

  it('waits for a trigger, with its timeout and whether it goes on after it', () => {
    const tr = translate([
      LAMP_ON,
      {
        wait_for_trigger: [{ trigger: 'state', entity_id: 'binary_sensor.hall_motion', to: 'off', for: 60 }],
        timeout: '00:05:00',
        continue_on_timeout: false,
      },
      LAMP_OFF,
    ]);
    expect(tr.reasons).toEqual([]);
    expect(tr.program?.steps[1]).toEqual({
      kind: 'wait_for',
      triggers: [
        {
          kind: 'state',
          deviceId: 'hdv_hall_motion',
          capabilityId: 'hcp_hall_motion',
          to: 'off',
          forSeconds: 60,
        },
      ],
      timeoutSeconds: 300,
      continueOnTimeout: false,
    });
    // Without a timeout Home Assistant waits for good; Whombat waits a day and then ends the steps.
    const forGood = translate([LAMP_ON, { wait_for_trigger: [MOTION_TRIGGER] }, LAMP_OFF]);
    expect(forGood.changes.map((ch) => ch.code)).toEqual(['wait_limited_to_a_day']);
    expect(forGood.program?.steps[1]).toMatchObject({
      timeoutSeconds: 86_400,
      continueOnTimeout: false,
      onTimeout: 'end_run',
    });
  });

  it('keeps waits it can’t follow in Home Assistant', () => {
    const wait = (extra: Record<string, unknown>) =>
      translate([LAMP_ON, { wait_for_trigger: [MOTION_TRIGGER], ...extra }, LAMP_OFF]).reasons;
    expect(
      translate([LAMP_ON, { wait_for_trigger: [{ trigger: 'time', at: '07:00:00' }], timeout: 60 }]).reasons,
    ).toEqual([expect.objectContaining({ code: 'unsupported_action_wait_for_trigger', detail: 'schedule' })]);
    expect(wait({ timeout: '{{ 5 }}' })).toEqual([
      expect.objectContaining({ code: 'unsupported_template', platform: 'timeout' }),
    ]);
    expect(wait({ timeout: { days: 2 } })).toEqual([
      expect.objectContaining({ code: 'duration_out_of_range', platform: 'timeout' }),
    ]);
    expect(wait({ timeout: 60, continue_on_timeout: '{{ true }}' })).toEqual([
      expect.objectContaining({ code: 'unsupported_template', platform: 'continue_on_timeout' }),
    ]);
    // What the wait caught is a template: it stays in Home Assistant.
    expect(
      translate([
        { wait_for_trigger: [MOTION_TRIGGER], timeout: 60 },
        haIf(['{{ wait.trigger is none }}'], [LAMP_ON]),
      ]).reasons.map((r) => r.code),
    ).toEqual(['unsupported_template']);
  });

  it('waits for a plain device check, and keeps any other wait template in Home Assistant', () => {
    const tr = translate([
      LAMP_ON,
      { wait_template: "{{ is_state('light.hall_light', 'on') }}", timeout: 120 },
      LAMP_OFF,
    ]);
    expect(tr.reasons).toEqual([]);
    expect(tr.program?.steps[1]).toEqual({
      kind: 'wait_for',
      condition: { kind: 'state', deviceId: 'hdv_hall_light', capabilityId: 'hcp_hall_light', is: 'on' },
      timeoutSeconds: 120,
      continueOnTimeout: true,
    });
    for (const template of [
      "{{ is_state('light.hall_light', 'on') and is_state('light.living_lamp', 'on') }}",
      "{{ is_state('light.hall_light', 'on') and is_state('light.nowhere', 'on') }}",
      '{{ wait.completed }}',
      "{{ is_state('person.alex', 'home') }}",
    ]) {
      expect(translate([{ wait_template: template, timeout: 60 }, LAMP_ON]).reasons, template).toEqual([
        expect.objectContaining({ code: 'unsupported_action_wait_template' }),
      ]);
    }
  });

  it('keeps loops it can’t follow, branches nested too deep and waits side by side in Home Assistant', () => {
    const codes = (action: unknown[]) => translate(action).reasons.map((r) => r.code);
    expect(codes([{ repeat: { count: 101, sequence: [LAMP_ON] } }])).toEqual(['unsupported_action_repeat']);
    expect(codes([{ repeat: { for_each: ['a', 'b'], sequence: [LAMP_ON] } }])).toEqual([
      'unsupported_action_repeat',
    ]);
    expect(codes([{ repeat: { count: '{{ 3 }}', sequence: [LAMP_ON] } }])).toEqual(['unsupported_template']);
    let nested: unknown = LAMP_ON;
    for (let i = 0; i < 6; i++) nested = haIf([HALL_ON], [nested, LAMP_OFF]);
    expect(translate([LAMP_ON, nested]).reasons).toEqual([
      expect.objectContaining({ code: 'unsupported_action', detail: 'nesting_too_deep' }),
    ]);
    expect(
      codes([{ parallel: [haIf([HALL_ON], [{ wait_for_trigger: [MOTION_TRIGGER], timeout: 5 }]), LAMP_ON] }]),
    ).toEqual(['unsupported_action_parallel_with_wait']);
  });

  it('judges an unlock inside an else like one at the top', () => {
    const tr = translate([LAMP_ON, haIf([HALL_ON], [LAMP_OFF], [UNLOCK])]);
    expect(tr.status).toBe('stays_in_ha');
    expect(tr.reasons).toEqual([
      expect.objectContaining({
        code: 'allowlist_refused',
        allowlistCode: 'unlock_not_allowed',
        entityId: 'lock.front_door',
      }),
    ]);
  });

  it('checks a script start inside a branch or a loop against what follows', () => {
    const slowFade: RawHaStoredScript = {
      entityId: 'script.slow_fade',
      alias: 'Slow fade',
      configReadable: true,
      config: { sequence: [LAMP_ON, { delay: 60 }, LAMP_OFF] },
    };
    const start = { action: 'script.turn_on', target: { entity_id: 'script.slow_fade' } };
    const withScripts = (action: unknown[]) =>
      translateHaMigrationSnapshot(
        {
          ...snapshot([automation('under_test', { trigger: MOTION_TRIGGER, action })]),
          scripts: [...SCRIPTS, slowFade],
        },
        ctx(),
      ).automations[0];
    expect(withScripts([haIf([HALL_ON], [start]), LAMP_OFF])?.reasons.map((r) => r.code)).toEqual([
      'script_start_waits',
    ]);
    expect(withScripts([{ repeat: { count: 2, sequence: [start] } }])?.reasons.map((r) => r.code)).toEqual([
      'script_start_waits',
    ]);
    expect(withScripts([LAMP_OFF, haIf([HALL_ON], [start])])?.changes.map((ch) => ch.code)).toEqual([
      'script_started_in_line',
    ]);
  });

  it('keeps steps side by side in Home Assistant when a script one of them runs waits', () => {
    const slowFade: RawHaStoredScript = {
      entityId: 'script.slow_fade',
      alias: 'Slow fade',
      configReadable: true,
      config: { sequence: [LAMP_ON, { delay: 60 }, LAMP_OFF] },
    };
    const tr = translateHaMigrationSnapshot(
      {
        ...snapshot([
          automation('under_test', {
            trigger: MOTION_TRIGGER,
            action: [{ parallel: [{ action: 'script.slow_fade' }, HALL_TOGGLE] }],
          }),
        ]),
        scripts: [...SCRIPTS, slowFade],
      },
      ctx(),
    ).automations[0];
    expect(tr?.reasons.map((r) => r.code)).toEqual(['unsupported_action_parallel_with_wait']);
  });

  it('counts a loop that may reach its round limit as a script that can stop', () => {
    const blink = (repeat: Record<string, unknown>): RawHaStoredScript => ({
      entityId: 'script.blink',
      alias: 'Blink',
      configReadable: true,
      config: {
        sequence: [{ repeat: { ...repeat, sequence: [{ ...HALL_TOGGLE, continue_on_error: true }] } }],
      },
    });
    const start = { action: 'script.turn_on', target: { entity_id: 'script.blink' } };
    const withBlink = (repeat: Record<string, unknown>) =>
      translateHaMigrationSnapshot(
        {
          ...snapshot([automation('under_test', { trigger: MOTION_TRIGGER, action: [start, LAMP_OFF] })]),
          scripts: [...SCRIPTS, blink(repeat)],
        },
        ctx(),
      ).automations[0];
    for (const way of ['while', 'until']) {
      expect(
        withBlink({ [way]: [HALL_ON] })?.reasons.map((r) => r.code),
        way,
      ).toEqual(['script_start_can_stop']);
    }
    const counted = withBlink({ count: 3 });
    expect(counted?.reasons).toEqual([]);
    expect(counted?.changes.map((ch) => ch.code)).toContain('script_started_in_line');
  });

  it('describes a check turned round as that check', () => {
    const turned = translate([LAMP_ON, haIf([HALL_ON], [], [LAMP_OFF])]);
    expect(turned.summary.steps[1]).toMatchObject({
      kind: 'branch',
      conditions: [{ kind: 'state', values: ['on'], negated: true }],
    });
    const twice = translate([LAMP_ON, haIf([{ condition: 'not', conditions: [HALL_ON] }], [], [LAMP_OFF])]);
    expect(twice.summary.steps[1]).toMatchObject({
      kind: 'branch',
      conditions: [{ kind: 'state', values: ['on'], negated: false }],
    });
  });

  it('describes nested steps one level in, under their head line', () => {
    const tr = translate([haIf([HALL_ON], [LAMP_OFF], [{ repeat: { count: 2, sequence: [HALL_TOGGLE] } }])]);
    expect(tr.summary.steps.map((st) => [st.kind, st.depth ?? 0])).toEqual([
      ['branch', 0],
      ['capability', 1],
      ['otherwise', 0],
      ['repeat', 1],
      ['capability', 2],
    ]);
  });
});

class FakeClock implements HouseEngineClock, HouseEngineTimers {
  private current = NOW;
  private nextId = 1;
  private readonly scheduled = new Map<number, { dueAt: number; fn: () => void }>();

  now(): number {
    return this.current;
  }

  setTimeout(fn: () => void, ms: number): HouseEngineTimerHandle {
    const id = this.nextId++;
    this.scheduled.set(id, { dueAt: this.current + Math.max(0, ms), fn });
    return { cancel: () => this.scheduled.delete(id) };
  }

  async advance(ms: number, flush: () => Promise<void>): Promise<void> {
    const target = this.current + ms;
    while (true) {
      let next: [number, { dueAt: number; fn: () => void }] | null = null;
      for (const entry of this.scheduled) {
        if (entry[1].dueAt <= target && (!next || entry[1].dueAt < next[1].dueAt)) next = entry;
      }
      if (!next) break;
      this.scheduled.delete(next[0]);
      this.current = next[1].dueAt;
      next[1].fn();
      await flush();
    }
    this.current = target;
    await flush();
  }
}

describe('branches, waits and loops run as in Home Assistant', () => {
  const TRIGGER = { trigger: 'state', entity_id: 'binary_sensor.hall_motion', to: 'on' };
  const HALL_ON = { condition: 'state', entity_id: 'light.hall_light', state: 'on' };
  const TV_ON_CHECK = { condition: 'state', entity_id: 'media_player.living_tv', state: 'on' };
  const LAMP_IS_ON = { condition: 'state', entity_id: 'light.living_lamp', state: 'on' };
  const HALL_TOGGLE = { action: 'light.toggle', target: { entity_id: 'light.hall_light' } };
  const TV_ON = { action: 'media_player.turn_on', target: { entity_id: 'media_player.living_tv' } };
  const WAIT_FOREVER: RawHaStoredScript = {
    entityId: 'script.wait_forever',
    alias: 'Wait forever',
    configReadable: true,
    config: {
      sequence: [
        { wait_for_trigger: [{ trigger: 'state', entity_id: 'light.hall_light', to: 'on' }] },
        { action: 'light.turn_on', target: { entity_id: 'light.living_lamp' } },
      ],
    },
  };

  interface Live {
    clock: FakeClock;
    flush(): Promise<void>;
    set(entityId: string, on: boolean): Promise<void>;
  }

  /** Translates one automation, runs it in the engine once motion is seen, and returns what it switched. */
  async function run(
    actions: unknown[],
    world: Record<string, boolean>,
    during?: (live: Live) => Promise<void>,
  ) {
    const bundle = translateHaMigrationSnapshot(
      {
        ...snapshot([automation('under_test', { triggers: [TRIGGER], actions })]),
        scripts: [...SCRIPTS, WAIT_FOREVER],
      },
      ctx(),
    );
    const tr = bundle.automations[0];
    if (!tr?.program) throw new Error(`stays in Home Assistant: ${JSON.stringify(tr?.reasons)}`);
    const clock = new FakeClock();
    const calls: string[] = [];
    const events: HouseAutomationRunEvent[] = [];
    const engine = new HouseAutomationEngine({
      clock,
      timers: clock,
      host: {
        executeCapabilityAction: async (req) => {
          calls.push(`${req.deviceId.replace('hdv_', '')}:${req.command.kind}`);
          return { outcome: 'done' };
        },
        emitNotice: () => undefined,
        onRunEvent: (ev) => events.push(ev),
      },
    });
    const state = (on: boolean, at: number): HouseCapabilityState => ({
      available: true,
      stale: false,
      lastChanged: new Date(at).toISOString(),
      on,
    });
    engine.syncCapabilities(
      CAPS.map((info) => ({ info, state: state(world[info.entityId ?? ''] ?? false, NOW - 3_600_000) })),
    );
    engine.syncSequences(
      bundle.scripts.flatMap((sc) => (sc.sequence ? [HouseSequenceDefinition.parse(sc.sequence)] : [])),
    );
    engine.syncAutomations([HouseAutomationEntry.parse({ id: 'aut_probe', program: tr.program })]);
    await engine.start();
    const flush = () => engine.flush();
    const set = async (entityId: string, on: boolean) => {
      const info = CAPS.find((c) => c.entityId === entityId);
      if (!info) throw new Error(entityId);
      engine.onStateChange({
        deviceId: info.deviceId,
        capabilityId: info.capabilityId,
        state: state(on, clock.now()),
      });
      await flush();
    };
    await set('binary_sensor.hall_motion', true);
    if (during) await during({ clock, flush, set });
    return { tr, calls, events };
  }

  it('runs the first choose option that holds, else the default', async () => {
    const actions = [
      {
        choose: [
          { conditions: [HALL_ON], sequence: [LAMP_ON] },
          { conditions: [TV_ON_CHECK], sequence: [LAMP_OFF] },
        ],
        default: [HALL_TOGGLE],
      },
      TV_ON,
    ];
    const both = await run(actions, { 'light.hall_light': true, 'media_player.living_tv': true });
    expect(both.calls).toEqual(['living_lamp:turn_on', 'living_tv:turn_on']);
    expect((await run(actions, { 'media_player.living_tv': true })).calls).toEqual([
      'living_lamp:turn_off',
      'living_tv:turn_on',
    ]);
    expect((await run(actions, {})).calls).toEqual(['hall_light:toggle', 'living_tv:turn_on']);
  });

  it('ends only the round a check in a loop sits in', async () => {
    const r = await run(
      [{ repeat: { count: 3, sequence: [TV_ON, LAMP_IS_ON, LAMP_OFF] } }, HALL_TOGGLE],
      {},
      async ({ clock, flush }) => clock.advance(5_000, flush),
    );
    expect(r.calls).toEqual([
      'living_tv:turn_on',
      'living_tv:turn_on',
      'living_tv:turn_on',
      'hall_light:toggle',
    ]);
  });

  it('reads a loop’s until check after each round, as the house is then', async () => {
    const r = await run(
      [{ repeat: { until: [HALL_ON], sequence: [TV_ON, { delay: 10 }] } }, LAMP_ON],
      {},
      async ({ clock, flush, set }) => {
        await clock.advance(15_000, flush);
        await set('light.hall_light', true);
        await clock.advance(10_000, flush);
      },
    );
    expect(r.calls).toEqual(['living_tv:turn_on', 'living_tv:turn_on', 'living_lamp:turn_on']);
  });

  it('ends the whole automation when a wait that mustn’t go on runs out inside a branch', async () => {
    const wait = {
      wait_for_trigger: [{ trigger: 'state', entity_id: 'media_player.living_tv', to: 'on' }],
      timeout: 60,
      continue_on_timeout: false,
    };
    const r = await run(
      [haIf([HALL_ON], [wait, LAMP_ON]), LAMP_OFF],
      { 'light.hall_light': true },
      async (live) => live.clock.advance(61_000, live.flush),
    );
    expect(r.calls).toEqual([]);
  });

  it('never goes on after a script whose wait has no end, and names that change on the automation', async () => {
    const actions = [{ action: 'script.wait_forever' }, LAMP_OFF];
    const never = await run(actions, {}, async ({ clock, flush }) => clock.advance(86_401_000, flush));
    expect(never.calls).toEqual([]);
    expect(never.events).toContainEqual(
      expect.objectContaining({ kind: 'run_completed', endedBy: 'wait_timeout' }),
    );
    expect(never.tr.changes).toContainEqual(
      expect.objectContaining({ code: 'wait_limited_to_a_day', entityId: 'script.wait_forever' }),
    );

    const came = await run(actions, {}, async ({ clock, flush, set }) => {
      await clock.advance(60_000, flush);
      await set('light.hall_light', true);
    });
    expect(came.calls).toEqual(['living_lamp:turn_on', 'living_lamp:turn_off']);
  });
});

describe('Home Assistant’s alarm panel read as Whombat’s alarm', () => {
  // What the server gives the translator once the owner says the panel is Whombat's alarm: Whombat's own alarm under
  // the panel's entity id, and the panel itself gone.
  const ownAlarm = cap('own_alarm', 'alarm_control_panel.home_alarm', {
    engine: 'native',
    placement: 'room',
    kind: 'alarm',
    seenWith: 'doors',
    actedWith: 'doors',
    meta: meta({ doorKind: 'alarm', isWhombatAlarm: true }),
  });
  const mapped = ctx({
    capabilities: [...CAPS.filter((c) => c.entityId !== 'alarm_control_panel.home_alarm'), ownAlarm],
  });

  it('arms and disarms Whombat’s alarm where Home Assistant’s panel was armed', () => {
    const arm = one(
      {
        trigger: MOTION_TRIGGER,
        action: {
          service: 'alarm_control_panel.alarm_arm_away',
          entity_id: 'alarm_control_panel.home_alarm',
        },
      },
      mapped,
    ).tr;
    expect(arm.status).toBe('can_move');
    expect(arm.program?.steps[0]).toMatchObject({
      kind: 'capability',
      deviceId: 'hdv_own_alarm',
      capabilityId: 'hcp_own_alarm',
      command: { kind: 'door', command: 'arm_away' },
    });

    const disarm = one(
      {
        trigger: MOTION_TRIGGER,
        action: { service: 'alarm_control_panel.alarm_disarm', entity_id: 'alarm_control_panel.home_alarm' },
      },
      mapped,
    ).tr;
    expect(disarm.program?.steps[0]).toMatchObject({
      capabilityId: 'hcp_own_alarm',
      command: { kind: 'door', command: 'disarm' },
    });
  });

  it('watches Whombat’s alarm where Home Assistant’s panel fired or was armed', () => {
    const tr = one(
      {
        trigger: { platform: 'state', entity_id: 'alarm_control_panel.home_alarm', to: 'triggered' },
        condition: [{ condition: 'state', entity_id: 'alarm_control_panel.home_alarm', state: 'triggered' }],
        action: LAMP_ON,
      },
      mapped,
    ).tr;
    expect(tr.status).toBe('can_move');
    const program = JSON.stringify(tr.program);
    expect(program).toContain('hcp_own_alarm');
    expect(program).not.toContain('hcp_home_alarm');
  });

  it('reaches Whombat’s alarm through the device of each panel it stands in for, once on each', () => {
    const garage = 'alarm_control_panel.garage_alarm';
    const twoPanels = ctx({
      capabilities: [
        ...CAPS.filter((c) => c.entityId !== 'alarm_control_panel.home_alarm'),
        ownAlarm,
        { ...ownAlarm, entityId: garage },
      ],
      devices: [
        ...(ctx().devices ?? []),
        {
          deviceId: 'hdv_own_alarm',
          roomId: null,
          deviceExternalId: 'dev_panel_house',
          entityId: 'alarm_control_panel.home_alarm',
        },
        { deviceId: 'hdv_own_alarm', roomId: null, deviceExternalId: 'dev_panel_garage', entityId: garage },
      ],
    });
    const index = buildHouseHaLookupIndex(twoPanels);
    for (const device of ['dev_panel_house', 'dev_panel_garage'])
      expect(index.byHaDeviceId.get(device)?.map((c) => c.capabilityId)).toEqual(['hcp_own_alarm']);

    const tr = one(
      {
        trigger: MOTION_TRIGGER,
        action: { service: 'alarm_control_panel.alarm_arm_night', target: { device_id: 'dev_panel_garage' } },
      },
      twoPanels,
    ).tr;
    expect(tr.status).toBe('can_move');
    expect(tr.program?.steps).toHaveLength(1);
    expect(tr.program?.steps[0]).toMatchObject({
      deviceId: 'hdv_own_alarm',
      capabilityId: 'hcp_own_alarm',
      command: { kind: 'door', command: 'arm_night' },
    });
  });
});
describe('lock actions inside Home Assistant scenes', () => {
  it('keeps locks out of Whombat scenes and moves allowed locking into calling automations as steps', () => {
    const goodnightScene = {
      entityId: 'scene.goodnight',
      haSceneId: 'goodnight',
      name: 'Goodnight',
      configReadable: true,
      stateEntityIds: [],
      config: {
        id: 'goodnight',
        name: 'Goodnight',
        entities: {
          'light.living_lamp': { state: 'off' },
          'lock.front_door': { state: 'locked' },
        },
      },
    };
    const lockOnlyScene = {
      entityId: 'scene.lock_up',
      haSceneId: 'lock_up',
      name: 'Lock up',
      configReadable: true,
      stateEntityIds: [],
      config: {
        id: 'lock_up',
        name: 'Lock up',
        entities: { 'lock.front_door': { state: 'locked' } },
      },
    };
    const unlockScene = {
      entityId: 'scene.welcome_unlock',
      haSceneId: 'welcome_unlock',
      name: 'Welcome unlock',
      configReadable: true,
      stateEntityIds: [],
      config: {
        id: 'welcome_unlock',
        name: 'Welcome unlock',
        entities: {
          'light.living_lamp': { state: 'on' },
          'lock.front_door': { state: 'unlocked' },
        },
      },
    };
    const climateModeScene = {
      entityId: 'scene.heating_off',
      haSceneId: 'heating_off',
      name: 'Heating off',
      configReadable: true,
      stateEntityIds: [],
      config: {
        id: 'heating_off',
        name: 'Heating off',
        entities: { 'climate.bedroom': { state: 'off' } },
      },
    };

    const snap = {
      ...snapshot([
        automation('bedtime', {
          trigger: { trigger: 'time', at: '23:00:00' },
          action: { action: 'scene.turn_on', target: { entity_id: 'scene.goodnight' } },
        }),
        automation('leave_lock', {
          trigger: { trigger: 'time', at: '08:30:00' },
          action: { action: 'scene.turn_on', target: { entity_id: 'scene.lock_up' } },
        }),
        automation('arrive_unlock', {
          trigger: { trigger: 'time', at: '18:00:00' },
          action: { action: 'scene.turn_on', target: { entity_id: 'scene.welcome_unlock' } },
        }),
      ]),
      scenes: [goodnightScene, lockOnlyScene, unlockScene, climateModeScene],
    };
    const bundle = translateHaMigrationSnapshot(snap, ctx({ runtimeSupportsScenes: true }));

    // 1. Everyday + lock scene: Whombat scene holds ONLY the lamp, never the lock.
    const goodnight = bundle.sceneByEntityId.get('scene.goodnight');
    expect(goodnight?.status).toBe('can_move_with_changes');
    expect(goodnight?.scene?.actions).toEqual([
      { deviceId: 'hdv_living_lamp', capabilityId: 'hcp_living_lamp', command: { kind: 'turn_off' } },
    ]);
    expect(goodnight?.changes.map((c) => c.code)).toContain('scene_locks_to_steps');

    // Calling automation runs the Whombat scene (with onError: 'continue' so a failing light never blocks locking)
    // AND locks the front door as its own step.
    const bedtime = bundle.automationByEntityId.get('automation.bedtime');
    expect(bedtime?.status).toBe('can_move_with_changes');
    expect(bedtime?.program?.steps).toEqual([
      { kind: 'scene', sceneId: goodnight?.scene?.id, onError: 'continue', skipUnavailable: true },
      {
        kind: 'capability',
        deviceId: 'hdv_front_door',
        capabilityId: 'hcp_front_door',
        command: { kind: 'door', command: 'lock' },
        onError: 'stop',
        skipUnavailable: true,
      },
    ]);
    expect(bedtime?.dependencies).toContainEqual({ kind: 'scene', haEntityId: 'scene.goodnight' });
    expect(bedtime?.changes.map((c) => c.code)).toContain('scene_locks_to_steps');

    // 2. Lock-only scene stays out of Whombat scenes, while a calling automation turns it into a lock step directly.
    const lockOnly = bundle.sceneByEntityId.get('scene.lock_up');
    expect(lockOnly?.status).toBe('stays_in_ha');
    expect(lockOnly?.scene).toBeNull();
    expect(lockOnly?.reasons.map((r) => r.code)).toContain('scene_locks_not_allowed');

    const leaveLock = bundle.automationByEntityId.get('automation.leave_lock');
    expect(leaveLock?.status).toBe('can_move_with_changes');
    expect(leaveLock?.dependencies).toEqual([]);
    expect(leaveLock?.program?.steps).toEqual([
      {
        kind: 'capability',
        deviceId: 'hdv_front_door',
        capabilityId: 'hcp_front_door',
        command: { kind: 'door', command: 'lock' },
        onError: 'stop',
        skipUnavailable: true,
      },
    ]);
    expect(leaveLock?.changes.map((c) => c.code)).toContain('scene_locks_to_steps');

    // 3. Unlock in a scene is never automatic: both the scene and calling automation stay in HA with unlock_not_allowed.
    const unlock = bundle.sceneByEntityId.get('scene.welcome_unlock');
    expect(unlock?.status).toBe('stays_in_ha');
    expect(unlock?.reasons[0]).toMatchObject({
      code: 'allowlist_refused',
      allowlistCode: 'unlock_not_allowed',
    });
    const arriveUnlock = bundle.automationByEntityId.get('automation.arrive_unlock');
    expect(arriveUnlock?.status).toBe('stays_in_ha');
    expect(arriveUnlock?.reasons[0]).toMatchObject({
      code: 'allowlist_refused',
      allowlistCode: 'unlock_not_allowed',
    });

    // 4. Climate mode in scenes stays out of scope.
    const climateMode = bundle.sceneByEntityId.get('scene.heating_off');
    expect(climateMode?.status).toBe('stays_in_ha');
    expect(climateMode?.reasons[0]).toMatchObject({
      code: 'allowlist_refused',
      allowlistCode: 'climate_mode_not_allowed',
    });
  });
});

describe('re-importing after a device moved off Home Assistant', () => {
  it('resolves moved devices through originHaEntityId, originHaDeviceId and unambiguous originHaEntityIds', () => {
    const movedLamp = {
      ...cap('living_lamp', 'light.living_lamp', {
        kind: 'light',
        engine: 'native',
        deviceName: 'Living lamp',
      }),
      entityId: null,
      originHaEntityId: 'light.living_lamp',
    };
    const movedHallViaDeviceList = {
      ...cap('hall_light', 'light.hall_light', {
        kind: 'light',
        engine: 'native',
        deviceName: 'Hall light',
      }),
      entityId: null,
    };
    // Multi-relay device with two switches must not guess from device-level originHaEntityIds alone.
    const relayA = {
      ...cap('relay', 'switch.relay_a', { kind: 'switch', engine: 'native', deviceName: 'Dual relay' }),
      entityId: null,
      capabilityId: 'hcp_relay_a',
    };
    const relayB = {
      ...cap('relay', 'switch.relay_b', { kind: 'switch', engine: 'native', deviceName: 'Dual relay' }),
      entityId: null,
      capabilityId: 'hcp_relay_b',
    };

    const movedCtx = ctx({
      capabilities: [
        movedLamp,
        movedHallViaDeviceList,
        relayA,
        relayB,
        cap('hall_motion', 'binary_sensor.hall_motion', {
          kind: 'binary',
          readOnly: true,
          actedWith: 'none',
          meta: { deviceClass: 'motion', unit: null, min: null, max: null, step: null },
        }),
      ],
      devices: [
        {
          deviceId: 'hdv_living_lamp',
          roomId: 'hrm_living',
          deviceExternalId: 'hue-native-lamp-1',
          entityId: null,
          originHaDeviceId: 'ha_dev_living_lamp',
          originHaEntityIds: ['light.living_lamp'],
        },
        {
          deviceId: 'hdv_hall_light',
          roomId: 'hrm_hall',
          deviceExternalId: 'hue-native-hall-1',
          entityId: null,
          originHaDeviceId: 'ha_dev_hall_light',
          originHaEntityIds: ['light.hall_light'],
        },
        {
          deviceId: 'hdv_relay',
          roomId: 'hrm_hall',
          deviceExternalId: 'shelly-native-dual-1',
          entityId: null,
          originHaDeviceId: 'ha_dev_dual_relay',
          originHaEntityIds: ['switch.relay_a'],
        },
      ],
    });

    const snap = snapshot([
      automation('by_entity', {
        trigger: MOTION_TRIGGER,
        action: { action: 'light.turn_on', target: { entity_id: 'light.living_lamp' } },
      }),
      automation('by_device_id', {
        trigger: MOTION_TRIGGER,
        action: { action: 'light.turn_on', target: { device_id: 'ha_dev_living_lamp' } },
      }),
      automation('by_device_origin_list', {
        trigger: MOTION_TRIGGER,
        action: { action: 'light.turn_on', target: { entity_id: 'light.hall_light' } },
      }),
      automation('ambiguous_relay', {
        trigger: MOTION_TRIGGER,
        action: { action: 'switch.turn_on', target: { entity_id: 'switch.relay_a' } },
      }),
    ]);

    const bundle = translateHaMigrationSnapshot(snap, movedCtx);
    expect(bundle.automationByEntityId.get('automation.by_entity')?.status).toBe('can_move');
    expect(bundle.automationByEntityId.get('automation.by_entity')?.program?.steps).toEqual([
      expect.objectContaining({ deviceId: 'hdv_living_lamp', capabilityId: 'hcp_living_lamp' }),
    ]);
    expect(bundle.automationByEntityId.get('automation.by_device_id')?.status).toBe('can_move');
    expect(bundle.automationByEntityId.get('automation.by_device_id')?.program?.steps).toEqual([
      expect.objectContaining({ deviceId: 'hdv_living_lamp', capabilityId: 'hcp_living_lamp' }),
    ]);
    expect(bundle.automationByEntityId.get('automation.by_device_origin_list')?.status).toBe('can_move');
    expect(bundle.automationByEntityId.get('automation.by_device_origin_list')?.program?.steps).toEqual([
      expect.objectContaining({ deviceId: 'hdv_hall_light', capabilityId: 'hcp_hall_light' }),
    ]);
    expect(bundle.automationByEntityId.get('automation.ambiguous_relay')?.status).toBe('stays_in_ha');
    expect(bundle.automationByEntityId.get('automation.ambiguous_relay')?.reasons[0]?.code).toBe(
      'unmapped_entity',
    );
  });

  it('never maps a plug child-lock or second HA relay onto a single native switch', () => {
    // 1. Smart plug where power switch has its own originHaEntityId and child lock was dropped on native:
    //    `switch.fridge_plug` maps to power; `switch.fridge_plug_child_lock` MUST stay unmapped (never turn off the fridge).
    const fridgePower = {
      ...cap('fridge_plug', 'switch.fridge_plug', {
        kind: 'switch',
        engine: 'native',
        deviceName: 'Fridge plug',
      }),
      entityId: null,
      originHaEntityId: 'switch.fridge_plug',
    };
    // 2. Smart plug with two HA switch ids (`switch.washer_plug`, `switch.washer_plug_child_lock`) and one
    //    unowned native switch: two unmapped old switch ids for one switch control -> refuses to guess either.
    const washerPower = {
      ...cap('washer_plug', 'switch.washer_plug', {
        kind: 'switch',
        engine: 'native',
        deviceName: 'Washer plug',
      }),
      entityId: null,
    };
    // 3. Two-relay device in HA (`switch.two_relay_1`, `switch.two_relay_2`) with only one relay on native
    //    (no per-capability originHaEntityId): refuses to guess which relay survived.
    const survivingRelay = {
      ...cap('two_relay', 'switch.two_relay_1', {
        kind: 'switch',
        engine: 'native',
        deviceName: 'Hall two-relay',
      }),
      entityId: null,
    };

    const plugCtx = ctx({
      capabilities: [
        fridgePower,
        washerPower,
        survivingRelay,
        cap('hall_motion', 'binary_sensor.hall_motion', {
          kind: 'binary',
          readOnly: true,
          actedWith: 'none',
          meta: { deviceClass: 'motion', unit: null, min: null, max: null, step: null },
        }),
      ],
      devices: [
        {
          deviceId: 'hdv_fridge_plug',
          roomId: 'hrm_kitchen',
          deviceExternalId: 'native-fridge-plug',
          entityId: null,
          originHaDeviceId: 'ha_dev_fridge_plug',
          originHaEntityIds: ['switch.fridge_plug', 'switch.fridge_plug_child_lock'],
        },
        {
          deviceId: 'hdv_washer_plug',
          roomId: 'hrm_kitchen',
          deviceExternalId: 'native-washer-plug',
          entityId: null,
          originHaDeviceId: 'ha_dev_washer_plug',
          originHaEntityIds: ['switch.washer_plug', 'switch.washer_plug_child_lock'],
        },
        {
          deviceId: 'hdv_two_relay',
          roomId: 'hrm_hall',
          deviceExternalId: 'native-two-relay',
          entityId: null,
          originHaDeviceId: 'ha_dev_two_relay',
          originHaEntityIds: ['switch.two_relay_1', 'switch.two_relay_2'],
        },
      ],
    });

    const snap = snapshot([
      automation('fridge_power_off', {
        trigger: MOTION_TRIGGER,
        action: { action: 'switch.turn_off', target: { entity_id: 'switch.fridge_plug' } },
      }),
      automation('fridge_child_lock_off', {
        trigger: MOTION_TRIGGER,
        action: { action: 'switch.turn_off', target: { entity_id: 'switch.fridge_plug_child_lock' } },
      }),
      automation('washer_unowned_plug', {
        trigger: MOTION_TRIGGER,
        action: { action: 'switch.turn_off', target: { entity_id: 'switch.washer_plug' } },
      }),
      automation('two_relay_one_native', {
        trigger: MOTION_TRIGGER,
        action: { action: 'switch.turn_off', target: { entity_id: 'switch.two_relay_2' } },
      }),
    ]);

    const bundle = translateHaMigrationSnapshot(snap, plugCtx);
    expect(bundle.automationByEntityId.get('automation.fridge_power_off')?.status).toBe('can_move');
    expect(bundle.automationByEntityId.get('automation.fridge_power_off')?.program?.steps).toEqual([
      expect.objectContaining({ deviceId: 'hdv_fridge_plug', capabilityId: 'hcp_fridge_plug' }),
    ]);

    for (const eid of [
      'automation.fridge_child_lock_off',
      'automation.washer_unowned_plug',
      'automation.two_relay_one_native',
    ]) {
      const tr = bundle.automationByEntityId.get(eid);
      expect(tr?.status, eid).toBe('stays_in_ha');
      expect(tr?.reasons[0]?.code, eid).toBe('unmapped_entity');
    }
  });
});
