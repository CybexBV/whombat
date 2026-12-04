import { describe, expect, it } from 'vitest';
import type { HouseCapabilityMeta, HouseCapabilityState } from '../../domain/house.js';
import type {
  HouseHaMigrationSnapshot,
  RawHaStoredAutomation,
  RawHaStoredHelper,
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
): HouseHaMigrationSnapshot {
  return {
    haVersion: '2026.11.0',
    readWithAdminToken: true,
    missingParts: [],
    automations,
    scripts: [],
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
      eventTypes: ['initial_press', 'short_release', 'double_short_release', 'long_press', 'long_release'],
    }),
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
    capabilities: [hueOnBtn, hueOffBtn, lamp, frontDoor],
    devices: [
      {
        deviceId: 'hdv_hue_dimmer',
        roomId: 'hrm_kitchen',
        deviceExternalId: 'ha_dev_hue_dimmer',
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
    people: [],
    houseClimateLimits: null,
    houseTempUnit: 'C',
    timeZone: 'UTC',
    nowMs: NOW,
  });

  it('translates a Hue dimmer button device trigger + trigger_device notification and renders it on run', async () => {
    const auto = makeAuto('dimmer_alert', 'Dimmer double press alert', {
      triggers: [
        {
          trigger: 'device',
          device_id: 'ha_dev_hue_dimmer',
          domain: 'hue',
          type: 'remote_button_double_press',
          subtype: 'turn_off',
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
        capabilityId: 'hcp_hue_btn_4',
        eventKind: 'double_short_release',
      },
    ]);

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
      capabilityId: 'hcp_hue_btn_4',
      eventKind: 'double_short_release',
      at: NOW,
    });
    await h.engine.flush();
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]?.message).toBe('Kitchen dimmer in Kitchen pressed');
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
