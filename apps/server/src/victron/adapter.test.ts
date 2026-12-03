import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdapterContext } from '../connections/adapters/types';
import { ConnectionArgumentError, ConnectionOutcomeUnknownError } from '../connections/request';
import { ModbusError } from '../devices/modbus';
import type { Services } from '../services';
import { EVCS_ADAPTER, VICTRON_ADAPTER } from './adapter';
import { EV_STOPPING_NOTE, GENERATOR_NO_RUN_TEXT, HOLD_MS } from './controls';
import { forgetDevices, keptDevices } from './scan';
import type { ModbusLink } from './session';
import type { FakeGx } from './testing/fake-gx';
import { linkTo, put, startWorld } from './testing/world';
import { victronChange } from './words';

let gx: FakeGx;
let services: Services;
const opened: (() => void)[] = [];

function ctxFor(port?: number): AdapterContext {
  return {
    baseUrl: 'http://192.168.1.50:502',
    fields: {},
    bases: {},
    send: () => Promise.reject(new Error('no HTTP here')),
    modbus: {
      services,
      connectionId: 'con_victron',
      session: async (_writes, work) => {
        const { link, close } = await linkTo(port === undefined ? gx : ({ ...gx, port } as FakeGx));
        opened.push(close);
        try {
          return await work(link);
        } finally {
          close();
        }
      },
    },
  };
}

const HOLD = { ...HOLD_MS };

beforeEach(async () => {
  gx = await startWorld();
  services = {} as Services;
  // A change still shows a moment later on this GX: the real wait isn't needed.
  HOLD_MS.relay = 20;
});

afterEach(async () => {
  Object.assign(HOLD_MS, HOLD);
  for (const close of opened.splice(0)) close();
  await gx.close();
});

const json = (out: { content: string }) => JSON.parse(out.content) as Record<string, unknown>;

describe('the Victron tools', () => {
  it('scans once, keeps the list, and answers the overview', async () => {
    const out = json((await VICTRON_ADAPTER.victron_overview?.(ctxFor(), {})) as never);
    expect(out.gx).toMatchObject({ soc: 87, grid: 1000, serial: 'c0619ab1d2e3' });
    expect((out.devices as unknown[]).length).toBe(7);
    const reads = gx.requests.length;
    expect(
      keptDevices(services, { id: 'con_victron', baseUrl: 'http://192.168.1.50:502' })?.devices,
    ).toHaveLength(7);
    await VICTRON_ADAPTER.victron_overview?.(ctxFor(), {});
    // The second overview reads values and names only: no scan of every unit again.
    expect(gx.requests.length - reads).toBeLessThan(100);
  });

  it('reads one device and lists a kind’s registers', async () => {
    const dev = json(
      (await VICTRON_ADAPTER.victron_device?.(ctxFor(), {
        unit: 227,
        service: 'vebus',
        paths: ['/Mode'],
      })) as never,
    );
    expect(dev.values).toEqual({ '/Mode': { value: 3, label: 'On', writable: true } });
    await expect(VICTRON_ADAPTER.victron_device?.(ctxFor(), { unit: 9, service: 'vebus' })).rejects.toThrow(
      ConnectionArgumentError,
    );
    const regs = json(
      (await VICTRON_ADAPTER.victron_registers?.(ctxFor(), {
        service: 'evcharger',
        writable: true,
      })) as never,
    );
    expect((regs.paths as { path: string }[]).map((p) => p.path)).toContain('/SetCurrent');
  });

  it('sets a control and says whether the GX shows it', async () => {
    const out = json(
      (await VICTRON_ADAPTER.victron_set?.(ctxFor(), { control: 'minimum_soc', value: 25 })) as never,
    );
    expect(out).toMatchObject({ control: 'minimum_soc', before: 20, now: 25, confirmed: true });
    // An EV charger's change shows on the GX before the charger has it: asked, never done.
    await expect(
      VICTRON_ADAPTER.victron_set?.(ctxFor(), { control: 'ev_current', value: 12 }),
    ).rejects.toMatchObject({ message: expect.stringContaining('can’t say yet') });
    await expect(VICTRON_ADAPTER.victron_set?.(ctxFor(), { control: 'warp', value: 1 })).rejects.toThrow(
      ConnectionArgumentError,
    );
  });

  it('tells the change and its Undo from what the GX showed before and after', async () => {
    const ctx = ctxFor();
    // Before the call only the title is known; the write's answer brings the Undo.
    expect(
      victronChange('victron_set', { control: 'mode', unit: 227, service: 'vebus', value: 'off' }),
    ).toMatchObject({
      title: 'Turned the inverter/charger off (unit 227)',
      undo: null,
      fromAnswer: true,
    });
    const off = await VICTRON_ADAPTER.victron_set?.(ctx, {
      control: 'mode',
      unit: 227,
      service: 'vebus',
      value: 'Off',
    });
    expect(off?.change).toEqual({
      title: 'Turned the inverter/charger off',
      undo: {
        connectionId: 'con_victron',
        tool: 'victron_set',
        args: {
          control: 'mode',
          unit: 227,
          service: 'vebus',
          value: 'on',
          expect: 'off',
          gx: 'c0619ab1d2e3',
          // Without a serial or product, it is the one without a name of its own.
          device: 'unnamed',
        },
      },
    });
    const solar = await VICTRON_ADAPTER.victron_set?.(ctx, {
      control: 'mode',
      unit: 1,
      service: 'solarcharger',
      value: 'off',
    });
    expect(solar?.change?.title).toBe('Turned the solar charger off');
    // The Undo puts it back once, only while the change is still there.
    const undo = off?.change?.undo?.args ?? {};
    const on = await VICTRON_ADAPTER.victron_set?.(ctx, undo);
    expect(gx.word(227, 'vebus', 33)).toBe(3);
    // Putting it back off would cut the power without the warning switching it off asks first: no Undo.
    expect(on?.change).toEqual({ title: 'Turned the inverter/charger on', undo: null });
    await expect(VICTRON_ADAPTER.victron_set?.(ctx, undo)).rejects.toMatchObject({ reason: 'refused' });
  });

  it('never offers an Undo for a manual generator run', async () => {
    const ctx = ctxFor();
    // Ending it later could end a run someone asked for on the GX since, which shows the same.
    const start = await VICTRON_ADAPTER.victron_set?.(ctx, { control: 'generator', value: true });
    expect(start?.change).toEqual({ title: 'Asked the generator for a manual run', undo: null });
    // Ending a run clears Victron's run timer: starting it again could run the generator without end.
    const end = await VICTRON_ADAPTER.victron_set?.(ctx, { control: 'generator', value: false });
    expect(end?.change).toEqual({ title: 'Ended the manual generator run', undo: null });
    // A stop that finds no manual run doesn't say the generator ended: the GX may run it by its own conditions.
    const none = await VICTRON_ADAPTER.victron_set?.(ctx, { control: 'generator', value: false });
    expect(none?.change).toEqual({ title: 'Found no manual generator run to end', undo: null });
    expect(json(none as never)).toMatchObject({ before: false, note: GENERATOR_NO_RUN_TEXT });
  });

  it('says an ESS mode it is already in as already so, and writes nothing', async () => {
    const ctx = ctxFor();
    // World ESS is Optimized with BatteryLife (state 2).
    const same = await VICTRON_ADAPTER.victron_set?.(ctx, {
      control: 'ess_mode',
      value: 'optimized_batterylife',
    });
    expect(same?.change?.undo).toBeNull();
    expect(same?.change?.title).toMatch(/already so/);
    expect(json(same as never)).toMatchObject({ already: true });
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
  });

  it('puts back the exact value, and nothing when the change didn’t happen', async () => {
    const ctx = ctxFor();
    const settings = gx.devices.find((d) => d.service === 'settings');
    if (settings) put(settings, '/Settings/CGwacs/BatteryLife/MinimumSocLimit', 30.1);
    const set = await VICTRON_ADAPTER.victron_set?.(ctx, { control: 'minimum_soc', value: 40 });
    expect(set?.change?.undo?.args).toMatchObject({ value: 30.1, expect: 40 });
    await VICTRON_ADAPTER.victron_set?.(ctx, set?.change?.undo?.args ?? {});
    expect(gx.word(100, 'settings', 2901)).toBe(301);
    // Already so: no Undo.
    const same = await VICTRON_ADAPTER.victron_set?.(ctx, { control: 'minimum_soc', value: 30.1 });
    expect(same?.change?.undo).toBeNull();
  });

  it('leaves another GX, or another device at the same unit, alone', async () => {
    const ctx = ctxFor();
    await VICTRON_ADAPTER.victron_overview?.(ctx, {});
    // A call bound to the EV charger by its own serial, and to the GX.
    const bound = {
      control: 'ev_charging',
      unit: 40,
      service: 'evcharger',
      value: true,
      gx: 'c0619ab1d2e3',
      device: 'HQ2101ABCDE',
    };
    const charger = gx.devices.find((d) => d.service === 'evcharger');
    if (charger) put(charger, '/Serial', 'HQ2299ZZZZZ');
    await expect(VICTRON_ADAPTER.victron_set?.(ctx, bound)).rejects.toMatchObject({
      reason: 'refused',
      message: expect.stringContaining('another device'),
    });
    if (charger) put(charger, '/Serial', 'HQ2101ABCDE');
    const system = gx.devices.find((d) => d.service === 'system');
    if (system) put(system, '/Serial', 'c0619ab1ffff');
    await expect(VICTRON_ADAPTER.victron_set?.(ctx, bound)).rejects.toMatchObject({
      reason: 'refused',
      message: expect.stringContaining('another GX'),
    });
    // The list was made anew for the GX there now.
    expect(keptDevices(services, { id: 'con_victron', baseUrl: 'http://192.168.1.50:502' })?.serial).toBe(
      'c0619ab1ffff',
    );
  });

  it('writes only to a GX that says which one it is, and binds an Undo to what took the change', async () => {
    const ctx = ctxFor();
    const system = gx.devices.find((d) => d.service === 'system');
    await VICTRON_ADAPTER.victron_overview?.(ctx, {});
    // The GX is known from the list but doesn't say which one it is now: another Modbus device may answer there.
    if (system) put(system, '/Serial', '');
    await expect(
      VICTRON_ADAPTER.victron_set?.(ctx, { control: 'mode', unit: 227, service: 'vebus', value: 'off' }),
    ).rejects.toMatchObject({ reason: 'refused', message: expect.stringContaining('didn’t say which one') });
    expect(gx.requests.some((r) => r.fc === 6 || r.fc === 16)).toBe(false);
    // A list made while the GX didn't say its serial is made again before a write, of the GX there now.
    forgetDevices(services);
    await VICTRON_ADAPTER.victron_overview?.(ctx, {});
    expect(
      keptDevices(services, { id: 'con_victron', baseUrl: 'http://192.168.1.50:502' })?.serial,
    ).toBeNull();
    if (system) put(system, '/Serial', 'c0619ab1d2e3');
    await VICTRON_ADAPTER.victron_set?.(ctx, { control: 'mode', unit: 227, service: 'vebus', value: 'on' });
    expect(keptDevices(services, { id: 'con_victron', baseUrl: 'http://192.168.1.50:502' })?.serial).toBe(
      'c0619ab1d2e3',
    );
    // Another GX, or another device, answers by the time the change shows: where it went can't be said.
    const keep = gx.knobs.onWrite;
    const vebus = gx.devices.find((d) => d.service === 'vebus');
    for (const [d, path, was, other] of [
      [system, '/Serial', 'c0619ab1d2e3', 'c0619ab1ffff'],
      [vebus, '/CustomName', '', 'Cabin'],
    ] as const) {
      gx.knobs.onWrite = (dev, at) => {
        keep?.(dev, at);
        if (d) put(d, path, other);
      };
      await expect(
        VICTRON_ADAPTER.victron_set?.(ctx, { control: 'mode', unit: 227, service: 'vebus', value: 'off' }),
      ).rejects.toBeInstanceOf(ConnectionOutcomeUnknownError);
      gx.knobs.onWrite = keep;
      if (d) put(d, path, was);
      const on = await VICTRON_ADAPTER.victron_set?.(ctx, {
        control: 'mode',
        unit: 227,
        service: 'vebus',
        value: 'on',
      });
      expect(on?.change?.title).toBe('Turned the inverter/charger on');
    }
  });

  it('leaves a device alone that says another identity than listed, and says an unshown change is unknown', async () => {
    const ctx = ctxFor();
    await VICTRON_ADAPTER.victron_overview?.(ctx, {});
    const charger = gx.devices.find((d) => d.service === 'evcharger');
    if (charger) put(charger, '/Serial', '');
    await expect(
      VICTRON_ADAPTER.victron_set?.(ctx, { control: 'ev_charging', value: false }),
    ).rejects.toThrow(/changed since/);
    if (charger) put(charger, '/Serial', 'HQ2101ABCDE');
    // The GX answers the write and the connection ends before it shows: never reported as done.
    gx.knobs.closeAfterWrite = true;
    await expect(
      VICTRON_ADAPTER.victron_set?.(ctx, { control: 'ev_charging', value: true }),
    ).rejects.toBeInstanceOf(ConnectionOutcomeUnknownError);
  });
});

describe('the charging station on its own', () => {
  /** An EV Charging Station's registers in memory: 5000 on at unit 1. */
  function station(): { words: Map<number, number>; link: ModbusLink } {
    const words = new Map<number, number>([
      [5000, 0xc023],
      [5007, 0x0001],
      [5008, 0x2202],
      [5009, 0],
      [5010, 1],
      [5014, 3680],
      [5015, 2],
      [5016, 16],
      [5017, 32],
      [5018, 160],
      [5021, 1234],
      [5023, 0],
      [5024, 50000],
      [5049, 1],
      [5050, 1],
      [5062, 6],
    ]);
    // “Garage”, two characters a register, the first in the low byte.
    const put = (at: number, text: string) => {
      for (const [i, pair] of (text.match(/../g) ?? []).entries())
        words.set(at + i, pair.charCodeAt(0) + (pair.charCodeAt(1) << 8));
    };
    put(5027, 'Garage');
    put(5001, 'HQ2101ABCDE'.padEnd(12, '\0'));
    const link: ModbusLink = {
      read: async (_unit, address, count) =>
        Array.from({ length: count }, (_, i) => words.get(address + i) ?? 0),
      write: async (_unit, address, values) => {
        for (const [i, v] of values.entries()) words.set(address + i, v);
      },
    };
    return { words, link };
  }

  function ctx(link: ModbusLink): AdapterContext {
    return {
      baseUrl: 'http://192.168.1.60:502',
      fields: {},
      bases: {},
      send: () => Promise.reject(new Error('no HTTP here')),
      modbus: { services, connectionId: 'con_evcs', session: (_w, work) => work(link) },
    };
  }

  it('reads the station', async () => {
    const { link } = station();
    const out = json((await EVCS_ADAPTER.evcs_status?.(ctx(link), {})) as never);
    expect(out).toMatchObject({
      model: 'EVCS 32A V2',
      name: 'Garage',
      firmware: '1.22~2',
      status: 'Charging',
      charging_enabled: true,
      mode: 'manual',
      power_w: 3680,
      current_a: 16,
      max_current_a: 32,
      min_current_a: 6,
      session: { energy_kwh: 12.34 },
      total_kwh: 500,
    });
  });

  it('sets current within the station’s limits and stops charging', async () => {
    const { link, words } = station();
    const out = json((await EVCS_ADAPTER.evcs_set?.(ctx(link), { setting: 'current', value: 10 })) as never);
    expect(out).toMatchObject({ before: 16, now: 10, confirmed: true });
    await expect(EVCS_ADAPTER.evcs_set?.(ctx(link), { setting: 'current', value: 40 })).rejects.toThrow(
      ConnectionArgumentError,
    );
    const stop = json(
      (await EVCS_ADAPTER.evcs_set?.(ctx(link), { setting: 'charging', value: false })) as never,
    );
    expect(words.get(5010)).toBe(0);
    expect(stop).toMatchObject({ now: false, note: EV_STOPPING_NOTE });
    await EVCS_ADAPTER.evcs_set?.(ctx(link), { setting: 'mode', value: 'auto' });
    expect(words.get(5009)).toBe(1);
  });

  it('undoes a change only on the same station', async () => {
    const { link, words } = station();
    const out = await EVCS_ADAPTER.evcs_set?.(ctx(link), { setting: 'current', value: 10 });
    expect(out?.change).toMatchObject({
      title: 'Set the manual charging current to 10 A',
      undo: { tool: 'evcs_set', args: { setting: 'current', value: 16, expect: 10, station: 'HQ2101ABCDE' } },
    });
    words.set(5001, 'X'.charCodeAt(0) + ('Q'.charCodeAt(0) << 8));
    await expect(EVCS_ADAPTER.evcs_set?.(ctx(link), out?.change?.undo?.args ?? {})).rejects.toMatchObject({
      reason: 'refused',
    });
    expect(words.get(5016)).toBe(10);
  });

  it('changes nothing on a station that reports welded contacts or an earth fault', async () => {
    const { link, words } = station();
    words.set(5015, 9);
    await expect(
      EVCS_ADAPTER.evcs_set?.(ctx(link), { setting: 'charging', value: false }),
    ).rejects.toMatchObject({
      reason: 'refused',
      message: expect.stringContaining('installer'),
    });
    expect(words.get(5010)).toBe(1);
    // Welded while the slower reads ran: asked again just before the write.
    words.set(5015, 2);
    const slow: ModbusLink = {
      read: async (unit, address, count) => {
        if (address === 5062) words.set(5015, 9);
        return link.read(unit, address, count);
      },
      write: link.write,
    };
    await expect(
      EVCS_ADAPTER.evcs_set?.(ctx(slow), { setting: 'charging', value: false }),
    ).rejects.toMatchObject({
      reason: 'refused',
    });
    expect(words.get(5010)).toBe(1);
    // An earth fault can make it unsafe: the same.
    for (const status of [8, 11]) {
      words.set(5015, status);
      await expect(
        EVCS_ADAPTER.evcs_set?.(ctx(link), { setting: 'charging', value: false }),
      ).rejects.toMatchObject({ reason: 'refused', message: expect.stringContaining('earth fault') });
    }
    expect(words.get(5010)).toBe(1);
  });

  it('sets the current only in Manual mode, asked again just before the write', async () => {
    const { link, words } = station();
    words.set(5009, 1);
    await expect(EVCS_ADAPTER.evcs_set?.(ctx(link), { setting: 'current', value: 10 })).rejects.toMatchObject(
      {
        reason: 'refused',
        message: expect.stringContaining('Manual'),
      },
    );
    // Switched to Auto while the slower reads ran.
    words.set(5009, 0);
    const slow: ModbusLink = {
      read: async (unit, address, count) => {
        if (address === 5062) words.set(5009, 1);
        return link.read(unit, address, count);
      },
      write: link.write,
    };
    await expect(EVCS_ADAPTER.evcs_set?.(ctx(slow), { setting: 'current', value: 10 })).rejects.toMatchObject(
      {
        reason: 'refused',
      },
    );
    expect(words.get(5016)).toBe(16);
  });

  it('decides “already so” and the Undo from what the station says just before the write', async () => {
    const { link, words } = station();
    // Stopped at the first read, started from the station's own app before the last one.
    words.set(5010, 0);
    const started: ModbusLink = {
      read: async (unit, address, count) => {
        if (address === 5062) words.set(5010, 1);
        return link.read(unit, address, count);
      },
      write: link.write,
    };
    const out = json(
      (await EVCS_ADAPTER.evcs_set?.(ctx(started), { setting: 'charging', value: false })) as never,
    );
    expect(out).toMatchObject({ before: true });
    expect(words.get(5010)).toBe(0);
  });

  it('leaves the current alone when the station doesn’t say its minimum', async () => {
    const { link, words } = station();
    const blind: ModbusLink = {
      read: async (unit, address, count) => {
        if (address === 5062) throw new ModbusError('timeout', 'no answer');
        return link.read(unit, address, count);
      },
      write: link.write,
    };
    await expect(EVCS_ADAPTER.evcs_set?.(ctx(blind), { setting: 'current', value: 8 })).rejects.toMatchObject(
      { reason: 'refused', message: expect.stringContaining('lowest current') },
    );
    expect(words.get(5016)).toBe(16);
  });

  it('offers no Undo to a current the station no longer takes', async () => {
    const { link, words } = station();
    // 16 A now, but the station's maximum went down to 10 A.
    words.set(5017, 10);
    const out = await EVCS_ADAPTER.evcs_set?.(ctx(link), { setting: 'current', value: 8 });
    expect(out?.change).toEqual({ title: 'Set the manual charging current to 8 A', undo: null });
  });

  it('never takes a value the station already showed for a lost write’s answer', async () => {
    const { link } = station();
    const dropped: ModbusLink = {
      read: link.read,
      write: async () => {
        throw new ModbusError('timeout', 'no answer');
      },
    };
    await expect(
      EVCS_ADAPTER.evcs_set?.(ctx(dropped), { setting: 'current', value: 16 }),
    ).rejects.toBeInstanceOf(ConnectionOutcomeUnknownError);
  });

  it('says the outcome is unknown when another station answers by the time the change shows', async () => {
    const { link, words } = station();
    const swapped: ModbusLink = {
      read: link.read,
      write: async (unit, address, values) => {
        await link.write(unit, address, values);
        words.set(5001, 'X'.charCodeAt(0) + ('Q'.charCodeAt(0) << 8));
      },
    };
    await expect(
      EVCS_ADAPTER.evcs_set?.(ctx(swapped), { setting: 'current', value: 10 }),
    ).rejects.toBeInstanceOf(ConnectionOutcomeUnknownError);
  });

  it('names a release without a build number', async () => {
    const { link, words } = station();
    words.set(5007, 0x0002);
    words.set(5008, 0x05ff);
    expect(json((await EVCS_ADAPTER.evcs_status?.(ctx(link), {})) as never)).toMatchObject({
      firmware: '2.05',
    });
  });

  it('refuses a device that isn’t a station', async () => {
    const { link, words } = station();
    words.set(5000, 0x1234);
    await expect(EVCS_ADAPTER.evcs_status?.(ctx(link), {})).rejects.toMatchObject({ reason: 'refused' });
  });
});
