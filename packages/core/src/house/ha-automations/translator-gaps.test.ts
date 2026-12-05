/**
 * Translator tests for dry-run gaps F1–F7, using made-up fixtures only.
 */
import { describe, expect, it } from 'vitest';
import type { HouseCapabilityMeta, HouseHaMigrationSnapshot } from '../../domain/index.js';
import { usesExtendedHouseAutomationModel } from '../automations/extended.js';
import type { HouseAutomationCapabilityInfo } from '../automations/model.js';
import { translateHaMigrationSnapshot } from './translator.js';
import type { HouseHaTranslationContext } from './types.js';

function meta(overrides: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta {
  return { deviceClass: null, unit: null, min: null, max: null, step: null, ...overrides };
}

function cap(overrides: Partial<HouseAutomationCapabilityInfo>): HouseAutomationCapabilityInfo {
  return {
    deviceId: 'hdv_example',
    capabilityId: 'hcp_example',
    deviceName: 'Example device',
    capabilityName: 'Example',
    roomName: 'Hall',
    entityId: 'light.example_hall',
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

function makeCtx(extraCaps: HouseAutomationCapabilityInfo[] = []): HouseHaTranslationContext {
  return {
    timeZone: 'Europe/Amsterdam',
    nowMs: Date.parse('2026-12-04T10:00:00.000Z'),
    houseTempUnit: 'C',
    houseClimateLimits: null,
    capabilities: [
      cap({
        deviceId: 'hdv_hall',
        capabilityId: 'hcp_hall',
        deviceName: 'Example hall',
        entityId: 'light.example_hall',
        kind: 'light',
        meta: meta({ supportsBrightness: true }),
      }),
      cap({
        deviceId: 'hdv_strip',
        capabilityId: 'hcp_strip',
        deviceName: 'Example LED strip',
        entityId: 'light.example_led_strip',
        kind: 'light',
        meta: meta({ supportsBrightness: true, supportsColor: true, supportsWhite: true }),
      }),
      cap({
        deviceId: 'hdv_rgb_only',
        capabilityId: 'hcp_rgb_only',
        deviceName: 'Example RGB lamp',
        entityId: 'light.example_rgb_lamp',
        kind: 'light',
        meta: meta({ supportsBrightness: true, supportsColor: true, supportsWhite: false }),
      }),
      cap({
        deviceId: 'hdv_tree',
        capabilityId: 'hcp_tree',
        deviceName: 'Example tree',
        entityId: 'light.example_tree',
        kind: 'light',
      }),
      cap({
        deviceId: 'hdv_blind',
        capabilityId: 'hcp_blind',
        deviceName: 'Example blind',
        entityId: 'cover.example_blind',
        kind: 'cover',
        ownerSetClass: true,
        meta: meta({ supportsPosition: true }),
      }),
      cap({
        deviceId: 'hdv_receiver',
        capabilityId: 'hcp_receiver',
        deviceName: 'Example receiver',
        entityId: 'media_player.example_receiver',
        kind: 'media',
        meta: meta({ mediaSources: ['Example input', 'Radio'] }),
      }),
      cap({
        deviceId: 'hdv_shed',
        capabilityId: 'hcp_shed_temp',
        deviceName: 'Example shed temperature',
        entityId: 'sensor.example_shed_temperature',
        kind: 'sensor',
        readOnly: true,
        meta: meta({ deviceClass: 'temperature', unit: '°C' }),
      }),
      cap({
        deviceId: 'hdv_thermostat',
        capabilityId: 'hcp_thermostat',
        deviceName: 'Example thermostat',
        entityId: 'climate.example_thermostat',
        kind: 'climate',
      }),
      // Every input_boolean also exists in House as an unplaced, owner-only switch capability.
      cap({
        deviceId: 'hdv_ib1',
        capabilityId: 'hcp_ib1',
        deviceName: 'Example scene 1',
        entityId: 'input_boolean.example_scene_1',
        kind: 'switch',
        placement: 'unplaced',
        deviceClass: 'owner',
        actedWith: 'owner',
        meta: meta({ haDomain: 'input_boolean' }),
      }),
      cap({
        deviceId: 'hdv_ib2',
        capabilityId: 'hcp_ib2',
        deviceName: 'Example scene 2',
        entityId: 'input_boolean.example_scene_2',
        kind: 'switch',
        placement: 'unplaced',
        deviceClass: 'owner',
        actedWith: 'owner',
        meta: meta({ haDomain: 'input_boolean' }),
      }),
      cap({
        deviceId: 'hdv_ib3',
        capabilityId: 'hcp_ib3',
        deviceName: 'Example scene 3',
        entityId: 'input_boolean.example_scene_3',
        kind: 'switch',
        placement: 'unplaced',
        deviceClass: 'owner',
        actedWith: 'owner',
        meta: meta({ haDomain: 'input_boolean' }),
      }),
      ...extraCaps,
    ],
    rooms: [{ id: 'hrm_hall', name: 'Hall', externalAreaId: 'hall', groupId: 'hgr_ground' }],
    groups: [{ id: 'hgr_ground', name: 'Ground', externalFloorId: 'ground' }],
    people: [],
  };
}

function emptySnapshot(overrides: Partial<HouseHaMigrationSnapshot> = {}): HouseHaMigrationSnapshot {
  return {
    haVersion: '2026.11.0',
    readWithAdminToken: true,
    missingParts: [],
    automations: [],
    scripts: [],
    scenes: [],
    helpers: [
      {
        entityId: 'input_boolean.example_scene_1',
        entryId: 'reg_ib1',
        kind: 'input_boolean',
        name: 'Example scene 1',
        state: 'off',
        attributes: {},
      },
      {
        entityId: 'input_boolean.example_scene_2',
        entryId: 'reg_ib2',
        kind: 'input_boolean',
        name: 'Example scene 2',
        state: 'off',
        attributes: {},
      },
      {
        entityId: 'input_boolean.example_scene_3',
        entryId: 'reg_ib3',
        kind: 'input_boolean',
        name: 'Example scene 3',
        state: 'off',
        attributes: {},
      },
    ],
    areaNames: {},
    areaFloorIds: {},
    areaLabels: {},
    entityNames: {},
    entityAreaIds: {},
    entityLabels: {},
    deviceLabels: {},
    entityRegistryIds: {},
    ...overrides,
  };
}

function translateOne(config: Record<string, unknown>, extraCaps: HouseAutomationCapabilityInfo[] = []) {
  const snap = emptySnapshot({
    automations: [
      {
        entityId: 'automation.example_case',
        haAutomationId: 'example_case',
        alias: 'Example case',
        enabled: true,
        configReadable: true,
        config,
      },
    ],
  });
  const res = translateHaMigrationSnapshot(snap, makeCtx(extraCaps));
  const auto = res.automations[0];
  if (!auto) throw new Error('missing automation result');
  return { auto, res };
}

describe('HA automation translator gaps F1–F7', () => {
  it('F1: routes homeassistant.turn_off/turn_on/toggle on input_booleans to Whombat helpers, never House switches', () => {
    const { auto } = translateOne({
      id: 'example_scene_1',
      alias: 'Example scene 1',
      triggers: [{ trigger: 'state', entity_id: 'input_boolean.example_scene_1', to: 'on' }],
      actions: [
        {
          action: 'homeassistant.turn_off',
          target: { entity_id: ['input_boolean.example_scene_2', 'input_boolean.example_scene_3'] },
        },
        { action: 'light.turn_on', target: { entity_id: 'light.example_hall' } },
      ],
    });
    expect(auto.status).toBe('can_move_with_changes');
    expect(auto.reasons).toEqual([]);
    expect(auto.changes.map((c) => c.code)).toContain('helper_copied');
    expect(auto.program?.steps[0]).toMatchObject({ kind: 'helper', operation: { op: 'mode_off' } });
    expect(auto.program?.steps[1]).toMatchObject({ kind: 'helper', operation: { op: 'mode_off' } });
    expect(auto.program?.steps[2]).toMatchObject({
      kind: 'capability',
      deviceId: 'hdv_hall',
      command: { kind: 'turn_on' },
    });
  });

  it('F2: translates rgbw_color (and rgbww_color when the light has white) into rgb + white', () => {
    const { auto } = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'light.turn_on',
          target: { entity_id: 'light.example_led_strip' },
          data: { brightness_pct: 60, rgbw_color: [255, 0, 128, 40] },
        },
      ],
    });
    expect(auto.status).toBe('can_move');
    expect(auto.program?.steps[0]).toMatchObject({
      kind: 'capability',
      deviceId: 'hdv_strip',
      command: { kind: 'turn_on', brightness: 60, rgb: [255, 0, 128], white: 40 },
    });

    const rgbwwEqualOnWhite = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'light.turn_on',
          target: { entity_id: 'light.example_led_strip' },
          data: { rgbww_color: [255, 80, 0, 180, 180] },
        },
      ],
    }).auto;
    expect(rgbwwEqualOnWhite.status).toBe('can_move');
    expect(rgbwwEqualOnWhite.program?.steps[0]).toMatchObject({
      command: { kind: 'turn_on', rgb: [255, 80, 0], white: 180 },
    });

    // Unequal cold and warm white values stay in Home Assistant with unsupported_service_option.
    const rgbwwUnequalOnWhite = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'light.turn_on',
          target: { entity_id: 'light.example_led_strip' },
          data: { rgbww_color: [255, 80, 0, 10, 180] },
        },
      ],
    }).auto;
    expect(rgbwwUnequalOnWhite.status).toBe('stays_in_ha');
    expect(rgbwwUnequalOnWhite.reasons).toEqual([
      expect.objectContaining({ code: 'unsupported_service_option', detail: 'rgbww_color' }),
    ]);

    const rgbwwOnRgbOnly = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'light.turn_on',
          target: { entity_id: 'light.example_rgb_lamp' },
          data: { rgbww_color: [255, 80, 0, 180, 180] },
        },
      ],
    }).auto;
    expect(rgbwwOnRgbOnly.status).toBe('stays_in_ha');
    expect(rgbwwOnRgbOnly.reasons).toEqual([
      expect.objectContaining({ code: 'unsupported_service_option', detail: 'rgbww_color' }),
    ]);
  });

  it('F3: preserves trigger ids and reads condition: trigger, trigger.id == and trigger.id in [...]', () => {
    const { auto } = translateOne({
      triggers: [
        { trigger: 'sun', event: 'sunset', id: 'evening' },
        { trigger: 'time', at: '07:00:00', id: 'morning' },
      ],
      actions: [
        {
          choose: [
            {
              conditions: [{ condition: 'trigger', id: 'evening' }],
              sequence: [{ action: 'cover.close_cover', target: { entity_id: 'cover.example_blind' } }],
            },
            {
              conditions: "{{ trigger.id == 'morning' }}",
              sequence: [{ action: 'cover.open_cover', target: { entity_id: 'cover.example_blind' } }],
            },
          ],
        },
      ],
    });
    expect(auto.status).toBe('can_move');
    expect(auto.program?.triggers[0]).toMatchObject({ kind: 'sun', id: 'evening' });
    expect(auto.program?.triggers[1]).toMatchObject({ kind: 'schedule', id: 'morning' });
    expect(auto.program?.steps[0]).toMatchObject({
      kind: 'choose',
      options: [
        { conditions: [{ kind: 'trigger', ids: ['evening'] }] },
        { conditions: [{ kind: 'trigger', ids: ['morning'] }] },
      ],
    });

    const inList = translateOne({
      triggers: [
        { trigger: 'sun', event: 'sunset', id: 'a' },
        { trigger: 'sun', event: 'sunrise', id: 'b' },
      ],
      conditions: ["{{ trigger.id in ['a', 'b'] }}"],
      actions: [{ action: 'light.turn_on', target: { entity_id: 'light.example_hall' } }],
    }).auto;
    expect(inList.status).toBe('can_move');
    expect(inList.program?.conditions).toEqual([{ kind: 'trigger', ids: ['a', 'b'] }]);

    // Unnamed triggers get their 0-based index in the original trigger list, counting disabled triggers;
    // only ids referenced by a condition are kept.
    const positional = translateOne({
      triggers: [
        { trigger: 'sun', event: 'sunrise', enabled: false },
        { trigger: 'sun', event: 'sunset' },
        { trigger: 'time', at: '07:00:00' },
      ],
      conditions: [{ condition: 'trigger', id: '1' }],
      actions: [{ action: 'light.turn_on', target: { entity_id: 'light.example_hall' } }],
    }).auto;
    expect(positional.status).toBe('can_move');
    expect(positional.program?.triggers[0]).toMatchObject({ kind: 'sun', event: 'sunset', id: '1' });
    expect(positional.program?.triggers[1]?.id).toBeUndefined();
    expect(positional.summary.triggers[0]?.triggerId).toBe('1');
    expect(positional.summary.triggers[1]?.triggerId).toBeUndefined();

    // Unreferenced explicit trigger ids are dropped so older apps can still read the automation.
    const unusedId = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset', id: 'unused_label' }],
      actions: [{ action: 'light.turn_on', target: { entity_id: 'light.example_hall' } }],
    }).auto;
    expect(unusedId.status).toBe('can_move');
    expect(unusedId.program?.triggers[0]?.id).toBeUndefined();
    expect(unusedId.summary.triggers[0]?.triggerId).toBeUndefined();
    expect(unusedId.program ? usesExtendedHouseAutomationModel(unusedId.program) : true).toBe(false);
  });

  it('F4: maps media_player.select_source when known, refuses unknown source, and keeps play_media with its own reason', () => {
    const okSource = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'media_player.select_source',
          target: { entity_id: 'media_player.example_receiver' },
          data: { source: 'Example input' },
        },
      ],
    }).auto;
    expect(okSource.status).toBe('can_move');
    expect(okSource.program?.steps[0]).toMatchObject({
      kind: 'capability',
      deviceId: 'hdv_receiver',
      command: { kind: 'set_media', source: 'Example input' },
    });

    const badSource = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'media_player.select_source',
          target: { entity_id: 'media_player.example_receiver' },
          data: { source: 'Unknown input' },
        },
      ],
    }).auto;
    expect(badSource.status).toBe('stays_in_ha');
    expect(badSource.reasons).toEqual([
      expect.objectContaining({ code: 'unsupported_media_source', detail: 'Unknown input' }),
    ]);

    const playMedia = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'media_player.play_media',
          target: { entity_id: 'media_player.example_receiver' },
          data: { media_content_id: 'https://example.com/chime.mp3', media_content_type: 'music' },
        },
      ],
    }).auto;
    expect(playMedia.status).toBe('stays_in_ha');
    expect(playMedia.reasons).toEqual([
      expect.objectContaining({
        code: 'media_play_media_not_brought_over',
        service: 'media_player.play_media',
      }),
    ]);
  });

  it('F5: translates plain states() and state_attr() readings in notify messages and keeps complex templates in HA', () => {
    const okNotify = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'notify.notify',
          data: {
            message:
              "Shed is {{ states('sensor.example_shed_temperature') | round(1) }} °C (target {{ state_attr('climate.example_thermostat', 'temperature') | int }} °C)",
          },
        },
      ],
    }).auto;
    expect(okNotify.status).toBe('can_move_with_changes');
    expect(okNotify.changes.map((c) => c.code)).toContain('notify_routed_to_house_alerts');
    // The preview names each reading in plain words, never in template brackets.
    const preview = okNotify.program?.steps[0]?.kind === 'notify' ? okNotify.program.steps[0].message : '';
    expect(preview).toContain('Example shed temperature');
    expect(preview).toContain('Example thermostat');
    expect(preview).not.toMatch(/[[\]]/);
    expect(okNotify.program?.steps[0]).toMatchObject({
      kind: 'notify',
      parts: [
        { kind: 'text', text: 'Shed is ' },
        { kind: 'reading', deviceId: 'hdv_shed', capabilityId: 'hcp_shed_temp', round: 1 },
        { kind: 'text', text: ' °C (target ' },
        {
          kind: 'reading',
          deviceId: 'hdv_thermostat',
          capabilityId: 'hcp_thermostat',
          attribute: 'targetTemp',
          asInt: true,
        },
        { kind: 'text', text: ' °C)' },
      ],
    });

    const complexNotify = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'notify.notify',
          data: {
            message: "Shed is {{ states('sensor.example_shed_temperature') | float + 1 }} °C",
          },
        },
      ],
    }).auto;
    expect(complexNotify.status).toBe('stays_in_ha');
    expect(complexNotify.reasons.map((r) => r.code)).toContain('unsupported_template');

    // A notify call carrying both data and data_template is refused, never half-taken.
    const bothDataAndTemplate = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'notify.notify',
          data: { title: 'Alert' },
          data_template: { message: "Shed is {{ states('sensor.example_shed_temperature') }} °C" },
        },
      ],
    }).auto;
    expect(bothDataAndTemplate.status).toBe('stays_in_ha');
    expect(bothDataAndTemplate.reasons.map((r) => r.code)).toContain('unsupported_template');
  });

  it('F6: translates now().month in [...] and now().month == n into HouseTimeCondition months', () => {
    const winter = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      conditions: '{{ now().month in [11, 12, 1] }}',
      actions: [{ action: 'light.turn_on', target: { entity_id: 'light.example_tree' } }],
    }).auto;
    expect(winter.status).toBe('can_move');
    expect(winter.program?.conditions).toEqual([
      { kind: 'time', months: [11, 12, 1], timeZone: 'Europe/Amsterdam' },
    ]);

    const december = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      conditions: '{{ now().month == 12 }}',
      actions: [{ action: 'light.turn_on', target: { entity_id: 'light.example_tree' } }],
    }).auto;
    expect(december.status).toBe('can_move');
    expect(december.program?.conditions).toEqual([
      { kind: 'time', months: [12], timeZone: 'Europe/Amsterdam' },
    ]);

    // Negated months-only folds into { kind: 'time', months, negated: true }, whereas negated time-of-day stays logic 'not'.
    const notSummer = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      conditions: '{{ now().month not in [6, 7, 8] }}',
      actions: [{ action: 'light.turn_on', target: { entity_id: 'light.example_tree' } }],
    }).auto;
    expect(notSummer.summary.conditions).toEqual([{ kind: 'time', months: [6, 7, 8], negated: true }]);

    const notOvernight = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      conditions: [
        {
          condition: 'not',
          conditions: [{ condition: 'time', after: '22:00:00', before: '06:00:00' }],
        },
      ],
      actions: [{ action: 'light.turn_on', target: { entity_id: 'light.example_tree' } }],
    }).auto;
    expect(notOvernight.summary.conditions).toEqual([{ kind: 'logic', operator: 'not', count: 1 }]);
  });

  it('summarizes “and”, “none of these” and an overnight window as the checks they are', () => {
    const lamp = (entity: string) => ({ condition: 'state', entity_id: entity, state: 'on' });
    const auto = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      conditions: [
        {
          condition: 'and',
          conditions: [lamp('light.example_hall'), { condition: 'time', after: '17:00:00' }],
        },
        { condition: 'not', conditions: [lamp('light.example_hall'), lamp('light.example_tree')] },
        { condition: 'time', after: '22:00:00', before: '06:00:00' },
        { condition: 'or', conditions: [lamp('light.example_hall'), lamp('light.example_tree')] },
      ],
      actions: [{ action: 'light.turn_on', target: { entity_id: 'light.example_tree' } }],
    }).auto;
    expect(auto.status).toBe('can_move');
    const checks = auto.summary.conditions;
    // “And” opens into its checks; “none of these” into each check turned round, which every app reads right.
    expect(checks.slice(0, 4)).toEqual([
      { kind: 'state', targetName: 'Example hall (Hall)', values: ['on'] },
      { kind: 'time', after: '17:00' },
      { kind: 'state', targetName: 'Example hall (Hall)', values: ['on'], negated: true },
      { kind: 'state', targetName: 'Example tree (Hall)', values: ['on'], negated: true },
    ]);
    // An overnight window reads as one “between”, not as one of two checks.
    expect(checks[4]).toEqual({ kind: 'time', after: '22:00', before: '06:00' });
    // “Or” carries its checks when every branch is a single check, as well as the count for older apps.
    expect(checks[5]).toEqual({
      kind: 'logic',
      operator: 'any',
      count: 2,
      checks: [
        { kind: 'state', targetName: 'Example hall (Hall)', values: ['on'] },
        { kind: 'state', targetName: 'Example tree (Hall)', values: ['on'] },
      ],
    });
    expect(checks).toHaveLength(6);
  });

  it('F7: maps motion_blinds.set_absolute_position and media_player volume/playback/mute controls', () => {
    const { auto } = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'motion_blinds.set_absolute_position',
          target: { entity_id: 'cover.example_blind' },
          data: { absolute_position: 40 },
        },
        {
          action: 'media_player.volume_set',
          target: { entity_id: 'media_player.example_receiver' },
          data: { volume_level: 0.3 },
        },
        { action: 'media_player.media_play', target: { entity_id: 'media_player.example_receiver' } },
        { action: 'media_player.media_pause', target: { entity_id: 'media_player.example_receiver' } },
        { action: 'media_player.media_next_track', target: { entity_id: 'media_player.example_receiver' } },
        {
          action: 'media_player.media_previous_track',
          target: { entity_id: 'media_player.example_receiver' },
        },
        {
          action: 'media_player.volume_mute',
          target: { entity_id: 'media_player.example_receiver' },
          data: { is_volume_muted: true },
        },
      ],
    });
    expect(auto.status).toBe('can_move');
    expect(auto.program?.steps.map((s) => (s.kind === 'capability' ? s.command : null))).toEqual([
      { kind: 'set_cover', position: 40 },
      { kind: 'set_media', volume: 30 },
      { kind: 'set_media', command: 'play' },
      { kind: 'set_media', command: 'pause' },
      { kind: 'set_media', command: 'next' },
      { kind: 'set_media', command: 'previous' },
      { kind: 'set_media', command: 'mute' },
    ]);
  });
});

describe('HA automation translator gaps G1, G4, G5, C1', () => {
  it('G1: translates | int(D) numeric template checks for non-negative whole thresholds and refuses negatives or passing defaults', () => {
    const extraCaps = [
      cap({
        deviceId: 'hdv_wind',
        capabilityId: 'hcp_wind',
        deviceName: 'Example wind alarm',
        entityId: 'binary_sensor.example_wind_alarm',
        kind: 'binary',
        readOnly: true,
      }),
      cap({
        deviceId: 'hdv_roof',
        capabilityId: 'hcp_roof',
        deviceName: 'Example roof window',
        entityId: 'cover.example_roof_window',
        kind: 'cover',
        ownerSetClass: true,
        meta: meta({ deviceClass: 'window', supportsPosition: true }),
      }),
    ];

    // Findings fixture: `(state_attr(..., 'current_position') | int(0)) > 0`
    const fixture = translateOne(
      {
        triggers: [{ trigger: 'state', entity_id: 'binary_sensor.example_wind_alarm', to: 'on', id: 'wind' }],
        actions: [
          {
            if: [
              { condition: 'trigger', id: 'wind' },
              {
                condition: 'template',
                value_template:
                  "{{ (state_attr('cover.example_roof_window', 'current_position') | int(0)) > 0 }}",
              },
            ],
            // biome-ignore lint/suspicious/noThenProperty: Home Assistant if-step fixture uses the `then` key
            then: [
              {
                action: 'notify.notify',
                data: { message: 'Wind: closing the roof window.' },
              },
            ],
          },
          {
            action: 'cover.set_cover_position',
            target: { entity_id: 'cover.example_roof_window' },
            data: { position: 0 },
          },
        ],
      },
      extraCaps,
    ).auto;
    expect(fixture.status).toBe('can_move_with_changes');
    expect(fixture.reasons).toEqual([]);
    expect(fixture.program?.steps[0]).toMatchObject({
      kind: 'if',
      conditions: [
        { kind: 'trigger', ids: ['wind'] },
        {
          kind: 'numeric',
          deviceId: 'hdv_roof',
          capabilityId: 'hcp_roof',
          attribute: 'position',
          above: 1,
        },
      ],
    });
    expect(fixture.changes.map((c) => c.code)).toContain('comparison_boundary_strict');

    // All four comparison forms for non-negative whole thresholds:
    const check = (value_template: string) =>
      translateOne(
        {
          triggers: [{ trigger: 'sun', event: 'sunset' }],
          conditions: [{ condition: 'template', value_template }],
          actions: [{ action: 'light.turn_on', target: { entity_id: 'light.example_hall' } }],
        },
        extraCaps,
      ).auto;

    const gt = check("{{ states('sensor.example_shed_temperature') | int(0) > 5 }}");
    expect(gt.status).toBe('can_move_with_changes');
    expect(gt.program?.conditions).toEqual([
      { kind: 'numeric', deviceId: 'hdv_shed', capabilityId: 'hcp_shed_temp', above: 6 },
    ]);
    expect(gt.changes).toContainEqual(
      expect.objectContaining({ code: 'comparison_boundary_strict', from: '>', to: '>' }),
    );

    const gte = check("{{ states('sensor.example_shed_temperature') | int(0) >= 5 }}");
    expect(gte.status).toBe('can_move_with_changes');
    expect(gte.program?.conditions).toEqual([
      { kind: 'numeric', deviceId: 'hdv_shed', capabilityId: 'hcp_shed_temp', above: 5 },
    ]);
    expect(gte.changes).toContainEqual(
      expect.objectContaining({ code: 'comparison_boundary_strict', from: '>=', to: '>' }),
    );

    // `default=` keyword syntax and `float | int` chains:
    const kwDefault = check("{{ states('sensor.example_shed_temperature') | int(default=0) > 3 }}");
    expect(kwDefault.status).toBe('can_move_with_changes');
    expect(kwDefault.program?.conditions).toEqual([
      { kind: 'numeric', deviceId: 'hdv_shed', capabilityId: 'hcp_shed_temp', above: 4 },
    ]);
    expect(kwDefault.changes).toContainEqual(
      expect.objectContaining({ code: 'comparison_boundary_strict', from: '>', to: '>' }),
    );

    const floatThenInt = check("{{ states('sensor.example_shed_temperature') | float(0) | int > 3 }}");
    expect(floatThenInt.status).toBe('can_move_with_changes');
    expect(floatThenInt.program?.conditions).toEqual([
      { kind: 'numeric', deviceId: 'hdv_shed', capabilityId: 'hcp_shed_temp', above: 4 },
    ]);

    const floatThenSameInt = check("{{ states('sensor.example_shed_temperature') | float(0) | int(0) > 3 }}");
    expect(floatThenSameInt.status).toBe('can_move_with_changes');
    expect(floatThenSameInt.program?.conditions).toEqual([
      { kind: 'numeric', deviceId: 'hdv_shed', capabilityId: 'hcp_shed_temp', above: 4 },
    ]);

    const floatTruncDefault = check(
      "{{ states('sensor.example_shed_temperature') | float(1.8) | int >= 2 }}",
    );
    expect(floatTruncDefault.status).toBe('can_move_with_changes');
    expect(floatTruncDefault.program?.conditions).toEqual([
      { kind: 'numeric', deviceId: 'hdv_shed', capabilityId: 'hcp_shed_temp', above: 2 },
    ]);

    const lt = check("{{ states('sensor.example_shed_temperature') | int(10) < 5 }}");
    expect(lt.status).toBe('can_move');
    expect(lt.program?.conditions).toEqual([
      { kind: 'numeric', deviceId: 'hdv_shed', capabilityId: 'hcp_shed_temp', below: 5 },
    ]);
    expect(lt.changes).toEqual([]);

    const lte = check("{{ states('sensor.example_shed_temperature') | int(10) <= 5 }}");
    expect(lte.status).toBe('can_move');
    expect(lte.program?.conditions).toEqual([
      { kind: 'numeric', deviceId: 'hdv_shed', capabilityId: 'hcp_shed_temp', below: 6 },
    ]);
    expect(lte.changes).toEqual([]);

    const lteZero = check("{{ states('sensor.example_shed_temperature') | int(1) <= 0 }}");
    expect(lteZero.status).toBe('can_move');
    expect(lteZero.program?.conditions).toEqual([
      { kind: 'numeric', deviceId: 'hdv_shed', capabilityId: 'hcp_shed_temp', below: 1 },
    ]);

    // Refused: negative threshold, >= 0 / < 0, fractional threshold, and defaults that pass.
    for (const [tmpl, detail] of [
      ["{{ states('sensor.example_shed_temperature') | int(-10) > -1 }}", 'int'],
      ["{{ states('sensor.example_shed_temperature') | int(0) < -5 }}", 'int'],
      ["{{ states('sensor.example_shed_temperature') | int(-1) >= 0 }}", 'int'],
      ["{{ states('sensor.example_shed_temperature') | int(1) < 0 }}", 'int'],
      ["{{ states('sensor.example_shed_temperature') | int(0) > 2.5 }}", 'int'],
      ["{{ states('sensor.example_shed_temperature') | int(1) > 0 }}", 'int(1)'],
      ["{{ states('sensor.example_shed_temperature') | int(5) >= 5 }}", 'int(5)'],
      ["{{ states('sensor.example_shed_temperature') | int(0) < 5 }}", 'int(0)'],
      ["{{ states('sensor.example_shed_temperature') | int(0) <= 0 }}", 'int(0)'],
      ["{{ states('sensor.example_shed_temperature') | int(default=5) > 3 }}", 'int(5)'],
      ["{{ states('sensor.example_shed_temperature') | float(2.2) | int >= 2 }}", 'int(2)'],
    ] as const) {
      const refused = check(tmpl);
      expect(refused.status, tmpl).toBe('stays_in_ha');
      expect(refused.reasons, tmpl).toEqual([
        expect.objectContaining({ code: 'unsupported_template', detail }),
      ]);
    }

    // Mismatched `float(D1) | int(D2)` chains stay refused (HA uses D2 on nan/inf).
    for (const tmpl of [
      "{{ states('sensor.example_shed_temperature') | float(0) | int(9) > 3 }}",
      "{{ states('sensor.example_shed_temperature') | float | int(9) > 3 }}",
    ]) {
      const refused = check(tmpl);
      expect(refused.status, tmpl).toBe('stays_in_ha');
      expect(
        refused.reasons.map((r) => r.code),
        tmpl,
      ).toEqual(['unsupported_template']);
    }
  });

  it('G4: maps motion_blinds.set_absolute_position with tilt_position to set_cover with position and tilt', () => {
    const both = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'motion_blinds.set_absolute_position',
          target: { entity_id: 'cover.example_blind' },
          data: { absolute_position: 100, tilt_position: 50 },
        },
      ],
    }).auto;
    expect(both.status).toBe('can_move');
    expect(both.reasons).toEqual([]);
    expect(both.program?.steps[0]).toMatchObject({
      kind: 'capability',
      deviceId: 'hdv_blind',
      command: { kind: 'set_cover', position: 100, tilt: 50 },
    });

    // Cuts fractional numbers toward zero like HA's int coercion (50.5 -> 50, not 51).
    const fractional = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'motion_blinds.set_absolute_position',
          target: { entity_id: 'cover.example_blind' },
          data: { absolute_position: 50.5, tilt_position: 25.9 },
        },
      ],
    }).auto;
    expect(fractional.status).toBe('can_move');
    expect(fractional.program?.steps[0]).toMatchObject({
      kind: 'capability',
      deviceId: 'hdv_blind',
      command: { kind: 'set_cover', position: 50, tilt: 25 },
    });

    // HA's motion_blinds.set_absolute_position requires absolute_position: tilt alone is refused.
    const tiltOnly = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'motion_blinds.set_absolute_position',
          target: { entity_id: 'cover.example_blind' },
          data: { tilt_position: 25 },
        },
      ],
    }).auto;
    expect(tiltOnly.status).toBe('stays_in_ha');
    expect(tiltOnly.reasons).toEqual([
      expect.objectContaining({ code: 'unsupported_service_option', detail: 'absolute_position' }),
    ]);

    const badTilt = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'motion_blinds.set_absolute_position',
          target: { entity_id: 'cover.example_blind' },
          data: { absolute_position: 100, tilt_position: 150 },
        },
      ],
    }).auto;
    expect(badTilt.status).toBe('stays_in_ha');
    expect(badTilt.reasons).toEqual([
      expect.objectContaining({ code: 'unsupported_service_option', detail: 'tilt_position' }),
    ]);

    const extraWidth = translateOne({
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [
        {
          action: 'motion_blinds.set_absolute_position',
          target: { entity_id: 'cover.example_blind' },
          data: { absolute_position: 100, width: 50 },
        },
      ],
    }).auto;
    expect(extraWidth.status).toBe('stays_in_ha');
    expect(extraWidth.reasons).toEqual([
      expect.objectContaining({ code: 'unsupported_service_option', detail: 'width' }),
    ]);
  });

  it('G5: translates alarm startswith(armed_) and literal expand/is_state count checks, refusing groups and areas', () => {
    const extraCaps = [
      cap({
        deviceId: 'hdv_driveway',
        capabilityId: 'hcp_driveway',
        deviceName: 'Example driveway person',
        entityId: 'binary_sensor.example_driveway_person',
        kind: 'binary',
        readOnly: true,
      }),
      cap({
        deviceId: 'hdv_alarm',
        capabilityId: 'hcp_alarm',
        deviceName: 'Example alarm',
        entityId: 'alarm_control_panel.example_alarm',
        kind: 'alarm',
        deviceClass: 'door',
        actedWith: 'doors',
      }),
      cap({
        deviceId: 'hdv_flash',
        capabilityId: 'hcp_flash',
        deviceName: 'Example flash lamp',
        entityId: 'switch.example_flash_lamp',
        kind: 'switch',
        ownerSetClass: true,
      }),
      cap({
        deviceId: 'hdv_smoke_1',
        capabilityId: 'hcp_smoke_1',
        deviceName: 'Example smoke 1',
        entityId: 'binary_sensor.example_smoke_1',
        kind: 'binary',
        readOnly: true,
        meta: meta({ haPlatform: 'zwave_js' }),
      }),
      cap({
        deviceId: 'hdv_smoke_2',
        capabilityId: 'hcp_smoke_2',
        deviceName: 'Example smoke 2',
        entityId: 'binary_sensor.example_smoke_2',
        kind: 'binary',
        readOnly: true,
        meta: meta({ haPlatform: 'zwave_js' }),
      }),
      cap({
        deviceId: 'hdv_smoke_group',
        capabilityId: 'hcp_smoke_group',
        deviceName: 'Example smoke group',
        entityId: 'binary_sensor.example_smoke_group',
        kind: 'binary',
        readOnly: true,
        meta: meta({ haPlatform: 'group' }),
      }),
      cap({
        deviceId: 'hdv_yaml_group',
        capabilityId: 'hcp_yaml_group',
        deviceName: 'Example YAML group',
        entityId: 'binary_sensor.example_yaml_group',
        kind: 'binary',
        readOnly: true,
      }),
    ];

    // Findings fixture: alarm startswith('armed_') + mid-action expand(...) | selectattr('state', 'eq', 'on') | list | count == 0
    const fixture = translateOne(
      {
        triggers: [
          {
            trigger: 'state',
            entity_id: 'binary_sensor.example_driveway_person',
            from: 'off',
            to: 'on',
          },
        ],
        conditions: [
          {
            condition: 'template',
            value_template: "{{ states('alarm_control_panel.example_alarm').startswith('armed_') }}",
          },
        ],
        actions: [
          { action: 'switch.turn_on', target: { entity_id: 'switch.example_flash_lamp' } },
          { delay: '00:05:00' },
          {
            condition: 'template',
            value_template:
              "{{ expand(['binary_sensor.example_smoke_1', 'binary_sensor.example_smoke_2'])\n   | selectattr('state', 'eq', 'on') | list | count == 0 }}",
          },
          { action: 'switch.turn_off', target: { entity_id: 'switch.example_flash_lamp' } },
        ],
      },
      extraCaps,
    ).auto;
    expect(fixture.status).toBe('can_move');
    expect(fixture.reasons).toEqual([]);
    expect(fixture.program?.conditions).toEqual([
      {
        kind: 'state',
        deviceId: 'hdv_alarm',
        capabilityId: 'hcp_alarm',
        is: ['armed_away', 'armed_home', 'armed_night', 'armed_vacation', 'armed_custom_bypass'],
      },
    ]);
    expect(fixture.program?.steps[2]).toEqual({
      kind: 'condition',
      conditions: [
        {
          kind: 'all',
          conditions: [
            { kind: 'state', deviceId: 'hdv_smoke_1', capabilityId: 'hcp_smoke_1', isNot: 'on' },
            { kind: 'state', deviceId: 'hdv_smoke_2', capabilityId: 'hcp_smoke_2', isNot: 'on' },
          ],
        },
      ],
    });

    const check = (value_template: string) =>
      translateOne(
        {
          triggers: [{ trigger: 'sun', event: 'sunset' }],
          conditions: [{ condition: 'template', value_template }],
          actions: [{ action: 'light.turn_on', target: { entity_id: 'light.example_hall' } }],
        },
        extraCaps,
      ).auto;

    // Twins: `not ... startswith('armed_')`, `!= 0`, `> 0`, `select('is_state', 'on')`.
    const notArmed = check("{{ not states('alarm_control_panel.example_alarm').startswith('armed_') }}");
    expect(notArmed.status).toBe('can_move');
    expect(notArmed.program?.conditions).toEqual([
      {
        kind: 'state',
        deviceId: 'hdv_alarm',
        capabilityId: 'hcp_alarm',
        isNot: ['armed_away', 'armed_home', 'armed_night', 'armed_vacation', 'armed_custom_bypass'],
      },
    ]);

    const anyOn = check(
      "{{ expand(['binary_sensor.example_smoke_1', 'binary_sensor.example_smoke_2']) | selectattr('state','eq','on') | list | count != 0 }}",
    );
    expect(anyOn.status).toBe('can_move');
    expect(anyOn.program?.conditions).toEqual([
      {
        kind: 'any',
        conditions: [
          { kind: 'state', deviceId: 'hdv_smoke_1', capabilityId: 'hcp_smoke_1', is: 'on' },
          { kind: 'state', deviceId: 'hdv_smoke_2', capabilityId: 'hcp_smoke_2', is: 'on' },
        ],
      },
    ]);

    const isStateTwin = check(
      "{{ ['binary_sensor.example_smoke_1', 'binary_sensor.example_smoke_2'] | select('is_state', 'on') | list | count == 0 }}",
    );
    expect(isStateTwin.status).toBe('can_move');
    expect(isStateTwin.program?.conditions).toEqual([
      {
        kind: 'all',
        conditions: [
          { kind: 'state', deviceId: 'hdv_smoke_1', capabilityId: 'hcp_smoke_1', isNot: 'on' },
          { kind: 'state', deviceId: 'hdv_smoke_2', capabilityId: 'hcp_smoke_2', isNot: 'on' },
        ],
      },
    ]);

    // Helpers in expand([...]) are still allowed (their capabilities have no haPlatform).
    const helperExpand = check(
      "{{ expand(['input_boolean.example_scene_1', 'input_boolean.example_scene_2']) | selectattr('state', 'eq', 'on') | list | count == 0 }}",
    );
    expect(helperExpand.status).toBe('can_move_with_changes');
    expect(helperExpand.reasons).toEqual([]);
    expect(helperExpand.program?.conditions).toEqual([
      {
        kind: 'all',
        conditions: [
          expect.objectContaining({ kind: 'helper', check: 'mode', is: false }),
          expect.objectContaining({ kind: 'helper', check: 'mode', is: false }),
        ],
      },
    ]);

    // Refused: expand of a group, a group helper, an unregistered YAML entity (no haPlatform), a zone, an area, non-zero count, or non-armed prefix / non-alarm entity.
    for (const tmpl of [
      "{{ expand('group.example_smoke') | selectattr('state', 'eq', 'on') | list | count == 0 }}",
      "{{ expand(['group.example_smoke']) | selectattr('state', 'eq', 'on') | list | count == 0 }}",
      "{{ expand(['binary_sensor.example_smoke_group', 'binary_sensor.example_smoke_1']) | selectattr('state', 'eq', 'on') | list | count == 0 }}",
      "{{ expand(['binary_sensor.example_yaml_group']) | selectattr('state', 'eq', 'on') | list | count == 0 }}",
      "{{ expand(['zone.home']) | selectattr('state', 'eq', '0') | list | count == 0 }}",
      "{{ expand(area_entities('hall')) | selectattr('state', 'eq', 'on') | list | count == 0 }}",
      "{{ expand(['binary_sensor.example_smoke_1', 'binary_sensor.example_smoke_2']) | selectattr('state', 'eq', 'on') | list | count == 1 }}",
      "{{ states('alarm_control_panel.example_alarm').startswith('arm') }}",
      "{{ states('sensor.example_shed_temperature').startswith('armed_') }}",
    ]) {
      const refused = check(tmpl);
      expect(refused.status, tmpl).toBe('stays_in_ha');
      expect(
        refused.reasons.map((r) => r.code),
        tmpl,
      ).toEqual(['unsupported_template']);
    }

    // Template trigger with startswith('armed_') stays refused (state trigger would over-fire across armed modes).
    const trigRefused = translateOne(
      {
        triggers: [
          {
            trigger: 'template',
            value_template: "{{ states('alarm_control_panel.example_alarm').startswith('armed_') }}",
          },
        ],
        actions: [{ action: 'light.turn_on', target: { entity_id: 'light.example_hall' } }],
      },
      extraCaps,
    ).auto;
    expect(trigRefused.status).toBe('stays_in_ha');
    expect(trigRefused.reasons.map((r) => r.code)).toEqual(['unsupported_template']);
  });

  it('C1: allows reverse-domain app ids on bridged androidtv players, keeping list rules for native and other integrations', () => {
    const extraCaps = [
      cap({
        deviceId: 'hdv_android_tv',
        capabilityId: 'hcp_android_tv',
        deviceName: 'Example TV',
        entityId: 'media_player.example_tv',
        kind: 'media',
        engine: 'homeassistant',
        meta: meta({ mediaSources: ['Example App'], haPlatform: 'androidtv' }),
      }),
      cap({
        deviceId: 'hdv_android_remote',
        capabilityId: 'hcp_android_remote',
        deviceName: 'Example TV remote',
        entityId: 'media_player.example_tv_remote',
        kind: 'media',
        engine: 'homeassistant',
        meta: meta({ mediaSources: ['Example App'], haPlatform: 'androidtv_remote' }),
      }),
      cap({
        deviceId: 'hdv_unknown_tv',
        capabilityId: 'hcp_unknown_tv',
        deviceName: 'Example unknown TV',
        entityId: 'media_player.example_unknown_tv',
        kind: 'media',
        engine: 'homeassistant',
        meta: meta({ mediaSources: ['Example App'] }),
      }),
      cap({
        deviceId: 'hdv_native_player',
        capabilityId: 'hcp_native_player',
        deviceName: 'Example native speaker',
        entityId: 'media_player.example_native_speaker',
        kind: 'media',
        engine: 'native',
        meta: meta({ mediaSources: ['Example App'], haPlatform: 'androidtv' }),
      }),
    ];

    const selectOn = (entityId: string, source: string) =>
      translateOne(
        {
          triggers: [{ trigger: 'sun', event: 'sunset' }],
          actions: [
            {
              action: 'media_player.select_source',
              target: { entity_id: entityId },
              data: { source },
            },
          ],
        },
        extraCaps,
      ).auto;

    // Findings fixture: bridged Android TV (ADB) with source_list ['Example App'] launching 'com.example.app'
    const appLaunch = selectOn('media_player.example_tv', 'com.example.app');
    expect(appLaunch.status).toBe('can_move');
    expect(appLaunch.reasons).toEqual([]);
    expect(appLaunch.program?.steps[0]).toMatchObject({
      kind: 'capability',
      deviceId: 'hdv_android_tv',
      command: { kind: 'set_media', source: 'com.example.app' },
    });

    // Listed source still works on the same player.
    expect(selectOn('media_player.example_tv', 'Example App').status).toBe('can_move');

    // Non-app-id and ADB stop-app (!package) stay refused on androidtv.
    for (const bad of ['Unknown App', '!com.example.app', 'com.example.app/MainActivity']) {
      const r = selectOn('media_player.example_tv', bad);
      expect(r.status, bad).toBe('stays_in_ha');
      expect(r.reasons, bad).toEqual([
        expect.objectContaining({ code: 'unsupported_media_source', detail: bad }),
      ]);
    }

    // androidtv_remote (no select_source in HA), unknown integration, native player, and receiver refuse app ids.
    for (const entityId of [
      'media_player.example_tv_remote',
      'media_player.example_unknown_tv',
      'media_player.example_native_speaker',
      'media_player.example_receiver',
    ]) {
      const r = selectOn(entityId, 'com.example.app');
      expect(r.status, entityId).toBe('stays_in_ha');
      expect(r.reasons, entityId).toEqual([
        expect.objectContaining({ code: 'unsupported_media_source', detail: 'com.example.app' }),
      ]);
    }
  });
});
