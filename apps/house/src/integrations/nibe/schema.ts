// Zod configuration schema, register definitions and protocol defaults for the native Nibe heat pump integration.
import { HouseNibeRelaySetting } from '@whombat/core';
import { z } from 'zod';

export const NIBE_TRANSPORTS = ['nibegw', 'modbus_tcp'] as const;
export const NibeTransportKind = z.enum(NIBE_TRANSPORTS);
export type NibeTransportKind = z.infer<typeof NibeTransportKind>;

export const NIBE_VALUE_SIZES = ['s8', 'u8', 's16', 'u16', 's32', 'u32'] as const;
export const NibeValueSize = z.enum(NIBE_VALUE_SIZES);
export type NibeValueSize = z.infer<typeof NibeValueSize>;

export const NIBE_MODBUS_REGISTER_TYPES = ['input', 'holding', 'coil', 'discrete'] as const;
export const NibeModbusRegisterType = z.enum(NIBE_MODBUS_REGISTER_TYPES);
export type NibeModbusRegisterType = z.infer<typeof NibeModbusRegisterType>;

export const NIBE_WORD_ORDERS = ['high_first', 'low_first'] as const;
export const NibeWordOrder = z.enum(NIBE_WORD_ORDERS);
export type NibeWordOrder = z.infer<typeof NibeWordOrder>;

export const NibeRegisterOption = z.object({
  raw: z.number().int(),
  label: z.string().min(1).max(120),
});
export type NibeRegisterOption = z.infer<typeof NibeRegisterOption>;

export const NibeRegister = z.object({
  /** Numeric register address from Nibe's ModbusManager or S-series pump export (0–65535). */
  id: z.number().int().min(0).max(0xffff),
  title: z.string().min(1).max(120),
  info: z.string().max(400).default(''),
  unit: z.string().max(32).nullable(),
  size: NibeValueSize,
  /** Positive divisor applied to raw integers (e.g. 10 turns raw 215 into 21.5). */
  factor: z.number().positive(),
  /** Exported raw unscaled minimum, or null when the export gives no bound. */
  rawMin: z.number().int().nullable(),
  /** Exported raw unscaled maximum, or null when the export gives no bound. */
  rawMax: z.number().int().nullable(),
  rawDefault: z.number().int().nullable(),
  writable: z.boolean(),
  registerType: NibeModbusRegisterType,
  /** Discrete named choices parsed from the export's Info column for select-style owner settings. */
  options: z.array(NibeRegisterOption).max(64).optional(),
});
export type NibeRegister = z.infer<typeof NibeRegister>;

export const NIBEGW_DEFAULT_LISTEN_PORT = 9999;
export const NIBEGW_DEFAULT_READ_PORT = 9999;
export const NIBEGW_DEFAULT_WRITE_PORT = 10000;
export const NIBEGW_DEFAULT_POLL_INTERVAL_MS = 30_000;
export const NIBEGW_DEFAULT_STALE_AFTER_MS = 90_000;
export const NIBEGW_DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
export const NIBEGW_DEFAULT_REQUEST_GAP_MS = 500;

export const MODBUS_DEFAULT_PORT = 502;
export const MODBUS_DEFAULT_UNIT_ID = 1;
export const MODBUS_DEFAULT_POLL_INTERVAL_MS = 15_000;
export const MODBUS_DEFAULT_REGISTER_DELAY_MS = 250;
export const MODBUS_DEFAULT_TIMEOUT_MS = 3_000;

export const NIBE_CSV_MAX_BYTES = 8 * 1024 * 1024;
export const NIBE_MAX_SETUP_CHOICES = 2_000;

const BaseConfigFields = {
  deviceKey: z.string().min(1).max(200),
  name: z.string().min(1).max(120),
  model: z.string().max(120).nullable(),
  host: z.string().min(1).max(255),
  registers: z.array(NibeRegister).min(1).max(NIBE_MAX_SETUP_CHOICES),
};

export const NibeGwConfig = z.object({
  ...BaseConfigFields,
  transport: z.literal('nibegw'),
  // Ports are constrained to those opened by the house firewall in `network`.
  listenPort: z.literal(NIBEGW_DEFAULT_LISTEN_PORT).default(NIBEGW_DEFAULT_LISTEN_PORT),
  readPort: z.literal(NIBEGW_DEFAULT_READ_PORT).default(NIBEGW_DEFAULT_READ_PORT),
  writePort: z.literal(NIBEGW_DEFAULT_WRITE_PORT).default(NIBEGW_DEFAULT_WRITE_PORT),
  /**
   * 32-bit word order for NibeGW 0x6A direct read replies, from F-series register 48852:
   * 1 (factory default) or unreadable -> `low_first`; 0 -> `high_first`.
   * 0x68 LOG.SET pushes and 0x6B writes are always low-word-first regardless of this setting.
   */
  readWordOrder: NibeWordOrder.default('low_first'),
  pollIntervalMs: z.number().int().min(5_000).max(300_000).default(NIBEGW_DEFAULT_POLL_INTERVAL_MS),
  staleAfterMs: z.number().int().min(10_000).max(600_000).default(NIBEGW_DEFAULT_STALE_AFTER_MS),
  /** Optional read-only side-by-side relay target (e.g. Home Assistant); Whombat alone writes to the pump. */
  relay: HouseNibeRelaySetting.nullable().optional(),
});
export type NibeGwConfig = z.infer<typeof NibeGwConfig>;

export const NibeModbusTcpConfig = z.object({
  ...BaseConfigFields,
  transport: z.literal('modbus_tcp'),
  port: z.literal(MODBUS_DEFAULT_PORT).default(MODBUS_DEFAULT_PORT),
  unitId: z.number().int().min(0).max(255).default(MODBUS_DEFAULT_UNIT_ID),
  /** S-series 32-bit Modbus TCP reads return the low word first by default. */
  readWordOrder: NibeWordOrder.default('low_first'),
  /** S-series 32-bit Modbus TCP writes expect the high word first by default. */
  writeWordOrder: NibeWordOrder.default('high_first'),
  pollIntervalMs: z.number().int().min(5_000).max(300_000).default(MODBUS_DEFAULT_POLL_INTERVAL_MS),
  /** Minimum gap between Modbus TCP register requests so polling stays at a few registers per second at most. */
  registerDelayMs: z.number().int().min(100).max(5_000).default(MODBUS_DEFAULT_REGISTER_DELAY_MS),
});
export type NibeModbusTcpConfig = z.infer<typeof NibeModbusTcpConfig>;

export const NibeConfig = z.discriminatedUnion('transport', [NibeGwConfig, NibeModbusTcpConfig]);
export type NibeConfig = z.infer<typeof NibeConfig>;

/** Stable capability key for one register within an instance. */
export function registerKey(
  transport: NibeTransportKind,
  reg: Pick<NibeRegister, 'id' | 'registerType'>,
): string {
  return transport === 'modbus_tcp' ? `reg:${reg.registerType}:${reg.id}` : `reg:${reg.id}`;
}
