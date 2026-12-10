/** Home API 2.8: per-person favourites (`favourites.ts`) and everything off (`lights.ts`). */
import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, LIGHTS_OFF_EXAMPLES, PEOPLE_2_8_LIVE } from '../src/v2/examples.js';
import {
  askerRefusal,
  FavouriteRefList,
  FavouritesOutput,
  HOME_API,
  HOME_CALLS,
  HOME_FAVOURITES_MAX,
  HOME_FAVOURITES_MINOR,
  HOME_LIGHTS_OFF_MINOR,
  HOME_MESSAGE_MAX_BYTES,
  HomeLiveMessage,
  homeJsonBytes,
  LIGHTS_OFF_FAILED_MAX,
  LightsOffInput,
  LightsOffOutput,
  liveForMinor,
  readCall,
  screenMayLightsOff,
} from '../src/v2/index.js';

const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;

describe('Home API 2.8: per-person favourites', () => {
  const CALLS = ['favourites', 'favourites.set'] as const;

  it('is 2.8, per person in their own session, and bounded at 24 distinct items', () => {
    expect(HOME_FAVOURITES_MINOR).toBe(8);
    expect(HOME_FAVOURITES_MAX).toBe(24);
    for (const name of CALLS) {
      expect(HOME_CALLS[name].since, name).toBe(HOME_FAVOURITES_MINOR);
      expect(askerRefusal(name, person('member')), name).toBeNull();
      expect(askerRefusal(name, { who: 'screen', jobs: ['screens'] })?.code, name).toBe('not_allowed');
      expect(askerRefusal(name, { who: 'agent', role: 'owner', jobs: ['agents'] })?.code, name).toBe(
        'not_allowed',
      );
      expect(readCall('home_box', name, CALL_EXAMPLES[name].input, 7, 8).ok, name).toBe(false);
      expect(readCall('home_box', name, CALL_EXAMPLES[name].input, 8, 8).ok, name).toBe(true);
    }
    const maxRefs = Array.from({ length: HOME_FAVOURITES_MAX }, (_, i) => ({
      kind: 'value' as const,
      value: `light-${i}.on`,
    }));
    expect(FavouriteRefList.safeParse(maxRefs).success).toBe(true);
    expect(FavouriteRefList.safeParse([]).success).toBe(true);
    expect(
      FavouriteRefList.safeParse([...maxRefs, { kind: 'scene', scene: 'hs_kitchendinneraaa' }]).success,
    ).toBe(false);
    // 24 full resolved favourites fit comfortably inside one 60 KiB answer frame.
    const full = FavouritesOutput.parse({
      items: Array.from({ length: HOME_FAVOURITES_MAX }, (_, i) => ({
        kind: 'value' as const,
        value: `living-room-light-${i}.level`,
        device: `living-room-light-${i}`,
        deviceName: `Living room lamp ${i}`,
        name: 'Brightness',
        deviceKind: 'light' as const,
        room: 'living-room',
        roomName: 'Living room',
        reading: { kind: 'number' as const, value: 75, unit: '%' as const },
        control: {
          word: 'level',
          range: { kind: 'number' as const, min: 0, max: 100, step: 1, unit: '%' as const },
        },
      })),
    });
    expect(homeJsonBytes({ ok: true, api: HOME_API, output: full })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
  });

  it('hides favourites from changed live messages below 2.8', () => {
    const msg = HomeLiveMessage.parse(PEOPLE_2_8_LIVE.favourites);
    expect(liveForMinor(msg, 8)).toEqual(msg);
    expect(liveForMinor(msg, 7)).toBeNull();
  });
});

describe('Home API 2.8: everything off (lights.off)', () => {
  it('lets everyone who may control call it (members, admins, owners and screens), never agents', () => {
    expect(HOME_LIGHTS_OFF_MINOR).toBe(8);
    expect(HOME_CALLS['lights.off'].since).toBe(HOME_LIGHTS_OFF_MINOR);
    expect(HOME_CALLS['lights.off'].changes).toBe('devices');
    expect(askerRefusal('lights.off', person('member'))).toBeNull();
    expect(askerRefusal('lights.off', person('admin'))).toBeNull();
    expect(askerRefusal('lights.off', person('owner'))).toBeNull();
    expect(askerRefusal('lights.off', { who: 'screen', jobs: ['screens'] })).toBeNull();
    expect(askerRefusal('lights.off', { who: 'screen', jobs: [] })).toEqual({
      code: 'job_off',
      job: 'screens',
    });
    expect(askerRefusal('lights.off', { who: 'agent', role: 'owner', jobs: ['agents'] })?.code).toBe(
      'not_allowed',
    );
    expect(readCall('home_box', 'lights.off', CALL_EXAMPLES['lights.off'].input, 7, 8).ok).toBe(false);
    expect(readCall('home_box', 'lights.off', CALL_EXAMPLES['lights.off'].input, 8, 8).ok).toBe(true);
  });

  it('covers whole home, floor or room, and reports switched, alreadyOff and failed within frame limits', () => {
    for (const example of Object.values(LIGHTS_OFF_EXAMPLES)) {
      expect(LightsOffInput.parse(example.input)).toEqual(example.input);
      expect(LightsOffOutput.parse(example.output)).toEqual(example.output);
    }
    const worstCase = LightsOffOutput.parse({
      where: { home: true },
      switched: 0,
      alreadyOff: 0,
      failed: Array.from({ length: LIGHTS_OFF_FAILED_MAX }, (_, i) => ({
        device: `light-${i.toString().padStart(4, '0')}`,
        name: `Ceiling spotlight ${i}`,
        why: 'not_confirmed' as const,
      })),
      at: '2026-12-12T14:32:00+01:00',
    });
    expect(homeJsonBytes({ ok: true, api: HOME_API, output: worstCase })).toBeLessThan(
      HOME_MESSAGE_MAX_BYTES,
    );
  });

  it('limits wall screens to the scope their widgets show', () => {
    expect(screenMayLightsOff(['homebox:lights'], { home: true })).toBe(true);
    expect(screenMayLightsOff(['homebox:lights:ground'], { home: true })).toBe(false);
    expect(screenMayLightsOff(['homebox:lights:ground'], { floor: 'ground' })).toBe(true);
    expect(screenMayLightsOff(['homebox:lights:ground'], { floor: 'first' })).toBe(false);
    expect(screenMayLightsOff(['homebox:lights:ground'], { room: 'kitchen' }, 'ground')).toBe(true);
    expect(screenMayLightsOff(['homebox:room:kitchen'], { room: 'kitchen' })).toBe(true);
    expect(screenMayLightsOff(['homebox:room:hall'], { room: 'kitchen' })).toBe(false);
    expect(screenMayLightsOff(['homebox:climate:kitchen'], { room: 'kitchen' })).toBe(false);
  });
});
