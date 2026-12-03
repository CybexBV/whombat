import { createDecipheriv } from 'node:crypto';
import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { MsgIdClock } from './client.js';
import {
  BLIND_TYPE,
  batteryLevelToPercent,
  blindMaxAngle,
  computeAccessToken,
  formatMsgId,
  gatewayAngleToWhombatTilt,
  gatewayModelName,
  gatewayToWhombatPosition,
  isAccessTokenError,
  isActionRefusal,
  isBridgeDeviceType,
  isDualMotorDeviceType,
  MOTION_DEVICE_TYPE,
  MOTION_OPERATION,
  normalizeMac,
  parseMotionMessage,
  whombatTiltToGatewayAngle,
  whombatToGatewayPosition,
} from './protocol.js';
import {
  homeIpv4Interfaces,
  ipv4InSubnet,
  isMulticastIpv4,
  isValidGatewayIpv4,
  selectMulticastInterfaces,
} from './transport.js';

function fakeIface(address: string, netmask: string, internal = false): NetworkInterfaceInfo {
  return {
    address,
    netmask,
    family: 'IPv4',
    mac: '02:00:5e:00:00:01',
    internal,
    cidr: `${address}/24`,
  };
}

describe('motionblinds protocol', () => {
  it('matches an independent AES-128-ECB known-answer AccessToken vector', () => {
    // Independently verified with `openssl enc -aes-128-ecb -nopad` on made-up key and token.
    const key = '12ab345c-d67e-8f';
    const token = '37412C478E0FBEAB';
    const expectedHex = 'F8771DBCFEC3FB6A3A402147F1D29322';

    const accessToken = computeAccessToken(token, key);
    expect(accessToken).toBe(expectedHex);

    // Round-trip decryption recovers the original 16-byte gateway token.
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

  it('inverts slat angles to match the Home Assistant bridge across both 180° and 90° tilting blinds', () => {
    expect(gatewayAngleToWhombatTilt(0)).toBe(100);
    expect(gatewayAngleToWhombatTilt(45)).toBe(75);
    expect(gatewayAngleToWhombatTilt(90)).toBe(50);
    expect(gatewayAngleToWhombatTilt(135)).toBe(25);
    expect(gatewayAngleToWhombatTilt(180)).toBe(0);
    expect(gatewayAngleToWhombatTilt(200)).toBe(0);
    expect(gatewayAngleToWhombatTilt(-10)).toBe(100);

    expect(whombatTiltToGatewayAngle(100)).toBe(0);
    expect(whombatTiltToGatewayAngle(75)).toBe(45);
    expect(whombatTiltToGatewayAngle(50)).toBe(90);
    expect(whombatTiltToGatewayAngle(25)).toBe(135);
    expect(whombatTiltToGatewayAngle(0)).toBe(180);

    // 90° tilting blinds: Shangri-La (5) and Double Roller (17 / 10000002).
    expect(blindMaxAngle(BLIND_TYPE.ShangriLaBlind, MOTION_DEVICE_TYPE.BlindRf)).toBe(90);
    expect(blindMaxAngle(BLIND_TYPE.DoubleRoller, MOTION_DEVICE_TYPE.BlindRf)).toBe(90);
    expect(blindMaxAngle(null, MOTION_DEVICE_TYPE.DoubleRollerRf)).toBe(90);
    expect(blindMaxAngle(BLIND_TYPE.VenetianBlind, MOTION_DEVICE_TYPE.BlindRf)).toBe(180);
    expect(blindMaxAngle(BLIND_TYPE.DualShade, MOTION_DEVICE_TYPE.BlindRf)).toBe(180);

    expect(gatewayAngleToWhombatTilt(0, 90)).toBe(100);
    expect(gatewayAngleToWhombatTilt(45, 90)).toBe(50);
    expect(gatewayAngleToWhombatTilt(90, 90)).toBe(0);
    expect(whombatTiltToGatewayAngle(100, 90)).toBe(0);
    expect(whombatTiltToGatewayAngle(50, 90)).toBe(45);
    expect(whombatTiltToGatewayAngle(0, 90)).toBe(90);
  });

  it('converts centivolt battery levels across 2-, 3-, and 4-cell packs and treats <= 0 or >= 10000 (100V+) as mains', () => {
    expect(batteryLevelToPercent(0)).toBeNull();
    expect(batteryLevelToPercent(-5)).toBeNull();
    // Mains AC motors report 100 V+ (>= 10000 centivolts) -> no battery reading.
    expect(batteryLevelToPercent(10000)).toBeNull();
    expect(batteryLevelToPercent(23000)).toBeNull();
    // Low centivolt readings are not falsely treated as direct percentages.
    expect(batteryLevelToPercent(80)).toBe(0);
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

  it('normalizes MAC addresses and identifies bridge, garage gate, blind types, and TDBU-only dual-motor types', () => {
    expect(normalizeMac('02:00:5E:00:00:10')).toBe('02005e000010');
    expect(normalizeMac('02-00-5E-00-00-10')).toBe('02005e000010');
    expect(isBridgeDeviceType('02000001')).toBe(true);
    expect(isBridgeDeviceType('02000002')).toBe(true);
    expect(isBridgeDeviceType('10000000')).toBe(false);
    expect(isBridgeDeviceType('22000000')).toBe(false);
    expect(isBridgeDeviceType(MOTION_DEVICE_TYPE.WifiGarageGate)).toBe(false);
    expect(MOTION_DEVICE_TYPE.WifiGarageGate).toBe('22000005');
    expect(gatewayModelName(MOTION_DEVICE_TYPE.WifiGarageGate)).toBe('Wi-Fi Garage Gate');
    expect(MOTION_OPERATION.Impulse).toBe(3);
    // Exact library BlindType names
    expect(BLIND_TYPE.RollerTiltMotor).toBe(15);
    expect(BLIND_TYPE.VerticalBlindLeft).toBe(21);
    expect(BLIND_TYPE.WoodShutter).toBe(22);
    expect(BLIND_TYPE.DualShade).toBe(27);
    expect(BLIND_TYPE.VerticalBlind).toBe(28);
    expect(BLIND_TYPE.VerticalBlindRight).toBe(29);
    expect(BLIND_TYPE.TriangleBlind).toBe(57);
    // Only 10000001 (TDBU) uses _T/_B; 10000002 (Double Roller) is one motor with position + tilt.
    expect(isDualMotorDeviceType('10000001')).toBe(true);
    expect(isDualMotorDeviceType('10000002')).toBe(false);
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

  it('selects home-network IPv4 interfaces and narrows multicast join to the gateway subnet when matched', () => {
    const ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = {
      lo: [fakeIface('127.0.0.1', '255.0.0.0', true)],
      docker0: [fakeIface('192.0.2.200', '255.255.255.0')],
      tailscale0: [fakeIface('100.64.0.5', '255.192.0.0')],
      wg0: [fakeIface('10.100.9.1', '255.255.255.0')],
      eth0: [
        fakeIface('169.254.1.2', '255.255.0.0'),
        fakeIface('192.0.2.10', '255.255.255.0'),
        {
          address: '2001:db8::10',
          netmask: 'ffff:ffff:ffff:ffff::',
          family: 'IPv6',
          mac: '02:00:5e:00:00:01',
          internal: false,
          cidr: '2001:db8::10/64',
          scopeid: 0,
        },
      ],
      wlan0: [fakeIface('198.51.100.10', '255.255.255.0')],
    };

    expect(homeIpv4Interfaces(ifaces).map((i) => i.address)).toEqual(['192.0.2.10', '198.51.100.10']);
    // Discovery (no gatewayHost) uses every home-network IPv4 interface.
    expect(selectMulticastInterfaces(ifaces)).toEqual(['192.0.2.10', '198.51.100.10']);
    // Gateway on wlan0's subnet narrows join to wlan0.
    expect(selectMulticastInterfaces(ifaces, '198.51.100.25')).toEqual(['198.51.100.10']);
    // Gateway on an unrouted/other subnet falls back to all home-network interfaces.
    expect(selectMulticastInterfaces(ifaces, '203.0.113.5')).toEqual(['192.0.2.10', '198.51.100.10']);

    expect(ipv4InSubnet('192.0.2.50', '192.0.2.10', '255.255.255.0')).toBe(true);
    expect(ipv4InSubnet('198.51.100.50', '192.0.2.10', '255.255.255.0')).toBe(false);
    expect(isMulticastIpv4('238.0.0.18')).toBe(true);
    expect(isMulticastIpv4('192.0.2.50')).toBe(false);

    expect(isValidGatewayIpv4('192.0.2.50')).toBe(true);
    expect(isValidGatewayIpv4('10.0.0.1')).toBe(true);
    expect(isValidGatewayIpv4('motion-bridge.example.com')).toBe(false);
    expect(isValidGatewayIpv4('238.0.0.18')).toBe(false);
    expect(isValidGatewayIpv4('0.0.0.0')).toBe(false);
    expect(isValidGatewayIpv4('255.255.255.255')).toBe(false);
    expect(isValidGatewayIpv4('192.0.02.50')).toBe(false);
    expect(isValidGatewayIpv4(' 192.0.2.50 ')).toBe(false);
  });
});
