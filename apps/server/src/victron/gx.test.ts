import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConnectionArgumentError, ConnectionOutcomeUnknownError } from '../connections/request';
import { ModbusError, ModbusTcpClient } from '../devices/modbus';
import { localizePhrase } from '../i18n/phrases';
import type { Services } from '../services';
import { probeVictron } from './check';
import {
  COARSE_TEXT,
  type ControlTarget,
  DESS_TEXT,
  EARTH_TEXT,
  ESS_UNKNOWN_TEXT,
  EV_MANUAL_TEXT,
  EV_RELAYED_TEXT,
  EXTERNAL_TEXT,
  findControl,
  GENERATOR_FAULT_TEXT,
  GENERATOR_REMOTE_OFF_TEXT,
  GENERATOR_UNSAID_TEXT,
  listControls,
  NO_INPUT_TEXT,
  NODE_RED_TEXT,
  OVERRIDE_TEXT,
  OVERRIDE_UNREAD_TEXT,
  RELAY_ONE_TEXT,
  setControl,
  UNTOLD_TEXT,
  WELDED_TEXT,
  WENT_BACK_TEXT,
} from './controls';
import { registersFor } from './map';
import { readOverview } from './overview';
import { readValues } from './read';
import {
  deviceIdentity,
  type GxDevices,
  keepDevices,
  keptDevices,
  matchHardware,
  mayScan,
  noteMissing,
  SCAN_AFTER_MISSING_MS,
  SCAN_MAX_AGE_MS,
  scanDue,
  scanGx,
} from './scan';
import { type ModbusLink, VictronError, writeAndCheck } from './session';
import type { FakeDevice, FakeGx } from './testing/fake-gx';
import { device, linkTo, put, startWorld, WORLD_UNITS } from './testing/world';

let gx: FakeGx;
let link: ModbusLink;
let close: () => void;
let list: GxDevices;

const addressOf = (service: string, path: string, scale1 = false) =>
  (registersFor(service, path).find((r) => !scale1 || r.scale === 1)?.address ?? -1) as number;

/** The world's device of a kind (at `unit` when given). */
const deviceOf = (service: string, unit?: number) =>
  gx.devices.find((d) => d.service === service && (unit === undefined || d.unit === unit)) as FakeDevice;

const controlOf = async (control: string, unit?: number, l: GxDevices = list) =>
  (await listControls(link, l)).find((c) => c.control === control && (unit === undefined || c.unit === unit));

beforeEach(async () => {
  gx = await startWorld();
  ({ link, close } = await linkTo(gx));
  list = await scanGx(link, { units: WORLD_UNITS, now: 1 });
});

afterEach(async () => {
  close();
  await gx.close();
});

describe('scanning a GX', () => {
  it('finds every device by unit and kind, named and in a page’s order', () => {
    expect(list.devices.map((d) => [d.unit, d.service, d.name])).toEqual([
      [227, 'vebus', 'Inverter/charger'],
      [1, 'battery', 'Battery 1'],
      [100, 'battery', 'House bank'],
      [1, 'solarcharger', 'Solar charger'],
      [32, 'grid', 'Grid meter'],
      [40, 'evcharger', 'EV charger'],
      [100, 'generator', 'Generator start/stop'],
    ]);
    expect(list.gx.sort()).toEqual(['hub4', 'settings', 'system']);
    expect(list.serial).toBe('c0619ab1d2e3');
  });

  it('keeps a device that stopped answering until someone asks to look again', async () => {
    const gone = { unit: 9, service: 'battery', name: 'Battery 2' };
    const again = await scanGx(link, { units: WORLD_UNITS, keep: [...list.devices, gone] });
    expect(again.devices.filter((d) => d.service === 'battery').map((d) => [d.unit, d.name])).toEqual([
      [1, 'Battery 1'],
      [9, 'Battery 2'],
      [100, 'House bank'],
    ]);
    const o = await readOverview(link, again);
    expect(o.devices.find((d) => d.unit === 9)?.missing).toBe(true);
    expect((await scanGx(link, { units: WORLD_UNITS })).devices.some((d) => d.unit === 9)).toBe(false);
  });

  it('remembers what a missing device was, so another that comes back at its unit isn’t taken for it', async () => {
    put(deviceOf('vebus'), '/CustomName', 'Cabin');
    const named = await scanGx(link, { units: WORLD_UNITS });
    gx.devices.splice(gx.devices.indexOf(deviceOf('vebus')), 1);
    const again = await scanGx(link, { units: WORLD_UNITS, keep: named.devices, kept: named.seen });
    expect(again.lost).toEqual(['vebus:227']);
    device(gx, 227, 'vebus', { '/Mode': 3, '/State': 9, '/CustomName': 'Garage' });
    await expect(
      setControl(link, again, { control: 'mode', unit: 227, service: 'vebus' }, 'off'),
    ).rejects.toThrow(/changed since/);
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
  });

  it('tells two of a product apart by the name set on each', async () => {
    device(gx, 60, 'inverter', { '/ProductId': 0xa231, '/CustomName': 'Cabin' });
    const cabin = (await deviceIdentity(link, 60, 'inverter')).id;
    expect(cabin).toMatch(/^product-41521-n[0-9a-f]{8}$/);
    put(deviceOf('inverter', 60), '/CustomName', 'Freezer');
    const freezer = await deviceIdentity(link, 60, 'inverter');
    expect(freezer.id).not.toBe(cabin);
    // An Undo made on Cabin is never run on Freezer.
    expect(() => matchHardware({ device: cabin ?? '' }, { gx: null, device: freezer })).toThrow(
      /another device/,
    );
    // A VE.Bus system has neither a serial nor a product: its name tells it, no name too.
    expect((await deviceIdentity(link, 227, 'vebus')).id).toBe('unnamed');
    put(deviceOf('vebus'), '/CustomName', 'Cabin');
    const named = await deviceIdentity(link, 227, 'vebus');
    expect(named.id).toMatch(/^n[0-9a-f]{8}$/);
    // An Undo made on the unnamed one is never run on a named one put in its place.
    expect(() => matchHardware({ device: 'unnamed' }, { gx: null, device: named })).toThrow(/another device/);
  });

  it('finds a device whose first registers this firmware lacks', async () => {
    const first = registersFor('vebus', '/Ac/ActiveIn/L1/V')[0]?.address ?? 3;
    gx.knobs.missing.add(first);
    const again = await scanGx(link, { units: [227] });
    expect(again.devices.map((d) => d.service)).toEqual(['vebus']);
  });
});

describe('when the list is made again', () => {
  it('scans when there is no list, after a day, and half an hour after a device stopped answering', () => {
    const l = { ...list, scannedAt: 0 };
    expect(scanDue(null)).toBe(true);
    expect(scanDue(l, 60_000)).toBe(false);
    expect(scanDue(l, SCAN_MAX_AGE_MS + 1)).toBe(true);
    // Half an hour after it went missing, not after the last scan: a short blip comes back by itself.
    expect(scanDue({ ...l, missingAt: 600_000 }, SCAN_AFTER_MISSING_MS + 1)).toBe(false);
    expect(scanDue({ ...l, missingAt: 600_000 }, 600_000 + SCAN_AFTER_MISSING_MS + 1)).toBe(true);
  });

  it('notes a device that stopped answering, but not one already known to be gone', () => {
    const services = {} as Services;
    const row = { id: 'con_victron', baseUrl: 'http://192.168.1.50:502' };
    expect(mayScan(services, row)).toBe(true);
    keepDevices(services, row, { ...list, scannedAt: 0, lost: ['battery:1'] });
    expect(mayScan(services, row, 60_000)).toBe(false);
    noteMissing(services, row, [{ unit: 1, service: 'battery' }], 5);
    expect(keptDevices(services, row)?.missingAt).toBeUndefined();
    noteMissing(services, row, [{ unit: 227, service: 'vebus' }], 5);
    expect(keptDevices(services, row)?.missingAt).toBe(5);
    expect(mayScan(services, row, SCAN_AFTER_MISSING_MS)).toBe(false);
    expect(mayScan(services, row, 5 + SCAN_AFTER_MISSING_MS + 1)).toBe(true);
    // Another address is another GX: its list isn't this one.
    expect(mayScan(services, { ...row, baseUrl: 'http://192.168.1.51:502' }, 60_000)).toBe(true);
  });
});

describe('reading', () => {
  it('reads a device’s values with units and words', async () => {
    const v = await readValues(link, 227, 'vebus', ['/Mode', '/State', '/Ac/ActiveIn/CurrentLimit']);
    expect(v['/Mode']).toMatchObject({ value: 3, label: 'On', writable: true });
    expect(v['/State']).toMatchObject({ value: 9, label: 'Inverting' });
    expect(v['/Ac/ActiveIn/CurrentLimit']).toMatchObject({ value: 16, unit: 'A' });
  });

  it('keeps an error code Victron’s list doesn’t name, so it is still an alarm', async () => {
    put(deviceOf('vebus'), '/VebusError', 11);
    const v = await readValues(link, 227, 'vebus', ['/VebusError']);
    expect(v['/VebusError']).toMatchObject({ value: 11, label: null });
    const o = await readOverview(link, list);
    expect(o.alarms.find((a) => a.unit === 227)).toMatchObject({
      path: '/VebusError',
      name: 'VE.Bus error 11',
    });
  });

  it('reads around registers an older GX doesn’t have', async () => {
    gx.knobs.missing.add(addressOf('system', '/Dc/Battery/Voltage'));
    const v = await readValues(link, 100, 'system', null);
    expect(v['/Dc/Battery/Voltage']).toBeUndefined();
    expect(v['/Dc/Battery/Soc']?.value).toBe(87);
    expect(v['/Serial']?.value).toBe('c0619ab1d2e3');
  });

  it('says a device that is gone is missing', async () => {
    await expect(readValues(link, 2, 'battery', ['/Soc'])).rejects.toMatchObject({ reason: 'missing' });
  });

  it('takes the inverter/charger’s state when the GX is too old to say the system’s', async () => {
    gx.knobs.missing.add(addressOf('system', '/SystemState/State'));
    const o = await readOverview(link, list);
    expect(o.flow.state).toBe('Inverting');
  });

  it('reads the overview: where the power goes, each device and its alarms', async () => {
    const o = await readOverview(link, list);
    expect(o.flow).toMatchObject({
      grid: 1000,
      home: 1800,
      solar: 1200,
      battery: -500,
      soc: 87,
      source: 'Grid',
    });
    expect(o.devices.find((d) => d.unit === 1 && d.service === 'battery')?.values['/Soc']?.value).toBe(91);
    expect(o.alarms).toEqual([
      {
        unit: 1,
        service: 'battery',
        device: 'Battery 1',
        path: '/Alarms/LowVoltage',
        name: 'Low voltage',
        level: 'warning',
      },
    ]);
  });
});

describe('controls', () => {
  it('binds each control to the GX and device the list showed', async () => {
    const controls = await listControls(link, list);
    expect(findControl(controls, { control: 'mode', unit: 227, service: 'vebus' }).listedAs).toEqual({
      gx: 'c0619ab1d2e3',
      device: 'unnamed',
    });
    expect(findControl(controls, { control: 'relay', which: 2 }).listedAs).toEqual({ gx: 'c0619ab1d2e3' });
  });

  it('locks a control whose GX or device it couldn’t tell when it listed it, and looks again soon', async () => {
    const noSerial = await listControls(link, { ...list, serial: null });
    expect(noSerial.every((c) => c.locked)).toBe(true);
    expect(findControl(noSerial, { control: 'mode', unit: 227, service: 'vebus' }).locked).toBe(UNTOLD_TEXT);
    // A VE.Bus system whose name couldn't be read at the scan: its controls wait for the next look, soon.
    const blind: ModbusLink = {
      read: async (unit, address, count) => {
        if (unit === 227 && address === addressOf('vebus', '/CustomName'))
          throw new ModbusError('timeout', 'no answer');
        return link.read(unit, address, count);
      },
      write: link.write,
    };
    const untold = await scanGx(blind, { units: WORLD_UNITS, now: 7 });
    expect(untold.seen?.['vebus:227']).toMatchObject({ id: null, required: true });
    expect(untold.missingAt).toBe(7);
    const controls = await listControls(link, untold);
    expect(findControl(controls, { control: 'mode', unit: 227, service: 'vebus' }).locked).toBe(UNTOLD_TEXT);
    expect(
      findControl(controls, { control: 'mode', unit: 1, service: 'solarcharger' }).locked,
    ).toBeUndefined();
  });

  it('lists what can be changed with its value now', async () => {
    const controls = await listControls(link, list);
    const get = (control: string, unit?: number) =>
      controls.find((c) => c.control === control && (unit === undefined || c.unit === unit));
    expect(get('mode', 227)).toMatchObject({
      value: 'on',
      values: ['on', 'off', 'charger_only', 'inverter_only'],
    });
    expect(get('mode', 1)).toMatchObject({ service: 'solarcharger', value: 'on' });
    expect(get('input_limit', 227)).toMatchObject({ value: 16, unit_label: 'A' });
    expect(get('ess_mode')).toMatchObject({ value: 'optimized_batterylife', device: 'ESS' });
    expect(get('minimum_soc')).toMatchObject({ value: 20 });
    expect(get('grid_setpoint')).toMatchObject({ value: 50 });
    expect(get('max_feed_in')).toMatchObject({ value: 'none', none: true });
    expect(get('feed_in_dc')?.value).toBe(true);
    expect(get('feed_in_ac')?.value).toBe(true);
    expect(get('dynamic_ess')?.value).toBe('off');
    expect(controls.filter((c) => c.control === 'relay').map((c) => c.value)).toEqual([false, true]);
    expect(get('generator')?.value).toBe(false);
    expect(get('generator_autostart')?.value).toBe(true);
    expect(get('ev_current')).toMatchObject({ value: 10, min: 6, max: 16 });
    expect(get('ev_current')?.locked).toBeUndefined();
  });

  it('switches the inverter/charger off and reads it back', async () => {
    const change = await setControl(link, list, { control: 'mode', unit: 227, service: 'vebus' }, 'off', {
      settleMs: 0,
    });
    expect(change).toMatchObject({ before: 'on', value: 'off', after: 'off', taken: true });
    expect(gx.word(227, 'vebus', 33)).toBe(4);
  });

  it('leaves a device alone that isn’t the one listed at its unit any more, and names it as it is', async () => {
    const writes = () => gx.requests.filter((r) => r.fc === 6 || r.fc === 16).length;
    // Another inverter/charger plugged in at that unit, with a name of its own: nothing written, the list made again.
    put(deviceOf('vebus'), '/CustomName', 'Freezer');
    await expect(
      setControl(link, list, { control: 'mode', unit: 227, service: 'vebus' }, 'off'),
    ).rejects.toThrow(/changed since/);
    expect(writes()).toBe(0);
    expect(scanDue(list, 2)).toBe(true);
    // The page and the assistant show it by the name it has now.
    delete list.moved;
    const o = await readOverview(link, list);
    expect(o.devices.find((d) => d.unit === 227)?.name).toBe('Freezer');
    expect(scanDue(list, 2)).toBe(true);
    // A charger that says another serial at its unit isn't the one listed either.
    put(deviceOf('vebus'), '/CustomName', '');
    put(deviceOf('evcharger'), '/Serial', 'HQ2202ZYXWV');
    await expect(setControl(link, list, { control: 'ev_charging' }, false)).rejects.toThrow(/changed since/);
    expect(writes()).toBe(0);
  });

  it('changes nothing on an EV charger that reports welded contacts, and says why on each control', async () => {
    put(deviceOf('evcharger'), '/Status', 9);
    const ev = (await listControls(link, list)).filter((c) => c.service === 'evcharger');
    expect(ev.length).toBeGreaterThan(0);
    expect(ev.every((c) => c.locked === WELDED_TEXT)).toBe(true);
    await expect(setControl(link, list, { control: 'ev_charging' }, false)).rejects.toThrow(WELDED_TEXT);
    // Welded since the controls were read: asked again just before the write.
    put(deviceOf('evcharger'), '/Status', 2);
    await expect(
      setControl(link, list, { control: 'ev_charging' }, false, {
        beforeWrite: async () => put(deviceOf('evcharger'), '/Status', 9),
      }),
    ).rejects.toThrow(WELDED_TEXT);
    // An earth fault (its earth connection failing, current leaking away) can make it unsafe: the same.
    for (const status of [8, 11]) {
      put(deviceOf('evcharger'), '/Status', status);
      const locked = (await listControls(link, list)).filter((c) => c.service === 'evcharger');
      expect(locked.every((c) => c.locked === EARTH_TEXT)).toBe(true);
      await expect(setControl(link, list, { control: 'ev_charging' }, false)).rejects.toThrow(EARTH_TEXT);
    }
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
  });

  it('sets the EV charger’s current only in Manual mode, asked again just before the write', async () => {
    const charger = deviceOf('evcharger');
    // Auto and Scheduled set their own current: the control says so and nothing is written.
    put(charger, '/Mode', 1);
    expect((await listControls(link, list)).find((c) => c.control === 'ev_current')?.locked).toBe(
      EV_MANUAL_TEXT,
    );
    await expect(setControl(link, list, { control: 'ev_current' }, 8)).rejects.toThrow(EV_MANUAL_TEXT);
    // Switched to Auto after the controls were read: refused before the write.
    put(charger, '/Mode', 0);
    await expect(
      setControl(link, list, { control: 'ev_current' }, 8, {
        beforeWrite: async () => put(charger, '/Mode', 1),
      }),
    ).rejects.toThrow(EV_MANUAL_TEXT);
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
  });

  it('asks which device when there are several', async () => {
    const controls = await listControls(link, list);
    expect(() => findControl(controls, { control: 'mode' })).toThrow(ConnectionArgumentError);
    await expect(setControl(link, list, { control: 'mode' }, 'off', { settleMs: 0 })).rejects.toThrow(
      /Say which/,
    );
  });

  it('never switches a mode on a guess: the inverter/charger gone, the solar charger is left alone', async () => {
    gx.devices.splice(gx.devices.indexOf(deviceOf('vebus')), 1);
    const without = await scanGx(link, { units: WORLD_UNITS });
    const targets: ControlTarget[] = [
      { control: 'mode' },
      { control: 'mode', unit: 1 },
      { control: 'mode', service: 'vebus' },
    ];
    for (const target of targets)
      await expect(setControl(link, without, target, 'off', { settleMs: 0 })).rejects.toThrow(
        /unit and service/,
      );
    await expect(
      setControl(link, without, { control: 'input_limit', which: 1 }, 16, { settleMs: 0 }),
    ).rejects.toThrow(/unit and service/);
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
    expect(gx.word(1, 'solarcharger', addressOf('solarcharger', '/Mode'))).toBe(1);
  });

  it('sets ESS modes the way Victron’s screens do, and takes a state that moves on', async () => {
    gx.knobs.after.set(addressOf('settings', '/Settings/CGwacs/BatteryLife/State'), (w) => (w === 1 ? 3 : w));
    await setControl(link, list, { control: 'ess_mode' }, 'keep_charged', { settleMs: 0 });
    expect(gx.word(100, 'settings', 2900)).toBe(9);
    const back = await setControl(link, list, { control: 'ess_mode' }, 'optimized_batterylife', {
      settleMs: 0,
    });
    expect(back).toMatchObject({ after: 'optimized_batterylife', taken: true });
    expect(gx.word(100, 'settings', 2900)).toBe(3);
    await setControl(link, list, { control: 'ess_mode' }, 'optimized', { settleMs: 0 });
    expect(gx.word(100, 'settings', 2900)).toBe(10);
  });

  it('never writes the ESS mode it is in again: a recharge to the minimum under way goes on', async () => {
    // Optimized without BatteryLife, recharging from the grid to the minimum charge (state 12).
    put(deviceOf('settings'), '/Settings/CGwacs/BatteryLife/State', 12);
    const same = await setControl(link, list, { control: 'ess_mode' }, 'optimized', { settleMs: 0 });
    expect(same).toMatchObject({ unchanged: true, before: 'optimized' });
    expect(gx.word(100, 'settings', 2900)).toBe(12);
    // Asked with what it expects (an Undo, Put it back): left alone just the same.
    const expected = await setControl(link, list, { control: 'ess_mode' }, 'optimized', {
      expect: 'optimized',
      settleMs: 0,
    });
    expect(expected).toMatchObject({ unchanged: true });
    expect(gx.word(100, 'settings', 2900)).toBe(12);
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
  });

  it('leaves a system under external control alone', async () => {
    const settings = gx.devices.find((d) => d.service === 'settings');
    if (settings) put(settings, '/Settings/CGwacs/Hub4Mode', 3);
    const ess = (await listControls(link, list)).find((c) => c.control === 'ess_mode');
    expect(ess).toMatchObject({ value: 'external_control' });
    expect(ess?.locked).toBeTruthy();
    await expect(
      setControl(link, list, { control: 'minimum_soc' }, 30, { settleMs: 0 }),
    ).rejects.toBeInstanceOf(VictronError);
  });

  it('writes a grid setpoint only where it reads back exactly, and “none” as −1', async () => {
    // Past ±32 765 W only the coarse register (100 W steps) holds it: Whombat doesn't write there.
    for (const w of [32766, 40000, -40000])
      await expect(setControl(link, list, { control: 'grid_setpoint' }, w, { settleMs: 0 })).rejects.toThrow(
        ConnectionArgumentError,
      );
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
    await setControl(link, list, { control: 'max_feed_in' }, 5000, { settleMs: 0 });
    const feed = (await listControls(link, list)).find((c) => c.control === 'max_feed_in');
    expect(feed?.value).toBe(5000);
    await setControl(link, list, { control: 'max_feed_in' }, 'none', { settleMs: 0 });
    expect((await listControls(link, list)).find((c) => c.control === 'max_feed_in')?.value).toBe('none');
  });

  it('refuses values out of range and a value changed since', async () => {
    await expect(setControl(link, list, { control: 'minimum_soc' }, 120)).rejects.toThrow(
      ConnectionArgumentError,
    );
    await expect(setControl(link, list, { control: 'ev_current' }, 20)).rejects.toThrow(
      ConnectionArgumentError,
    );
    // A car charges at 6 A at least.
    await expect(setControl(link, list, { control: 'ev_current' }, 5)).rejects.toThrow(
      ConnectionArgumentError,
    );
    await expect(
      setControl(link, list, { control: 'minimum_soc' }, 30, { expect: 25, settleMs: 0 }),
    ).rejects.toThrow('it is 20 % now');
    await expect(
      setControl(link, list, { control: 'mode', unit: 227, service: 'vebus' }, 'on', {
        expect: 'charger_only',
        settleMs: 0,
      }),
    ).rejects.toThrow('it is on now');
    expect(gx.word(100, 'settings', 2901)).toBe(200);
  });

  it('says plainly when the GX is read-only, and when it doesn’t show the change', async () => {
    gx.knobs.readOnly = true;
    await expect(setControl(link, list, { control: 'ess_mode' }, 'keep_charged')).rejects.toMatchObject({
      reason: 'readonly',
    });
    gx.knobs.readOnly = false;
    gx.knobs.dropWrites = true;
    const change = await setControl(link, list, { control: 'generator_autostart' }, false, { settleMs: 0 });
    expect(change).toMatchObject({ taken: false, after: true });
  });

  it('leaves relay 1 to the GX, and asks the generator to start only when it can', async () => {
    const relays = (await listControls(link, list)).filter((c) => c.control === 'relay');
    expect(relays.map((c) => [c.which, c.locked ?? null])).toEqual([
      [1, RELAY_ONE_TEXT],
      [2, null],
    ]);
    // Without a generator start/stop on the GX too: relay 1's function can't be read over Modbus.
    gx.devices.splice(gx.devices.indexOf(deviceOf('generator')), 1);
    await expect(setControl(link, list, { control: 'relay', which: 1 }, true)).rejects.toThrow(
      RELAY_ONE_TEXT,
    );
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
  });

  it('doesn’t ask a generator to start that can’t take it, and lets a run asked for end', async () => {
    const generator = deviceOf('generator');
    // Remote start off at the generator: the GX would hold the start and run it later.
    put(generator, '/Error', 1);
    expect(await controlOf('generator')).toMatchObject({ value: false, locked: GENERATOR_REMOTE_OFF_TEXT });
    await expect(setControl(link, list, { control: 'generator' }, true)).rejects.toThrow(
      GENERATOR_REMOTE_OFF_TEXT,
    );
    // A fault since the controls were read: asked again just before the write.
    put(generator, '/Error', 0);
    await expect(
      setControl(link, list, { control: 'generator' }, true, {
        beforeWrite: async () => put(generator, '/Error', 2),
      }),
    ).rejects.toThrow(GENERATOR_FAULT_TEXT);
    // Any other code holds a start too (4: every DC generator switched off), in the list and just before the write.
    put(generator, '/Error', 4);
    expect((await controlOf('generator'))?.locked).toBe(GENERATOR_FAULT_TEXT);
    put(generator, '/Error', 0);
    await expect(
      setControl(link, list, { control: 'generator' }, true, {
        beforeWrite: async () => put(generator, '/Error', 4),
      }),
    ).rejects.toThrow(GENERATOR_FAULT_TEXT);
    // Unread just before the write, it may be any of those.
    put(generator, '/Error', 0);
    const errorAt = addressOf('generator', '/Error');
    let last = false;
    const quiet: ModbusLink = {
      read: async (unit, address, count) => {
        if (last && unit === 100 && address === errorAt) throw new ModbusError('timeout', 'no answer');
        return link.read(unit, address, count);
      },
      write: link.write,
    };
    await expect(
      setControl(quiet, list, { control: 'generator' }, true, {
        beforeWrite: async () => {
          last = true;
        },
      }),
    ).rejects.toThrow(GENERATOR_UNSAID_TEXT);
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
    // A run asked for before the fault can still be ended.
    put(generator, '/ManualStart', 1);
    expect((await controlOf('generator'))?.locked).toBeUndefined();
    await setControl(link, list, { control: 'generator' }, false, { settleMs: 0 });
    expect(gx.word(100, 'generator', addressOf('generator', '/ManualStart'))).toBe(0);
  });

  it('says an EV charger’s change through the GX as asked, never as done', async () => {
    // The GX shows the value asked for before the charger has it, also when the charger never got it.
    const change = await setControl(link, list, { control: 'ev_charging' }, false, { settleMs: 20 });
    expect(change).toMatchObject({ taken: false, relayed: true, after: false });
    expect(localizePhrase(EV_RELAYED_TEXT, 'nl')).toMatch(/laadpaal/);
  });

  it('says a relay that switches back by itself straight away wasn’t switched', async () => {
    const at = addressOf('system', '/Relay/1/State');
    const system = deviceOf('system', 100);
    put(system, '/Relay/1/State', 1);
    // Relay 2 set on the GX to work by temperature: the GX takes the write, shows it, and puts it back a moment later.
    let shownOnce = false;
    const reverting: ModbusLink = {
      read: async (unit, address, count) => {
        const out = await link.read(unit, address, count);
        if (shownOnce && unit === 100 && address === at) {
          shownOnce = false;
          put(system, '/Relay/1/State', 1);
        }
        return out;
      },
      write: async (unit, address, values) => {
        await link.write(unit, address, values);
        if (unit === 100 && address === at) shownOnce = true;
      },
    };
    await expect(
      setControl(reverting, list, { control: 'relay', which: 2 }, false, { settleMs: 20 }),
    ).rejects.toThrow(WENT_BACK_TEXT);
    expect(gx.word(100, 'system', at)).toBe(1);
    // Unread a moment later, it may have gone back unseen: not reported as switched.
    put(system, '/Relay/1/State', 1);
    let readsAfter = -1;
    const dropping: ModbusLink = {
      read: async (unit, address, count) => {
        if (readsAfter >= 0 && unit === 100 && address === at && ++readsAfter === 2)
          throw new ModbusError('closed', 'gone');
        return link.read(unit, address, count);
      },
      write: async (unit, address, values) => {
        await link.write(unit, address, values);
        if (unit === 100 && address === at) readsAfter = 0;
      },
    };
    expect(
      await setControl(dropping, list, { control: 'relay', which: 2 }, false, { settleMs: 20 }),
    ).toMatchObject({ taken: false, after: null });
    // One that stays as switched is reported so.
    put(system, '/Relay/1/State', 1);
    expect(
      await setControl(link, list, { control: 'relay', which: 2 }, false, { settleMs: 20 }),
    ).toMatchObject({
      taken: true,
      after: false,
    });
  });

  it('acts on a device the call doesn’t name only while no other of its kind is listed', async () => {
    const charger = deviceOf('evcharger');
    // A second EV charger, listed but not answering now: the call may have been asked about that one.
    const more = { ...list, devices: [...list.devices, { unit: 41, service: 'evcharger', name: 'Carport' }] };
    await expect(setControl(link, more, { control: 'ev_charging' }, false)).rejects.toThrow(/unit 41/);
    await expect(
      setControl(link, more, { control: 'ev_charging', unit: charger.unit }, false, { settleMs: 0 }),
    ).resolves.toMatchObject({ value: false, after: false });
    // The GX's own generator start/stop too, while a connected genset's is listed at unit 1.
    const gensets = {
      ...list,
      devices: [...list.devices, { unit: 1, service: 'generator', name: 'Genset' }],
    };
    const wrote = gx.requests.filter((r) => r.fc === 6 || r.fc === 16).length;
    await expect(setControl(link, gensets, { control: 'generator' }, true)).rejects.toThrow(/unit 1\b/);
    expect(gx.requests.filter((r) => r.fc === 6 || r.fc === 16).length).toBe(wrote);
  });

  it('asks again just before writing whether ESS is still its to change, and once more after', async () => {
    const settings = deviceOf('settings');
    // External control takes over after the controls were read: nothing written.
    await expect(
      setControl(link, list, { control: 'ess_mode' }, 'keep_charged', {
        beforeWrite: async () => put(settings, '/Settings/CGwacs/Hub4Mode', 3),
      }),
    ).rejects.toThrow(EXTERNAL_TEXT);
    put(settings, '/Settings/CGwacs/Hub4Mode', 1);
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
    // It takes over while the change is written: the change may not hold.
    const keep = gx.knobs.onWrite;
    gx.knobs.onWrite = (d, at) => {
      keep?.(d, at);
      put(settings, '/Settings/CGwacs/Hub4Mode', 3);
    };
    put(settings, '/Settings/CGwacs/Hub4Mode', 1);
    await expect(
      setControl(link, list, { control: 'ess_mode' }, 'keep_charged', { settleMs: 0 }),
    ).rejects.toBeInstanceOf(ConnectionOutcomeUnknownError);
    gx.knobs.onWrite = keep;
  });

  it('leaves ESS alone in a BatteryLife state it can’t name', async () => {
    // Gone to such a state after the controls were read: the fresh read leaves it, nothing written.
    await expect(
      setControl(link, list, { control: 'ess_mode' }, 'keep_charged', {
        beforeWrite: async () => put(deviceOf('settings'), '/Settings/CGwacs/BatteryLife/State', 0),
      }),
    ).rejects.toThrow(ESS_UNKNOWN_TEXT);
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
    put(deviceOf('settings'), '/Settings/CGwacs/BatteryLife/State', 0);
    expect(await controlOf('ess_mode')).toMatchObject({ value: null, locked: ESS_UNKNOWN_TEXT });
    await expect(setControl(link, list, { control: 'ess_mode' }, 'optimized')).rejects.toMatchObject({
      reason: 'refused',
    });
    for (const [state, word] of [
      [10, 'optimized'],
      [12, 'optimized'],
      [9, 'keep_charged'],
      [3, 'optimized_batterylife'],
    ] as const) {
      put(deviceOf('settings'), '/Settings/CGwacs/BatteryLife/State', state);
      expect((await controlOf('ess_mode'))?.value).toBe(word);
    }
  });

  it('changes the inverter/charger’s input limit only for the input in use', async () => {
    await expect(
      setControl(link, list, { control: 'input_limit', unit: 227, service: 'vebus' }, 20),
    ).rejects.toThrow(/which: 1/);
    await setControl(link, list, { control: 'input_limit', unit: 227, service: 'vebus', which: 1 }, 20, {
      settleMs: 0,
    });
    expect(gx.word(227, 'vebus', addressOf('vebus', '/Ac/ActiveIn/CurrentLimit'))).toBe(200);
    // It switched to input 2 since: the limit asked for input 1 is left alone.
    put(deviceOf('vebus'), '/Ac/ActiveIn/ActiveInput', 1);
    await expect(
      setControl(link, list, { control: 'input_limit', unit: 227, service: 'vebus', which: 1 }, 25),
    ).rejects.toMatchObject({ reason: 'refused' });
    put(deviceOf('vebus'), '/Ac/ActiveIn/ActiveInput', 240);
    expect((await controlOf('input_limit', 227))?.locked).toBe(NO_INPUT_TEXT);
  });

  it('starts a change from the value read once the hardware was named', async () => {
    const settings = deviceOf('settings');
    const path = '/Settings/CGwacs/BatteryLife/MinimumSocLimit';
    // Another device's value was listed; the one that takes the write shows 25 %.
    const c = await setControl(link, list, { control: 'minimum_soc' }, 40, {
      settleMs: 0,
      beforeWrite: async () => put(settings, path, 25),
    });
    expect([c.before, c.after]).toEqual([25, 40]);
    await expect(
      setControl(link, list, { control: 'minimum_soc' }, 30, {
        expect: 40,
        settleMs: 0,
        beforeWrite: async () => put(settings, path, 35),
      }),
    ).rejects.toThrow('it is 35 % now');
  });

  it('never takes a register that already read as asked for a lost write’s answer', async () => {
    const settings = deviceOf('settings');
    const path = '/Settings/CGwacs/AcPowerSetPoint';
    // The write never arrives and its answer is lost.
    const dropped: ModbusLink = {
      read: link.read,
      write: async () => {
        throw new ModbusError('timeout', 'no answer');
      },
    };
    // Already as asked: the read-back can't tell whether the write arrived.
    put(settings, path, 1234);
    await expect(
      setControl(dropped, list, { control: 'grid_setpoint' }, 1234, { settleMs: 0 }),
    ).rejects.toBeInstanceOf(ConnectionOutcomeUnknownError);
    // A write that arrived and lost its answer shows in the read-back.
    const late: ModbusLink = {
      read: link.read,
      write: async (unit, address, words) => {
        await link.write(unit, address, words);
        throw new ModbusError('timeout', 'no answer');
      },
    };
    put(settings, path, 1000);
    const c = await setControl(late, list, { control: 'grid_setpoint' }, 1234, { settleMs: 0 });
    expect([c.taken, c.before, c.after]).toEqual([true, 1000, 1234]);
  });

  it('says already so only from an exact reading of the input in use', async () => {
    const vebus = deviceOf('vebus');
    // Input 1 is in use at its limit: nothing written.
    const limit = (await controlOf('input_limit'))?.value as number;
    const same = await setControl(
      link,
      list,
      { control: 'input_limit', unit: 227, service: 'vebus', which: 1 },
      limit,
      {
        leaveIfSame: true,
      },
    );
    expect(same.unchanged).toBe(true);
    // The system moves to input 2 between the limit's read and the second look at the input: refused, nothing written.
    let reads = 0;
    const moving: ModbusLink = {
      read: async (unit, address, count) => {
        const words = await link.read(unit, address, count);
        if (unit === 227 && address === addressOf('vebus', '/Ac/ActiveIn/CurrentLimit') && ++reads === 2)
          put(vebus, '/Ac/ActiveIn/ActiveInput', 1);
        return words;
      },
      write: link.write,
    };
    await expect(
      setControl(moving, list, { control: 'input_limit', unit: 227, service: 'vebus', which: 1 }, limit, {
        leaveIfSame: true,
      }),
    ).rejects.toThrow(/AC input 2/);
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
  });

  it('shows and writes a grid setpoint past what the exact register holds, rounded there', async () => {
    const settings = deviceOf('settings');
    const path = '/Settings/CGwacs/AcPowerSetPoint';
    // At the exact register's ends the GX clips: the coarse one says it, to 100 W, and Undo can't put that back.
    for (const [w, shown, rounded] of [
      [32765, 32765, false],
      [-32000, -32000, false],
      [32766, 32800, true],
      [40000, 40000, true],
      [-40000, -40000, true],
    ] as const) {
      put(settings, path, w);
      const c = await controlOf('grid_setpoint');
      expect([c?.value, !!c?.rounded]).toEqual([shown, rounded]);
    }
    // An older GX wraps it round instead (+40 000 W reads −25 536 W): the coarse one says it, rounded.
    put(settings, path, 40000);
    settings.words.set(addressOf('settings', path, true), 40000 & 0xffff);
    const wrapped = await controlOf('grid_setpoint');
    expect([wrapped?.value, wrapped?.rounded]).toEqual([40000, true]);
    // Another controller's +40 000 W read as the −25 536 W asked for: not counted, as the coarse register disagrees.
    put(settings, path, 0);
    const exactAt = addressOf('settings', path, true);
    const other: ModbusLink = {
      read: link.read,
      write: async (unit, address, values) => {
        await link.write(unit, address, values);
        if (address === exactAt) {
          put(settings, path, 40000);
          settings.words.set(exactAt, 40000 & 0xffff);
        }
      },
    };
    expect(
      await setControl(other, list, { control: 'grid_setpoint' }, -25536, { settleMs: 0 }),
    ).toMatchObject({
      taken: false,
    });
    put(settings, path, 40000);
    settings.words.set(exactAt, 40000 & 0xffff);
    // Known only rounded: never put back from, and a change from it has no Undo.
    await expect(
      setControl(link, list, { control: 'grid_setpoint' }, 1234, { expect: 40000, settleMs: 0 }),
    ).rejects.toThrow('only rounded');
    const back = await setControl(link, list, { control: 'grid_setpoint' }, 1234, { settleMs: 0 });
    expect(back.exact).toBe(false);
    expect(gx.word(100, 'settings', addressOf('settings', path, true))).toBe(1234);
    const exact = await controlOf('grid_setpoint');
    expect([exact?.value, exact?.rounded]).toEqual([1234, undefined]);
    expect((await setControl(link, list, { control: 'grid_setpoint' }, 1500, { settleMs: 0 })).exact).toBe(
      true,
    );
  });

  it('leaves the grid setpoint to Dynamic ESS while it runs', async () => {
    const settings = deviceOf('settings');
    put(settings, '/Settings/DynamicEss/Mode', 1);
    expect((await controlOf('grid_setpoint'))?.locked).toBe(DESS_TEXT);
    await expect(setControl(link, list, { control: 'grid_setpoint' }, 0, { settleMs: 0 })).rejects.toThrow(
      DESS_TEXT,
    );
    // Turned on after the controls were read: asked again just before the write.
    put(settings, '/Settings/DynamicEss/Mode', 0);
    await expect(
      setControl(link, list, { control: 'grid_setpoint' }, 0, {
        settleMs: 0,
        beforeWrite: async () => put(settings, '/Settings/DynamicEss/Mode', 1),
      }),
    ).rejects.toThrow(DESS_TEXT);
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
    expect(localizePhrase(DESS_TEXT, 'nl')).toMatch(/Dynamic ESS uit/);
    // It overrides DC feed-in and the inverter's discharge limit too: both locked while it runs, asked again before.
    put(settings, '/Settings/DynamicEss/Mode', 1);
    expect((await controlOf('feed_in_dc'))?.locked).toBe(DESS_TEXT);
    expect((await controlOf('max_discharge_power'))?.locked).toBe(DESS_TEXT);
    expect((await controlOf('max_feed_in'))?.locked).toBeUndefined();
    put(settings, '/Settings/DynamicEss/Mode', 0);
    for (const [control, value] of [
      ['feed_in_dc', false],
      ['max_discharge_power', 2000],
    ] as const)
      await expect(
        setControl(link, list, { control }, value, {
          settleMs: 0,
          beforeWrite: async () => put(settings, '/Settings/DynamicEss/Mode', 1),
        }),
      ).rejects.toThrow(DESS_TEXT);
    put(settings, '/Settings/DynamicEss/Mode', 0);
    // Its mode unread just before the write: it may run, so nothing is written.
    put(settings, '/Settings/DynamicEss/Mode', 0);
    const dessAt = addressOf('settings', '/Settings/DynamicEss/Mode');
    let last = false;
    const flaky: ModbusLink = {
      read: async (unit, address, count) => {
        if (last && address <= dessAt && dessAt < address + count) throw new ModbusError('timeout', 'slow');
        return link.read(unit, address, count);
      },
      write: link.write,
    };
    await expect(
      setControl(flaky, list, { control: 'grid_setpoint' }, 0, {
        settleMs: 0,
        beforeWrite: async () => {
          last = true;
        },
      }),
    ).rejects.toThrow(/couldn’t read whether Dynamic ESS runs/);
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
    // A GX without Dynamic ESS has no such register: its setpoint stays settable.
    gx.knobs.missing.add(dessAt);
    await expect(
      setControl(link, list, { control: 'grid_setpoint' }, 0, { settleMs: 0 }),
    ).resolves.toMatchObject({ taken: true });
  });

  it('says a setpoint saved during a scheduled charge doesn’t hold until the charge ends', async () => {
    const plain = await setControl(link, list, { control: 'grid_setpoint' }, 0, { settleMs: 0 });
    expect(plain.note).toBeUndefined();
    put(deviceOf('system'), '/SystemState/State', 259);
    const during = await setControl(link, list, { control: 'grid_setpoint' }, 50, { settleMs: 0 });
    expect(during).toMatchObject({ taken: true, note: expect.stringMatching(/scheduled charge window/) });
    expect(localizePhrase(during.note ?? '', 'nl')).toMatch(/gepland laadvenster/);
  });

  it('says a feed-in limit saved is a target, not a hard cap', async () => {
    const set = await setControl(link, list, { control: 'max_feed_in' }, 0, { settleMs: 0 });
    expect(set).toMatchObject({ taken: true, note: expect.stringMatching(/target, not a hard cap/) });
    const lifted = await setControl(link, list, { control: 'max_feed_in' }, 'none', { settleMs: 0 });
    expect(lifted.note).toBeUndefined();
    // DVCC's limit says after it is saved that it doesn't hold the solar chargers while ESS exports their excess.
    const dvcc = await setControl(link, list, { control: 'max_charge_current' }, 40, { settleMs: 0 });
    expect(dvcc.note).toMatch(/may feed DC solar to the grid/);
  });

  it('says an inverter limit saved holds only while the grid is connected', async () => {
    const set = await setControl(link, list, { control: 'max_discharge_power' }, 2000, { settleMs: 0 });
    expect(set).toMatchObject({ taken: true, note: expect.stringMatching(/power cut/) });
    expect(localizePhrase(set.note ?? '', 'nl')).toMatch(/stroomstoring/);
    put(deviceOf('system'), '/SystemState/State', 258);
    const recharging = await setControl(link, list, { control: 'max_discharge_power' }, 2500, {
      settleMs: 0,
    });
    expect(recharging.note).toMatch(/power cut.*recharging the battery now/);
  });

  it('leaves the grid setpoint alone while another controller sets the grid target', async () => {
    const hub4 = deviceOf('hub4');
    put(hub4, '/Overrides/Setpoint', -1500);
    expect((await controlOf('grid_setpoint'))?.locked).toBe(OVERRIDE_TEXT);
    await expect(setControl(link, list, { control: 'grid_setpoint' }, 0, { settleMs: 0 })).rejects.toThrow(
      OVERRIDE_TEXT,
    );
    // Set after the controls were read: asked again just before the write.
    put(hub4, '/Overrides/Setpoint', 0);
    expect((await controlOf('grid_setpoint'))?.locked).toBeUndefined();
    await expect(
      setControl(link, list, { control: 'grid_setpoint' }, 0, {
        settleMs: 0,
        beforeWrite: async () => put(hub4, '/Overrides/Setpoint', -1500),
      }),
    ).rejects.toThrow(OVERRIDE_TEXT);
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
    // Unread just before the write: something may set it, so nothing is written.
    put(hub4, '/Overrides/Setpoint', 0);
    const at = addressOf('hub4', '/Overrides/Setpoint');
    let last = false;
    const flaky: ModbusLink = {
      read: async (unit, address, count) => {
        if (last && address <= at && at < address + count) throw new ModbusError('timeout', 'slow');
        return link.read(unit, address, count);
      },
      write: link.write,
    };
    await expect(
      setControl(flaky, list, { control: 'grid_setpoint' }, 0, {
        settleMs: 0,
        beforeWrite: async () => {
          last = true;
        },
      }),
    ).rejects.toThrow(OVERRIDE_UNREAD_TEXT);
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
    // An older GX without the override register: the setpoint stays settable.
    gx.knobs.missing.add(at);
    await expect(
      setControl(link, list, { control: 'grid_setpoint' }, 0, { settleMs: 0 }),
    ).resolves.toMatchObject({ taken: true });
  });

  it('offers no controls on an energy meter in the EV charger role, and says only its power', async () => {
    // The GX reads the charger settings a meter doesn't have as 0.
    const meter = deviceOf('evcharger');
    for (const path of ['/MaxCurrent', '/Mode', '/StartStop', '/SetCurrent', '/Status']) put(meter, path, 0);
    expect((await listControls(link, list)).filter((c) => c.service === 'evcharger')).toEqual([]);
    const o = await readOverview(link, list);
    const values = o.devices.find((d) => d.service === 'evcharger')?.values ?? {};
    expect(values['/StartStop']).toBeUndefined();
    expect(values['/Status']).toBeUndefined();
    expect(values['/Ac/Power']?.value).toBe(2300);
  });

  it('never says a GX’s EV charger is “already” so: the GX’s copy may be one it never took', async () => {
    put(deviceOf('evcharger'), '/StartStop', 0);
    const change = await setControl(link, list, { control: 'ev_charging' }, false, {
      settleMs: 0,
      leaveIfSame: true,
    });
    expect(change.unchanged).toBeUndefined();
    expect(change).toMatchObject({ taken: false, relayed: true });
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(true);
  });

  it('locks a limit an older GX can’t say is off', async () => {
    for (const a of [2720, 2721]) gx.knobs.missing.add(a);
    expect((await controlOf('max_discharge_power'))?.locked).toBe(COARSE_TEXT);
    expect((await controlOf('max_feed_in'))?.locked).toBeUndefined();
  });

  it('switches a VE.Direct inverter on, off and to eco, and leaves a mode it doesn’t know alone', async () => {
    // Phoenix inverters (0xA2xx): the mode numbers Victron documents for them.
    device(gx, 50, 'inverter', { '/Mode': 4, '/ProductId': 0xa231 });
    device(gx, 51, 'inverter', { '/Mode': 3, '/ProductId': 0xa231 });
    // An Inverter RS numbers its modes in its own way: no mode is offered for it.
    device(gx, 52, 'inverter', { '/Mode': 2, '/ProductId': 0xa401 });
    const more = await scanGx(link, { units: [...WORLD_UNITS, 50, 51, 52], now: 1 });
    expect(await controlOf('mode', 52, more)).toBeUndefined();
    expect(await controlOf('mode', 50, more)).toMatchObject({ value: 'off', values: ['on', 'off', 'eco'] });
    await setControl(link, more, { control: 'mode', unit: 50, service: 'inverter' }, 'on', { settleMs: 0 });
    expect(gx.word(50, 'inverter', addressOf('inverter', '/Mode'))).toBe(2);
    // 3 is only an inverter/charger's: not a device Whombat knows the modes of.
    expect(await controlOf('mode', 51, more)).toBeUndefined();
  });

  it('leaves ESS alone when its mode isn’t one Whombat knows', async () => {
    put(deviceOf('settings'), '/Settings/CGwacs/Hub4Mode', 0);
    // The charge current limit is the system's (DVCC), not ESS's: it stays.
    const ess = (await listControls(link, list)).filter(
      (c) => c.service === 'settings' && c.control !== 'max_charge_current',
    );
    expect(ess.length).toBeGreaterThan(0);
    expect(ess.every((c) => c.locked === ESS_UNKNOWN_TEXT)).toBe(true);
  });

  it('checks the input in use again just before writing its limit', async () => {
    const vebus = deviceOf('vebus');
    // The system switches to input 2 between reading the controls and the write.
    let reads = 0;
    const switching: ModbusLink = {
      read: async (unit, address, count) => {
        if (unit === 227 && address === addressOf('vebus', '/Ac/ActiveIn/ActiveInput') && ++reads === 2)
          put(vebus, '/Ac/ActiveIn/ActiveInput', 1);
        return link.read(unit, address, count);
      },
      write: link.write,
    };
    await expect(
      setControl(switching, list, { control: 'input_limit', unit: 227, service: 'vebus', which: 1 }, 25),
    ).rejects.toThrow(/AC input 2/);
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
    put(vebus, '/Ac/ActiveIn/ActiveInput', 0);
    // Switched while it was written: the limit may be on either input, so the outcome is unknown.
    const keep = gx.knobs.onWrite;
    gx.knobs.onWrite = (d, at) => {
      keep?.(d, at);
      put(vebus, '/Ac/ActiveIn/ActiveInput', 1);
    };
    await expect(
      setControl(link, list, { control: 'input_limit', unit: 227, service: 'vebus', which: 1 }, 25, {
        settleMs: 0,
      }),
    ).rejects.toBeInstanceOf(ConnectionOutcomeUnknownError);
    gx.knobs.onWrite = keep;
  });

  it('leaves Dynamic ESS to Node-RED when Node-RED runs it', async () => {
    put(deviceOf('settings'), '/Settings/DynamicEss/Mode', 4);
    expect(await controlOf('dynamic_ess')).toMatchObject({ value: 'node_red', locked: NODE_RED_TEXT });
  });
});

describe('a write whose answer is lost', () => {
  it('reads it back once and says done when it shows, unsure when it doesn’t', async () => {
    const short = await linkTo(gx, 100);
    try {
      gx.knobs.silentWrites = true;
      const shown = await writeAndCheck(short.link, 227, 33, [4]);
      expect(shown.taken).toBe(true);
      gx.knobs.dropWrites = true;
      await expect(writeAndCheck(short.link, 227, 33, [3])).rejects.toBeInstanceOf(
        ConnectionOutcomeUnknownError,
      );
      expect(gx.requests.filter((r) => r.fc === 6 && r.values?.[0] === 3)).toHaveLength(1);
    } finally {
      short.close();
    }
  });
});

describe('a connection that ends after a write', () => {
  it('says the outcome is unknown and never sends it twice', async () => {
    gx.knobs.dropAfterWrite = true;
    await expect(
      setControl(link, list, { control: 'generator_autostart' }, false, { settleMs: 0 }),
    ).rejects.toBeInstanceOf(ConnectionOutcomeUnknownError);
    expect(gx.word(100, 'generator', addressOf('generator', '/AutoStartEnabled'))).toBe(0);
    expect(gx.requests.filter((r) => r.fc === 6 || r.fc === 16)).toHaveLength(1);
  });
});

describe('an EV charger’s fault', () => {
  it('is an alarm', async () => {
    put(deviceOf('evcharger'), '/Status', 8);
    const o = await readOverview(link, list);
    expect(o.alarms).toContainEqual(
      expect.objectContaining({ unit: 40, service: 'evcharger', name: 'Ground fault', level: 'alarm' }),
    );
  });
});

describe('found on the network', () => {
  it('knows a GX by its serial at unit 100', async () => {
    const client = await ModbusTcpClient.connect({
      host: '127.0.0.1',
      port: gx.port,
      unitId: 1,
      timeoutMs: 500,
    });
    try {
      expect(await probeVictron(client)).toEqual({ catalogId: 'victron', version: null });
      // A device that answers there without a GX's serial isn't one.
      put(deviceOf('system'), '/Serial', '');
      expect(await probeVictron(client)).toBeNull();
    } finally {
      client.close();
    }
  });
});
