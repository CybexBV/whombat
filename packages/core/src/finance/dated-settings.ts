/**
 * An administration's settings as they stood on a day, read from its change history (`finance_admin_changes`): each
 * change of a dated field records the value before and after and the day it counts from. A past period then uses what
 * applied then, not what the settings say today. Pure.
 */
import type { FinanceDate } from '../domain/finance.js';

/** One recorded change of an administration's settings, in the order it was made (`version`). */
export interface AdminSettingChange {
  version: number;
  /** The day the change counts from; null for an undated change, which counts from the start. */
  effectiveFrom: FinanceDate | null;
  changed: Readonly<Record<string, { from: unknown; to: unknown }>>;
}

function changesOf(changes: readonly AdminSettingChange[], field: string): AdminSettingChange[] {
  return changes.filter((c) => field in c.changed).sort((a, b) => a.version - b.version);
}

/**
 * The value of `field` on `day`: the value before its first recorded change, then every change that counts from
 * `day` or earlier, in the order they were made. Without a recorded change it is `current`.
 */
export function settingOn<T>(
  changes: readonly AdminSettingChange[],
  field: string,
  day: FinanceDate,
  current: T,
): T {
  const own = changesOf(changes, field);
  const first = own[0];
  if (!first) return current;
  let value = (first.changed[field]?.from ?? null) as T;
  for (const c of own) {
    if (c.effectiveFrom === null || c.effectiveFrom <= day) value = (c.changed[field]?.to ?? null) as T;
  }
  return value;
}

/**
 * The day a setting that is on (`truthy`) on `day` has been on since: the day the change that turned it on counts
 * from, or null when it was on from the start (before any recorded change).
 */
export function settingOnSince(
  changes: readonly AdminSettingChange[],
  field: string,
  day: FinanceDate,
): FinanceDate | null {
  const own = changesOf(changes, field);
  const first = own[0];
  if (!first) return null;
  let value: unknown = first.changed[field]?.from ?? null;
  let since: FinanceDate | null = null;
  for (const c of own) {
    if (c.effectiveFrom !== null && c.effectiveFrom > day) continue;
    const next = c.changed[field]?.to ?? null;
    if (next && !value) since = c.effectiveFrom;
    value = next;
  }
  return value ? since : null;
}
