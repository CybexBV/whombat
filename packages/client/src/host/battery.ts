/**
 * BATTERY in Settings → Voice and devices (Whombat battery-care.md): on a machine with a battery, the level it stops
 * charging at while plugged in. A battery kept full around the clock wears out; the box keeps it at 80 % unless its
 * owner picks 60 % or 100 % (no limit). Where the machine has only its own battery care (it picks the level), the
 * choice is that care on or off; where it has nothing the box can set, one line says so.
 *
 * Read from `host.metrics`' `now.power` (`chargeControl`: what the battery takes and the box's choice), set with
 * `host.battery.set`. Most firmwares stop charging at the limit but don't drain a fuller battery while plugged in, so a
 * box that was charged to full before says it may stay there until it next runs on battery. Shared by the web and the
 * phone. The words are pure; the model holds the reading and the save.
 */
import { interpolate } from '@whombat/core/i18n';
import {
  BATTERY_CARE_MINOR,
  type HostChargeTakes,
  type HostPower,
  type ProtocolVersion,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { BATTERY_WORDS } from '../i18n/messages/hostManaged/battery';
import { sessionOps } from '../session/managed-ops';
import type { ApplianceSession } from '../session/types';
import { HOST_POWER_KEPT_MARGIN, hostPowerOf } from './power';

/** The levels offered, kindest first; 80 is the box's own. */
export const BATTERY_LEVELS = [60, 80, 100] as const;
export const BATTERY_RECOMMENDED = 80;

/** How long after a change the machine's own level isn't compared yet: it takes it within seconds, measured every 10. */
export const BATTERY_SETTLE_MS = 15_000;

/* The op ---------------------------------------------------------------------------------------------------------- */

export interface BatteryApi {
  /** The battery now (`host.metrics`' `now.power`); null without one. */
  power(): Promise<HostPower | null>;
  /** Keeps `chargeLimit` (`host.battery.set`); answers the level the box now keeps. */
  set(chargeLimit: number): Promise<number>;
}

/** `host.metrics` and `host.battery.set` over this session. */
export function batteryApi(session: ApplianceSession): BatteryApi {
  return {
    power: async () => {
      // Only the latest sample is needed: `since` now leaves the chart's points out.
      const out = await sessionOps.hostMetrics(session, { range: 'hour', since: new Date().toISOString() });
      return hostPowerOf(out.metrics?.now);
    },
    set: async (chargeLimit) => (await sessionOps.hostBatterySet(session, chargeLimit)).chargeLimit,
  };
}

/* Words ----------------------------------------------------------------------------------------------------------- */

/** BATTERY's words, in a locale (English when none is given). */
export function batteryText(locale?: string | null) {
  const w = clientTree(locale, BATTERY_WORDS);
  return {
    section: w.section,
    title: w.title,
    level: (n: number) => interpolate(w.level, { n }),
    /** What a level means, under the row. */
    hint: (n: number) =>
      n === 60
        ? w.hint.low
        : n === BATTERY_RECOMMENDED
          ? w.hint.recommended
          : n === 100
            ? w.hint.full
            : interpolate(w.hint.level, { n }),
    careTitle: w.careTitle,
    careOn: w.careOn,
    careOff: w.careOff,
    noneTitle: w.noneTitle,
    none: w.none,
    above: (percent: number, n: number) => interpolate(w.above, { percent, n }),
    holds: (n: number) => interpolate(w.holds, { n }),
    notHeld: w.notHeld,
    failed: w.failed,
  } as const;
}

export type BatteryText = ReturnType<typeof batteryText>;

/* The section ----------------------------------------------------------------------------------------------------- */

export interface BatteryView {
  /** `level`: pick a level; `own`: the machine's own battery care on or off; `none`: only the line why not. */
  mode: HostChargeTakes;
  title: string;
  /** The levels to pick from (`level`): 60, 80 and 100, and the box's choice when it is another (set by the assistant). */
  levels: { value: number; label: string }[];
  /** The box's choice (100: no limit). */
  choice: number;
  /** `own`: the machine's battery care is on (any choice below 100). */
  on: boolean;
  /** Under the row: what the choice means, or why there is none. */
  hint: string;
  /** Under the card: the battery is above the limit now, the machine holds none right now, or it stops at another. */
  note: string | null;
}

/**
 * The section, or null where there is none: no battery, a box that keeps no choice (an image that leaves the firmware
 * alone, a manager before it) or a runtime before `host.battery.set`. `settling` while a change hasn't been measured.
 */
export function batteryView(
  power: HostPower | null | undefined,
  protocol: ProtocolVersion | null | undefined,
  locale?: string | null,
  settling = false,
): BatteryView | null {
  const control = power?.chargeControl;
  if (!power || !control || !protocolAtLeast(protocol, BATTERY_CARE_MINOR)) return null;
  const w = batteryText(locale);
  const { takes, choice } = control;
  if (takes === 'none')
    return { mode: 'none', title: w.noneTitle, levels: [], choice, on: false, hint: w.none, note: null };
  if (takes === 'own')
    return {
      mode: 'own',
      title: w.careTitle,
      levels: [],
      choice,
      on: choice < 100,
      hint: choice < 100 ? w.careOn : w.careOff,
      note: null,
    };
  const values = BATTERY_LEVELS.includes(choice as (typeof BATTERY_LEVELS)[number])
    ? [...BATTERY_LEVELS]
    : [...BATTERY_LEVELS, choice].sort((a, b) => a - b);
  // The level the machine holds, as it reports it (null: none, or 100); the choice where it doesn't say, or while a
  // change isn't measured yet.
  const held = settling ? choice : (power.chargeLimit ?? choice);
  let note: string | null = null;
  // The machine holds no limit (it forgot, or refused): the box gives it again within the hour; until then, say so.
  if (!settling && power.chargeLimit === null && choice < 100) note = w.notHeld;
  else if (
    power.source === 'ac' &&
    !power.charging &&
    choice < 100 &&
    held < 100 &&
    power.percent > held + HOST_POWER_KEPT_MARGIN
  )
    note = w.above(power.percent, held);
  // Another level than the one picked: LG's 80, Dell's rounding, or a limit the machine still holds at no limit.
  else if (!settling && power.chargeLimit !== null && power.chargeLimit !== choice)
    note = w.holds(power.chargeLimit);
  return {
    mode: 'level',
    title: w.title,
    levels: values.map((value) => ({ value, label: w.level(value) })),
    choice,
    on: choice < 100,
    hint: w.hint(choice),
    note,
  };
}

/* The model ------------------------------------------------------------------------------------------------------- */

export interface BatteryState {
  /** The battery as last read; null before the first answer or without one. */
  power: HostPower | null;
  loading: boolean;
  /** The level being saved, shown at once. */
  saving: number | null;
  /** A change isn't measured yet (`BATTERY_SETTLE_MS`). */
  settling: boolean;
}

export interface BatteryModel {
  getState(): BatteryState;
  subscribe(listener: () => void): () => void;
  /** Reads the battery again. */
  refresh(): Promise<void>;
  /** Keeps `level`; false when the box refused it or didn't answer (the choice shown goes back). */
  choose(level: number): Promise<boolean>;
  dispose(): void;
}

/** The section's reading and its change: read once, again after a change has been measured. */
export function createBatteryModel(
  api: BatteryApi,
  timers: {
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
  } = {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
): BatteryModel {
  let state: BatteryState = { power: null, loading: true, saving: null, settling: false };
  let disposed = false;
  let settle: unknown = null;
  const listeners = new Set<() => void>();
  const update = (next: Partial<BatteryState>) => {
    if (disposed) return;
    state = { ...state, ...next };
    for (const l of listeners) l();
  };
  // Each change counts up, so a reading asked for before it doesn't put the old choice back when it lands.
  let generation = 0;
  /** True when a reading of the latest change landed. */
  const read = async () => {
    const asked = generation;
    try {
      const power = await api.power();
      if (asked !== generation) return false;
      update({ power, loading: false });
      return true;
    } catch {
      update({ loading: false });
      return false;
    }
  };
  const refresh = async () => {
    await read();
  };
  // Settled once the machine is measured again: until that reading lands, the old one isn't compared. A reading that
  // fails is asked for again; a later change settles by its own.
  const settleAfter = (changed: number) => {
    if (disposed) return;
    if (settle !== null) timers.clearTimeout(settle);
    settle = timers.setTimeout(() => {
      settle = null;
      void read().then((landed) => {
        if (disposed || changed !== generation) return;
        if (landed) update({ settling: false });
        else settleAfter(changed);
      });
    }, BATTERY_SETTLE_MS);
  };
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    async choose(level) {
      const control = state.power?.chargeControl;
      if (!state.power || !control || state.saving !== null) return false;
      update({ saving: level });
      try {
        const kept = await api.set(level);
        generation += 1;
        const changed = generation;
        const power = state.power;
        update({
          saving: null,
          settling: true,
          power: power && { ...power, chargeControl: { ...(power.chargeControl ?? control), choice: kept } },
        });
        settleAfter(changed);
        return true;
      } catch {
        update({ saving: null });
        return false;
      }
    },
    dispose() {
      disposed = true;
      if (settle !== null) timers.clearTimeout(settle);
      listeners.clear();
    },
  };
}
