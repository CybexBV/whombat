/**
 * Tests only: a small Victron system on the fake GX (`fake-gx.ts`), set by path so tests read like the GX's own list:
 * an inverter/charger at unit 227, a battery at 100 and one at 1 with a solar charger, a grid meter, an EV charger at
 * 40, the generator start/stop, and ESS on the GX. Values are made up.
 */
import { ModbusTcpClient } from '../../devices/modbus';
import { rawOf, registersFor, serviceRegisters, type VictronRegister, wordsFor } from '../map';
import type { ModbusLink } from '../session';
import { type FakeDevice, type FakeGx, gxText, startFakeGx } from './fake-gx';

/** Words for a value as the GX shows it: scaled and rounded, held within the register's range less one at the top. */
function wordsOf(r: VictronRegister, value: number | string): number[] {
  if (typeof value === 'string') return gxText(value, r.size);
  const raw = Math.round(value * r.scale);
  const plain = { ...r, scale: 1 };
  try {
    return wordsFor(plain, raw);
  } catch {
    return wordsFor(
      plain,
      raw < 0 ? (r.type === 'int16' ? -0x8000 : 0) : r.type === 'int16' ? 0x7ffe : 0xfffe,
    );
  }
}

/** Sets `path` of a fake device (every register that holds it). */
export function put(d: FakeDevice, path: string, value: number | string): void {
  const regs = registersFor(d.service, path);
  if (!regs.length) throw new Error(`${d.service} has no ${path}`);
  for (const r of regs) for (const [i, w] of wordsOf(r, value).entries()) d.words.set(r.address + i, w);
}

export function device(gx: FakeGx, unit: number, service: string, values: Record<string, number | string>) {
  const d = gx.add(unit, service);
  for (const [path, v] of Object.entries(values)) put(d, path, v);
  return d;
}

/** The units the world's devices are at, for a short scan. */
export const WORLD_UNITS = [100, 1, 32, 40, 227];

/**
 * Keeps a setting listed at two registers in step, as the GX does (they are one value on the GX): the grid setpoint at
 * 2700 and 2703, the inverter power limit at 2704 and 2720, the feed-in limit at 2706 and 2722.
 */
function twins(d: FakeDevice, address: number): void {
  const reg = serviceRegisters(d.service).find((r) => r.address === address);
  if (!reg?.path || registersFor(d.service, reg.path).length < 2) return;
  const raw = rawOf(
    reg,
    Array.from({ length: reg.size }, (_, i) => d.words.get(address + i) ?? 0),
  );
  if (typeof raw === 'number') put(d, reg.path, raw / reg.scale);
}

export async function startWorld(): Promise<FakeGx> {
  const gx = await startFakeGx();
  gx.knobs.onWrite = twins;
  device(gx, 100, 'system', {
    '/Serial': 'c0619ab1d2e3',
    '/Ac/ActiveIn/Source': 1,
    '/Ac/Grid/L1/Power': 1200,
    '/Ac/Grid/L2/Power': -200,
    '/Ac/Grid/L3/Power': 0,
    '/Ac/Consumption/L1/Power': 1500,
    '/Ac/Consumption/L2/Power': 300,
    '/Ac/Consumption/L3/Power': 0,
    '/Ac/PvOnGrid/L1/Power': 800,
    '/Dc/Pv/Power': 400,
    '/Dc/Battery/Power': -500,
    '/Dc/Battery/Soc': 87,
    '/Dc/Battery/State': 2,
    '/Relay/0/State': 0,
    '/Relay/1/State': 1,
  });
  device(gx, 100, 'settings', {
    '/Settings/CGwacs/Hub4Mode': 1,
    '/Settings/CGwacs/BatteryLife/State': 2,
    '/Settings/CGwacs/BatteryLife/MinimumSocLimit': 20,
    '/Settings/CGwacs/AcPowerSetPoint': 50,
    '/Settings/SystemSetup/MaxChargeCurrent': -1,
    '/Settings/CGwacs/MaxDischargePower': -1,
    '/Settings/CGwacs/MaxFeedInPower': -1,
    '/Settings/CGwacs/OvervoltageFeedIn': 1,
    '/Settings/CGwacs/PreventFeedback': 0,
    '/Settings/DynamicEss/Mode': 0,
  });
  device(gx, 100, 'hub4', { '/PvPowerLimiterActive': 0 });
  device(gx, 100, 'battery', { '/Soc': 87, '/Dc/0/Voltage': 52.4, '/CustomName': 'House bank' });
  device(gx, 100, 'generator', { '/State': 0, '/ManualStart': 0, '/AutoStartEnabled': 1 });
  device(gx, 1, 'battery', { '/Soc': 91, '/Dc/0/Voltage': 52.6, '/Alarms/LowVoltage': 1 });
  device(gx, 1, 'solarcharger', { '/Yield/Power': 400, '/Mode': 1, '/State': 5 });
  device(gx, 32, 'grid', { '/Ac/L1/Power': 1200 });
  device(gx, 40, 'evcharger', {
    '/Serial': 'HQ2101ABCDE',
    '/Status': 2,
    '/Mode': 0,
    '/StartStop': 1,
    '/SetCurrent': 10,
    '/MaxCurrent': 16,
    '/Ac/Power': 2300,
  });
  device(gx, 227, 'vebus', { '/Mode': 3, '/State': 9, '/Ac/ActiveIn/CurrentLimit': 16, '/VebusError': 0 });
  return gx;
}

/** A link straight to the fake (no destination rule, no lock). */
export async function linkTo(gx: FakeGx, timeoutMs = 500): Promise<{ link: ModbusLink; close(): void }> {
  const client = await ModbusTcpClient.connect({ host: '127.0.0.1', port: gx.port, unitId: 100, timeoutMs });
  return {
    link: {
      read: (unit, address, count) => client.readHoldingRegistersOf(unit, address, count),
      write: (unit, address, words) =>
        words.length === 1
          ? client.writeSingleRegisterOf(unit, address, words[0] as number)
          : client.writeMultipleRegistersOf(unit, address, words),
    },
    close: () => client.close(),
  };
}
