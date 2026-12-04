import { mixRgbWhite } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { haStateToCapabilityState, mapHaRegistries } from '../../../house/ha-mapper';
import { houseActionErrorCodeOf, planHouseHaCall } from './ha-plan';

describe('HA bridge white channel and media source support', () => {
  it('maps supportsWhite, mediaSources, state.white, and state.mediaSource', () => {
    const discovery = mapHaRegistries({
      floors: [],
      areas: [{ area_id: 'living', name: 'Living room' }],
      devices: [
        { id: 'dev-light', name: 'Example strip', area_id: 'living' },
        { id: 'dev-amp', name: 'Example receiver', area_id: 'living' },
      ],
      entities: [
        { id: 'ent-rgbw', entity_id: 'light.example_strip', device_id: 'dev-light' },
        { id: 'ent-rgb', entity_id: 'light.example_accent', device_id: 'dev-light' },
        { id: 'ent-amp', entity_id: 'media_player.example_receiver', device_id: 'dev-amp' },
      ],
      states: {
        'light.example_strip': {
          s: 'on',
          a: {
            supported_color_modes: ['rgbw'],
            rgbw_color: [255, 100, 20, 180],
            brightness: 204,
          },
        },
        'light.example_accent': {
          s: 'on',
          a: {
            supported_color_modes: ['rgb'],
            rgb_color: [10, 20, 30],
          },
        },
        'media_player.example_receiver': {
          s: 'playing',
          a: {
            supported_features: 2048 | 4 | 16384,
            source_list: ['TV', 'Radio', 'HDMI 1'],
            source: 'Radio',
            volume_level: 0.4,
          },
        },
      },
    });

    const lightDev = discovery.devices.find((d) => d.name === 'Example strip');
    const rgbwCap = lightDev?.capabilities.find((c) => c.entityId === 'light.example_strip');
    const rgbCap = lightDev?.capabilities.find((c) => c.entityId === 'light.example_accent');
    expect(rgbwCap?.meta.supportsWhite).toBe(true);
    expect(rgbCap?.meta.supportsWhite).toBeUndefined();

    const ampDev = discovery.devices.find((d) => d.name === 'Example receiver');
    const ampCap = ampDev?.capabilities.find((c) => c.entityId === 'media_player.example_receiver');
    expect(ampCap?.meta.mediaSources).toEqual(['TV', 'Radio', 'HDMI 1']);

    const baseMeta = { deviceClass: null, unit: null, min: null, max: null, step: null, matter: true };
    const rgbwState = haStateToCapabilityState(
      'light',
      rgbwCap?.meta ?? baseMeta,
      {
        s: 'on',
        a: { rgbw_color: [255, 100, 20, 180], brightness: 204 },
      },
      false,
    );
    expect(rgbwState.state.rgb).toEqual([255, 100, 20]);
    expect(rgbwState.state.white).toBe(180);

    const rgbwwState = haStateToCapabilityState(
      'light',
      { ...baseMeta, supportsWhite: true },
      {
        s: 'on',
        a: { rgbww_color: [12, 34, 56, 100, 200] },
      },
      false,
    );
    expect(rgbwwState.state.rgb).toEqual([12, 34, 56]);
    expect(rgbwwState.state.white).toBe(200);

    const ampState = haStateToCapabilityState(
      'media',
      ampCap?.meta ?? baseMeta,
      {
        s: 'playing',
        a: { source: 'Radio', volume_level: 0.4 },
      },
      false,
    );
    expect(ampState.state.mediaSource).toBe('Radio');
  });

  it('plans rgbw_color, rgbww_color, and RGB mix fallback on HA lights', () => {
    const rgbwCall = planHouseHaCall({
      entityId: 'light.example_strip',
      capabilityKind: 'light',
      doorKind: null,
      name: 'Example strip',
      state: { s: 'on', a: { supported_color_modes: ['rgbw'] } },
      action: { kind: 'set_color', rgb: [255, 120, 0], white: 190 },
    });
    expect(rgbwCall.domain).toBe('light');
    expect(rgbwCall.service).toBe('turn_on');
    expect(rgbwCall.data).toEqual({
      entity_id: 'light.example_strip',
      rgbw_color: [255, 120, 0, 190],
    });

    const rgbwwCall = planHouseHaCall({
      entityId: 'light.example_strip',
      capabilityKind: 'light',
      doorKind: null,
      name: 'Example strip',
      state: { s: 'on', a: { supported_color_modes: ['rgbww'] } },
      action: { kind: 'turn_on', rgb: [20, 30, 40], white: 150 },
    });
    expect(rgbwwCall.data).toEqual({
      entity_id: 'light.example_strip',
      rgbww_color: [20, 30, 40, 150, 150],
    });

    const rgbOnlyCall = planHouseHaCall({
      entityId: 'light.example_accent',
      capabilityKind: 'light',
      doorKind: null,
      name: 'Example accent',
      state: { s: 'on', a: { supported_color_modes: ['rgb'] } },
      action: { kind: 'set_color', rgb: [100, 0, 0], white: 80 },
    });
    expect(rgbOnlyCall.data).toEqual({
      entity_id: 'light.example_accent',
      rgb_color: mixRgbWhite([100, 0, 0], 80),
    });
  });

  it('plans media_player.select_source and refuses unknown sources or players without bit 2048', () => {
    const call = planHouseHaCall({
      entityId: 'media_player.example_receiver',
      capabilityKind: 'media',
      doorKind: null,
      name: 'Example receiver',
      state: { s: 'playing', a: { supported_features: 2048, source_list: ['TV', 'Radio'] } },
      action: { kind: 'set_media', source: 'TV' },
    });
    expect(call.domain).toBe('media_player');
    expect(call.service).toBe('select_source');
    expect(call.data).toEqual({ entity_id: 'media_player.example_receiver', source: 'TV' });

    const captureCode = (fn: () => unknown): string => {
      try {
        fn();
        return 'ok';
      } catch (err) {
        return houseActionErrorCodeOf(err);
      }
    };

    expect(
      captureCode(() =>
        planHouseHaCall({
          entityId: 'media_player.example_receiver',
          capabilityKind: 'media',
          doorKind: null,
          name: 'Example receiver',
          state: { s: 'playing', a: { supported_features: 2048, source_list: ['TV', 'Radio'] } },
          action: { kind: 'set_media', source: 'Vinyl' },
        }),
      ),
    ).toBe('unsupported');

    expect(
      captureCode(() =>
        planHouseHaCall({
          entityId: 'media_player.example_speaker',
          capabilityKind: 'media',
          doorKind: null,
          name: 'Example speaker',
          state: { s: 'playing', a: { supported_features: 4 } },
          action: { kind: 'set_media', source: 'TV' },
        }),
      ),
    ).toBe('unsupported');

    // Bridged androidtv accepts a reverse-domain app id even when absent from source_list.
    const appCall = planHouseHaCall({
      entityId: 'media_player.example_tv',
      capabilityKind: 'media',
      doorKind: null,
      name: 'Example TV',
      state: { s: 'idle', a: { supported_features: 2048, source_list: ['Example App'] } },
      action: { kind: 'set_media', source: 'com.example.app' },
      haPlatform: 'androidtv',
    });
    expect(appCall.domain).toBe('media_player');
    expect(appCall.service).toBe('select_source');
    expect(appCall.data).toEqual({ entity_id: 'media_player.example_tv', source: 'com.example.app' });

    // Unknown integration, androidtv_remote, and non-app-ids still refuse.
    for (const [haPlatform, source] of [
      [undefined, 'com.example.app'],
      ['androidtv_remote', 'com.example.app'],
      ['androidtv', 'Unknown App'],
      ['androidtv', '!com.example.app'],
    ] as const) {
      expect(
        captureCode(() =>
          planHouseHaCall({
            entityId: 'media_player.example_tv',
            capabilityKind: 'media',
            doorKind: null,
            name: 'Example TV',
            state: { s: 'idle', a: { supported_features: 2048, source_list: ['Example App'] } },
            action: { kind: 'set_media', source },
            haPlatform,
          }),
        ),
        `${String(haPlatform)}:${source}`,
      ).toBe('unsupported');
    }
  });

  it('plans motion_blinds.set_absolute_position when a bridged Motionblinds cover sets both position and tilt', () => {
    const call = planHouseHaCall({
      entityId: 'cover.example_blind',
      capabilityKind: 'cover',
      doorKind: null,
      name: 'Example blind',
      state: { s: 'open', a: { supported_features: 4 | 128 } },
      action: { kind: 'set_cover', position: 100, tilt: 50 },
      haPlatform: 'motion_blinds',
    });
    expect(call.domain).toBe('motion_blinds');
    expect(call.service).toBe('set_absolute_position');
    expect(call.data).toEqual({
      entity_id: 'cover.example_blind',
      absolute_position: 100,
      tilt_position: 50,
    });
  });
});
