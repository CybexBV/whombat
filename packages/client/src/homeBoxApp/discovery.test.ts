import { HOME_DISCOVERY_MINOR } from '@whombat/home-api/v2';
import {
  DISCOVERED_2_8,
  DISCOVERED_HA,
  DISCOVERED_KNX,
  DISCOVERED_SHELLY,
  DISCOVERED_UNSUPPORTED,
  DISCOVERED_VICTRON,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  discoveryBulkAddable,
  discoveryNeedText,
  groupDiscoveredByBrand,
  groupDiscoveredForTeaching,
  homeBrandLabel,
  homeDiscoverySpoken,
  manualProbeProblemText,
  readHomeDiscovery,
} from './discovery';
import { createFakeHomeDiscovery } from './fakeDiscovery';

describe('Home API 2.6 discovery helpers', () => {
  it('detects 2.6 support cleanly', () => {
    expect(homeDiscoverySpoken({ major: 2, minor: HOME_DISCOVERY_MINOR })).toBe(true);
    expect(homeDiscoverySpoken({ major: 2, minor: HOME_DISCOVERY_MINOR - 1 })).toBe(false);
    expect(homeDiscoverySpoken({ major: 1, minor: HOME_DISCOVERY_MINOR })).toBe(false);
    expect(homeDiscoverySpoken(null)).toBe(false);
  });

  it('groups Home Assistant, supported vendors by brand, and unsupported gear separately', () => {
    const grouped = groupDiscoveredByBrand([
      DISCOVERED_HA,
      DISCOVERED_SHELLY,
      { ...DISCOVERED_SHELLY, id: 'shelly:a8032abe9999', address: '10.100.20.42' },
      DISCOVERED_VICTRON,
      DISCOVERED_KNX,
      DISCOVERED_UNSUPPORTED,
    ]);
    expect(grouped.homeAssistants).toHaveLength(1);
    expect(grouped.unsupported).toHaveLength(1);
    expect(grouped.supported.map((g) => [g.brand, g.items.length])).toEqual([
      ['shelly', 2],
      ['knx', 1],
      ['victron', 1],
    ]);
    expect(grouped.selectableCount).toBe(4);
  });

  it('finds learnable devices on later pages without adding them in bulk or repeating a cursor', async () => {
    const device = { ...DISCOVERED_UNSUPPORTED, support: 'can_learn' as const };
    const seen: unknown[] = [];
    const read = await readHomeDiscovery(
      {
        call: async (_, input) => {
          seen.push(input);
          return {
            items: seen.length === 1 ? [DISCOVERED_SHELLY] : [DISCOVERED_SHELLY, device],
            next: 'again',
          } as never;
        },
      },
      false,
    );
    expect(seen).toEqual([{ includeIgnored: false }, { includeIgnored: false, after: 'again' }]);
    expect(read.items).toHaveLength(2);
    const found = groupDiscoveredForTeaching(
      [...read.items, { ...device, state: 'added' }, { ...device, state: 'ignored' }],
      true,
    );
    expect(found.learnable).toEqual([device]);
    expect(found.grouped.selectableCount).toBe(1);
    expect(groupDiscoveredForTeaching(read.items, false).learnable).toEqual([]);
    expect(discoveryBulkAddable(device)).toBe(false);
  });

  it('leaves Hue bridges and Matter devices out of “Add selected”: they pair or take a code instead', () => {
    const hue = DISCOVERED_2_8.hue;
    const matter = {
      ...DISCOVERED_SHELLY,
      id: 'matter:4a7d2c19e0b3',
      maker: 'matter',
      brand: 'matter',
    } as const;
    expect(discoveryBulkAddable(DISCOVERED_SHELLY)).toBe(true);
    expect(discoveryBulkAddable(DISCOVERED_KNX)).toBe(true);
    expect(discoveryBulkAddable(DISCOVERED_2_8.homewizard)).toBe(true);
    expect(discoveryBulkAddable(hue)).toBe(false);
    expect(discoveryBulkAddable(matter)).toBe(false);
    expect(discoveryBulkAddable({ ...DISCOVERED_SHELLY, state: 'added' })).toBe(false);
    expect(groupDiscoveredByBrand([DISCOVERED_SHELLY, hue, matter]).selectableCount).toBe(1);
  });

  it('formats brand names and localized helper text in English and Dutch', () => {
    expect(homeBrandLabel('shelly')).toBe('Shelly');
    expect(homeBrandLabel(null, 'charger')).toBe('Victron Energy');
    expect(homeBrandLabel('philips-hue')).toBe('Philips Hue');
    expect(homeBrandLabel('acme-lights')).toBe('Acme Lights');
    expect(discoveryNeedText('enable_modbus', 'en')).toContain('Modbus TCP');
    expect(discoveryNeedText('enable_modbus', 'nl')).toContain('Modbus TCP');
    expect(manualProbeProblemText('auth_required', 'en')).toContain('password');
    expect(manualProbeProblemText('auth_required', 'nl')).toContain('wachtwoord');
  });

  it('answers 2.5 calls in fakeDiscovery for tests and fixtures', () => {
    const fake = createFakeHomeDiscovery({ initialName: 'Linden Lane' });
    const scan = fake.answer('discovery.scan', {}, '2026-12-12T15:00:00+01:00');
    expect(scan?.ok).toBe(true);
    const added = fake.answer(
      'discovery.add',
      { items: [{ id: 'shelly:a8032abe1234', name: 'Desk lamp', kind: 'light' }] },
      '2026-12-12T15:00:01+01:00',
    );
    expect(added?.ok).toBe(true);
    const updated = fake.answer(
      'place.set',
      { name: 'Maple Cottage', timeZone: 'Europe/Brussels', location: { latitude: 50.85, longitude: 4.35 } },
      '2026-12-12T15:00:02+01:00',
    );
    expect(updated).toEqual({
      ok: true,
      output: {
        name: 'Maple Cottage',
        timeZone: 'Europe/Brussels',
        location: { latitude: 50.85, longitude: 4.35 },
      },
    });
  });
});
