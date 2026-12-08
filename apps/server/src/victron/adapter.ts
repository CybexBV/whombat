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
} from '@whombat/core';
import type { z } from 'zod';
import type { Adapter, AdapterContext } from '../connections/adapters/types';
import {
  type CallOutput,
  ConnectionArgumentError,
  ConnectionOutcomeUnknownError,
  renderBody,
} from '../connections/request';
import {
  type ControlChange,
  EV_RELAYED_TEXT,
  EV_STOPPING_NOTE,
  GENERATOR_NO_RUN_TEXT,
  listControls,
  normalValue,
  setControl,
  undoOffered,
} from './controls';
import { GX_UNIT, victronKind } from './devices';
import { type EvcsChange, readEvcs, setEvcs } from './evcs';
import { connectionZone, readEvcsSessions, sessionMonths } from './evcs-sessions';
import { readEvcsWeb } from './evcs-web';
import { serviceRegisters, VICTRON_SERVICES } from './map';
import { overviewForAgent, readOverview } from './overview';
import { readValues } from './read';
import { devicesOn, type GxDevices, noteMissing, sameHardware, seeHardware, withScanTime } from './scan';
import { type ModbusLink, VictronError } from './session';
import { controlPhrase, deviceWords, evcsPhrase, pastTense, phraseOn } from './words';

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

/** A session on the GX with its device list (scanned first when it is due, with a scan's time: `scan.ts`). */
async function onGx<T>(
  ctx: AdapterContext,
  writes: boolean,
  work: (
    link: ModbusLink,
    list: GxDevices,
    noteGone: (d: { unit: number; service: string }[]) => void,
  ) => Promise<T>,
  { fresh = false }: { fresh?: boolean } = {},
): Promise<T> {
  const m = modbusOf(ctx);
  const row = { id: m.connectionId, baseUrl: ctx.baseUrl };
  const noteGone = (devices: { unit: number; service: string }[]) => noteMissing(m.services, row, devices);
  return withScanTime(
    m.services,
    row,
    (scan) =>
      m.session(
        writes,
        async (link) => {
          const list = await devicesOn(m.services, row, link, { fresh, scan, writes });
          try {
            return await work(link, list, noteGone);
          } catch (err) {
            // A device it knew didn't answer: the list is made again soon, to find what is there now.
            if (err instanceof VictronError && err.reason === 'missing') noteGone([]);
            throw err;
          }
        },
        // A scan reads every unit id: a session that may scan gets its own, longer deadline.
        { deadlineMs: scan ? 90_000 : 20_000 },
      ),
    fresh,
  );
}

/** A write the GX answered but doesn't show (yet): it may still happen, so it is never reported as done. */
function unconfirmed(what: string): ConnectionOutcomeUnknownError {
  return new ConnectionOutcomeUnknownError(
    `${what} took the change but doesn’t show it yet, so Whombat can’t say whether it happened. Check it before trying again.`,
  );
}

const sameNumber = (a: unknown, b: unknown) =>
  a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-6);

/**
 * What a control's change did and its Undo: the value the GX showed before, put back only while it still shows what the
 * change left (`expect`), and only on this GX and device (`place`). None for a value the GX only says rounded, or one
 * the control can't take.
 */
function controlChange(
  connectionId: string,
  c: ControlChange,
  place: Record<string, string> | null,
): CallOutput['change'] {
  const ctl = c.control;
  const phrase = controlPhrase(ctl.control, c.value, ctl.which, ctl.service);
  const title = noManualRun(c)
    ? 'Found no manual generator run to end'
    : pastTense(
        phrase ? phraseOn(phrase, ctl.control, deviceWords(ctl)) : 'change a setting on the Victron system',
      );
  let back =
    place !== null &&
    c.before !== null &&
    c.after !== null &&
    c.exact &&
    !sameNumber(c.before, c.after) &&
    undoOffered(ctl, c.before);
  if (back)
    try {
      normalValue(ctl, c.before);
    } catch {
      back = false;
    }
  // Already so (an ESS mode is never written again): nothing changed, nothing to undo.
  if (c.unchanged) return { title: `${title} (it was already so)`, undo: null };
  return {
    title,
    undo: back
      ? {
          connectionId,
          tool: 'victron_set',
          args: {
            control: ctl.control,
            unit: ctl.unit,
            service: ctl.service,
            ...(ctl.which ? { which: ctl.which } : {}),
            value: c.before,
            expect: c.after,
            ...place,
          },
        }
      : null,
  };
}

/** A stop that found no manual run: the generator may still run by the GX's own start conditions. */
function noManualRun(c: ControlChange): boolean {
  return c.control.control === 'generator' && c.value === false && c.before === false;
}

function changeWords(c: ControlChange): Record<string, unknown> {
  return {
    control: c.control.control,
    device: c.control.device,
    unit: c.control.unit,
    ...(c.control.which ? { which: c.control.which } : {}),
    before: c.before,
    now: c.after,
    confirmed: true,
    ...(noManualRun(c) ? { note: GENERATOR_NO_RUN_TEXT } : {}),
    ...(c.unchanged ? { already: true, note: 'It was already so, so nothing was written.' } : {}),
    ...(c.note ? { note: c.note } : {}),
  };
}

export const VICTRON_ADAPTER: Adapter = {
  victron_overview: async (ctx, args) => {
    parse(VictronNoArgs, args, 'victron_overview');
    return output(
      await onGx(ctx, false, async (link, list, noteGone) => {
        const o = await readOverview(link, list);
        const gone = o.devices.filter((d) => d.missing);
        if (gone.length) noteGone(gone);
        return overviewForAgent(o);
      }),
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
    const { change, place } = await onGx(ctx, true, async (link, list) => {
      await sameHardware(link, a);
      const seen = seeHardware(link, a, list.serial);
      const change = await setControl(
        link,
        list,
        {
          control: a.control,
          ...(a.unit !== undefined ? { unit: a.unit } : {}),
          ...(a.service !== undefined ? { service: a.service } : {}),
          ...(a.which !== undefined ? { which: a.which } : {}),
        },
        a.value,
        { ...(a.expect !== undefined ? { expect: a.expect } : {}), beforeWrite: seen.before },
      );
      if (!change.taken)
        throw change.relayed ? new ConnectionOutcomeUnknownError(EV_RELAYED_TEXT) : unconfirmed('The GX');
      return { change, place: await seen.place(change.control) };
    });
    return {
      ...output(changeWords(change)),
      change: controlChange(modbusOf(ctx).connectionId, change, place),
    };
  },
};

/* The EV Charging Station on its own ------------------------------------------------------------- */

const STATION = { what: 'The charging station', unitId: 1 } as const;

function evcsWords(c: EvcsChange): Record<string, unknown> {
  return {
    setting: c.setting,
    before: c.before,
    now: c.after,
    confirmed: true,
    // The switch is off; the station lowers its current and opens its contactor a moment later.
    ...(c.setting === 'charging' && c.value === false ? { note: EV_STOPPING_NOTE } : {}),
  };
}

export const EVCS_ADAPTER: Adapter = {
  evcs_status: async (ctx, args) => {
    parse(VictronNoArgs, args, 'evcs_status');
    const m = modbusOf(ctx);
    const now = new Date();
    const [r, web, sessions, timeZone] = await Promise.all([
      m.session(false, (link) => readEvcs(link), STATION),
      readEvcsWeb(m.services, ctx.baseUrl),
      readEvcsSessions(m.services.db, m.connectionId, new Date(now.getTime() - 366 * 86_400_000)).catch(
        () => [],
      ),
      connectionZone(m.services.db, m.connectionId).catch(() => 'UTC'),
    ]);
    return output({
      model: r.model,
      serial: r.serial || null,
      name: r.name || null,
      firmware: r.firmware,
      status: r.statusText,
      charging_enabled: r.charging,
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
      // From its own web page, without a sign-in: newer firmware it found online is installed there by the person.
      ...(web
        ? {
            firmware_available: web.updating ? null : web.available,
            updating: web.updating,
            wifi_dbm: web.wifiDbm,
            running_since:
              web.uptimeS === null ? null : new Date(now.getTime() - web.uptimeS * 1000).toISOString(),
          }
        : {}),
      // The sessions Whombat saw (every 5 minutes), newest first, and the kWh per month over the last year.
      sessions: sessions
        .filter((s) => s.energyKwh >= 0.01)
        .slice(0, 10)
        .map((s) => ({
          started: s.startedAt.toISOString(),
          ended: s.endedAt?.toISOString() ?? null,
          charged_s: s.chargingS,
          energy_kwh: s.energyKwh,
        })),
      months: sessionMonths(sessions, now, timeZone)
        .filter((mo) => mo.sessions > 0)
        .map((mo) => ({ month: mo.key, energy_kwh: mo.kwh, sessions: mo.sessions })),
    });
  },

  evcs_set: async (ctx, args) => {
    const a = parse(EvcsSetArgs, args, 'evcs_set');
    const m = modbusOf(ctx);
    const change = await m.session(
      true,
      (link) =>
        setEvcs(link, a.setting, a.value, {
          ...(a.expect !== undefined ? { expect: a.expect } : {}),
          ...(a.station !== undefined ? { station: a.station } : {}),
        }),
      STATION,
    );
    if (!change.taken) throw unconfirmed('The charging station');
    // Undo only on this station, known by its serial.
    const back =
      change.serial !== '' &&
      change.undoable &&
      change.before !== null &&
      change.after !== null &&
      !sameNumber(change.before, change.after);
    return {
      ...output(evcsWords(change)),
      change: {
        title: pastTense(evcsPhrase(change.setting, change.value) ?? 'change the charging station'),
        undo: back
          ? {
              connectionId: m.connectionId,
              tool: 'evcs_set',
              args: {
                setting: change.setting,
                value: change.before,
                expect: change.after,
                station: change.serial,
              },
            }
          : null,
      },
    };
  },
};
