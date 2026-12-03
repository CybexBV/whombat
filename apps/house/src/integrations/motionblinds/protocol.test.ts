import { createDecipheriv } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MsgIdClock } from './client.js';
import {
  batteryLevelToPercent,
  computeAccessToken,
  formatMsgId,
  gatewayAngleToWhombatTilt,
  gatewayToWhombatPosition,
  isAccessTokenError,
  isActionRefusal,
  isBridgeDeviceType,
  isDualMotorDeviceType,
  normalizeMac,
  parseMotionMessage,
  whombatTiltToGatewayAngle,
  whombatToGatewayPosition,
} from './protocol.js';

describe('motionblinds protocol', () => {
  it('computes 32-char uppercase hex AccessToken with AES-128-ECB and no padding', () => {
    const key = '12ab345c-d67e-8f'; // 16-char key including hyphens as shown in Motion app
    const token = '37412C478E0FBEAB';
    const accessToken = computeAccessToken(token, key);

    expect(accessToken).toMatch(/^[0-9A-F]{32}$/);

    // Decrypting with AES-128-ECB (no padding) recovers the original 16-byte gateway token.
    const decipher = createDecipheriv('aes-128-ecb', Buffer.from(key, 'utf8'), null);
    decipher.setAutoPadding(false);
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(accessToken, 'hex')),
      decipher.final(),
    ]).toString('utf8');
    expect(decrypted).toBe(token);
  });

  it('rejects keys and tokens that are not exactly 16 bytes', () => {
    expect(() => computeAccessToken('37412C478E0FBEAB', 'too-short')).toThrow(/16 bytes/);
    expect(() => computeAccessToken('37412C478E0FBEAB', '12345678901234567')).toThrow(/16 bytes/);
    expect(() => computeAccessToken('short', '12ab345c-d67e-8f')).toThrow(/16 bytes/);
  });

  it('generates strictly increasing 17-digit msgIDs even within the same millisecond', () => {
    const t = Date.UTC(2026, 0, 15, 12, 34, 56, 789);
    expect(formatMsgId(t)).toBe('20260115123456789');

    const clock = new MsgIdClock();
    const a = clock.next(t);
    const b = clock.next(t);
    const c = clock.next(t);
    expect(a).toBe('20260115123456789');
    expect(b).toBe('20260115123456790');
    expect(c).toBe('20260115123456791');
    expect(BigInt(c) > BigInt(b)).toBe(true);
  });

  it('converts positions between gateway (0 open, 100 closed) and Whombat (100 open, 0 closed)', () => {
    expect(gatewayToWhombatPosition(0)).toBe(100);
    expect(gatewayToWhombatPosition(100)).toBe(0);
    expect(gatewayToWhombatPosition(30)).toBe(70);
    expect(gatewayToWhombatPosition(-10)).toBe(100);
    expect(gatewayToWhombatPosition(120)).toBe(0);

    expect(whombatToGatewayPosition(100)).toBe(0);
    expect(whombatToGatewayPosition(0)).toBe(100);
    expect(whombatToGatewayPosition(65)).toBe(35);
    expect(whombatToGatewayPosition(150)).toBe(0);
    expect(whombatToGatewayPosition(-5)).toBe(100);
  });

  it('converts slat angles (0–180°) to and from Whombat tilt (0–100%)', () => {
    expect(gatewayAngleToWhombatTilt(0)).toBe(0);
    expect(gatewayAngleToWhombatTilt(90)).toBe(50);
    expect(gatewayAngleToWhombatTilt(180)).toBe(100);
    expect(gatewayAngleToWhombatTilt(200)).toBe(100);

    expect(whombatTiltToGatewayAngle(0)).toBe(0);
    expect(whombatTiltToGatewayAngle(50)).toBe(90);
    expect(whombatTiltToGatewayAngle(100)).toBe(180);
  });

  it('converts centivolt battery levels across 2-cell, 3-cell, and 4-cell packs, AC 0, and direct percentages', () => {
    expect(batteryLevelToPercent(0)).toBeNull();
    expect(batteryLevelToPercent(-5)).toBeNull();
    expect(batteryLevelToPercent(80)).toBe(80);
    // 2-cell pack (6.2V - 8.4V)
    expect(batteryLevelToPercent(620)).toBe(0);
    expect(batteryLevelToPercent(730)).toBe(50);
    expect(batteryLevelToPercent(840)).toBe(100);
    // 3-cell pack (10.4V - 12.6V)
    expect(batteryLevelToPercent(1040)).toBe(0);
    expect(batteryLevelToPercent(1150)).toBe(50);
    expect(batteryLevelToPercent(1260)).toBe(100);
    // 4-cell pack (14.6V - 16.8V)
    expect(batteryLevelToPercent(1460)).toBe(0);
    expect(batteryLevelToPercent(1570)).toBe(50);
    expect(batteryLevelToPercent(1680)).toBe(100);
  });

  it('normalizes MAC addresses and identifies bridge and dual-motor device types', () => {
    expect(normalizeMac('02:00:5E:00:00:10')).toBe('02005e000010');
    expect(normalizeMac('02-00-5E-00-00-10')).toBe('02005e000010');
    expect(isBridgeDeviceType('02000001')).toBe(true);
    expect(isBridgeDeviceType('02000002')).toBe(true);
    expect(isBridgeDeviceType('10000000')).toBe(false);
    expect(isBridgeDeviceType('22000000')).toBe(false);
    expect(isDualMotorDeviceType('10000001')).toBe(true);
    expect(isDualMotorDeviceType('10000002')).toBe(true);
    expect(isDualMotorDeviceType('10000000')).toBe(false);
  });

  it('parses all documented message types, tolerates string-encoded numbers, and rejects malformed JSON', () => {
    const readAck = parseMotionMessage(
      JSON.stringify({
        msgType: 'ReadDeviceAck',
        mac: '02005e0000100001',
        deviceType: '10000000',
        data: {
          type: '2',
          currentPosition: '40',
          currentAngle: '90',
          batteryLevel: '811',
          RSSI: '-65',
        },
      }),
    );
    expect(readAck?.msgType).toBe('ReadDeviceAck');
    if (readAck?.msgType === 'ReadDeviceAck') {
      expect(readAck.data?.type).toBe(2);
      expect(readAck.data?.currentPosition).toBe(40);
      expect(readAck.data?.currentAngle).toBe(90);
      expect(readAck.data?.batteryLevel).toBe(811);
      expect(readAck.data?.RSSI).toBe(-65);
    }

    const heartbeat = parseMotionMessage(
      JSON.stringify({
        msgType: 'Heartbeat',
        mac: '02005e000010',
        deviceType: '02000002',
        token: '37412C478E0FBEAB',
        data: { currentState: 1, numberOfDevices: 3, RSSI: -45 },
      }),
    );
    expect(heartbeat?.msgType).toBe('Heartbeat');

    expect(parseMotionMessage('not json')).toBeNull();
    expect(parseMotionMessage('[]')).toBeNull();
    expect(parseMotionMessage(JSON.stringify({ msgType: 'UnknownThing' }))).toBeNull();
    expect(
      parseMotionMessage(JSON.stringify({ msgType: 'GetDeviceListAck', mac: '02005e000010' })),
    ).toBeNull();

    expect(isAccessTokenError('AccessToken error')).toBe(true);
    expect(isAccessTokenError('Success')).toBe(false);
    expect(isActionRefusal('Success')).toBe(false);
    expect(isActionRefusal(undefined)).toBe(false);
    expect(isActionRefusal('Mac error')).toBe(true);
  });
});
