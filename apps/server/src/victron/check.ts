/**
 * The check of a Victron connection (docs/decisions/victron.md): one Modbus TCP read that proves a GX device (its serial
 * at unit 100) or an EV Charging Station (its product id at unit 1) answers at the address. Nothing is written, no
 * sign-in exists, and the address must be on the local network as for any device.
 */
import { decodeVictronEvcsProbe, validateVictronGxSerial } from '@whombat/core/devices/victron';
import { deviceDialAddress } from '../devices/destination';
import { ModbusTcpClient } from '../devices/modbus';
import type { Services } from '../services';
import { GX_UNIT } from './devices';
import { EVCS_UNIT } from './evcs';
import { rawOf, registersFor } from './map';
import { isException } from './read';
import { modbusPort, NOT_THERE, victronErrorOf } from './session';

export type ModbusCheck =
  | { ok: true; line: string | null; json: Record<string, string> }
  | { ok: false; message: string };

const CHECK_MS = 3000;

/** Reads who answers at the connection's address: a GX for `victron`, a charging station for `victron_evcs`. */
export async function modbusCheck(
  services: Services,
  catalogId: string,
  baseUrl: string,
  at: 'save' | 'call',
): Promise<ModbusCheck> {
  const evcs = catalogId === 'victron_evcs';
  const what = evcs ? 'The charging station' : 'The GX';
  let client: ModbusTcpClient | null = null;
  try {
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '');
    const port = modbusPort(baseUrl);
    const address = await deviceDialAddress(services, host, port, at);
    client = await ModbusTcpClient.connect({
      host: address,
      port,
      unitId: evcs ? EVCS_UNIT : GX_UNIT,
      timeoutMs: CHECK_MS,
      connectTimeoutMs: CHECK_MS,
    });
    if (evcs) {
      const w = await client.readHoldingRegisters(5000, 9);
      const probe = decodeVictronEvcsProbe(w);
      if (!probe)
        return { ok: false, message: 'That answers Modbus TCP, but not as a Victron EV Charging Station.' };
      return {
        ok: true,
        line: `${probe.model} ${probe.firmware}`,
        json: { model: probe.model, firmware: probe.firmware },
      };
    }
    const serial = registersFor('system', '/Serial')[0];
    if (!serial) return { ok: false, message: 'Whombat’s Victron register list is missing.' };
    try {
      const words = await client.readHoldingRegisters(serial.address, serial.size);
      const id = validateVictronGxSerial(rawOf(serial, words));
      // A GX always says its serial (its VRM portal id): a device that answers there without one isn't a GX.
      if (!id) return { ok: false, message: 'That answers Modbus TCP, but not as a Victron GX device.' };
      return { ok: true, line: null, json: { serial: id } };
    } catch (err) {
      if (isException(err, NOT_THERE))
        return { ok: false, message: 'That answers Modbus TCP, but not as a Victron GX device.' };
      throw err;
    }
  } catch (err) {
    return { ok: false, message: victronErrorOf(err, what).message };
  } finally {
    client?.close();
  }
}

/**
 * Whether a Modbus TCP device found on the network is a Victron GX (its serial at unit 100) or an EV Charging Station
 * (its product id at unit 1), on a connection already open. Reads only.
 */
export async function probeVictron(
  client: ModbusTcpClient,
): Promise<{ catalogId: 'victron' | 'victron_evcs'; version: string | null } | null> {
  try {
    const w = await client.readHoldingRegistersOf(EVCS_UNIT, 5000, 9);
    const probe = decodeVictronEvcsProbe(w);
    if (probe)
      return {
        catalogId: 'victron_evcs',
        version: `${probe.model} ${probe.firmware}`,
      };
  } catch {
    // Not a station: it may still be a GX.
  }
  const serial = registersFor('system', '/Serial')[0];
  if (!serial) return null;
  try {
    const id = validateVictronGxSerial(
      rawOf(serial, await client.readHoldingRegistersOf(GX_UNIT, serial.address, serial.size)),
    );
    return id ? { catalogId: 'victron', version: null } : null;
  } catch {
    return null;
  }
}
