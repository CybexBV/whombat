import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, DISCOVERY_LIVE, DISCOVERY_OLDER_CALLS } from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  BrandSlug,
  defaultBrandForMaker,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_DISCOVERY_MINOR,
  HOME_PASSKEY_MINOR,
  HomeError,
  HomeLiveMessage,
  liveForMinor,
  PlaceSetInput,
  readCall,
  SourceSettings,
} from '../src/v2/index.js';

const DISCOVERY_CALLS = [
  'place',
  'place.set',
  'floors.create',
  'floors.rename',
  'floors.delete',
  'rooms.create',
  'rooms.update',
  'rooms.delete',
  'devices.update',
  'devices.delete',
  'discovery',
  'discovery.scan',
  'discovery.add',
  'discovery.addManual',
  'discovery.ignore',
] as const;

const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;

function keys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keys);
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => [k, ...keys(v)]);
  return [];
}

describe('Home API 2.6: discovery, vendor brands, and direct home management', () => {
  it('is 2.6, and registers all discovery and CRUD calls at minor 6', () => {
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_DISCOVERY_MINOR);
    expect(HOME_DISCOVERY_MINOR).toBe(HOME_PASSKEY_MINOR + 1);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_DISCOVERY_MINOR).sort()).toEqual(
      [...DISCOVERY_CALLS].sort(),
    );
  });

  it('keeps place readable by everyone and all setup/discovery writes admin-only', () => {
    expect(askerRefusal('place', person('member'))).toBeNull();
    expect(HOME_CALLS.place.agents).toBe(true);
    for (const name of DISCOVERY_CALLS.filter((n) => n !== 'place')) {
      expect(HOME_CALLS[name].answeredBy, name).toBe('home_box');
      expect(askerRefusal(name, person('member')), name).toEqual({ code: 'not_allowed', need: 'admin' });
      expect(askerRefusal(name, person('admin')), name).toBeNull();
      expect(askerRefusal(name, person('owner')), name).toBeNull();
    }
  });

  it('is unknown to an asker or box below 2.6', () => {
    const older = HOME_DISCOVERY_MINOR - 1;
    for (const name of DISCOVERY_CALLS) {
      const input = CALL_EXAMPLES[name].input;
      expect(readCall('home_box', name, input, older, HOME_DISCOVERY_MINOR)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall('home_box', name, input, HOME_DISCOVERY_MINOR, older).ok, name).toBe(false);
      expect(readCall('home_box', name, input, HOME_DISCOVERY_MINOR, HOME_DISCOVERY_MINOR).ok, name).toBe(
        true,
      );
    }
  });

  it('accepts open vendor brand slugs and maps charger maker to victron', () => {
    expect(defaultBrandForMaker('charger')).toBe('victron');
    expect(defaultBrandForMaker('shelly')).toBe('shelly');
    for (const slug of ['shelly', 'victron', 'menerga', 'knx', 'home-assistant', 'philips-hue']) {
      expect(BrandSlug.safeParse(slug).success, slug).toBe(true);
    }
    for (const bad of ['', 'Shelly', 'bad_slug', '-leading', 'trailing-']) {
      expect(BrandSlug.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('accepts Shelly Gen 4, stable hardware ids, auth flags, and Victron VE.Bus unit on SourceSettings', () => {
    const parsed = SourceSettings.parse(DISCOVERY_OLDER_CALLS.sources.output.settings);
    expect(parsed.victron.vebusUnit).toBe(227);
    expect(
      parsed.shelly.devices.some((d) => d.generation === 4 && d.id === 'b4e62d112233' && d.auth === true),
    ).toBe(true);
    expect(PlaceSetInput.safeParse({}).success).toBe(false);
    expect(HomeError.safeParse({ code: 'not_found', what: 'floor' }).success).toBe(true);
    expect(HomeError.safeParse({ code: 'not_found', what: 'discovered' }).success).toBe(true);
  });

  it('strips 2.6 additive fields and discovery changed words for askers below 2.6', () => {
    for (const [name, { output }] of Object.entries(DISCOVERY_OLDER_CALLS)) {
      expect(answerForMinor(name as never, output as never, HOME_DISCOVERY_MINOR)).toEqual(output);
      const older = answerForMinor(name as never, output as never, HOME_DISCOVERY_MINOR - 1);
      expect(keys(older), name).not.toContain('brand');
      expect(keys(older), name).not.toContain('vebusUnit');
      expect(keys(older), name).not.toContain('auth');
      if (name === 'sources') {
        const s = older as { settings: { shelly: { devices: Array<{ generation: number; id?: string }> } } };
        expect(s.settings.shelly.devices.every((d) => d.generation <= 3 && d.id === undefined)).toBe(true);
      }
      expect(
        HOME_CALLS[name as keyof typeof DISCOVERY_OLDER_CALLS].output.safeParse(older).success,
        name,
      ).toBe(true);
    }

    const msg = HomeLiveMessage.parse(DISCOVERY_LIVE.changed);
    expect(liveForMinor(msg, HOME_DISCOVERY_MINOR)).toEqual(msg);
    expect(liveForMinor(msg, HOME_DISCOVERY_MINOR - 1)).toEqual({ kind: 'changed', what: ['devices'] });
    expect(liveForMinor({ kind: 'changed', what: ['discovery'] }, HOME_DISCOVERY_MINOR - 1)).toBeNull();
  });
});
