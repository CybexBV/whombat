/**
 * The Victron connections' typed tools (docs/decisions/victron.md): reads, typed controls and other writes on a GX
 * (`victron`), and an EV Charging Station on its own (`victron_evcs`). Each call is one Modbus TCP session to the
 * connection's host; the GX's device list is kept in memory per connection (`scan.ts`).
 */
import {
  EvcsSetArgs,
  type JsonObject,
  VictronDeviceArgs,
  VictronNoArgs,
  VictronRegistersArgs,
  VictronSetArgs,
  VictronWriteArgs,
} from '@whombat/core';
import type { z } from 'zod';
import type { Adapter, AdapterContext } from '../connections/adapters/types';
import { type CallOutput, ConnectionArgumentError, renderBody } from '../connections/request';
import { type ControlChange, listControls, type RegisterChange, setControl, writeRegister } from './controls';
import { GX_UNIT, victronKind } from './devices';
import { type EvcsChange, readEvcs, setEvcs } from './evcs';
import { serviceRegisters, VICTRON_SERVICES } from './map';
import { overviewForAgent, readOverview } from './overview';
import { readValues } from './read';
import { devicesOn, type GxDevices, keptDevices } from './scan';
import { type ModbusLink, VictronError } from './session';

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ConnectionArgumentError(
      `${issue?.path.length ? `${issue.path.join('.')}: ` : ''}${issue?.message ?? `Those choices don’t fit ${what}.`}`,
    );
  }
  return parsed.data;
}

/** A JSON answer for the agent. */
export function output(value: unknown, isError = false): CallOutput {
  const text = JSON.stringify(value);
  const rendered = renderBody({ headers: { 'content-type': 'application/json' }, body: Buffer.from(text) });
  return {
    content: rendered.text,
    ...(value && typeof value === 'object' && !Array.isArray(value)
      ? { structured: value as JsonObject }
      : {}),
    isError,
    truncated: rendered.truncated,
    bytes: text.length,
  };
}

type Modbus = NonNullable<AdapterContext['modbus']>;

function modbusOf(ctx: AdapterContext): Modbus {
  if (!ctx.modbus) throw new ConnectionArgumentError('This connection can’t reach its device from here.');
  return ctx.modbus;
}

/** A session on the GX with its device list (scanned first when there is none or it is old). */
async function onGx<T>(
  ctx: AdapterContext,
  writes: boolean,
  work: (link: ModbusLink, list: GxDevices) => Promise<T>,
  { fresh = false }: { fresh?: boolean } = {},
): Promise<T> {
  const m = modbusOf(ctx);
  const row = { id: m.connectionId, baseUrl: ctx.baseUrl };
  // A first scan reads every unit id: it gets its own, longer deadline.
  const scanning = fresh || keptDevices(m.services, row) === null;
  return m.session(
    writes,
    async (link) => {
      const list = await devicesOn(m.services, row, link, { fresh });
      try {
        return await work(link, list);
      } catch (err) {
        // A device it knew is gone: look again (at most every 30 minutes) so the next call finds what is there.
        if (err instanceof VictronError && err.reason === 'missing' && !fresh)
          await devicesOn(m.services, row, link, { missing: true }).catch(() => undefined);
        throw err;
      }
    },
    { deadlineMs: scanning ? 90_000 : 20_000 },
  );
}

function changeWords(c: ControlChange): Record<string, unknown> {
  return {
    control: c.control.control,
    device: c.control.device,
    unit: c.control.unit,
    ...(c.control.which ? { which: c.control.which } : {}),
    before: c.before,
    now: c.after,
    confirmed: c.taken,
    ...(c.taken ? {} : { note: 'The GX hasn’t shown the change yet. Check it before trying again.' }),
  };
}

function registerWords(c: RegisterChange): Record<string, unknown> {
  const said = (v: RegisterChange['before']) => (v ? (v.label ?? v.value) : null);
  return {
    unit: c.unit,
    service: c.service,
    path: c.path,
    before: said(c.before),
    now: said(c.after),
    confirmed: c.taken,
    ...(c.taken ? {} : { note: 'The GX hasn’t shown the change yet. Check it before trying again.' }),
  };
}

export const VICTRON_ADAPTER: Adapter = {
  victron_overview: async (ctx, args) => {
    parse(VictronNoArgs, args, 'victron_overview');
    return output(
      await onGx(ctx, false, async (link, list) => overviewForAgent(await readOverview(link, list))),
    );
  },

  victron_device: async (ctx, args) => {
    const a = parse(VictronDeviceArgs, args, 'victron_device');
    if (!VICTRON_SERVICES.includes(a.service))
      throw new ConnectionArgumentError(
        `There is no ${a.service} on a GX. Kinds: ${VICTRON_SERVICES.join(', ')}.`,
      );
    return output(
      await onGx(ctx, false, async (link, list) => {
        const own = victronKind(a.service).gxOnly;
        const device = list.devices.find((d) => d.unit === a.unit && d.service === a.service);
        if (own ? a.unit !== GX_UNIT : !device)
          throw new ConnectionArgumentError(
            own
              ? `${a.service} is the GX’s own: unit ${GX_UNIT}.`
              : `There is no ${a.service} at unit ${a.unit}. victron_overview lists the devices.`,
          );
        const values = await readValues(link, a.unit, a.service, a.paths ?? null);
        return {
          unit: a.unit,
          service: a.service,
          name: device?.name ?? victronKind(a.service).name,
          values: Object.fromEntries(
            Object.entries(values).map(([p, v]) => [
              p,
              {
                value: v.value,
                ...(v.unit ? { unit: v.unit } : {}),
                ...(v.label ? { label: v.label } : {}),
                ...(v.writable ? { writable: true } : {}),
              },
            ]),
          ),
        };
      }),
    );
  },

  victron_registers: async (_ctx, args) => {
    const a = parse(VictronRegistersArgs, args, 'victron_registers');
    if (!VICTRON_SERVICES.includes(a.service))
      throw new ConnectionArgumentError(
        `There is no ${a.service} on a GX. Kinds: ${VICTRON_SERVICES.join(', ')}.`,
      );
    const search = a.search?.toLowerCase();
    const seen = new Set<string>();
    const rows = serviceRegisters(a.service).filter((r) => {
      if (!r.path || seen.has(r.path)) return false;
      if (a.writable && !r.writable) return false;
      if (search && !r.path.toLowerCase().includes(search)) return false;
      seen.add(r.path);
      return true;
    });
    return output({
      service: a.service,
      kind: victronKind(a.service).name,
      paths: rows.map((r) => ({
        path: r.path,
        ...(r.unit ? { unit: r.unit } : {}),
        ...(r.choices ? { values: Object.fromEntries(r.choices.map((c) => [c.value, c.label])) } : {}),
        ...(r.type === 'string' ? { text: true } : {}),
        ...(r.writable ? { writable: true } : {}),
      })),
    });
  },

  victron_controls: async (ctx, args) => {
    parse(VictronNoArgs, args, 'victron_controls');
    return output({ controls: await onGx(ctx, false, (link, list) => listControls(link, list)) });
  },

  victron_scan: async (ctx, args) => {
    parse(VictronNoArgs, args, 'victron_scan');
    return output(
      await onGx(
        ctx,
        false,
        async (_link, list) => ({
          devices: list.devices.map((d) => ({
            unit: d.unit,
            service: d.service,
            kind: victronKind(d.service).name,
            name: d.name,
          })),
          gx: list.gx,
        }),
        { fresh: true },
      ),
    );
  },

  victron_set: async (ctx, args) => {
    const a = parse(VictronSetArgs, args, 'victron_set');
    const change = await onGx(ctx, true, (link, list) =>
      setControl(
        link,
        list,
        {
          control: a.control,
          ...(a.unit !== undefined ? { unit: a.unit } : {}),
          ...(a.service !== undefined ? { service: a.service } : {}),
          ...(a.which !== undefined ? { which: a.which } : {}),
        },
        a.value,
        a.expect !== undefined ? { expect: a.expect } : {},
      ),
    );
    return output(changeWords(change));
  },

  victron_write: async (ctx, args) => {
    const a = parse(VictronWriteArgs, args, 'victron_write');
    const change = await onGx(ctx, true, (link, list) =>
      writeRegister(link, list, {
        unit: a.unit,
        service: a.service,
        path: a.path,
        value: a.value,
        ...(a.expect !== undefined ? { expect: a.expect } : {}),
      }),
    );
    return output(registerWords(change));
  },
};

/* The EV Charging Station on its own ------------------------------------------------------------- */

const STATION = { what: 'The charging station', unitId: 1 } as const;

function evcsWords(c: EvcsChange): Record<string, unknown> {
  return {
    setting: c.setting,
    before: c.before,
    now: c.after,
    confirmed: c.taken,
    ...(c.taken ? {} : { note: 'The station hasn’t shown the change yet. Check it before trying again.' }),
  };
}

export const EVCS_ADAPTER: Adapter = {
  evcs_status: async (ctx, args) => {
    parse(VictronNoArgs, args, 'evcs_status');
    const r = await modbusOf(ctx).session(false, (link) => readEvcs(link), STATION);
    return output({
      model: r.model,
      name: r.name || null,
      firmware: r.firmware,
      status: r.statusText,
      charging: r.charging,
      mode: r.mode,
      power_w: r.power,
      current_a: r.current,
      set_current_a: r.setCurrent,
      max_current_a: r.maxCurrent,
      ...(r.minCurrent !== null ? { min_current_a: r.minCurrent } : {}),
      session: {
        time_s: r.sessionTime,
        energy_kwh: r.sessionEnergy,
        ...(r.sessionCost ? { cost: r.sessionCost } : {}),
      },
      total_kwh: r.totalEnergy,
      autostart: r.autostart,
      position: r.position,
    });
  },

  evcs_set: async (ctx, args) => {
    const a = parse(EvcsSetArgs, args, 'evcs_set');
    const change = await modbusOf(ctx).session(
      true,
      (link) => setEvcs(link, a.setting, a.value, a.expect !== undefined ? { expect: a.expect } : {}),
      STATION,
    );
    return output(evcsWords(change));
  },
};
