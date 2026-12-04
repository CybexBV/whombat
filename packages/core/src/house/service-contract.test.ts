import { describe, expect, it } from 'vitest';
import { capSetupStepWait, HOUSE_SETUP_STEP_MAX_SECONDS, HouseSetupStep } from '../domain/house-native.js';
import {
  decodeNativeCapabilityId,
  encodeNativeCapabilityId,
  HOUSE_SERVICE_FILE_CHUNK_BYTES,
  HOUSE_SERVICE_PROTOCOL_VERSION,
  HouseServicePush,
  HouseServiceRequest,
  HouseServiceResponse,
  houseServerSetupTurnWaitMs,
  houseSetupTurnLimitMs,
  isAcceptedHouseServiceVersion,
  nativeRoomAreaId,
} from './service-contract.js';

describe('house service socket contract', () => {
  it('gives a setup turn the time its step lets the person take, and the server a little longer', () => {
    // A pairing window of four and a half minutes: the turn may take all of it and a margin, never a fixed minute.
    const window = { kind: 'pairing_window', seconds: 270 };
    expect(houseSetupTurnLimitMs(window)).toBeGreaterThan(270_000);
    expect(houseServerSetupTurnWaitMs(window)).toBeGreaterThan(houseSetupTurnLimitMs(window));
    expect(houseSetupTurnLimitMs({ kind: 'press_button', seconds: 30 })).toBeGreaterThan(30_000);
    // A form whose answer takes the service a while (a Matter pairing) says so, and its turn follows.
    expect(houseSetupTurnLimitMs({ kind: 'form', seconds: 90 })).toBeGreaterThan(90_000);
    // No step makes a turn wait more than 270 s and its margin.
    expect(houseSetupTurnLimitMs({ kind: 'pairing_window', seconds: 600 })).toBe(
      houseSetupTurnLimitMs(window),
    );
    // Anything else (a form, a file) gets a minute.
    expect(houseSetupTurnLimitMs({ kind: 'form' })).toBe(60_000);
    expect(houseSetupTurnLimitMs(null)).toBe(60_000);
  });

  it('keeps the longest step a person is given, with every margin, inside one session request', () => {
    const longest = {
      kind: 'pairing_window',
      stepKey: 'zigbee.pairing_window',
      seconds: HOUSE_SETUP_STEP_MAX_SECONDS,
    } as const;
    expect(HouseSetupStep.safeParse(longest).success).toBe(true);
    expect(HouseSetupStep.safeParse({ ...longest, seconds: 600 }).success).toBe(false);
    expect(capSetupStepWait({ ...longest, seconds: 600 })).toEqual(longest);
    expect(capSetupStepWait({ kind: 'press_button', stepKey: 'hue.press_link', seconds: 30 })).toMatchObject({
      seconds: 30,
    });
    // A session request may take five minutes at most.
    expect(houseServerSetupTurnWaitMs(longest)).toBeLessThan(300_000);
  });

  it('carries an action deadline and setup files in pieces', () => {
    const act = HouseServiceRequest.safeParse({
      kind: 'req',
      id: 'r1',
      v: HOUSE_SERVICE_PROTOCOL_VERSION,
      method: 'act',
      params: {
        instanceId: 'hin_1',
        deviceKey: 'gate-1',
        capabilityKey: 'relay1',
        kind: 'switch',
        action: { kind: 'turn_on' },
      },
    });
    expect(act.success).toBe(false);
    const piece = (bytes: number) =>
      HouseServiceRequest.safeParse({
        kind: 'req',
        id: 'r2',
        v: HOUSE_SERVICE_PROTOCOL_VERSION,
        method: 'setup.file',
        params: { setupId: 'stp_1', size: 4, offset: 0, bytesBase64: 'A'.repeat(bytes) },
      }).success;
    expect(piece(Math.ceil(HOUSE_SERVICE_FILE_CHUNK_BYTES / 3) * 4)).toBe(true);
    expect(piece(Math.ceil(HOUSE_SERVICE_FILE_CHUNK_BYTES / 3) * 4 + 4)).toBe(false);
  });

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

    const syncReq = HouseServiceRequest.parse({
      kind: 'req',
      id: 'req-4',
      v: HOUSE_SERVICE_PROTOCOL_VERSION,
      method: 'automations.sync',
      params: {
        automations: [],
        removedIds: ['aut_old1'],
        sequences: [],
        scenes: [],
        capabilities: [],
        helpers: [],
        spot: { lat: 52.37, lon: 4.89, timeZone: 'Europe/Amsterdam' },
        presence: { prn_owner: 'home' },
      },
    });
    expect(syncReq.method).toBe('automations.sync');

    const runPush = HouseServicePush.parse({
      kind: 'push',
      v: HOUSE_SERVICE_PROTOCOL_VERSION,
      event: 'automation_run',
      run: {
        runId: 'hrun_1',
        automationId: 'aut_1',
        sequenceId: null,
        revision: 2,
        triggerKind: 'state',
        status: 'succeeded',
        startedAt: 1_700_000_000_000,
        finishedAt: 1_700_000_000_100,
        steps: [{ stepIndex: 0, actionKind: 'capability', outcome: 'succeeded', at: 1_700_000_000_050 }],
      },
    });
    expect(runPush.event).toBe('automation_run');
  });
});
