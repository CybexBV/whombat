import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdapterContext } from '../connections/adapters/types';
import { ConnectionArgumentError } from '../connections/request';
import type { Services } from '../services';
import { EVCS_ADAPTER, VICTRON_ADAPTER } from './adapter';
import { keptDevices } from './scan';
import type { ModbusLink } from './session';
import type { FakeGx } from './testing/fake-gx';
import { linkTo, startWorld } from './testing/world';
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

beforeEach(async () => {
  gx = await startWorld();
  services = {} as Services;
});

afterEach(async () => {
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
    // The second overview reads values only: no scan of every unit again.
    expect(gx.requests.length - reads).toBeLessThan(60);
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
      (await VICTRON_ADAPTER.victron_set?.(ctxFor(), { control: 'ev_current', value: 12 })) as never,
    );
    expect(out).toMatchObject({ control: 'ev_current', before: 10, now: 12, confirmed: true });
    await expect(VICTRON_ADAPTER.victron_set?.(ctxFor(), { control: 'warp', value: 1 })).rejects.toThrow(
      ConnectionArgumentError,
    );
  });

  it('makes the change’s title and its Undo from the value before', async () => {
    const ctx = ctxFor();
    const read = async (tool: string, args: Record<string, unknown>) => {
      const run = VICTRON_ADAPTER[tool];
      if (!run) throw new Error(tool);
      return run(ctx, args);
    };
    const prepared = await victronChange(
      'con_victron',
      'victron_set',
      { control: 'mode', unit: 227, value: 'off' },
      read,
    );
    expect(prepared).toMatchObject({
      title: 'Turned the inverter/charger off',
      undo: {
        connectionId: 'con_victron',
        tool: 'victron_set',
        args: { control: 'mode', unit: 227, service: 'vebus', value: 'on', expect: 'off' },
      },
    });
    const write = await victronChange(
      'con_victron',
      'victron_write',
      { unit: 100, service: 'settings', path: '/Settings/CGwacs/AlwaysPeakShave', value: 1 },
      read,
    );
    expect(write?.undo?.args).toMatchObject({ value: 0, expect: 1 });
    // A mode names the device it switches, read from the controls when the call didn't say.
    const solar = await victronChange(
      'con_victron',
      'victron_set',
      { control: 'mode', unit: 1, value: 'off' },
      read,
    );
    expect(solar?.title).toBe('Turned the solar charger off');
    // The undo puts it back only while the change is still there.
    await VICTRON_ADAPTER.victron_set?.(ctx, { control: 'mode', unit: 227, value: 'off' });
    await VICTRON_ADAPTER.victron_set?.(ctx, prepared?.undo?.args ?? {});
    expect(gx.word(227, 'vebus', 33)).toBe(3);
    await expect(VICTRON_ADAPTER.victron_set?.(ctx, prepared?.undo?.args ?? {})).rejects.toMatchObject({
      reason: 'refused',
    });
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
      charging: true,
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
    await EVCS_ADAPTER.evcs_set?.(ctx(link), { setting: 'charging', value: false });
    expect(words.get(5010)).toBe(0);
    await EVCS_ADAPTER.evcs_set?.(ctx(link), { setting: 'mode', value: 'auto' });
    expect(words.get(5009)).toBe(1);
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
