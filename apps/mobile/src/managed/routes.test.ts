import type { DirectAddresses } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { NetSnapshot } from './background';
import { mobileDirectRoutes } from './routes';

const DIRECT: DirectAddresses = {
  port: 4480,
  lan: ['192.168.1.20'],
  tailscale: 'home.tail1234.ts.net',
  routes: [
    { way: 'lan', socket: 'ws://192.168.1.20:4480/v1/direct', web: 'http://192.168.1.20:4480/' },
    {
      way: 'tailscale',
      socket: 'wss://home.tail1234.ts.net:4480/v1/direct',
      web: 'https://home.tail1234.ts.net:4480/',
    },
  ],
};
const OWN = 'https://home.whombat.app/';

const wifi: NetSnapshot = {
  type: 'wifi',
  isConnected: true,
  isInternetReachable: true,
  details: { ipAddress: '192.168.1.42' },
};
const cellular: NetSnapshot = {
  type: 'cellular',
  isConnected: true,
  isInternetReachable: true,
};

describe('mobile direct route order', () => {
  it('orders LAN, then Tailscale, then the box’s own address on Wi-Fi', () => {
    expect(mobileDirectRoutes({ direct: DIRECT, own: OWN, network: wifi }).map((r) => r.socket)).toEqual([
      'ws://192.168.1.20:4480/v1/direct',
      'wss://home.tail1234.ts.net:4480/v1/direct',
      'wss://home.whombat.app/v1/direct',
    ]);
  });

  it('puts Tailscale and the own address ahead of LAN on cellular while keeping LAN as a last fallback', () => {
    expect(mobileDirectRoutes({ direct: DIRECT, own: OWN, network: cellular }).map((r) => r.socket)).toEqual([
      'wss://home.tail1234.ts.net:4480/v1/direct',
      'wss://home.whombat.app/v1/direct',
      'ws://192.168.1.20:4480/v1/direct',
    ]);
    expect(
      mobileDirectRoutes({
        direct: {
          port: 4480,
          lan: ['192.168.1.20'],
          tailscale: null,
          routes: [
            { way: 'lan', socket: 'ws://192.168.1.20:4480/v1/direct', web: 'http://192.168.1.20:4480/' },
          ],
        },
        own: OWN,
        network: cellular,
      }).map((r) => r.socket),
    ).toEqual(['wss://home.whombat.app/v1/direct', 'ws://192.168.1.20:4480/v1/direct']);
    // A LAN-only box (no own address or Tailscale) still keeps its LAN route for VPN-over-cellular.
    expect(
      mobileDirectRoutes({
        direct: {
          port: 4480,
          lan: ['192.168.1.20'],
          tailscale: null,
          routes: [
            { way: 'lan', socket: 'ws://192.168.1.20:4480/v1/direct', web: 'http://192.168.1.20:4480/' },
          ],
        },
        own: null,
        network: cellular,
      }).map((r) => r.socket),
    ).toEqual(['ws://192.168.1.20:4480/v1/direct']);
  });

  it('still tries LAN first when network state is not yet known', () => {
    expect(mobileDirectRoutes({ direct: DIRECT, own: OWN, network: null }).map((r) => r.socket)).toEqual([
      'ws://192.168.1.20:4480/v1/direct',
      'wss://home.tail1234.ts.net:4480/v1/direct',
      'wss://home.whombat.app/v1/direct',
    ]);
  });
});
