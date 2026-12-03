import { describe, expect, it } from 'vitest';
import type { SerialDeviceInfo } from '../integration.js';
import {
  discoverZwaveSticks,
  formatHomeId,
  formatTcpUrl,
  generateSecurityKeys,
  hexKeyToBytes,
  identifyZwaveStick,
  maskHexKeys,
  parseMigrationKeys,
  parseTypedTarget,
  sanitizeDetail,
  withGeneratedLongRangeKeys,
  ZwaveConfigSchema,
} from './config.js';
import { createRedactingLogFactory } from './driver.js';

const KEY_1 = '11111111111111111111111111111111';
const KEY_2 = '22222222222222222222222222222222';
const KEY_3 = '33333333333333333333333333333333';
const KEY_4 = '44444444444444444444444444444444';
const KEY_5 = '55555555555555555555555555555555';
const KEY_6 = '66666666666666666666666666666666';

describe('zwave config, keys, and USB stick discovery', () => {
  it('generates six distinct 32-hex security keys', () => {
    const keys = generateSecurityKeys();
    const values = Object.values(keys);
    expect(values).toHaveLength(6);
    expect(new Set(values).size).toBe(6);
    for (const k of values) {
      expect(k).toMatch(/^[0-9a-f]{32}$/);
      expect(k).not.toBe('00000000000000000000000000000000');
      expect(hexKeyToBytes(k)).toHaveLength(16);
    }
  });

  it('validates Home Assistant migration keys and normalizes case without leaking values', () => {
    const res = parseMigrationKeys({
      s0_legacy_key: ` ${KEY_1.toUpperCase()} `,
      s2_unauthenticated_key: 'ABCDEF0123456789abcdef0123456789',
      s2_authenticated_key: KEY_3,
      s2_access_control_key: KEY_4,
      lr_s2_authenticated_key: KEY_5,
      lr_s2_access_control_key: KEY_6,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.keys.s0Legacy).toBe(KEY_1);
      expect(res.keys.s2Unauthenticated).toBe('abcdef0123456789abcdef0123456789');
      expect(res.keys.lrS2AccessControl).toBe(KEY_6);
    }

    // S0 is required: without it every S0 device of the moved network stops answering.
    const noS0 = parseMigrationKeys({
      s2_unauthenticated_key: KEY_2,
      s2_authenticated_key: KEY_3,
      s2_access_control_key: KEY_4,
    });
    expect(noS0).toMatchObject({ ok: false, field: 's0_legacy_key' });

    // Long Range keys may be missing (older sticks); they are made new, distinct from the moved keys.
    const minimal = parseMigrationKeys({
      s0_legacy_key: KEY_1,
      s2_unauthenticated_key: KEY_2,
      s2_authenticated_key: KEY_3,
      s2_access_control_key: KEY_4,
    });
    expect(minimal.ok).toBe(true);
    if (minimal.ok) {
      expect(minimal.keys.lrS2Authenticated).toBeUndefined();
      const filled = withGeneratedLongRangeKeys(minimal.keys);
      expect(filled).toMatchObject({ s0Legacy: KEY_1, s2Unauthenticated: KEY_2, s2Authenticated: KEY_3 });
      expect(filled.lrS2Authenticated).toMatch(/^[0-9a-f]{32}$/);
      expect(filled.lrS2AccessControl).toMatch(/^[0-9a-f]{32}$/);
      expect(new Set(Object.values(filled)).size).toBe(6);
      // Keys the owner gave are kept as they are.
      expect(
        withGeneratedLongRangeKeys({ ...minimal.keys, lrS2Authenticated: KEY_5 }).lrS2Authenticated,
      ).toBe(KEY_5);
    }

    // Rejects malformed key without echoing any characters of the typed secret.
    const secretAttempt = 'NOT_A_VALID_SECRET_VALUE_9999';
    const bad = parseMigrationKeys({
      s0_legacy_key: KEY_1,
      s2_unauthenticated_key: secretAttempt,
      s2_authenticated_key: KEY_3,
      s2_access_control_key: KEY_4,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.field).toBe('s2_unauthenticated_key');
      expect(bad.reason).not.toContain(secretAttempt);
    }

    // Rejects all-zero key.
    const zeros = parseMigrationKeys({
      s0_legacy_key: KEY_1,
      s2_unauthenticated_key: '00000000000000000000000000000000',
      s2_authenticated_key: KEY_3,
      s2_access_control_key: KEY_4,
    });
    expect(zeros.ok).toBe(false);

    // Rejects duplicate keys across Classic or Long Range classes.
    const dup = parseMigrationKeys({
      s0_legacy_key: KEY_1,
      s2_unauthenticated_key: KEY_2,
      s2_authenticated_key: KEY_3,
      s2_access_control_key: KEY_4,
      lr_s2_authenticated_key: KEY_3,
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) {
      expect(dup.field).toBe('lr_s2_authenticated_key');
      expect(dup.reason).not.toContain(KEY_3);
    }

    const dupClassic = parseMigrationKeys({
      s0_legacy_key: KEY_1,
      s2_unauthenticated_key: KEY_2,
      s2_authenticated_key: KEY_2,
      s2_access_control_key: KEY_4,
    });
    expect(dupClassic.ok).toBe(false);
  });

  it('redacts security keys and any 32-hex-digit run from error details and zwave-js log messages', () => {
    const keys = { s2Authenticated: KEY_3 };
    const clean = sanitizeDetail(
      `Driver error with key ${KEY_3.toUpperCase()} and 0x${KEY_6} and raw_${KEY_5}`,
      keys,
    );
    expect(clean).not.toContain(KEY_3);
    expect(clean).not.toContain(KEY_3.toUpperCase());
    expect(clean).not.toContain(KEY_6);
    expect(clean).not.toContain(KEY_5);
    expect(clean).toContain('[redacted]');

    expect(maskHexKeys(`0x${KEY_1} short 1234abcd ${KEY_2}`)).toBe('[redacted] short 1234abcd [redacted]');

    const logged: Array<{ level: string; msg: string; fields?: Record<string, unknown> }> = [];
    const factory = createRedactingLogFactory(
      {
        info: (msg, fields) => logged.push({ level: 'info', msg, fields }),
        warn: (msg, fields) => logged.push({ level: 'warn', msg, fields }),
        error: (msg, fields) => logged.push({ level: 'error', msg, fields }),
      },
      keys,
    );
    const container = factory({ enabled: true, level: 'warn' });
    expect(container.isLoglevelVisible('warn')).toBe(true);
    expect(container.isLoglevelVisible('error')).toBe(true);
    expect(container.isLoglevelVisible('debug')).toBe(false);
    expect(container.isLoglevelVisible('info')).toBe(false);

    const logger = container.getLogger('DRIVER');
    logger.log({
      level: 'warn',
      direction: '  ',
      message: [`Key leaked 0x${KEY_4}`, `and ${KEY_3.toUpperCase()}`],
      primaryTags: `[key=${KEY_1}]`,
      context: { source: 'driver' },
    });
    logger.log({
      level: 'debug',
      direction: '  ',
      message: `Should be dropped ${KEY_2}`,
      context: { source: 'driver' },
    });

    expect(logged).toHaveLength(1);
    expect(logged[0]?.level).toBe('warn');
    expect(logged[0]?.msg).not.toContain(KEY_4);
    expect(logged[0]?.msg).not.toContain(KEY_3.toUpperCase());
    expect(logged[0]?.msg).toContain('[redacted]');
    expect(String(logged[0]?.fields?.tags)).not.toContain(KEY_1);
    expect(String(logged[0]?.fields?.tags)).toContain('[redacted]');
  });

  it('parses network host:port and serial paths and formats Home IDs and TCP URLs', () => {
    expect(parseTypedTarget('192.0.2.50:3333')).toEqual({ kind: 'tcp', host: '192.0.2.50', port: 3333 });
    expect(parseTypedTarget('tcp://zwave.example.com:20108')).toEqual({
      kind: 'tcp',
      host: 'zwave.example.com',
      port: 20108,
    });
    expect(parseTypedTarget('[2001:db8::10]:4001')).toEqual({
      kind: 'tcp',
      host: '2001:db8::10',
      port: 4001,
    });
    expect(parseTypedTarget('/dev/serial/by-id/usb-Aeotec_Z-Stick_7-if00')).toEqual({
      kind: 'usb',
      path: '/dev/serial/by-id/usb-Aeotec_Z-Stick_7-if00',
      serialNumber: null,
      model: null,
    });

    expect(parseTypedTarget('')).toBeNull();
    expect(parseTypedTarget('192.0.2.50')).toBeNull();
    expect(parseTypedTarget('192.0.2.50:99999')).toBeNull();
    expect(parseTypedTarget('192.0.2.50:0')).toBeNull();
    expect(parseTypedTarget('http://192.0.2.50:3333/path')).toBeNull();

    expect(formatHomeId(0x00ab12cd)).toBe('00ab12cd');
    expect(formatTcpUrl('192.0.2.50', 3333)).toBe('tcp://192.0.2.50:3333');
    expect(formatTcpUrl('2001:db8::10', 3333)).toBe('tcp://[2001:db8::10]:3333');
  });

  it('recognizes known Z-Wave USB controllers and ignores Zigbee or unrelated serial devices', () => {
    const devices: SerialDeviceInfo[] = [
      {
        path: '/dev/serial/by-id/usb-Nabu_Casa_Connect_ZWA-2_0001-if00',
        vendorId: '303a',
        productId: '4001',
        manufacturer: 'Nabu Casa',
        product: 'Home Assistant Connect ZWA-2',
        serialNumber: 'ZWA2-0001',
      },
      {
        path: '/dev/serial/by-id/usb-Silicon_Labs_Zooz_ZST39_800_LR-if00-port0',
        vendorId: '10c4',
        productId: 'ea60',
        manufacturer: 'Silicon Labs',
        product: 'Zooz ZST39 800 LR',
        serialNumber: 'ZST39-42',
      },
      {
        path: '/dev/serial/by-id/usb-Silicon_Labs_CP2102N_USB_to_UART_Bridge-if00-port0',
        vendorId: '10c4',
        productId: 'ea60',
        manufacturer: 'Silicon Labs',
        product: 'CP2102N USB to UART Bridge Controller',
        serialNumber: 'AEOTEC-7',
      },
      {
        path: '/dev/serial/by-id/usb-0658_0200-if00',
        vendorId: '0658',
        productId: '0200',
        manufacturer: 'Sigma Designs',
        product: '0200',
        serialNumber: null,
      },
      {
        path: '/dev/serial/by-id/usb-Nabu_Casa_SkyConnect_v1.0-if00-port0',
        vendorId: '10c4',
        productId: 'ea60',
        manufacturer: 'Nabu Casa',
        product: 'SkyConnect v1.0',
        serialNumber: 'ZBT-99',
      },
      {
        path: '/dev/serial/by-id/usb-ITead_Sonoff_Zigbee_3.0_USB_Dongle_Plus-if00-port0',
        vendorId: '10c4',
        productId: 'ea60',
        manufacturer: 'ITead',
        product: 'Sonoff Zigbee 3.0 USB Dongle Plus',
        serialNumber: 'SONOFF-1',
      },
      {
        path: '/dev/serial/by-id/usb-FTDI_FT232R_P1_Cable-if00-port0',
        vendorId: '0403',
        productId: '6001',
        manufacturer: 'FTDI',
        product: 'FT232R USB UART',
        serialNumber: 'P1-01',
      },
    ];

    // A bare CP210x (the chip of many Zigbee sticks and serial cables) isn't listed; the owner can type its path.
    const found = discoverZwaveSticks(devices);
    expect(found.map((f) => f.model)).toEqual([
      'Connect ZWA-2',
      'ZST39',
      'Z-Wave USB Controller (500 series)',
    ]);
    expect(
      identifyZwaveStick({
        path: '/dev/serial/by-id/usb-Silicon_Labs_Z-Wave_USB_Controller-if00-port0',
        vendorId: '10c4',
        productId: 'ea60',
        manufacturer: 'Silicon Labs',
        product: 'Z-Wave USB Controller',
        serialNumber: 'ZW-1',
      }),
    ).toEqual({ name: 'Z-Wave USB Controller', model: 'Z-Wave USB Controller' });
    expect(found[0]?.key).toBe('usb:303a:4001:ZWA2-0001');
    expect(found[0]?.host).toBe('/dev/serial/by-id/usb-Nabu_Casa_Connect_ZWA-2_0001-if00');

    // Nortek dual stick: interface 0 matches Z-Wave, interface 1 (Zigbee) is ignored.
    expect(
      identifyZwaveStick({
        path: '/dev/serial/by-id/usb-Silicon_Labs_HubZ_Smart_Home_Controller-if00-port0',
        vendorId: '10c4',
        productId: '8a2a',
        manufacturer: 'Silicon Labs',
        product: 'HubZ Smart Home Controller',
        serialNumber: 'HUBZ-1',
      }),
    ).toEqual({ name: 'Nortek HUSBZB-1 Z-Wave', model: 'HUSBZB-1' });
    expect(
      identifyZwaveStick({
        path: '/dev/serial/by-id/usb-Silicon_Labs_HubZ_Smart_Home_Controller-if01-port0',
        vendorId: '10c4',
        productId: '8a2a',
        manufacturer: 'Silicon Labs',
        product: 'HubZ Smart Home Controller',
        serialNumber: 'HUBZ-1',
      }),
    ).toBeNull();
  });

  it('validates sealed config with Zod schema', () => {
    const parsed = ZwaveConfigSchema.parse({
      transport: { kind: 'tcp', host: '192.0.2.50', port: 3333 },
      securityKeys: generateSecurityKeys(),
      homeId: 'DEADBEEF',
    });
    expect(parsed.homeId).toBe('deadbeef');
  });
});
