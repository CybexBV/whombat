import { CATALOG_IDS, HostServerPlatform } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { connectionCard, serverCard, thingPageCard } from './dustyCards';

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

describe('a thing page’s card', () => {
  it('is a connection’s, never a device’s', () => {
    expect(thingPageCard({ kind: 'connection', catalogId: 'plex' })).toEqual({
      card: 'screen',
      mark: 'plex',
    });
    expect(thingPageCard({ kind: 'device', catalogId: 'homeassistant' })).toBeNull();
  });
});
