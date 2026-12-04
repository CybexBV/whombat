import type { HouseMoveMatchItem, HouseNativeFound, HouseNativeInstanceSummary } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  groupTakeoverOffers,
  hasSharedHaDevices,
  houseTakeoverOffers,
  isSharedTakeoverIntegration,
} from './takeover';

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
    expect(isSharedTakeoverIntegration('esphome')).toBe(true);
    expect(isSharedTakeoverIntegration('motionblinds')).toBe(true);
    expect(isSharedTakeoverIntegration('doorbird')).toBe(true);
    expect(isSharedTakeoverIntegration('zigbee')).toBe(false);
    expect(isSharedTakeoverIntegration('zwave')).toBe(false);
    expect(isSharedTakeoverIntegration('matter')).toBe(false);
    expect(isSharedTakeoverIntegration('knx')).toBe(false);
    expect(isSharedTakeoverIntegration('nibe')).toBe(false);
  });

  it('detects whether Home Assistant has unmoved actionable shared devices', () => {
    expect(hasSharedHaDevices([])).toBe(false);
    expect(hasSharedHaDevices([match({ haIntegrationDomain: 'zha' })])).toBe(false);
    expect(hasSharedHaDevices([match({ haIntegrationDomain: 'hue', activeMoveId: 'hmv_1' })])).toBe(false);
    // A matched device that needs attention on its own is not actionable for a batch take-over.
    expect(
      hasSharedHaDevices([
        match({
          haIntegrationDomain: 'hue',
          nativeSourceId: 'hsr_hue',
          nativeIntegration: 'hue',
          status: 'matched',
          needsAttention: true,
        }),
      ]),
    ).toBe(false);
    expect(hasSharedHaDevices([match({ haIntegrationDomain: 'hue' })])).toBe(true);
    expect(hasSharedHaDevices([match({ haIntegrationDomain: 'homewizard' })])).toBe(true);
    expect(hasSharedHaDevices([match({ haIntegrationDomain: 'motion_blinds' })])).toBe(true);
  });

  it('offers setup_and_move for a found Hue bridge when no Hue bridge runs and skips unrelated or takeover hubs', () => {
    const offers = houseTakeoverOffers({
      matches: [
        match({ deviceId: 'hdv_1', haIntegrationDomain: 'hue' }),
        match({ deviceId: 'hdv_2', haIntegrationDomain: 'hue' }),
        match({ deviceId: 'hdv_3', haIntegrationDomain: 'zha' }),
      ],
      found: [
        found({ integration: 'hue', key: 'hue-1', name: 'Philips Hue Bridge', host: '192.0.2.20' }),
        found({ integration: 'homewizard', key: '5c2faf0a1b2c', name: 'P1 Meter', host: '192.0.2.42' }),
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

  it('goes quiet after a confirmed move leaves only a needs-attention matched device (and any unmatched Hue device behind a running bridge)', () => {
    const offers = houseTakeoverOffers({
      matches: [
        match({
          deviceId: 'hdv_hall',
          deviceName: 'Hall chandelier',
          haIntegrationDomain: 'hue',
          nativeSourceId: 'hsr_hue',
          nativeIntegration: 'hue',
          sharing: 'shared',
          scope: 'device',
          status: 'matched',
          needsAttention: true,
        }),
        match({
          deviceId: 'hdv_attic',
          deviceName: 'Attic lamp',
          haIntegrationDomain: 'hue',
          status: 'unmatched',
        }),
      ],
      found: [found({ integration: 'hue', key: 'hue-2', name: 'Second Hue Bridge', alreadySetUp: false })],
      instances: [inst({ id: 'hin_hue', integration: 'hue', sourceId: 'hsr_hue', answering: true })],
    });

    expect(offers).toEqual([]);
  });

  it('counts only movable devices in move_matched (excluding needsAttention and active moves)', () => {
    const offers = houseTakeoverOffers({
      matches: [
        match({
          deviceId: 'hdv_1',
          deviceName: 'Reading lamp',
          haIntegrationDomain: 'hue',
          nativeSourceId: 'hsr_hue',
          nativeIntegration: 'hue',
          status: 'matched',
        }),
        match({
          deviceId: 'hdv_2',
          deviceName: 'Kitchen pendant',
          haIntegrationDomain: 'hue',
          nativeSourceId: 'hsr_hue',
          nativeIntegration: 'hue',
          status: 'matched',
        }),
        match({
          deviceId: 'hdv_3',
          deviceName: 'Hall chandelier',
          haIntegrationDomain: 'hue',
          nativeSourceId: 'hsr_hue',
          nativeIntegration: 'hue',
          status: 'matched',
          needsAttention: true,
        }),
        match({
          deviceId: 'hdv_4',
          deviceName: 'Desk lamp',
          haIntegrationDomain: 'hue',
          nativeSourceId: 'hsr_hue',
          nativeIntegration: 'hue',
          status: 'matched',
          activeMoveId: 'hmv_1',
        }),
      ],
      found: [],
      instances: [inst({ id: 'hin_hue', integration: 'hue', sourceId: 'hsr_hue', answering: true })],
    });

    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({
      mode: 'move_matched',
      integration: 'hue',
      nativeSourceId: 'hsr_hue',
      matchedDeviceCount: 2,
    });
  });

  it('never offers a second Hue Bridge or Motion Blinds hub once one of that hub integration already runs', () => {
    const offers = houseTakeoverOffers({
      matches: [
        match({ deviceId: 'hdv_1', haIntegrationDomain: 'hue', status: 'unmatched' }),
        match({ deviceId: 'hdv_2', haIntegrationDomain: 'motion_blinds', status: 'unmatched' }),
      ],
      found: [
        found({ integration: 'hue', key: 'hue-second', name: 'Hue Bridge Garden', alreadySetUp: false }),
        found({
          integration: 'motionblinds',
          key: 'aabbccddeeff',
          name: 'Motion Bridge Upstairs',
          alreadySetUp: false,
        }),
      ],
      instances: [
        inst({ id: 'hin_hue', integration: 'hue', sourceId: 'hsr_hue', answering: true }),
        inst({ id: 'hin_mb', integration: 'motionblinds', sourceId: 'hsr_mb', answering: true }),
      ],
    });

    expect(offers).toEqual([]);
  });

  it('matches device integrations strictly by MAC/serial (2 Shellys in HA, 4 found -> only the 2 matching, grouped under Shelly)', () => {
    const offers = houseTakeoverOffers({
      matches: [
        match({
          deviceId: 'hdv_sh_1',
          deviceName: 'Kitchen relay',
          haIntegrationDomain: 'shelly',
          status: 'unmatched',
          haTokens: ['mac:a8032ab12345', 'integration_uid:shelly:shellyplus1pm-a8032ab12345'],
        }),
        match({
          deviceId: 'hdv_sh_2',
          deviceName: 'Garden plug',
          haIntegrationDomain: 'shelly',
          status: 'unmatched',
          haTokens: ['mac:a8032ab67890'],
        }),
        match({
          deviceId: 'hdv_hw_1',
          deviceName: 'P1 Meter',
          haIntegrationDomain: 'homewizard',
          status: 'unmatched',
          haTokens: ['mac:5c2faf0a1b2c', 'serial:5c2faf0a1b2c'],
        }),
        match({
          deviceId: 'hdv_db_1',
          deviceName: 'Front gate',
          haIntegrationDomain: 'doorbird',
          status: 'unmatched',
          haTokens: ['mac:1ccae3123456'],
        }),
      ],
      found: [
        found({
          integration: 'shelly',
          key: 'A8:03:2A:B1:23:45',
          name: 'Shelly Plus 1PM',
          host: '192.0.2.51',
        }),
        found({ integration: 'shelly', key: 'a8032ab67890', name: 'Shelly Plug S', host: '192.0.2.52' }),
        found({ integration: 'shelly', key: 'deadbeef0001', name: 'Unrelated Shelly 1', host: '192.0.2.53' }),
        found({ integration: 'shelly', key: 'deadbeef0002', name: 'Unrelated Shelly 2', host: '192.0.2.54' }),
        found({
          integration: 'homewizard',
          key: 'hwe-p1-5c2faf0a1b2c',
          name: 'P1 Meter',
          host: '192.0.2.42',
        }),
        // Synthetic DoorBird IP fallback key without MAC must never match.
        found({ integration: 'doorbird', key: '192.0.2.60', name: 'DoorBird', host: '192.0.2.60' }),
      ],
      instances: [],
    });

    expect(offers.map((o) => [o.integration, o.title, o.haDeviceCount])).toEqual([
      ['homewizard', 'P1 Meter', 1],
      ['shelly', 'Shelly Plug S', 1],
      ['shelly', 'Shelly Plus 1PM', 1],
    ]);

    const grouped = groupTakeoverOffers(offers);
    expect(grouped.map((g) => [g.label, g.offers.length])).toEqual([
      ['HomeWizard', 1],
      ['Shelly', 2],
    ]);
  });

  it('offers attach_and_move for an unattached answering device instance only when its uniqueKey proves a match', () => {
    const offers = houseTakeoverOffers({
      matches: [
        match({
          deviceId: 'hdv_1',
          haIntegrationDomain: 'sonos',
          haTokens: ['mac:a8032ab12345', 'integration_uid:sonos:rincon_a8032ab1234501400'],
        }),
      ],
      found: [],
      instances: [
        inst({
          id: 'hin_sonos_match',
          integration: 'sonos',
          title: 'Sonos Living',
          uniqueKey: 'RINCON_A8032AB1234501400',
          sourceId: null,
          answering: true,
        }),
        inst({
          id: 'hin_sonos_other',
          integration: 'sonos',
          title: 'Sonos Garage',
          uniqueKey: 'RINCON_DEADBEEF000101400',
          sourceId: null,
          answering: true,
        }),
      ],
    });

    expect(offers).toEqual([
      expect.objectContaining({
        mode: 'attach_and_move',
        integration: 'sonos',
        instanceId: 'hin_sonos_match',
        nativeSourceId: null,
        haDeviceCount: 1,
      }),
    ]);
  });
});
