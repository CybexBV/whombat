/**
 * Shared freshness, power and confirmation rules for Whombat Home 2.13 targets across every client surface
 * (Home, Rooms, Energy, Activity, Wall and snapshot widgets). Matches `@whombat/home-api/v2`'s `targetIsCurrent`
 * so no client marks a reading live when its own stamp or a required dependency has aged out or lies in the future.
 */
import type { LogicalTarget, SourceFreshness, TargetDecision } from '@whombat/home-api/v2';

/** Whether one source freshness stamp is current at Home's clock `now`. */
export function sourceFresh(f: SourceFreshness, now: number): boolean {
  if (f.state !== 'fresh' || !Number.isFinite(now)) return false;
  const at = Date.parse(f.at);
  const until = Date.parse(f.validUntil);
  return Number.isFinite(at) && Number.isFinite(until) && at <= now && now < until;
}

/** Whether a target's own state reading is fresh at Home's clock `now`. */
export function targetReadingFresh(t: LogicalTarget, now: number): boolean {
  return t.state.basis !== 'unknown' && sourceFresh(t.state.freshness, now);
}

/** Whether a target's own reading and every required dependency reading are current at Home's clock `now`. */
export function targetCurrent(t: LogicalTarget, now: number): boolean {
  return (
    targetReadingFresh(t, now) && t.dependencies.every((d) => !d.required || sourceFresh(d.freshness, now))
  );
}

/**
 * The earliest future expiry (`validUntil`) among a list of targets and their required dependencies,
 * or null when none lies ahead of `now`. Used to refresh right before a fresh reading ages out.
 */
export function earliestFreshValidUntil(targets: readonly LogicalTarget[], now: number): number | null {
  let earliest = Number.POSITIVE_INFINITY;
  const consider = (f: SourceFreshness) => {
    if (f.state !== 'fresh') return;
    const until = Date.parse(f.validUntil);
    if (Number.isFinite(until) && until > now && until < earliest) earliest = until;
  };
  for (const t of targets) {
    if (t.state.basis !== 'unknown') consider(t.state.freshness);
    for (const d of t.dependencies) if (d.required) consider(d.freshness);
  }
  return Number.isFinite(earliest) ? earliest : null;
}

/** A light target's power reading: from its switch, or its `%` level on a dimmer-only bulb; never from K or W. */
export function lightReadingPower(t: LogicalTarget): 'on' | 'off' | 'unknown' {
  if (t.state.basis === 'unknown') return 'unknown';
  const r = t.state.reading;
  if (r.kind === 'on') return r.on ? 'on' : 'off';
  if (r.kind === 'number' && r.unit === '%') return r.value > 0 ? 'on' : 'off';
  return 'unknown';
}

/** Confirmed feedback timestamp at or before Home's clock `now`; null if unconfirmed or future-dated. */
export function confirmedFeedbackAt(d: TargetDecision, now: number): number | null {
  if (d.result.kind !== 'chosen' || d.result.feedback.status !== 'confirmed') return null;
  const at = Date.parse(d.result.feedback.at);
  return Number.isFinite(at) && Number.isFinite(now) && at <= now ? at : null;
}
