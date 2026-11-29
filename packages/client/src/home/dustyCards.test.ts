import { CATALOG_IDS, HostServerPlatform } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { connectionCard, serverCard, thingCardFor } from './dustyCards';

describe('a server’s card', () => {
  it('follows its platform', () => {
    const want = {
      unraid: 'nas',
      macos: 'mac',
      windows: 'tower',
      proxmox: 'rack',
      incus: 'rack',
      libvirt: 'rack',
      standard: 'minipc',
    } as const;
    expect(Object.keys(want).sort()).toEqual([...HostServerPlatform.options].sort());
    for (const platform of HostServerPlatform.options)
      expect(serverCard({ platform })).toEqual({ card: want[platform], mark: null });
  });

  it('knows a Mac or a Windows PC by its system too', () => {
    expect(serverCard({ platform: 'standard', osFamily: 'macos' }).card).toBe('mac');
    expect(serverCard({ platform: 'standard', osFamily: 'windows' }).card).toBe('tower');
    expect(serverCard({ platform: 'standard', osFamily: 'linux' }).card).toBe('minipc');
  });
});

describe('a connection’s card', () => {
  const hardware = {
    unraid: 'nas',
    truenas: 'nas',
    synology: 'nas',
    qnap: 'nas',
    proxmox: 'rack',
    proxmox_backup: 'rack',
    hetzner: 'rack',
  } as const;
  const noMark = new Set(['whombat_servers', 'device']);

  it('gives every catalog id an answer', () => {
    for (const catalogId of CATALOG_IDS) {
      const got = connectionCard({ catalogId });
      if (catalogId in hardware)
        expect(got, catalogId).toEqual({ card: hardware[catalogId as keyof typeof hardware], mark: null });
      else if (noMark.has(catalogId)) expect(got, catalogId).toBeNull();
      else expect(got, catalogId).toEqual({ card: 'screen', mark: catalogId });
    }
  });

  it('puts the service’s mark on the screen', () => {
    expect(connectionCard({ catalogId: 'homeassistant' })).toEqual({ card: 'screen', mark: 'homeassistant' });
    expect(connectionCard({ catalogId: 'plex' })).toEqual({ card: 'screen', mark: 'plex' });
  });

  it('draws a connection’s own logo when it has one', () => {
    const logo = { viewBox: '0 0 24 24', shapes: [{ fill: '#123456', d: 'M0 0h24v24H0z' }] };
    expect(connectionCard({ catalogId: 'custom_api', logo })).toEqual({ card: 'screen', mark: logo });
    expect(connectionCard({ catalogId: 'synology', logo })).toEqual({ card: 'nas', mark: null });
  });

  it('shows none without a mark', () => {
    expect(connectionCard({ catalogId: 'device' })).toBeNull();
    expect(connectionCard({ catalogId: 'whombat_servers' })).toBeNull();
    expect(connectionCard({ catalogId: 'not_in_this_catalog' })).toBeNull();
    expect(connectionCard({ catalogId: null })).toBeNull();
  });
});

describe('the card for something about one thing', () => {
  const known = {
    things: [
      { id: 'connection:con_plex', kind: 'connection' as const, catalogId: 'plex' },
      { id: 'connection:con_nas', kind: 'connection' as const, catalogId: 'synology' },
      { id: 'device:hall', kind: 'device' as const, catalogId: 'homeassistant' },
      { id: 'server:blackbox', kind: 'server' as const },
    ],
    servers: [{ id: 'blackbox', platform: 'unraid' as const, osFamily: 'linux' as const }],
  };

  it('is a server’s by its platform, from the fleet', () => {
    expect(thingCardFor('server:blackbox', known)).toEqual({ card: 'nas', mark: null });
    expect(thingCardFor('server:blackbox', { things: known.things })).toBeNull();
  });

  it('is a connection’s by its catalog id', () => {
    expect(thingCardFor('connection:con_plex', known)).toEqual({ card: 'screen', mark: 'plex' });
    expect(thingCardFor('connection:con_nas', known)).toEqual({ card: 'nas', mark: null });
  });

  it('is none for a device, a thing the app doesn’t hold, or no thing', () => {
    expect(thingCardFor('device:hall', known)).toBeNull();
    expect(thingCardFor('connection:con_gone', known)).toBeNull();
    expect(thingCardFor('nonsense', known)).toBeNull();
    expect(thingCardFor(null, known)).toBeNull();
  });
});
