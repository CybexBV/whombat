import { describe, expect, it } from 'vitest';
import { actionRequest } from '../testing.js';
import { HueResourceStore, planHueAction } from './mapper.js';
import type { HueAnyResource } from './types.js';

export function sampleHueResources(): HueAnyResource[] {
  return [
    // Bridge itself (must be excluded from devices)
    {
      id: 'dev-bridge',
      type: 'device',
      product_data: {
        model_id: 'BSB002',
        manufacturer_name: 'Signify Netherlands B.V.',
        product_name: 'Hue Bridge',
        product_archetype: 'bridge_v2',
      },
      metadata: { name: 'Philips Hue', archetype: 'bridge_v2' },
      services: [{ rid: 'bridge-1', rtype: 'bridge' }],
    },
    {
      id: 'bridge-1',
      type: 'bridge',
      owner: { rid: 'dev-bridge', rtype: 'device' },
      bridge_id: '001788fffe123456',
    },

    // Extended color light in Living Room
    {
      id: 'dev-lamp',
      type: 'device',
      product_data: {
        model_id: 'LCA006',
        manufacturer_name: 'Signify Netherlands B.V.',
        product_name: 'Hue color lamp',
        product_archetype: 'sultan_bulb',
      },
      metadata: { name: 'Floor Lamp', archetype: 'sultan_bulb' },
      services: [
        { rid: 'light-lamp', rtype: 'light' },
        { rid: 'conn-lamp', rtype: 'zigbee_connectivity' },
      ],
    },
    {
      id: 'light-lamp',
      type: 'light',
      owner: { rid: 'dev-lamp', rtype: 'device' },
      metadata: { name: 'Floor Lamp', archetype: 'sultan_bulb' },
      on: { on: true },
      dimming: { brightness: 75.4 },
      color_temperature: {
        mirek: 370,
        mirek_valid: true,
        mirek_schema: { mirek_minimum: 153, mirek_maximum: 500 },
      },
      color: {
        xy: { x: 0.4573, y: 0.41 },
        gamut: {
          red: { x: 0.6915, y: 0.3083 },
          green: { x: 0.17, y: 0.7 },
          blue: { x: 0.1532, y: 0.0475 },
        },
        gamut_type: 'C',
      },
    },
    {
      id: 'conn-lamp',
      type: 'zigbee_connectivity',
      owner: { rid: 'dev-lamp', rtype: 'device' },
      status: 'connected',
    },

    // Dimmable-only bulb (disconnected)
    {
      id: 'dev-porch',
      type: 'device',
      product_data: {
        model_id: 'LWA017',
        manufacturer_name: 'Signify Netherlands B.V.',
        product_name: 'Hue white lamp',
        product_archetype: 'classic_bulb',
      },
      metadata: { name: 'Porch Bulb', archetype: 'classic_bulb' },
      services: [
        { rid: 'light-porch', rtype: 'light' },
        { rid: 'conn-porch', rtype: 'zigbee_connectivity' },
      ],
    },
    {
      id: 'light-porch',
      type: 'light',
      owner: { rid: 'dev-porch', rtype: 'device' },
      metadata: { name: 'Porch Bulb', archetype: 'classic_bulb' },
      on: { on: false },
      dimming: { brightness: 100 },
    },
    {
      id: 'conn-porch',
      type: 'zigbee_connectivity',
      owner: { rid: 'dev-porch', rtype: 'device' },
      status: 'disconnected',
    },

    // Hue Smart Plug (mapped to switch / outlet)
    {
      id: 'dev-plug',
      type: 'device',
      product_data: {
        model_id: 'LOM001',
        manufacturer_name: 'Signify Netherlands B.V.',
        product_name: 'Hue smart plug',
        product_archetype: 'plug',
      },
      metadata: { name: 'Coffee Plug', archetype: 'plug' },
      services: [
        { rid: 'light-plug', rtype: 'light' },
        { rid: 'conn-plug', rtype: 'zigbee_connectivity' },
      ],
    },
    {
      id: 'light-plug',
      type: 'light',
      owner: { rid: 'dev-plug', rtype: 'device' },
      metadata: { name: 'Coffee Plug', archetype: 'plug' },
      on: { on: false },
    },
    {
      id: 'conn-plug',
      type: 'zigbee_connectivity',
      owner: { rid: 'dev-plug', rtype: 'device' },
      status: 'connected',
    },

    // Motion sensor (motion + temperature + light_level + battery)
    {
      id: 'dev-motion',
      type: 'device',
      product_data: {
        model_id: 'SML003',
        manufacturer_name: 'Signify Netherlands B.V.',
        product_name: 'Hue motion sensor',
        product_archetype: 'unknown_archetype',
      },
      metadata: { name: 'Hall Sensor' },
      services: [
        { rid: 'motion-1', rtype: 'motion' },
        { rid: 'temp-1', rtype: 'temperature' },
        { rid: 'lux-1', rtype: 'light_level' },
        { rid: 'pwr-motion', rtype: 'device_power' },
        { rid: 'conn-motion', rtype: 'zigbee_connectivity' },
      ],
    },
    {
      id: 'motion-1',
      type: 'motion',
      owner: { rid: 'dev-motion', rtype: 'device' },
      enabled: true,
      motion: {
        motion: true,
        motion_valid: true,
        motion_report: { changed: '2026-01-15T11:55:00.000Z', motion: true },
      },
    },
    {
      id: 'temp-1',
      type: 'temperature',
      owner: { rid: 'dev-motion', rtype: 'device' },
      enabled: true,
      temperature: {
        temperature: 20.42,
        temperature_valid: true,
        temperature_report: { changed: '2026-01-15T11:50:00.000Z', temperature: 20.42 },
      },
    },
    {
      id: 'lux-1',
      type: 'light_level',
      owner: { rid: 'dev-motion', rtype: 'device' },
      enabled: true,
      light: {
        light_level: 20_001,
        light_level_valid: true,
        light_level_report: { changed: '2026-01-15T11:52:00.000Z', light_level: 20_001 },
      },
    },
    {
      id: 'pwr-motion',
      type: 'device_power',
      owner: { rid: 'dev-motion', rtype: 'device' },
      power_state: { battery_state: 'normal', battery_level: 84 },
    },
    {
      id: 'conn-motion',
      type: 'zigbee_connectivity',
      owner: { rid: 'dev-motion', rtype: 'device' },
      status: 'connected',
    },

    // Hue Secure contact sensor
    {
      id: 'dev-contact',
      type: 'device',
      product_data: {
        model_id: 'SOC001',
        manufacturer_name: 'Signify Netherlands B.V.',
        product_name: 'Hue secure contact sensor',
      },
      metadata: { name: 'Front Door' },
      services: [
        { rid: 'contact-1', rtype: 'contact' },
        { rid: 'pwr-contact', rtype: 'device_power' },
        { rid: 'conn-contact', rtype: 'zigbee_connectivity' },
      ],
    },
    {
      id: 'contact-1',
      type: 'contact',
      owner: { rid: 'dev-contact', rtype: 'device' },
      enabled: true,
      contact_report: { changed: '2026-01-15T11:00:00.000Z', state: 'no_contact' },
    },
    {
      id: 'pwr-contact',
      type: 'device_power',
      owner: { rid: 'dev-contact', rtype: 'device' },
      power_state: { battery_state: 'normal', battery_level: 95 },
    },
    {
      id: 'conn-contact',
      type: 'zigbee_connectivity',
      owner: { rid: 'dev-contact', rtype: 'device' },
      status: 'connected',
    },

    // 4-button Hue Dimmer Switch (unsorted order in API to verify sorting by control_id)
    {
      id: 'dev-dimmer',
      type: 'device',
      product_data: {
        model_id: 'RWL022',
        manufacturer_name: 'Signify Netherlands B.V.',
        product_name: 'Hue dimmer switch',
      },
      metadata: { name: 'Living Dimmer' },
      services: [
        { rid: 'btn-2', rtype: 'button' },
        { rid: 'btn-1', rtype: 'button' },
        { rid: 'pwr-dimmer', rtype: 'device_power' },
        { rid: 'conn-dimmer', rtype: 'zgp_connectivity' },
      ],
    },
    {
      id: 'btn-2',
      type: 'button',
      owner: { rid: 'dev-dimmer', rtype: 'device' },
      metadata: { control_id: 2 },
      button: { button_report: { updated: '2026-01-15T10:00:00.000Z', event: 'short_release' } },
    },
    {
      id: 'btn-1',
      type: 'button',
      owner: { rid: 'dev-dimmer', rtype: 'device' },
      metadata: { control_id: 1 },
      button: { button_report: { updated: '2026-01-15T10:30:00.000Z', event: 'initial_press' } },
    },
    {
      id: 'pwr-dimmer',
      type: 'device_power',
      owner: { rid: 'dev-dimmer', rtype: 'device' },
      power_state: { battery_state: 'low', battery_level: 18 },
    },
    {
      id: 'conn-dimmer',
      type: 'zgp_connectivity',
      owner: { rid: 'dev-dimmer', rtype: 'device' },
      status: 'unidirectional_incoming',
    },

    // Room with grouped_light and scenes
    {
      id: 'room-living',
      type: 'room',
      metadata: { name: 'Living Room', archetype: 'living_room' },
      children: [
        { rid: 'dev-lamp', rtype: 'device' },
        { rid: 'dev-dimmer', rtype: 'device' },
      ],
      services: [{ rid: 'gl-living', rtype: 'grouped_light' }],
    },
    {
      id: 'gl-living',
      type: 'grouped_light',
      owner: { rid: 'room-living', rtype: 'room' },
      on: { on: true },
      dimming: { brightness: 75.4 },
    },
    {
      id: 'scene-relax',
      type: 'scene',
      metadata: { name: 'Relax' },
      group: { rid: 'room-living', rtype: 'room' },
      status: { active: 'static', last_recall: '2026-01-15T11:45:00.000Z' },
    },

    // Zone containing the Porch Bulb (which has no room, so its suggestedRoom falls back to the zone)
    {
      id: 'zone-outside',
      type: 'zone',
      metadata: { name: 'Outside', archetype: 'porch' },
      children: [{ rid: 'light-porch', rtype: 'light' }],
      services: [{ rid: 'gl-outside', rtype: 'grouped_light' }],
    },
    {
      id: 'gl-outside',
      type: 'grouped_light',
      owner: { rid: 'zone-outside', rtype: 'zone' },
      on: { on: false },
      dimming: { brightness: 100 },
    },
    {
      id: 'scene-night',
      type: 'scene',
      metadata: { name: 'Nightlight' },
      group: { rid: 'zone-outside', rtype: 'zone' },
      status: { active: 'inactive' },
    },

    // Room mixing a bulb and a smart plug: must NOT expose grouped_light, but keeps scenes.
    {
      id: 'dev-kitchen-lamp',
      type: 'device',
      product_data: {
        model_id: 'LWA017',
        manufacturer_name: 'Signify Netherlands B.V.',
        product_name: 'Hue white lamp',
      },
      metadata: { name: 'Kitchen Ceiling' },
      services: [{ rid: 'light-kitchen', rtype: 'light' }],
    },
    {
      id: 'light-kitchen',
      type: 'light',
      owner: { rid: 'dev-kitchen-lamp', rtype: 'device' },
      metadata: { name: 'Kitchen Ceiling' },
      on: { on: true },
      dimming: { brightness: 50 },
    },
    {
      id: 'room-kitchen',
      type: 'room',
      metadata: { name: 'Kitchen', archetype: 'kitchen' },
      children: [
        { rid: 'dev-kitchen-lamp', rtype: 'device' },
        { rid: 'dev-plug', rtype: 'device' },
      ],
      services: [{ rid: 'gl-kitchen', rtype: 'grouped_light' }],
    },
    {
      id: 'gl-kitchen',
      type: 'grouped_light',
      owner: { rid: 'room-kitchen', rtype: 'room' },
      on: { on: true },
      dimming: { brightness: 50 },
    },
    {
      id: 'scene-cook',
      type: 'scene',
      metadata: { name: 'Cooking' },
      group: { rid: 'room-kitchen', rtype: 'room' },
      status: { active: 'inactive' },
    },
  ];
}

describe('HueResourceStore mapping', () => {
  it('maps every physical device type, room/zone group device, capability meta, and state', () => {
    const store = new HueResourceStore();
    const delta = store.replaceAll(sampleHueResources());
    expect(delta.devicesChanged).toBe(true);
    expect(delta.buttonEvents).toEqual([]);

    const byKey = new Map(store.devices().map((d) => [d.key, d]));
    expect(byKey.has('dev-bridge')).toBe(false);

    // Color light (whole-percent brightness, floored Kelvin, no nameKey for user-named light)
    const lamp = byKey.get('dev-lamp');
    expect(lamp?.suggestedRoom).toBe('Living Room');
    expect(lamp?.capabilities).toEqual([
      expect.objectContaining({
        key: 'light:light-lamp',
        kind: 'light',
        readOnly: false,
        meta: expect.objectContaining({
          supportsBrightness: true,
          supportsColorTemp: true,
          supportsColor: true,
          minColorTempK: 2000,
          maxColorTempK: 6535,
          matter: true,
        }),
      }),
    ]);
    expect(lamp?.capabilities[0]?.meta.nameKey).toBeUndefined();
    const lampState = store.stateOf('dev-lamp', 'light:light-lamp');
    expect(lampState).toMatchObject({
      available: true,
      stale: false,
      on: true,
      brightness: 75,
      colorTempK: 2702,
    });
    expect(lampState?.rgb).toHaveLength(3);

    // Disconnected dimmable bulb with zone fallback for suggestedRoom
    const porch = byKey.get('dev-porch');
    expect(porch?.suggestedRoom).toBe('Outside');
    expect(porch?.capabilities[0]?.meta).toMatchObject({
      supportsBrightness: true,
      supportsColorTemp: false,
      supportsColor: false,
    });
    expect(store.stateOf('dev-porch', 'light:light-porch')?.available).toBe(false);

    // Smart plug mapped as outlet switch
    const plug = byKey.get('dev-plug');
    expect(plug?.capabilities[0]).toMatchObject({
      key: 'light:light-plug',
      kind: 'switch',
      readOnly: false,
      meta: { deviceClass: 'outlet', matter: true },
    });
    expect(store.stateOf('dev-plug', 'light:light-plug')?.on).toBe(false);

    // Motion sensor (motion, 1-decimal temperature, illuminance lux, secondary battery — all with generic nameKey)
    const motion = byKey.get('dev-motion');
    expect(
      motion?.capabilities.map((c) => [c.key, c.kind, c.meta.deviceClass, c.meta.matter, c.meta.nameKey]),
    ).toEqual([
      ['motion:motion-1', 'binary', 'motion', true, 'motion'],
      ['temperature:temp-1', 'sensor', 'temperature', true, 'temperature'],
      ['light_level:lux-1', 'sensor', 'illuminance', true, 'illuminance'],
      ['device_power:pwr-motion', 'sensor', 'battery', false, 'battery'],
    ]);
    expect(store.stateOf('dev-motion', 'motion:motion-1')).toMatchObject({
      available: true,
      on: true,
      value: true,
      lastChanged: '2026-01-15T11:55:00.000Z',
    });
    expect(store.stateOf('dev-motion', 'temperature:temp-1')).toMatchObject({
      available: true,
      temperature: 20.4,
      value: 20.4,
      unit: '°C',
    });
    expect(store.stateOf('dev-motion', 'light_level:lux-1')).toMatchObject({
      available: true,
      value: 100,
      unit: 'lx',
    });
    expect(store.stateOf('dev-motion', 'device_power:pwr-motion')).toMatchObject({
      available: true,
      value: 84,
      unit: '%',
    });

    // Contact sensor preserves device name for door-word classification and maps no_contact -> open
    const contact = byKey.get('dev-contact');
    expect(contact?.capabilities[0]).toMatchObject({
      key: 'contact:contact-1',
      kind: 'binary',
      name: 'Front Door',
      readOnly: true,
      meta: { deviceClass: 'opening', isContact: true, matter: true },
    });
    expect(store.stateOf('dev-contact', 'contact:contact-1')).toMatchObject({
      available: true,
      on: true,
      contactOpen: true,
      value: true,
    });

    // Dimmer switch buttons sorted by control_id with generic nameKey + nameNumber
    const dimmer = byKey.get('dev-dimmer');
    expect(dimmer?.capabilities.map((c) => [c.key, c.name, c.meta.nameKey, c.meta.nameNumber])).toEqual([
      ['button:btn-1', 'Button 1', 'button', 1],
      ['button:btn-2', 'Button 2', 'button', 2],
      ['device_power:pwr-dimmer', 'Battery', 'battery', undefined],
    ]);
    expect(store.stateOf('dev-dimmer', 'button:btn-1')).toMatchObject({
      available: true,
      lastPressedAt: '2026-01-15T10:30:00.000Z',
    });

    // Room group device (all switchable members are lights -> grouped_light exposed)
    const livingGroup = byKey.get('group:room-living');
    expect(livingGroup).toMatchObject({
      key: 'group:room-living',
      name: 'Living Room',
      model: 'Hue room',
      suggestedRoom: 'Living Room',
    });
    expect(livingGroup?.capabilities.map((c) => [c.key, c.kind, c.meta.deviceClass])).toEqual([
      ['grouped_light:gl-living', 'light', 'group'],
      ['scene:scene-relax', 'scene', null],
    ]);
    expect(livingGroup?.capabilities[0]?.meta).toMatchObject({
      supportsBrightness: true,
      supportsColorTemp: true,
      supportsColor: true,
    });
    expect(store.stateOf('group:room-living', 'grouped_light:gl-living')?.brightness).toBe(75);
    expect(store.stateOf('group:room-living', 'scene:scene-relax')).toMatchObject({
      available: true,
      on: true,
      lastChanged: '2026-01-15T11:45:00.000Z',
    });

    // Kitchen mixes a bulb and a smart plug -> grouped_light is omitted, scene stays.
    const kitchenGroup = byKey.get('group:room-kitchen');
    expect(kitchenGroup?.capabilities.map((c) => [c.key, c.kind])).toEqual([['scene:scene-cook', 'scene']]);

    // Zone group device
    const outsideGroup = byKey.get('group:zone-outside');
    expect(outsideGroup?.model).toBe('Hue zone');
    expect(outsideGroup?.suggestedRoom).toBe('Outside');
    expect(outsideGroup?.capabilities.map((c) => c.key)).toEqual([
      'grouped_light:gl-outside',
      'scene:scene-night',
    ]);
  });

  it('merges partial SSE updates without losing gamut or mirek_schema, and deduplicates button presses', () => {
    const store = new HueResourceStore();
    store.replaceAll(sampleHueResources());

    // Partial light update switches from CT to XY color mode.
    const update1 = store.applySseEnvelope(
      {
        type: 'update',
        creationtime: '2026-01-15T12:01:00Z',
        data: [
          {
            id: 'light-lamp',
            type: 'light',
            color_temperature: { mirek: null, mirek_valid: false },
            color: { xy: { x: 0.6915, y: 0.3083 } },
          },
        ],
      },
      Date.UTC(2026, 0, 15, 12, 1, 0),
    );
    expect(update1.devicesChanged).toBe(false);
    expect(store.stateOf('dev-lamp', 'light:light-lamp')).toMatchObject({
      on: true,
      brightness: 75,
      colorTempK: null,
      rgb: [255, 44, 0],
      lastChanged: '2026-01-15T12:01:00.000Z',
    });
    expect(store.bindingOf('dev-lamp', 'light:light-lamp')?.gamut).not.toBeNull();
    expect(store.bindingOf('dev-lamp', 'light:light-lamp')?.maxMirek).toBe(500);

    // Live button press emits event once and ignores an identical duplicate.
    const pressEnvelope = {
      type: 'update',
      creationtime: '2026-01-15T12:02:00Z',
      data: [
        {
          id: 'btn-1',
          type: 'button',
          button: { button_report: { updated: '2026-01-15T12:02:00.000Z', event: 'short_release' } },
        },
      ],
    };
    const first = store.applySseEnvelope(pressEnvelope, Date.UTC(2026, 0, 15, 12, 2, 0));
    expect(first.buttonEvents).toEqual([
      {
        deviceKey: 'dev-dimmer',
        capabilityKey: 'button:btn-1',
        kind: 'short_release',
        at: Date.UTC(2026, 0, 15, 12, 2, 0),
      },
    ]);
    const duplicate = store.applySseEnvelope(pressEnvelope, Date.UTC(2026, 0, 15, 12, 2, 1));
    expect(duplicate.buttonEvents).toEqual([]);
  });

  it('handles SSE add, delete, and connectivity availability updates', () => {
    const store = new HueResourceStore();
    store.replaceAll(sampleHueResources());

    const connDrop = store.applySseEnvelope(
      {
        type: 'update',
        creationtime: '2026-01-15T12:03:00Z',
        data: [{ id: 'conn-lamp', type: 'zigbee_connectivity', status: 'disconnected' }],
      },
      Date.UTC(2026, 0, 15, 12, 3, 0),
    );
    expect(connDrop.stateChanges).toEqual([
      expect.objectContaining({
        deviceKey: 'dev-lamp',
        capabilityKey: 'light:light-lamp',
        state: expect.objectContaining({ available: false }),
      }),
    ]);

    const added = store.applySseEnvelope(
      {
        type: 'add',
        creationtime: '2026-01-15T12:04:00Z',
        data: [
          {
            id: 'dev-new',
            type: 'device',
            metadata: { name: 'Desk Lamp' },
            services: [{ rid: 'light-new', rtype: 'light' }],
          },
          {
            id: 'light-new',
            type: 'light',
            owner: { rid: 'dev-new', rtype: 'device' },
            metadata: { name: 'Desk Lamp' },
            on: { on: true },
            dimming: { brightness: 50 },
          },
        ],
      },
      Date.UTC(2026, 0, 15, 12, 4, 0),
    );
    expect(added.devicesChanged).toBe(true);
    expect(store.devices().some((d) => d.key === 'dev-new')).toBe(true);

    const removed = store.applySseEnvelope(
      {
        type: 'delete',
        creationtime: '2026-01-15T12:05:00Z',
        data: [
          { id: 'light-new', type: 'light' },
          { id: 'dev-new', type: 'device' },
        ],
      },
      Date.UTC(2026, 0, 15, 12, 5, 0),
    );
    expect(removed.devicesChanged).toBe(true);
    expect(store.devices().some((d) => d.key === 'dev-new')).toBe(false);
  });

  it('plans valid actions and rejects unsupported, out-of-range, unavailable, and read-only actions', () => {
    const store = new HueResourceStore();
    store.replaceAll(sampleHueResources());

    const lampBinding = store.bindingOf('dev-lamp', 'light:light-lamp');
    const lampState = store.stateOf('dev-lamp', 'light:light-lamp');

    expect(
      planHueAction(
        actionRequest({
          deviceKey: 'dev-lamp',
          capabilityKey: 'light:light-lamp',
          kind: 'light',
          action: { kind: 'set_brightness', brightness: 0 },
        }),
        lampBinding,
        lampState,
        true,
      ),
    ).toEqual({
      ok: true,
      lane: 'light',
      path: '/clip/v2/resource/light/light-lamp',
      body: { on: { on: false } },
    });

    expect(
      planHueAction(
        actionRequest({
          deviceKey: 'dev-lamp',
          capabilityKey: 'light:light-lamp',
          kind: 'light',
          action: { kind: 'set_color_temp', colorTempK: 1500 },
        }),
        lampBinding,
        lampState,
        true,
      ),
    ).toEqual({ ok: false, errorCode: 'out_of_range' });

    expect(
      planHueAction(
        actionRequest({
          deviceKey: 'dev-motion',
          capabilityKey: 'motion:motion-1',
          kind: 'binary',
          action: { kind: 'turn_on' },
        }),
        store.bindingOf('dev-motion', 'motion:motion-1'),
        store.stateOf('dev-motion', 'motion:motion-1'),
        true,
      ),
    ).toEqual({ ok: false, errorCode: 'read_only' });

    expect(
      planHueAction(
        actionRequest({
          deviceKey: 'dev-porch',
          capabilityKey: 'light:light-porch',
          kind: 'light',
          action: { kind: 'turn_on' },
        }),
        store.bindingOf('dev-porch', 'light:light-porch'),
        store.stateOf('dev-porch', 'light:light-porch'),
        true,
      ),
    ).toEqual({ ok: false, errorCode: 'unavailable' });

    expect(
      planHueAction(
        actionRequest({
          deviceKey: 'group:room-living',
          capabilityKey: 'scene:scene-relax',
          kind: 'scene',
          action: { kind: 'activate_scene' },
        }),
        store.bindingOf('group:room-living', 'scene:scene-relax'),
        store.stateOf('group:room-living', 'scene:scene-relax'),
        true,
      ),
    ).toEqual({
      ok: true,
      lane: 'group',
      path: '/clip/v2/resource/scene/scene-relax',
      body: { recall: { action: 'active' } },
    });
  });

  it('marks disabled sensors unavailable and applies sensor + grouped_light SSE updates', () => {
    const store = new HueResourceStore();
    store.replaceAll(sampleHueResources());

    store.applySseEnvelope(
      {
        type: 'update',
        creationtime: '2026-01-15T12:10:00Z',
        data: [
          { id: 'motion-1', type: 'motion', enabled: false },
          {
            id: 'temp-1',
            type: 'temperature',
            temperature: { temperature_report: { changed: '2026-01-15T12:10:00Z', temperature: 21.75 } },
          },
          {
            id: 'lux-1',
            type: 'light_level',
            light: { light_level_report: { changed: '2026-01-15T12:10:00Z', light_level: 10_001 } },
          },
          {
            id: 'pwr-motion',
            type: 'device_power',
            power_state: { battery_state: 'low', battery_level: 15 },
          },
          {
            id: 'gl-living',
            type: 'grouped_light',
            on: { on: false },
            dimming: { brightness: 0 },
          },
        ],
      },
      Date.UTC(2026, 0, 15, 12, 10, 0),
    );

    expect(store.stateOf('dev-motion', 'motion:motion-1')?.available).toBe(false);
    expect(store.stateOf('dev-motion', 'temperature:temp-1')?.temperature).toBe(21.8);
    expect(store.stateOf('dev-motion', 'light_level:lux-1')?.value).toBe(10);
    expect(store.stateOf('dev-motion', 'device_power:pwr-motion')?.value).toBe(15);
    expect(store.stateOf('group:room-living', 'grouped_light:gl-living')).toMatchObject({
      on: false,
      brightness: 0,
    });
  });

  it('flags needsResync when an SSE update names an unknown tracked resource, not untracked types', () => {
    const store = new HueResourceStore();
    store.replaceAll(sampleHueResources());

    const unknownLight = store.applySseEnvelope(
      {
        type: 'update',
        creationtime: '2026-01-15T12:12:00Z',
        data: [{ id: 'light-brand-new', type: 'light', on: { on: true } }],
      },
      Date.UTC(2026, 0, 15, 12, 12, 0),
    );
    expect(unknownLight.needsResync).toBe(true);

    const untracked = store.applySseEnvelope(
      {
        type: 'update',
        creationtime: '2026-01-15T12:12:01Z',
        data: [{ id: 'ent-1', type: 'entertainment', status: 'inactive' }],
      },
      Date.UTC(2026, 0, 15, 12, 12, 1),
    );
    expect(untracked.needsResync).toBe(false);
  });
});
