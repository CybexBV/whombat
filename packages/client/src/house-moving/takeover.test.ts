import type { HouseMoveMatchItem, HouseNativeFound, HouseNativeInstanceSummary } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { hasSharedHaDevices, houseTakeoverOffers, isSharedTakeoverIntegration } from './takeover';

function match(overrides: Partial<HouseMoveMatchItem>): HouseMoveMatchItem {
  return {
    deviceId: 'hdv_1',
    deviceName: 'Reading lamp',
    haSourceId: 'hsr_ha',
    haDeviceId: 'ha_1',
    haIntegrationDomain: 'hue',
    nativeSourceId: null,
    nativeIntegration: null,
    sharing: null,
    scope: null,
    status: 'unmatched',
    nativeDeviceKey: null,
    nativeDeviceName: null,
    proofs: [],
    candidateKeys: [],
    activeMoveId: null,
    ...overrides,
  };
}

function found(overrides: Partial<HouseNativeFound>): HouseNativeFound {
  return {
    integration: 'hue',
    key: 'hue-001',
    name: 'Hue Bridge',
    model: 'BSB002',
    host: '192.0.2.20',
    port: 443,
    alreadySetUp: false,
    ...overrides,
  };
}

function inst(overrides: Partial<HouseNativeInstanceSummary>): HouseNativeInstanceSummary {
  return {
    id: 'hin_1',
    integration: 'hue',
    title: 'Hue Bridge',
    uniqueKey: 'hue-001',
    enabled: true,
    answering: true,
    downSince: null,
    deviceCount: 3,
    sourceId: 'hsr_hue',
    ...overrides,
  };
}

describe('house take-over offers', () => {
  it('recognizes shared integrations and rejects take-over protocols', () => {
    expect(isSharedTakeoverIntegration('hue')).toBe(true);
    expect(isSharedTakeoverIntegration('shelly')).toBe(true);
    expect(isSharedTakeoverIntegration('homewizard')).toBe(true);
    expect(isSharedTakeoverIntegration('sonos')).toBe(true);
    expect(isSharedTakeoverIntegration('zigbee')).toBe(false);
    expect(isSharedTakeoverIntegration('zwave')).toBe(false);
    expect(isSharedTakeoverIntegration('matter')).toBe(false);
    expect(isSharedTakeoverIntegration('knx')).toBe(false);
    expect(isSharedTakeoverIntegration('nibe')).toBe(false);
  });

  it('detects whether Home Assistant has unmoved shared devices', () => {
    expect(hasSharedHaDevices([])).toBe(false);
    expect(hasSharedHaDevices([match({ haIntegrationDomain: 'zha' })])).toBe(false);
    expect(hasSharedHaDevices([match({ haIntegrationDomain: 'hue', activeMoveId: 'hmv_1' })])).toBe(false);
    expect(hasSharedHaDevices([match({ haIntegrationDomain: 'hue' })])).toBe(true);
    expect(hasSharedHaDevices([match({ haIntegrationDomain: 'homewizard' })])).toBe(true);
    expect(hasSharedHaDevices([match({ haIntegrationDomain: 'motion_blinds' })])).toBe(true);
  });

  it('offers setup_and_move for a found Hue bridge matching HA devices and skips unrelated or takeover hubs', () => {
    const offers = houseTakeoverOffers({
      matches: [
        match({ deviceId: 'hdv_1', haIntegrationDomain: 'hue' }),
        match({ deviceId: 'hdv_2', haIntegrationDomain: 'hue' }),
        match({ deviceId: 'hdv_3', haIntegrationDomain: 'zha' }),
      ],
      found: [
        found({ integration: 'hue', key: 'hue-1', name: 'Philips Hue Bridge', host: '192.0.2.20' }),
        found({ integration: 'homewizard', key: 'hw-1', name: 'P1 Meter', host: '192.0.2.42' }),
        found({ integration: 'zigbee', key: 'zb-1', name: 'Zigbee stick', host: null }),
      ],
      instances: [],
    });

    expect(offers).toEqual([
      expect.objectContaining({
        mode: 'setup_and_move',
        integration: 'hue',
        title: 'Philips Hue Bridge',
        host: '192.0.2.20',
        haDeviceCount: 2,
        matchedDeviceCount: 0,
        nativeSourceId: null,
      }),
    ]);
  });

  it('offers move_matched when already connected and answering, and skips down or already-matched-only hubs', () => {
    const offers = houseTakeoverOffers({
      matches: [
        match({
          deviceId: 'hdv_1',
          haIntegrationDomain: 'hue',
          nativeSourceId: 'hsr_hue',
          nativeIntegration: 'hue',
          status: 'matched',
        }),
        match({
          deviceId: 'hdv_2',
          haIntegrationDomain: 'shelly',
          nativeSourceId: 'hsr_shelly',
          nativeIntegration: 'shelly',
          status: 'matched',
        }),
      ],
      found: [
        found({ integration: 'hue', key: 'hue-2', name: 'Second Hue Bridge', alreadySetUp: false }),
      ],
      instances: [
        inst({ id: 'hin_hue', integration: 'hue', sourceId: 'hsr_hue', answering: true }),
        inst({ id: 'hin_shelly', integration: 'shelly', sourceId: 'hsr_shelly', answering: false }),
      ],
    });

    // Hue's single HA device is already matched on hin_hue, so only move_matched is offered (not Second Hue Bridge),
    // and down Shelly is omitted.
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({
      mode: 'move_matched',
      integration: 'hue',
      nativeSourceId: 'hsr_hue',
      matchedDeviceCount: 1,
    });
  });

  it('offers attach_and_move when an answering native instance is not yet in House', () => {
    const offers = houseTakeoverOffers({
      matches: [match({ deviceId: 'hdv_1', haIntegrationDomain: 'sonos' })],
      found: [],
      instances: [
        inst({
          id: 'hin_sonos',
          integration: 'sonos',
          title: 'Sonos Living',
          sourceId: null,
          answering: true,
        }),
      ],
    });

    expect(offers).toEqual([
      expect.objectContaining({
        mode: 'attach_and_move',
        integration: 'sonos',
        instanceId: 'hin_sonos',
        nativeSourceId: null,
        haDeviceCount: 1,
      }),
    ]);
  });
});
