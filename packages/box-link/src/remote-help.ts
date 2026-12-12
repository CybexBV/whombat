/**
 * When a box tells its owner about remote help, the same on Whombat and Whombat Home. The support service is the
 * authority on both: it keeps the grant, judges the help code and records each visit. Each box follows the service's
 * events and tells its own people in its own words; what it shares is when a push goes: never for an old event, and
 * for a visit once per visitor in 12 hours, since support works in many short visits.
 *
 * It imports nothing, so Home copies it as it is.
 */

/** Events older than this when they are read are followed, but nobody is told any more. */
export const REMOTE_HELP_STALE_MS = 3_600_000;

/** A visit by the one who visited a while ago doesn't buzz the owner's phone again for this long. */
export const REMOTE_HELP_VISIT_QUIET_MS = 12 * 3_600_000;

/**
 * Whether an event that happened `at` (the service's RFC 3339 time) is recent enough to tell the owner about now. A
 * time that doesn't read counts as old.
 */
export function remoteHelpEventFresh(at: string, nowMs: number, staleMs = REMOTE_HELP_STALE_MS): boolean {
  const age = nowMs - Date.parse(at);
  return age <= staleMs;
}

/**
 * Pushes kept quiet per key (the visitor) for `quietMs`, in memory: a restart may push once more. `due` says whether
 * one for `key` may go now, and counts it as sent.
 */
export class QuietPushes {
  readonly #sentAt = new Map<string, number>();

  constructor(private readonly quietMs: number = REMOTE_HELP_VISIT_QUIET_MS) {}

  due(key: string, nowMs: number): boolean {
    for (const [k, at] of this.#sentAt) if (nowMs - at >= this.quietMs) this.#sentAt.delete(k);
    if (this.#sentAt.has(key)) return false;
    this.#sentAt.set(key, nowMs);
    return true;
  }
}
