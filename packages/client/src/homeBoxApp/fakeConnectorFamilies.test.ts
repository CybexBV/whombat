import { describe, expect, it } from 'vitest';
import { connectorAdd } from './connectorAdd';
import { connectorDirectoryView, readConnectorDirectory } from './connectorDirectory';
import { createFakeHomeApp } from './fake';
import { BOX_FAMILIES } from './fakeConnectorFamilies';

const look = async (options: Parameters<typeof createFakeHomeApp>[0] = {}) => {
  const session = createFakeHomeApp(options).connection.session();
  if (!session) throw new Error('No session');
  return readConnectorDirectory(session);
};

describe('the connectors of the made-up home', () => {
  it('are what a real box says of them', async () => {
    const { directory } = await look();
    const demo = new Map(directory?.families.map((f) => [f.id, f]));
    for (const { installed: _here, byAddress, ...facts } of BOX_FAMILIES) {
      const { installed: _i, byAddress: at, ...said } = demo.get(facts.id) ?? {};
      expect(said, facts.id).toEqual(facts);
      // Whether its download is there yet is the demo's own story.
      expect(at && { ...at, state: byAddress?.state }).toEqual(byAddress);
    }
    // Only WLED is the demo's own.
    expect([...demo.keys()].filter((id) => !BOX_FAMILIES.some((f) => f.id === id))).toEqual(['c-wled']);
  });

  it('can have a full home’s network, where each device says its connector and an older box doesn’t', async () => {
    const connectors = { busyNetwork: true };
    const data = await look({ connectors });
    const { found, learn, notYet } = connectorAdd({ view: connectorDirectoryView(data) });
    expect(found.find((c) => c.family === 'c-unifi-protect')?.fit).toBe('maybe');
    expect(found.map((c) => c.family)).toEqual(expect.arrayContaining(['c-av-receiver', 'esphome']));
    expect(learn && notYet).toBeTruthy();
    expect(notYet?.text).not.toContain('Hue');
    expect(data.discovery?.networks).toHaveLength(1);
    expect(data.discovery?.items.some((i) => i.family)).toBe(true);

    const older = await look({ connectors, minor: 61 });
    expect(older.discovery?.networks).toBeUndefined();
    expect(older.discovery?.items.some((i) => i.family)).toBe(false);
    const seen = connectorAdd({ view: connectorDirectoryView(older) });
    expect(seen.found.map((c) => c.family).sort()).toEqual(found.map((c) => c.family).sort());
  });
});
