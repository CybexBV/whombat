/**
 * How many values a tool call's arguments may hold. A body within the size limit (sized for `upload_file`) can still
 * hold millions of tiny array items or object keys, and checking each against a tool's schema takes far more memory
 * than the body did. Counted before any schema sees them, and stopped at the limit.
 */

/** More than the largest honest call (a sheet's worth of cells); a file goes as one string, so it counts as one. */
export const TOOL_ARGUMENT_VALUES_MAX = 50_000;

/** Whether `args` hold more than `max` array items and object keys together, at any depth. */
export function tooManyValues(args: unknown, max = TOOL_ARGUMENT_VALUES_MAX): boolean {
  let count = 0;
  const waiting: unknown[] = [args];
  while (waiting.length) {
    const value = waiting.pop();
    if (value === null || typeof value !== 'object') continue;
    const inside = Array.isArray(value) ? value : Object.values(value);
    count += inside.length;
    if (count > max) return true;
    for (const v of inside) if (v !== null && typeof v === 'object') waiting.push(v);
  }
  return false;
}
