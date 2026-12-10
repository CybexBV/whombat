/**
 * The box's power in “How it’s doing” (Whombat desk-display.md DK-10; app desk-display-web.md AP-3020): one line from
 * the manager's `HostNow.power` — plugged in with the battery held at its limit, charging, or on battery with the time
 * left — in the contracts' words (`hostPowerText`), amber on battery and red from 15 %. Nothing on a machine without a
 * battery. Pure; the web and the phone draw it the same.
 */
import { DESK_BATTERY_LOW_PERCENT, HostPower, hostPowerText } from '../desk/contract';

export interface HostPowerLine {
  source: HostPower['source'];
  text: string;
  tone: 'ok' | 'warn' | 'bad';
}

/** From 15 % on battery the line is red: the assistant has said so, and Whombat shuts down at 10 % (DK-10). */
export const HOST_POWER_LOW_PCT = DESK_BATTERY_LOW_PERCENT;

/** How far above its limit a plugged-in battery still counts as kept at it: a firmware stops a point or two past. */
export const HOST_POWER_KEPT_MARGIN = 2;

/** The power line, or null without a battery. */
export function hostPowerLine(power: HostPower | null | undefined): HostPowerLine | null {
  if (!power) return null;
  const percent = Math.round(power.percent);
  // “Kept at 80 %” only near the limit: a battery charged fuller before may stay fuller, since most firmwares stop
  // charging but don't drain it on the mains (Whombat battery-care.md). Then the line says what it holds.
  const limit = power.chargeLimit;
  const kept = limit !== null && limit < 100 && percent <= limit + HOST_POWER_KEPT_MARGIN ? limit : null;
  const text = hostPowerText.line({ ...power, percent, chargeLimit: kept });
  if (power.source === 'ac') return { source: 'ac', text, tone: 'ok' };
  return { source: 'battery', text, tone: power.percent <= HOST_POWER_LOW_PCT ? 'bad' : 'warn' };
}

/** `host.metrics`'s `now.power`, read on its own so a sample without it (or one this app can't read) has no line. */
export function hostPowerOf(now: object | null | undefined): HostPower | null {
  const parsed = HostPower.safeParse((now as { power?: unknown } | null | undefined)?.power);
  return parsed.success ? parsed.data : null;
}
