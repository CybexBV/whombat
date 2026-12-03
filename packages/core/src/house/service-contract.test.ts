import { describe, expect, it } from 'vitest';
import {
  decodeNativeCapabilityId,
  encodeNativeCapabilityId,
  HOUSE_SERVICE_PROTOCOL_VERSION,
  HouseServicePush,
  HouseServiceRequest,
  HouseServiceResponse,
  isAcceptedHouseServiceVersion,
  nativeRoomAreaId,
} from './service-contract.js';

describe('house service socket contract', () => {
  it('accepts the current protocol version and the immediately previous version only', () => {
    expect(isAcceptedHouseServiceVersion(HOUSE_SERVICE_PROTOCOL_VERSION)).toBe(true);
    expect(isAcceptedHouseServiceVersion(0)).toBe(false);
    expect(isAcceptedHouseServiceVersion(-1)).toBe(false);
    expect(isAcceptedHouseServiceVersion(HOUSE_SERVICE_PROTOCOL_VERSION + 1)).toBe(false);
    // When bumped to v2, both v2 and v1 are accepted, while v0 and v3 are rejected.
    expect(isAcceptedHouseServiceVersion(2, 2)).toBe(true);
    expect(isAcceptedHouseServiceVersion(1, 2)).toBe(true);
    expect(isAcceptedHouseServiceVersion(0, 2)).toBe(false);
    expect(isAcceptedHouseServiceVersion(3, 2)).toBe(false);
    expect(isAcceptedHouseServiceVersion(1, 3)).toBe(false);
  });

  it('round-trips native capability ids collision-free even with slashes and punctuation', () => {
    const cases: [string, string][] = [
      ['dev-1', 'light'],
      ['a/b', 'c'],
      ['a', 'b/c'],
      ['hue:bridge/light%1', 'dimmer/on'],
    ];
    const encoded = new Set<string>();
    for (const [d, c] of cases) {
      const id = encodeNativeCapabilityId(d, c);
      expect(encoded.has(id)).toBe(false);
      encoded.add(id);
      expect(decodeNativeCapabilityId(id)).toEqual({ deviceKey: d, capabilityKey: c });
    }
    expect(decodeNativeCapabilityId('noslash')).toBeNull();
    expect(decodeNativeCapabilityId('/cap')).toBeNull();
    expect(decodeNativeCapabilityId('dev/')).toBeNull();
    expect(decodeNativeCapabilityId('a/b/c')).toBeNull();
    expect(decodeNativeCapabilityId('%ZZ/cap')).toBeNull();
  });

  it('derives stable external area ids from suggested room names', () => {
    expect(nativeRoomAreaId('  Living   Room ')).toBe('native_room:living room');
    expect(nativeRoomAreaId('   ')).toBeNull();
  });

  it('validates requests, responses, and pushes', () => {
    const hello = HouseServiceRequest.parse({
      kind: 'req',
      id: 'req-1',
      v: 1,
      method: 'hello',
      params: { token: 't'.repeat(32), quarantined: false, localAddress: '10.100.1.10' },
    });
    expect(hello.method).toBe('hello');

    const network = HouseServiceRequest.parse({
      kind: 'req',
      id: 'req-2',
      v: 1,
      method: 'network',
      params: { localAddress: '10.100.2.20' },
    });
    expect(network.method).toBe('network');

    const removeDev = HouseServiceRequest.parse({
      kind: 'req',
      id: 'req-3',
      v: 1,
      method: 'device.remove',
      params: { instanceId: 'hin_1', deviceKey: 'node-42' },
    });
    expect(removeDev.method).toBe('device.remove');

    const confirmRepair = HouseServiceRequest.parse({
      kind: 'req',
      id: 'req-4',
      v: 1,
      method: 'setup.continue',
      params: { setupId: 'hst_1', answer: { kind: 'confirm', confirmed: true } },
    });
    expect(confirmRepair.method).toBe('setup.continue');

    const res = HouseServiceResponse.parse({
      kind: 'res',
      id: 'req-1',
      v: 1,
      ok: true,
      result: { ready: true },
    });
    expect(res.ok).toBe(true);

    const push = HouseServicePush.parse({
      kind: 'push',
      v: 1,
      event: 'health_changed',
      instanceId: 'hin_1',
      answering: false,
      downSince: '2026-12-03T20:00:00.000Z',
    });
    expect(push.event).toBe('health_changed');
  });
});
