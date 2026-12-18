import { describe, expect, it } from 'vitest';
import { displayPool, screenDeviceLine } from './display';

describe('the device line Settings shows for a screen', () => {
  it('turns the app’s label round', () => {
    expect(screenDeviceLine({ label: 'Safari on iPad', platform: 'web' })).toBe('iPad · Safari');
    expect(screenDeviceLine({ label: 'Chrome on Linux', platform: 'web' })).toBe('Linux · Chrome');
    expect(screenDeviceLine({ label: 'Kitchen tablet', platform: 'android' })).toBe('Kitchen tablet');
  });

  it('keeps nothing that hides or reorders what it says, since the device chose it', () => {
    const line = screenDeviceLine({ label: 'Safari‮ on iPad​\n', platform: 'web' }) ?? '';
    expect(line).not.toMatch(/[‮​\n]/);
    expect(line).toContain('iPad');
    expect(screenDeviceLine({ label: '​', platform: 'web' })).toBeNull();
  });
});

describe('which display pairing pool a session uses', () => {
  it('puts door, open-route and relay visitors in the relay pool and local or Tailscale ones in the direct pool', () => {
    expect(
      displayPool({
        via: 'direct',
        network: 'door',
        tls: true,
        host: 'maple.whombat.app',
        page: { origin: 'https://maple.whombat.app', secureContext: true },
      }),
    ).toBe('relay');
    expect(
      displayPool({
        via: 'direct',
        network: 'door',
        tls: false,
        door: 'open',
        page: { origin: 'https://app.whombat.com', secureContext: true },
      }),
    ).toBe('relay');
    expect(displayPool({ via: 'relay' })).toBe('relay');
    expect(displayPool(undefined)).toBe('relay');
    expect(displayPool({ via: 'direct', network: 'lan', tls: false, page: null })).toBe('direct');
    expect(displayPool({ via: 'direct', network: 'tailscale', tls: true, page: null })).toBe('direct');
    expect(displayPool({ via: 'direct', network: 'loopback', tls: false, page: null })).toBe('direct');
  });
});
