import { DiscoveredDevice } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { connectorFit, likelyKind } from './connectorFit';
import fixture from './fixtures/homeApi261.json';

const items = fixture.discovery.items.map((item) => DiscoveredDevice.parse(item));
const older = { major: 2, minor: 61 };
const at = (id: string) => items.find((item) => item.id === id) as DiscoveredDevice;

describe('which connector a found device belongs to', () => {
  it('puts every device an older box sends in its place', () => {
    const placed = items.map((item) => {
      const fit = connectorFit(item, older);
      return [item.model ? `${item.brand} ${item.model}` : item.brand, fit && `${fit.fit} ${fit.family}`];
    });
    expect(Object.fromEntries(placed)).toEqual({
      'homewizard SDM230-wifi': 'is c-homewizard',
      'matter Matter': 'is c-matter',
      'androidtv-remote': null,
      'apple-tv': null,
      cast: null,
      'denonavr Marantz AV8805': 'is c-av-receiver',
      homekit: null,
      'roomba iRobot Roomba and Braava': null,
      'sonos Sonos Port': null,
      esphome: 'is esphome',
      'victron-gx Cerbo GX': 'is c-victron',
      twinkly: null,
      'home-connect': null,
      'miele Miele': null,
      withings: null,
      'hp-printer': null,
      'network Ubiquiti Inc': 'maybe c-unifi-protect',
      thread: null,
      'network Espressif Inc.': null,
      'network SolarEdge Technologies': 'maybe c-solaredge',
      'philips-hue BSB002': 'is c-philips-hue',
      'knx KNX/IP': 'is c-knx',
      'shelly WallDisplay': 'is c-shelly',
      'shelly shelly-plug-s': 'is c-shelly',
      'victron-evcs EV Charging Station': 'is c-victron-charger',
    });
  });

  it('tells HEOS speakers from receivers by their model, and an inverter that spoke from one that only joined', () => {
    const receiver = at('denonavr:02005e000020');
    expect(connectorFit({ ...receiver, model: 'Denon Home 150' }, older)?.family).toBe('c-heos');
    expect(connectorFit({ ...receiver, brand: 'heos' }, older)?.family).toBe('c-heos');
    const gateway = { ...receiver, brand: 'unifi', model: 'UniFi Dream Machine' };
    expect(connectorFit(gateway, older)).toEqual({ family: 'c-unifi-protect', fit: 'maybe' });
    const inverter = { ...receiver, brand: 'solaredge', model: null, via: 'mdns' as const };
    expect(connectorFit(inverter, older)).toEqual({ family: 'c-solaredge', fit: 'is' });
    expect(connectorFit({ ...inverter, via: 'dhcp' }, older)?.fit).toBe('maybe');
  });

  it('tells a camera and an access point of UniFi from what may be the recorder, by its model', () => {
    const kinds = (...models: (string | null)[]) => [
      ...new Set(models.map((model) => likelyKind('c-unifi-protect', { model }))),
    ];
    expect(kinds('UVC G5 Pro', 'UVC-G4-Doorbell', 'G4 Doorbell Pro', 'G6 Bullet', 'AI Pro')).toEqual([
      'camera',
    ]);
    // An access point that also listens to Protect's sensors says `UFP-UAP-B`.
    expect(kinds('UFP-UAP-B', 'U6-LR', 'U7 Pro', 'UAP-AC-Pro', 'USW-24-PoE', 'US 8 60W', 'USP-Plug')).toEqual(
      ['other'],
    );
    expect(
      kinds(
        'UNVR Pro',
        'Dream Machine SE',
        'Cloud Key Gen2 Plus',
        'UniFi Express 7',
        'UDR7',
        'UX',
        'UniFi',
        null,
      ),
    ).toEqual(['may']);
    expect(likelyKind('c-solaredge', { model: 'U6-LR' })).toBe('may');
  });

  it('goes by what the box says from 2.62, and by nothing else', () => {
    const now = { major: 2, minor: 62 };
    const gateway = at('network:02005e00003e');
    expect(connectorFit(gateway, now)).toBeNull();
    const said = { ...gateway, family: 'c-unifi-protect', fit: 'is' as const };
    expect(connectorFit(said, now)).toEqual({ family: 'c-unifi-protect', fit: 'is' });
    expect(connectorFit({ ...at('knx:02005e000052') }, now)).toBeNull();
  });
});
