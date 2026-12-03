/**
 * Home Assistant → Whombat House translation, checked against the documented Home Assistant automation forms
 * on a made-up house: each config either becomes the expected house program or stays in Home Assistant with
 * the expected reason.
 */
import { describe, expect, it } from 'vitest';
import type { HouseCapabilityMeta } from '../../domain/house.js';
import type {
  HouseHaMigrationSnapshot,
  RawHaStoredAutomation,
  RawHaStoredHelper,
  RawHaStoredScene,
  RawHaStoredScript,
} from '../../domain/house-ha-automations.js';
import type { HouseAutomationCapabilityInfo } from '../automations/model.js';
import { projectHouseHaProposal, projectHouseHaProposalDetail } from './proposal.js';
import { translateHaMigrationSnapshot } from './translator.js';
import type { HouseHaTranslationContext } from './types.js';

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
  cap('kitchen_remote', 'event.kitchen_remote', { kind: 'button', actedWith: 'none', readOnly: true }),
  cap('coffee_maker', 'switch.coffee_maker', { kind: 'switch', meta: meta({ deviceClass: 'outlet' }) }),
  cap('mystery_switch', 'switch.mystery', {
    kind: 'switch',
    seenWith: 'owner',
    actedWith: 'owner',
    deviceClass: 'owner',
    meta: meta({ needsClass: true }),
  }),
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
        onError: 'continue',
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

  it('keeps a time read from a helper in Home Assistant', () => {
    expect(
      reasonCodes({ trigger: { platform: 'time', at: 'input_datetime.wake_up' }, action: LAMP_ON }),
    ).toContain('dynamic_time_trigger');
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
    expect(tr.status).toBe('can_move');
    expect(tr.program?.triggers[0]).toMatchObject({ kind: 'helper', change: 'timer', event: 'finished' });
    expect(tr.dependencies).toEqual([{ kind: 'helper', haEntityId: 'timer.hall_timer' }]);
    expect(
      reasonCodes({ trigger: { platform: 'event', event_type: 'my_party_started' }, action: LAMP_ON }),
    ).toContain('unsupported_event_trigger');
  });

  it('translates device triggers for a remote button and a motion sensor', () => {
    const button = one({
      trigger: {
        platform: 'device',
        device_id: 'dev_remote',
        domain: 'hue',
        type: 'short_release',
        subtype: 'turn_on',
      },
      action: LAMP_ON,
    }).tr;
    expect(button.program?.triggers[0]).toEqual({
      kind: 'event',
      deviceId: 'hdv_kitchen_remote',
      capabilityId: 'hcp_kitchen_remote',
      eventKind: 'short_release:turn_on',
    });
    const motion = one({
      trigger: { platform: 'device', device_id: 'dev_motion', domain: 'binary_sensor', type: 'motion' },
      action: LAMP_ON,
    }).tr;
    expect(motion.program?.triggers[0]).toMatchObject({
      kind: 'state',
      deviceId: 'hdv_hall_motion',
      to: 'on',
    });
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
    expect(tr.status).toBe('can_move');
    const [time, sun, any, not] = tr.program?.conditions ?? [];
    expect(time).toMatchObject({ kind: 'time', after: '22:00', before: '06:00', days: [1, 2] });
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

  it('keeps trigger-id conditions in Home Assistant', () => {
    expect(
      reasonCodes({
        trigger: MOTION_TRIGGER,
        condition: { condition: 'trigger', id: 'motion' },
        action: LAMP_ON,
      }),
    ).toContain('unsupported_condition_trigger_id');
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
    expect(tr.status).toBe('can_move');
    expect(tr.program?.conditions[0]).toMatchObject({ kind: 'helper', check: 'mode', is: false });
    expect(tr.program?.steps.map((s) => s.kind)).toEqual(['capability', 'wait', 'capability']);
    expect(tr.program?.steps[1]).toEqual({ kind: 'wait', seconds: 300 });
  });

  it('keeps a condition between actions in Home Assistant', () => {
    expect(
      reasonCodes({
        trigger: MOTION_TRIGGER,
        action: [LAMP_ON, { condition: 'state', entity_id: 'light.hall_light', state: 'on' }, LAMP_ON],
      }),
    ).toContain('mid_sequence_condition');
  });

  it('flattens a lone if without else and refuses if/else', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      action: [haIf([{ condition: 'state', entity_id: 'light.hall_light', state: 'off' }], [LAMP_ON])],
    });
    expect(tr.status).toBe('can_move_with_changes');
    expect(tr.changes.map((c) => c.code)).toContain('single_branch_flattened');
    expect(tr.program?.conditions).toHaveLength(1);

    expect(
      reasonCodes({
        trigger: MOTION_TRIGGER,
        action: [
          haIf([{ condition: 'state', entity_id: 'light.hall_light', state: 'off' }], [LAMP_ON], [LAMP_ON]),
        ],
      }),
    ).toContain('unsupported_action_if_else');
  });

  it('keeps choose with several branches, wait_for_trigger, wait_template, stop and variables in Home Assistant', () => {
    expect(
      reasonCodes({
        trigger: MOTION_TRIGGER,
        action: [
          {
            choose: [
              { conditions: [], sequence: [LAMP_ON] },
              { conditions: [], sequence: [LAMP_ON] },
            ],
          },
        ],
      }),
    ).toContain('unsupported_action_choose');
    expect(
      reasonCodes({ trigger: MOTION_TRIGGER, action: [LAMP_ON, { wait_for_trigger: [MOTION_TRIGGER] }] }),
    ).toContain('unsupported_action_wait_for_trigger');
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

  it('unrolls a small fixed repeat and keeps while-loops in Home Assistant', () => {
    const { tr } = one({
      trigger: MOTION_TRIGGER,
      action: {
        repeat: {
          count: 3,
          sequence: [{ service: 'light.toggle', entity_id: 'light.hall_light' }, { delay: 1 }],
        },
      },
    });
    expect(tr.status).toBe('can_move_with_changes');
    expect(tr.program?.steps).toHaveLength(6);
    expect(
      reasonCodes({
        trigger: MOTION_TRIGGER,
        action: {
          repeat: {
            while: [{ condition: 'state', entity_id: 'light.hall_light', state: 'on' }],
            sequence: [LAMP_ON],
          },
        },
      }),
    ).toContain('unsupported_action_repeat');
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
        action: { action: 'media_player.media_pause', entity_id: 'media_player.living_tv' },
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
    expect(tr.status).toBe('can_move');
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

  it('never disarms, but locks and arms in the safe direction', () => {
    expect(
      refusal({ service: 'alarm_control_panel.alarm_disarm', entity_id: 'alarm_control_panel.home_alarm' }),
    ).toBe('disarm_not_allowed');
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

  it('refuses unmarked switches, climate mode changes and sirens outside an alarm', () => {
    expect(refusal({ service: 'switch.turn_on', entity_id: 'switch.mystery' })).toBeDefined();
    expect(
      refusal({ service: 'climate.set_hvac_mode', entity_id: 'climate.bedroom', data: { hvac_mode: 'off' } }),
    ).toBe('climate_mode_not_allowed');
    expect(refusal({ service: 'siren.turn_on', entity_id: 'siren.hall_siren' })).toBeDefined();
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
    expect(dayNight?.selectOptionMap).toEqual({ off: 'Day', on: 'Night' });
    expect(dayNight?.initialState).toMatchObject({ kind: 'mode', on: true });

    const timer = bundle.helperByEntityId.get('timer.hall_timer');
    expect(timer?.definition).toMatchObject({ kind: 'timer', defaultDurationSeconds: 300 });

    expect(bundle.helperByEntityId.get('input_select.season')?.reasons[0]?.code).toBe(
      'helper_select_multi_option',
    );
    expect(bundle.helperByEntityId.get('counter.visits')?.reasons[0]?.code).toBe('unsupported_helper_kind');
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
