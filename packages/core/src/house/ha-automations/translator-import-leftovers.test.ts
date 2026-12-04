import { describe, expect, it } from 'vitest';
import type { HouseCapabilityMeta, HouseCapabilityState } from '../../domain/house.js';
import type {
  HouseHaMigrationSnapshot,
  RawHaStoredAutomation,
  RawHaStoredHelper,
  RawHaStoredScript,
} from '../../domain/house-ha-automations.js';
import {
  HouseAutomationEngine,
  type HouseAutomationHost,
  type HouseAutomationNotice,
  type HouseEngineTimerHandle,
} from '../automations/engine.js';
import type { HouseAutomationCapabilityInfo, HouseHelperDefinition } from '../automations/model.js';
import { translateHaMigrationSnapshot } from './translator.js';
import type { HouseHaTranslationContext } from './types.js';

const NOW = Date.parse('2026-12-14T06:55:00.000Z'); // Monday

function meta(overrides: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta {
  return { deviceClass: null, unit: null, min: null, max: null, step: null, ...overrides };
}

function makeCap(
  slug: string,
  entityId: string,
  overrides: Partial<HouseAutomationCapabilityInfo> = {},
): HouseAutomationCapabilityInfo {
  return {
    deviceId: `hdv_${slug}`,
    capabilityId: `hcp_${slug}`,
    deviceName: slug.replace(/_/g, ' '),
    capabilityName: slug.replace(/_/g, ' '),
    roomName: 'Kitchen',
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

function makeEngine(initialNow = NOW) {
  let now = initialNow;
  let nextId = 1;
  const scheduled = new Map<number, { dueAt: number; fn: () => void }>();
  const actions: Array<{ deviceId: string; command: unknown }> = [];
  const notices: HouseAutomationNotice[] = [];
  const host: HouseAutomationHost = {
    async executeCapabilityAction(req) {
      actions.push({ deviceId: req.deviceId, command: req.command });
      return { outcome: 'done' };
    },
    emitNotice(notice) {
      notices.push(notice);
    },
  };
  const engine = new HouseAutomationEngine({
    host,
    clock: { now: () => now },
    timers: {
      setTimeout(fn, ms): HouseEngineTimerHandle {
        const id = nextId++;
        scheduled.set(id, { dueAt: now + Math.max(0, ms), fn });
        return { cancel: () => scheduled.delete(id) };
      },
    },
  });
  return {
    engine,
    actions,
    notices,
    async advanceTimers(ms: number) {
      const target = now + ms;
      while (true) {
        let pick: number | null = null;
        let earliest = Number.POSITIVE_INFINITY;
        for (const [id, item] of scheduled) {
          if (item.dueAt <= target && item.dueAt < earliest) {
            earliest = item.dueAt;
            pick = id;
          }
        }
        if (pick === null) break;
        const item = scheduled.get(pick);
        scheduled.delete(pick);
        now = earliest;
        item?.fn();
        await engine.flush();
      }
      now = target;
      await engine.flush();
    },
  };
}

function makeSnapshot(
  automations: RawHaStoredAutomation[],
  helpers: RawHaStoredHelper[] = [],
  scripts: RawHaStoredScript[] = [],
): HouseHaMigrationSnapshot {
  return {
    haVersion: '2026.11.0',
    readWithAdminToken: true,
    missingParts: [],
    automations,
    scripts,
    scenes: [],
    helpers,
    areaNames: { kitchen: 'Kitchen' },
    areaFloorIds: {},
    areaLabels: {},
    entityNames: {},
    entityAreaIds: {},
    entityLabels: {},
    deviceLabels: {},
    entityRegistryIds: {},
  };
}

function makeAuto(id: string, alias: string, config: Record<string, unknown>): RawHaStoredAutomation {
  return {
    entityId: `automation.${id}`,
    haAutomationId: id,
    alias,
    enabled: true,
    configReadable: true,
    config: { id, alias, ...config },
  };
}

describe('HA import: button triggers + trigger_device alerts + new helper kinds', () => {
  const hueOnBtn = makeCap('hue_dimmer_btn1', 'event.kitchen_dimmer_button_1', {
    deviceId: 'hdv_hue_dimmer',
    capabilityId: 'hcp_hue_btn_1',
    deviceName: 'Kitchen dimmer',
    capabilityName: 'Button 1',
    roomName: 'Kitchen',
    kind: 'button',
    readOnly: true,
    actedWith: 'none',
    meta: meta({
      haDomain: 'event',
      haUniqueId: 'hue-btn-1-uuid',
      eventTypes: ['initial_press', 'short_release', 'double_short_release', 'long_press', 'long_release'],
    }),
  });
  const hueOffBtn = makeCap('hue_dimmer_btn4', 'event.kitchen_dimmer_button_4', {
    deviceId: 'hdv_hue_dimmer',
    capabilityId: 'hcp_hue_btn_4',
    deviceName: 'Kitchen dimmer',
    capabilityName: 'Button 4',
    roomName: 'Kitchen',
    kind: 'button',
    readOnly: true,
    actedWith: 'none',
    meta: meta({
      haDomain: 'event',
      haUniqueId: 'hue-btn-4-uuid',
      eventTypes: ['initial_press', 'short_release', 'double_short_release', 'long_press', 'long_release'],
    }),
  });
  const shellyInput0 = makeCap('shelly_input_0', 'event.hall_shelly_input_0', {
    deviceId: 'hdv_shelly_wall',
    capabilityId: 'hcp_shelly_in_0',
    deviceName: 'Hall Shelly',
    capabilityName: 'Input 0',
    roomName: 'Hall',
    kind: 'button',
    readOnly: true,
    actedWith: 'none',
    meta: meta({
      haDomain: 'event',
      eventTypes: ['single_push', 'double_push', 'triple_push', 'long_push'],
    }),
  });
  const shellyInput1 = makeCap('shelly_input_1', 'event.hall_shelly_input_1', {
    deviceId: 'hdv_shelly_wall',
    capabilityId: 'hcp_shelly_in_1',
    deviceName: 'Hall Shelly',
    capabilityName: 'Input 1',
    roomName: 'Hall',
    kind: 'button',
    readOnly: true,
    actedWith: 'none',
    meta: meta({
      haDomain: 'event',
      eventTypes: ['single_push', 'double_push', 'triple_push', 'long_push'],
    }),
  });
  const zhaIdentify = makeCap('zha_identify', 'button.zha_dimmer_identify', {
    deviceId: 'hdv_zha_dimmer',
    capabilityId: 'hcp_zha_identify',
    deviceName: 'ZHA dimmer',
    capabilityName: 'Identify',
    roomName: 'Kitchen',
    kind: 'button',
    readOnly: false,
    actedWith: 'use',
    meta: meta({ haDomain: 'button' }),
  });
  const lamp = makeCap('kitchen_lamp', 'light.kitchen_lamp', {
    deviceName: 'Kitchen lamp',
    roomName: 'Kitchen',
  });
  const frontDoor = makeCap('front_door', 'binary_sensor.front_door', {
    deviceName: 'Front door',
    roomName: 'Hall',
    kind: 'binary',
    readOnly: true,
    actedWith: 'none',
    meta: meta({ deviceClass: 'door' }),
  });

  const baseCtx = (): HouseHaTranslationContext => ({
    capabilities: [hueOnBtn, hueOffBtn, shellyInput0, shellyInput1, zhaIdentify, lamp, frontDoor],
    devices: [
      {
        deviceId: 'hdv_hue_dimmer',
        roomId: 'hrm_kitchen',
        deviceExternalId: 'ha_dev_hue_dimmer',
        entityId: null,
      },
      {
        deviceId: 'hdv_shelly_wall',
        roomId: 'hrm_kitchen',
        deviceExternalId: 'ha_dev_shelly_wall',
        entityId: null,
      },
      {
        deviceId: 'hdv_zha_dimmer',
        roomId: 'hrm_kitchen',
        deviceExternalId: 'ha_dev_zha_dimmer',
        entityId: null,
      },
      {
        deviceId: 'hdv_kitchen_lamp',
        roomId: 'hrm_kitchen',
        deviceExternalId: 'ha_dev_lamp',
        entityId: 'light.kitchen_lamp',
      },
    ],
    rooms: [{ id: 'hrm_kitchen', groupId: 'hgr_ground', name: 'Kitchen', externalAreaId: 'kitchen' }],
    groups: [{ id: 'hgr_ground', name: 'Ground floor', externalFloorId: 'ground' }],
    people: [
      {
        haUserId: 'user_sam',
        haPersonEntityId: 'person.sam',
        haName: 'Sam',
        principalId: 'pri_sam',
        principalName: 'Sam',
        confirmed: true,
      },
    ],
    houseClimateLimits: null,
    houseTempUnit: 'C',
    timeZone: 'UTC',
    nowMs: NOW,
  });

  it('translates a real Hue v2 button device trigger + trigger_device notification and renders it on run', async () => {
    const auto = makeAuto('dimmer_alert', 'Dimmer short release alert', {
      triggers: [
        {
          trigger: 'device',
          device_id: 'ha_dev_hue_dimmer',
          domain: 'hue',
          type: 'short_release',
          subtype: 1,
          unique_id: 'hue-btn-1-uuid',
        },
      ],
      actions: [
        {
          action: 'notify.mobile_app_sam',
          data: {
            message: '{{ trigger.to_state.name }} in {{ area_name(trigger.entity_id) }} pressed',
          },
        },
      ],
    });
    const snapshot = makeSnapshot([auto]);
    const bundle = translateHaMigrationSnapshot(snapshot, baseCtx());
    const tr = bundle.automationByEntityId.get('automation.dimmer_alert');
    expect(tr?.status).toBe('can_move_with_changes');
    expect(tr?.program?.triggers).toEqual([
      {
        kind: 'event',
        deviceId: 'hdv_hue_dimmer',
        capabilityId: 'hcp_hue_btn_1',
        eventKind: 'short_release',
      },
    ]);
    // Translated step.message never bakes English placeholder prose; summary carries structured parts.
    const notifyStep = tr?.program?.steps[0];
    expect(notifyStep?.kind).toBe('notify');
    if (notifyStep?.kind === 'notify') {
      expect(notifyStep.message).not.toContain('the device that started it');
      expect(notifyStep.message).not.toContain('the room');
    }
    const summaryNotify = tr?.summary.steps[0];
    expect(summaryNotify).toMatchObject({
      kind: 'notify',
      parts: [
        { kind: 'trigger_device', field: 'name' },
        { kind: 'text', text: ' in ' },
        { kind: 'trigger_device', field: 'room' },
        { kind: 'text', text: ' pressed' },
      ],
    });

    // Execute translated program in the real engine and verify rendered alert text
    const h = makeEngine();
    h.engine.syncCapabilities([
      { info: hueOnBtn, state: { available: true, stale: false, lastChanged: null } },
      { info: hueOffBtn, state: { available: true, stale: false, lastChanged: null } },
      { info: lamp, state: { available: true, stale: false, lastChanged: null, on: false } },
    ]);
    const trProgram = tr?.program;
    if (!trProgram) throw new Error('expected translated dimmer program');
    h.engine.syncAutomations([{ id: 'aut_dimmer', enabled: true, program: trProgram }]);
    await h.engine.start();

    h.engine.onEvent({
      deviceId: 'hdv_hue_dimmer',
      capabilityId: 'hcp_hue_btn_1',
      eventKind: 'short_release',
      at: NOW,
    });
    await h.engine.flush();
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]?.message).toBe('Kitchen dimmer in Kitchen pressed');
  });

  it('maps Shelly channel 1 to input_0, keeps ZHA Identify-only dimmer in HA, and refuses unsupported button event kinds', () => {
    const snapshot = makeSnapshot([
      makeAuto('shelly_ch1', 'Shelly channel 1 single click', {
        triggers: [
          {
            trigger: 'event',
            event_type: 'shelly.click',
            event_data: { device_id: 'ha_dev_shelly_wall', channel: 1, click_type: 'single' },
          },
        ],
        actions: [{ action: 'light.turn_on', target: { entity_id: 'light.kitchen_lamp' } }],
      }),
      makeAuto('zha_identify_only', 'ZHA dimmer press', {
        triggers: [
          {
            trigger: 'device',
            device_id: 'ha_dev_zha_dimmer',
            domain: 'zha',
            type: 'remote_button_short_press',
            subtype: 'turn_on',
          },
        ],
        actions: [{ action: 'light.turn_on', target: { entity_id: 'light.kitchen_lamp' } }],
      }),
      makeAuto('hue_unsupported_kind', 'Hue quadruple press', {
        triggers: [
          {
            trigger: 'device',
            device_id: 'ha_dev_hue_dimmer',
            domain: 'hue',
            type: 'remote_button_quadruple_press',
            subtype: 1,
            unique_id: 'hue-btn-1-uuid',
          },
        ],
        actions: [{ action: 'light.turn_on', target: { entity_id: 'light.kitchen_lamp' } }],
      }),
    ]);
    const bundle = translateHaMigrationSnapshot(snapshot, baseCtx());

    const shelly = bundle.automationByEntityId.get('automation.shelly_ch1');
    expect(shelly?.status).toBe('can_move');
    expect(shelly?.program?.triggers).toEqual([
      {
        kind: 'event',
        deviceId: 'hdv_shelly_wall',
        capabilityId: 'hcp_shelly_in_0',
        eventKind: 'single_push',
      },
    ]);

    const zha = bundle.automationByEntityId.get('automation.zha_identify_only');
    expect(zha?.status).toBe('stays_in_ha');
    expect(zha?.reasons.map((r) => r.code)).toEqual(['button_press_not_brought_over']);

    const quad = bundle.automationByEntityId.get('automation.hue_unsupported_kind');
    expect(quad?.status).toBe('stays_in_ha');
    expect(quad?.reasons.map((r) => r.code)).toEqual(['button_press_not_brought_over']);

    // Never match a button trigger on internal capabilityId alone.
    const capIdOnlyCtx: HouseHaTranslationContext = {
      ...baseCtx(),
      capabilities: [
        makeCap('mystery_a', 'event.mystery_alpha', {
          deviceId: 'hdv_mystery',
          capabilityId: 'hcp_button_1',
          deviceName: 'Mystery switch',
          capabilityName: 'Alpha',
          kind: 'button',
          readOnly: true,
          actedWith: 'none',
          meta: meta({ haDomain: 'event', eventTypes: ['short_release'] }),
        }),
        makeCap('mystery_b', 'event.mystery_beta', {
          deviceId: 'hdv_mystery',
          capabilityId: 'hcp_button_2',
          deviceName: 'Mystery switch',
          capabilityName: 'Beta',
          kind: 'button',
          readOnly: true,
          actedWith: 'none',
          meta: meta({ haDomain: 'event', eventTypes: ['short_release'] }),
        }),
        lamp,
      ],
      devices: [
        {
          deviceId: 'hdv_mystery',
          roomId: 'hrm_kitchen',
          deviceExternalId: 'ha_dev_mystery',
          entityId: null,
        },
      ],
    };
    const capIdBundle = translateHaMigrationSnapshot(
      makeSnapshot([
        makeAuto('cap_id_guess', 'Guess by cap id', {
          triggers: [
            {
              trigger: 'device',
              device_id: 'ha_dev_mystery',
              domain: 'hue',
              type: 'short_release',
              subtype: 2,
            },
          ],
          actions: [{ action: 'light.turn_on', target: { entity_id: 'light.kitchen_lamp' } }],
        }),
      ]),
      capIdOnlyCtx,
    );
    expect(capIdBundle.automationByEntityId.get('automation.cap_id_guess')?.status).toBe('stays_in_ha');
    expect(
      capIdBundle.automationByEntityId.get('automation.cap_id_guess')?.reasons.map((r) => r.code),
    ).toEqual(['button_press_not_brought_over']);
  });

  it('keeps trigger_device notify templates in HA for mixed person+door automations and for scripts', () => {
    const snapshot = makeSnapshot(
      [
        makeAuto('person_and_door', 'Person or door alert', {
          triggers: [
            { trigger: 'state', entity_id: 'person.sam', to: 'home' },
            { trigger: 'state', entity_id: 'binary_sensor.front_door', to: 'on' },
          ],
          actions: [
            {
              action: 'notify.mobile_app_sam',
              data: { message: '{{ trigger.to_state.name }} changed' },
            },
          ],
        }),
      ],
      [],
      [
        {
          entityId: 'script.notify_trigger',
          alias: 'Notify trigger',
          configReadable: true,
          config: {
            alias: 'Notify trigger',
            sequence: [
              {
                action: 'notify.mobile_app_sam',
                data: { message: '{{ trigger.to_state.name }} triggered' },
              },
            ],
          },
        },
      ],
    );
    const bundle = translateHaMigrationSnapshot(snapshot, baseCtx());

    const mixed = bundle.automationByEntityId.get('automation.person_and_door');
    expect(mixed?.status).toBe('stays_in_ha');
    expect(mixed?.reasons.map((r) => r.code)).toContain('unsupported_template');

    const script = bundle.scriptByEntityId.get('script.notify_trigger');
    expect(script?.status).toBe('stays_in_ha');
    expect(script?.reasons.map((r) => r.code)).toContain('unsupported_template');
  });

  it('handles unusual helpers cleanly without aborting snapshot translation', () => {
    const manyBlocks = Array.from({ length: 120 }, (_, i) => {
      const hh = String(Math.floor((i * 10) / 60) % 24).padStart(2, '0');
      const mm = String((i * 10) % 60).padStart(2, '0');
      const endMin = ((i * 10) % (24 * 60)) + 5;
      const eh = String(Math.floor(endMin / 60)).padStart(2, '0');
      const em = String(endMin % 60).padStart(2, '0');
      return { from: `${hh}:${mm}:00`, to: `${eh}:${em}:00` };
    });
    const helpers: RawHaStoredHelper[] = [
      {
        entityId: 'input_select.case_dupes_two',
        kind: 'input_select',
        entryId: null,
        name: 'Case dupes two',
        state: 'home',
        attributes: { options: ['Home', 'home', 'Away'] },
      },
      {
        entityId: 'input_select.case_dupes_three',
        kind: 'input_select',
        entryId: null,
        name: 'Case dupes three',
        state: 'away',
        attributes: { options: ['Home', 'home', 'Away', 'Night'] },
      },
      {
        entityId: 'schedule.too_many_blocks',
        kind: 'schedule',
        entryId: null,
        name: 'Busy schedule',
        state: 'off',
        attributes: { schedule: { monday: manyBlocks } },
      },
      {
        entityId: 'input_text.short_start',
        kind: 'input_text',
        entryId: null,
        name: 'Short start',
        state: 'hi',
        attributes: { min: 5, max: 40, mode: 'text' },
      },
      {
        entityId: 'input_boolean.still_moves',
        kind: 'input_boolean',
        entryId: null,
        name: 'Still moves',
        state: 'on',
        attributes: {},
      },
    ];

    const bundle = translateHaMigrationSnapshot(makeSnapshot([], helpers), baseCtx());

    const dupTwo = bundle.helperByEntityId.get('input_select.case_dupes_two');
    expect(dupTwo?.definition).toMatchObject({ kind: 'mode', initial: false });
    expect(dupTwo?.selectOptionMap).toEqual({ off: 'Home', on: 'Away', first: 'Home' });

    const dupThree = bundle.helperByEntityId.get('input_select.case_dupes_three');
    expect(dupThree?.definition).toMatchObject({
      kind: 'select',
      options: ['Home', 'Away', 'Night'],
      initial: 'Away',
    });

    const tooMany = bundle.helperByEntityId.get('schedule.too_many_blocks');
    expect(tooMany?.status).toBe('stays_in_ha');
    expect(tooMany?.reasons.map((r) => r.code)).toEqual(['invalid_helper_bounds']);

    const shortText = bundle.helperByEntityId.get('input_text.short_start');
    expect(shortText?.status).toBe('can_move_with_changes');
    expect(shortText?.changes).toContainEqual(
      expect.objectContaining({
        code: 'helper_min_length_lowered',
        from: '5',
        to: '2',
      }),
    );
    expect(shortText?.definition).toMatchObject({
      kind: 'text',
      minLength: 2,
      maxLength: 40,
      initial: 'hi',
    });

    expect(bundle.helperByEntityId.get('input_boolean.still_moves')?.definition).toMatchObject({
      kind: 'mode',
      initial: true,
    });
  });

  it('refuses button event triggers with unsupported event_data filters (Z-Wave property_key/value, ZHA command/args)', () => {
    const zwScene = makeCap('zw_scene', 'event.hall_switch_scene_001', {
      deviceId: 'hdv_zw_switch',
      capabilityId: 'hcp_zw_scene_1',
      deviceName: 'Hall switch',
      capabilityName: 'Scene 001',
      roomName: 'Kitchen',
      kind: 'button',
      readOnly: true,
      actedWith: 'none',
      meta: meta({
        haDomain: 'event',
        eventTypes: ['KeyPressed', 'KeyPressed2x', 'KeyHeldDown', 'KeyReleased'],
      }),
    });
    const ctx: HouseHaTranslationContext = {
      ...baseCtx(),
      capabilities: [...baseCtx().capabilities, zwScene],
      devices: [
        ...(baseCtx().devices ?? []),
        {
          deviceId: 'hdv_zw_switch',
          roomId: 'hrm_kitchen',
          deviceExternalId: 'ha_dev_zw_switch',
          entityId: null,
        },
      ],
    };
    const snapshot = makeSnapshot([
      makeAuto('zw_double_tap', 'Z-Wave double tap', {
        triggers: [
          {
            trigger: 'event',
            event_type: 'zwave_js_value_notification',
            event_data: { device_id: 'ha_dev_zw_switch', property_key: '001', value: 'KeyPressed2x' },
          },
        ],
        actions: [{ action: 'light.turn_off', target: { entity_id: 'light.kitchen_lamp' } }],
      }),
      makeAuto('zha_command_args', 'ZHA command and args', {
        triggers: [
          {
            trigger: 'event',
            event_type: 'zha_event',
            event_data: { device_id: 'ha_dev_zw_switch', command: 'off', args: [0, 1] },
          },
        ],
        actions: [{ action: 'light.turn_off', target: { entity_id: 'light.kitchen_lamp' } }],
      }),
      makeAuto('shelly_with_identity', 'Shelly with identity fields', {
        triggers: [
          {
            trigger: 'event',
            event_type: 'shelly.click',
            event_data: {
              device_id: 'ha_dev_shelly_wall',
              device: 'shellyplusi4-abc',
              generation: 2,
              channel: 1,
              click_type: 'single',
            },
          },
        ],
        actions: [{ action: 'light.turn_off', target: { entity_id: 'light.kitchen_lamp' } }],
      }),
    ]);

    const bundle = translateHaMigrationSnapshot(snapshot, ctx);
    expect(bundle.automationByEntityId.get('automation.zw_double_tap')?.status).toBe('stays_in_ha');
    expect(bundle.automationByEntityId.get('automation.zw_double_tap')?.reasons.map((r) => r.code)).toEqual([
      'button_press_not_brought_over',
    ]);
    expect(bundle.automationByEntityId.get('automation.zha_command_args')?.status).toBe('stays_in_ha');
    expect(
      bundle.automationByEntityId.get('automation.zha_command_args')?.reasons.map((r) => r.code),
    ).toEqual(['button_press_not_brought_over']);
    expect(bundle.automationByEntityId.get('automation.shelly_with_identity')?.status).toBe('can_move');
    expect(bundle.automationByEntityId.get('automation.shelly_with_identity')?.program?.triggers).toEqual([
      {
        kind: 'event',
        deviceId: 'hdv_shelly_wall',
        capabilityId: 'hcp_shelly_in_0',
        eventKind: 'single_push',
      },
    ]);
  });

  it('translates event.* state trigger with attribute event_type and keeps ambiguous multi-button triggers in HA', () => {
    const snapshot = makeSnapshot([
      makeAuto('btn_event_type', 'Button long press', {
        triggers: [
          {
            trigger: 'state',
            entity_id: 'event.kitchen_dimmer_button_1',
            attribute: 'event_type',
            to: 'long_press',
          },
        ],
        actions: [{ action: 'light.turn_off', target: { entity_id: 'light.kitchen_lamp' } }],
      }),
      makeAuto('btn_ambiguous', 'Ambiguous dimmer', {
        triggers: [
          {
            trigger: 'device',
            device_id: 'ha_dev_hue_dimmer',
            domain: 'hue',
            type: 'short_release',
          },
        ],
        actions: [{ action: 'light.turn_off', target: { entity_id: 'light.kitchen_lamp' } }],
      }),
    ]);
    const bundle = translateHaMigrationSnapshot(snapshot, baseCtx());
    expect(bundle.automationByEntityId.get('automation.btn_event_type')?.program?.triggers).toEqual([
      {
        kind: 'event',
        deviceId: 'hdv_hue_dimmer',
        capabilityId: 'hcp_hue_btn_1',
        eventKind: 'long_press',
      },
    ]);
    expect(bundle.automationByEntityId.get('automation.btn_ambiguous')?.reasons.map((r) => r.code)).toEqual([
      'button_press_not_brought_over',
    ]);
  });

  it('translates and runs all five new helper kinds (select 3+, counter, input_text, input_datetime, schedule)', async () => {
    const helpers: RawHaStoredHelper[] = [
      {
        entityId: 'input_select.house_mode',
        kind: 'input_select',
        entryId: null,
        name: 'House mode',
        state: 'Home',
        attributes: { options: ['Home', 'Away', 'Night', 'Guest'] },
      },
      {
        entityId: 'counter.door_opens',
        kind: 'counter',
        entryId: null,
        name: 'Door opens',
        state: '2',
        attributes: { initial: 0, step: 1, minimum: 0, maximum: 50 },
      },
      {
        entityId: 'input_text.daily_note',
        kind: 'input_text',
        entryId: null,
        name: 'Daily note',
        state: 'ready',
        attributes: { min: 0, max: 100, mode: 'text' },
      },
      {
        entityId: 'input_text.secret_pin',
        kind: 'input_text',
        entryId: null,
        name: 'Secret PIN',
        state: '****',
        attributes: { min: 0, max: 20, mode: 'password' },
      },
      {
        entityId: 'input_datetime.morning_time',
        kind: 'input_datetime',
        entryId: null,
        name: 'Morning time',
        state: '07:00:00',
        attributes: { has_date: false, has_time: true },
      },
      {
        entityId: 'input_datetime.morning_end',
        kind: 'input_datetime',
        entryId: null,
        name: 'Morning end',
        state: '08:00:00',
        attributes: { has_date: false, has_time: true },
      },
      {
        entityId: 'schedule.morning_heating',
        kind: 'schedule',
        entryId: null,
        name: 'Morning heating',
        state: 'off',
        attributes: {
          schedule: {
            monday: [{ from: '07:00:00', to: '07:30:00' }],
            tuesday: [],
          },
        },
      },
    ];

    const automations: RawHaStoredAutomation[] = [
      makeAuto('morning_routine', 'Morning routine', {
        triggers: [
          { trigger: 'time', at: 'input_datetime.morning_time' },
          { trigger: 'state', entity_id: 'schedule.morning_heating', to: 'on' },
        ],
        conditions: [
          {
            condition: 'time',
            after: 'input_datetime.morning_time',
            before: 'input_datetime.morning_end',
          },
          { condition: 'state', entity_id: 'input_select.house_mode', state: ['Home', 'Guest'] },
          { condition: 'state', entity_id: 'input_text.daily_note', state: 'ready' },
          { condition: 'state', entity_id: 'schedule.morning_heating', state: 'on' },
        ],
        actions: [
          { action: 'light.turn_on', target: { entity_id: 'light.kitchen_lamp' } },
          { action: 'counter.increment', target: { entity_id: 'counter.door_opens' } },
          {
            action: 'input_select.select_option',
            target: { entity_id: 'input_select.house_mode' },
            data: { option: 'Guest' },
          },
          {
            action: 'input_text.set_value',
            target: { entity_id: 'input_text.daily_note' },
            data: { value: 'done' },
          },
          {
            action: 'input_datetime.set_datetime',
            target: { entity_id: 'input_datetime.morning_time' },
            data: { time: '07:15:00' },
          },
        ],
      }),
      makeAuto('reset_counter', 'Reset counter at 3', {
        triggers: [{ trigger: 'state', entity_id: 'counter.door_opens', to: '3' }],
        actions: [{ action: 'counter.reset', target: { entity_id: 'counter.door_opens' } }],
      }),
    ];

    const snapshot = makeSnapshot(automations, helpers);
    const bundle = translateHaMigrationSnapshot(snapshot, baseCtx());

    // Password input_text stays in HA; the other 6 helpers move cleanly
    expect(bundle.helperByEntityId.get('input_text.secret_pin')?.status).toBe('stays_in_ha');
    for (const eid of [
      'input_select.house_mode',
      'counter.door_opens',
      'input_text.daily_note',
      'input_datetime.morning_time',
      'input_datetime.morning_end',
      'schedule.morning_heating',
    ]) {
      expect(bundle.helperByEntityId.get(eid)?.status).toBe('can_move_with_changes');
      expect(bundle.helperByEntityId.get(eid)?.definition).not.toBeNull();
    }

    const morning = bundle.automationByEntityId.get('automation.morning_routine');
    const reset = bundle.automationByEntityId.get('automation.reset_counter');
    expect(morning?.status).toBe('can_move_with_changes');
    expect(reset?.status).toBe('can_move_with_changes');

    // Run both translated automations in the engine across the 07:00 boundary
    const h = makeEngine(NOW);
    h.engine.setSpot({ lat: 52.0, lon: 4.3, timeZone: 'UTC' });
    h.engine.syncCapabilities([
      {
        info: lamp,
        state: { available: true, stale: false, lastChanged: null, on: false } as HouseCapabilityState,
      },
    ]);
    const defs: HouseHelperDefinition[] = [];
    const states: Record<string, NonNullable<(typeof bundle.helpers)[number]['initialState']>> = {};
    for (const helper of bundle.helpers) {
      if (helper.definition && helper.initialState) {
        defs.push(helper.definition);
        states[helper.definition.id] = helper.initialState;
      }
    }
    h.engine.syncHelpers(defs, states);
    const morningProgram = morning?.program;
    const resetProgram = reset?.program;
    if (!morningProgram || !resetProgram) throw new Error('expected translated programs');
    h.engine.syncAutomations([
      { id: 'aut_morning', enabled: true, program: morningProgram },
      { id: 'aut_reset', enabled: true, program: resetProgram },
    ]);
    await h.engine.start();

    // Advance 5 min to Monday 07:00 UTC: schedule flips ON, morning routine runs, counter hits 3 -> reset runs -> 0
    await h.advanceTimers(5 * 60_000);
    expect(h.actions.map((a) => a.command)).toContainEqual({ kind: 'turn_on' });

    const modeId = bundle.helperByEntityId.get('input_select.house_mode')?.definition?.id ?? '';
    const noteId = bundle.helperByEntityId.get('input_text.daily_note')?.definition?.id ?? '';
    const wakeId = bundle.helperByEntityId.get('input_datetime.morning_time')?.definition?.id ?? '';
    const countId = bundle.helperByEntityId.get('counter.door_opens')?.definition?.id ?? '';
    const snap = h.engine.snapshotHelperStates();
    expect(snap[modeId]).toMatchObject({ kind: 'select', option: 'Guest' });
    expect(snap[noteId]).toMatchObject({ kind: 'text', value: 'done' });
    expect(snap[wakeId]).toMatchObject({ kind: 'datetime', value: '07:15' });
    expect(snap[countId]).toMatchObject({ kind: 'number', value: 0 });
  });
});
