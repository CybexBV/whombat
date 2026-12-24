import { describe, expect, it } from 'vitest';
import { firmwareKey } from './firmware';
import { readCveRecord } from './records';
import { keysOf, softwareName } from './software';
import { affectedIn } from './versions';

/** One `affected` entry as Ubiquiti publishes it. */
const entry = (product: string, versions: object, vendor = 'Ubiquiti Inc') => ({
  vendor,
  product,
  defaultStatus: 'unaffected',
  versions: [{ status: 'affected', versionType: 'semver', ...versions }],
});
const before = (lessThan: string) => ({ version: '0', lessThan });

/** The public records' own `affected` entries, a few of each. */
const RECORDS = {
  'CVE-2026-34909': [
    entry('UniFi OS Server', before('5.0.8')),
    entry('Express', before('4.0.14')),
    entry('UDM-Pro', before('5.1.12')),
    entry('UDM-Beast', before('5.1.11')),
    entry('UDR-5G', before('5.1.12')),
    entry('Express 7', before('5.1.12')),
    entry('UNVR', before('5.1.12')),
    entry('UCG-Ultra', before('5.1.12')),
  ],
  // The range starts where it ends: everything before it is meant.
  'CVE-2025-23091': [entry('UDM', { version: '4.1.13', lessThan: '4.1.13' })],
  'CVE-2026-54404': [
    entry('Dream Machines', before('5.1.19')),
    entry('Dream Routers', before('5.1.19')),
    entry('Cloud Gateways', before('5.1.19')),
    entry('Dream Wall', before('5.1.19')),
    entry('Enterprise Fortress Gateway', before('5.1.19')),
    entry('Enterprise Firewall Core', before('5.1.19')),
  ],
  'CVE-2024-37380': [entry('UniFi U6+ Access Point', { version: '6.6.74', lessThan: '6.6.74' }, 'Ubiquiti')],
  'CVE-2023-35085': [
    entry('UniFi Access Points', { version: '6.5.50', lessThanOrEqual: '6.5.50' }),
    entry('UniFi Switches', { version: '6.5.32', lessThanOrEqual: '6.5.32' }),
  ],
  'CVE-2026-21638': [
    entry('UBB-XG', before('1.2.3')),
    entry('UDB-Pro/UDB-Pro-Sector', before('1.4.2')),
    entry('UBB', before('3.1.7')),
  ],
};

const softwareIn = (id: keyof typeof RECORDS) =>
  readCveRecord({
    cveMetadata: { cveId: id, state: 'PUBLISHED' },
    containers: { cna: { descriptions: [{ lang: 'en', value: 'A problem.' }], affected: RECORDS[id] } },
  })?.advisory?.software ?? [];

/** What a record says about a device: null when it doesn't name its model. */
const says = (id: keyof typeof RECORDS, model: string, version: string) => {
  const s = softwareIn(id).find((x) => x.key === firmwareKey(model));
  return s ? affectedIn(s.versions, version, undefined, s.defaultStatus) : null;
};

describe('devices’ firmware', () => {
  it('knows a model however UniFi spells it', () => {
    const pro = firmwareKey('UDM-Pro');
    expect(pro).not.toBeNull();
    for (const m of ['UDM Pro', 'UDMPRO', ' udm-pro ', 'Dream Machine Pro', 'UniFi Dream Machine Pro'])
      expect(firmwareKey(m)).toBe(pro);
    expect(firmwareKey('UCG Ultra')).toBe(firmwareKey('UDRULT'));
    expect(softwareName(pro as string)).toContain('Dream Machine Pro');
  });

  it('keeps models that look alike apart', () => {
    const keys = ['UDM', 'UDM-Pro', 'UDM-SE', 'UDM-Pro-Max', 'UDR', 'UDR7', 'UX', 'UX7'].map(firmwareKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).not.toContain(null);
  });

  it('doesn’t know a nickname, a family, a longer or shared code, or a model no record names', () => {
    for (const m of ['', 'Gateway', 'My UDM-Pro', 'Dream Machines', 'UDM-Pro-2', 'UDB', 'U6', 'U7-Pro'])
      expect(firmwareKey(m), m).toBeNull();
  });

  it('compares a device with the range of its own model', () => {
    expect(says('CVE-2026-34909', 'UDM-Pro', '5.1.11')).toEqual({ affected: true, fixed: '5.1.12' });
    expect(says('CVE-2026-34909', 'UDM-Pro', '5.1.12')).toMatchObject({ affected: false });
    expect(says('CVE-2026-34909', 'UDM-Beast', '5.1.11')).toMatchObject({ affected: false });
    expect(says('CVE-2026-34909', 'UX', '4.0.13')).toEqual({ affected: true, fixed: '4.0.14' });
    expect(says('CVE-2026-34909', 'UX7', '5.1.0')).toEqual({ affected: true, fixed: '5.1.12' });
    expect(says('CVE-2026-34909', 'UDR-5G-Max', '5.1.0')).toMatchObject({ affected: true });
    // The build number UniFi may add doesn't make a fixed version older.
    expect(says('CVE-2026-34909', 'UCG-Ultra', '5.1.12.32111')).toMatchObject({ affected: false });
    expect(says('CVE-2025-23091', 'UDM', '4.0.21')).toEqual({ affected: true, fixed: '4.1.13' });
    expect(says('CVE-2024-37380', 'U6+', '6.6.65')).toEqual({ affected: true, fixed: '6.6.74' });
    expect(says('CVE-2026-34909', 'UDM-Pro', '')).toBeNull();
  });

  it('takes a product that is one model by its full name, and one entry that names two', () => {
    expect(says('CVE-2026-54404', 'UDW', '5.1.18')).toMatchObject({ affected: true });
    expect(says('CVE-2026-54404', 'EFG', '5.1.18')).toMatchObject({ affected: true });
    expect(says('CVE-2026-21638', 'UDB-Pro', '1.4.1')).toMatchObject({ affected: true });
    expect(says('CVE-2026-21638', 'UDB-Pro-Sector', '1.4.2')).toMatchObject({ affected: false });
  });

  it('matches nothing from a family, another maker or the + left out', () => {
    expect(says('CVE-2026-54404', 'UDM-Pro', '5.1.0')).toBeNull();
    expect(says('CVE-2026-54404', 'UCG-Ultra', '5.1.0')).toBeNull();
    expect(softwareIn('CVE-2023-35085')).toEqual([]);
    for (const e of [
      { vendor: 'Someone', product: 'UDM-Pro' },
      { vendor: 'n/a', product: 'Express' },
      { vendor: 'Ubiquiti Inc', product: 'Enterprise Firewalls' },
      { vendor: 'Ubiquiti Inc', product: 'UniFi Gateways' },
      { vendor: 'Ubiquiti', product: 'UniFi U6 Access Point' },
    ])
      expect(keysOf(e, ''), e.product).toEqual([]);
    expect(keysOf({ vendor: 'Ubiquiti Inc', product: 'UniFi Network Application' }, '')).toEqual([
      'unifi-network',
    ]);
  });
});
