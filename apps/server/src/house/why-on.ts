/**
 * "Why it's on" resolver for lights in an open room:
 * 1. If a Whombat action record's Home Assistant context id matches the light's last change context id,
 *    credit that action's actor.
 * 2. Otherwise, for an open room and within Home Assistant's recorder window (10 days default), check
 *    Home Assistant's logbook ±5 seconds around `lastChanged` (cached):
 *    - only an entry linked to that light/change counts;
 *    - a person is named ONLY through the owner's confirmed user mapping (`house_people_map`);
 *    - an automation is named when the linked logbook entry names an automation.
 * 3. Anything else shows just the time (with `olderThanDay: true` after 24 hours).
 */
import type { HouseCause } from '@whombat/core';

export const RECORDER_WINDOW_MS = 10 * 24 * 60 * 60 * 1000;
export const LOGBOOK_PAD_MS = 5_000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX = 400;

export interface WhombatActionCause {
  actionId: string;
  haContextId: string;
  actorName: string;
}

export interface ConfirmedHaUser {
  haUserId: string;
  personName: string;
}

export interface HaLogbookEntry {
  when?: unknown;
  name?: unknown;
  entity_id?: unknown;
  domain?: unknown;
  state?: unknown;
  context_id?: unknown;
  context_parent_id?: unknown;
  context_user_id?: unknown;
  context_domain?: unknown;
  context_name?: unknown;
  context_entity_id?: unknown;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Pure resolution of why a light is on from evidence (Whombat action record or linked HA logbook entries). */
export function resolveLightCause(input: {
  entityId: string;
  lastChanged: string;
  contextId: string | null;
  now: Date;
  whombatAction: WhombatActionCause | null;
  logbookEntries: readonly HaLogbookEntry[];
  confirmedUsers: ReadonlyMap<string, string>;
}): HouseCause {
  const sinceMs = Date.parse(input.lastChanged);
  const olderThanDay = Number.isFinite(sinceMs) && input.now.getTime() - sinceMs >= ONE_DAY_MS;

  // 1. Whombat's own action record counts only when its HA context id equals the light's last change context id.
  if (input.contextId && input.whombatAction && input.whombatAction.haContextId === input.contextId) {
    return {
      kind: 'whombat',
      since: input.lastChanged,
      olderThanDay,
      byName: input.whombatAction.actorName,
      automationName: null,
      actionId: input.whombatAction.actionId,
    };
  }

  // 2. Linked Home Assistant logbook entry for this entity/change (context match only; never nearest in time).
  const matching = findLinkedLogbookEntry(input.entityId, input.contextId, input.logbookEntries);
  if (matching) {
    const ctxDomain = str(matching.context_domain);
    const ctxName = str(matching.context_name);
    if (ctxDomain === 'automation' && ctxName) {
      return {
        kind: 'automation',
        since: input.lastChanged,
        olderThanDay,
        byName: null,
        automationName: ctxName.slice(0, 160),
        actionId: null,
      };
    }

    const userId = str(matching.context_user_id);
    if (userId) {
      const confirmedName = input.confirmedUsers.get(userId);
      if (confirmedName) {
        return {
          kind: 'ha_user',
          since: input.lastChanged,
          olderThanDay,
          byName: confirmedName.slice(0, 120),
          automationName: null,
          actionId: null,
        };
      }
    }
  }

  // 3. No verified cause: just the time (and day when on longer than a day).
  return {
    kind: 'unknown',
    since: input.lastChanged,
    olderThanDay,
    byName: null,
    automationName: null,
    actionId: null,
  };
}

function findLinkedLogbookEntry(
  entityId: string,
  contextId: string | null,
  entries: readonly HaLogbookEntry[],
): HaLogbookEntry | null {
  if (!contextId) return null;
  return (
    entries.find(
      (e) =>
        str(e.entity_id) === entityId &&
        (str(e.context_id) === contextId || str(e.context_parent_id) === contextId),
    ) ?? null
  );
}

/** True when `lastChanged` falls within Home Assistant's recorder retention window. */
export function withinRecorderWindow(lastChanged: string, now: Date, windowMs = RECORDER_WINDOW_MS): boolean {
  const ms = Date.parse(lastChanged);
  if (!Number.isFinite(ms)) return false;
  const age = now.getTime() - ms;
  return age >= -LOGBOOK_PAD_MS && age <= windowMs;
}

/** In-memory cache of Home Assistant `logbook/get_events` lookups keyed by `(sourceId, entityId, lastChanged)`. */
export class LogbookCauseCache {
  readonly #entries = new Map<string, { entries: HaLogbookEntry[]; at: number }>();

  get(key: string, nowMs: number): HaLogbookEntry[] | null {
    const hit = this.#entries.get(key);
    if (!hit) return null;
    if (nowMs - hit.at > CACHE_TTL_MS) {
      this.#entries.delete(key);
      return null;
    }
    return hit.entries;
  }

  set(key: string, entries: HaLogbookEntry[], nowMs: number): void {
    if (this.#entries.size >= CACHE_MAX) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.set(key, { entries, at: nowMs });
  }

  clear(): void {
    this.#entries.clear();
  }
}
