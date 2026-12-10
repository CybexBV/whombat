/**
 * Answers and live messages as an asker at an older minor of Home API 2 may hear them. The Home box makes each at its
 * own minor and passes it through these with the asker's: a field or a word a newer minor added never reaches an asker
 * below it. From 2.1 that means an asker at 2.0 hears nothing of rules and scenes: no scene buttons on a room page or a
 * Room widget, no `lastSet` or `overridden` whose doer is the Home box itself (`system`), no `rules` or `scenes` in a
 * `changed` message and no `rule_ran`. Its calls stay `unknown_call` below 2.1 (`readCall`). From 2.4 an asker at 2.3 or
 * below hears nothing of the move from Home Assistant: no `migration` card on the overview, no pause `reason` (on
 * `pause`, `pause.set`, the overview and the `control` message), no shadow day's `matched` or `readings`, no `automations` on Bring in's preview, and no
 * `migration` in a `changed` message. From 2.7 an asker at 2.6 or below hears no `remote_help` in a `changed` message;
 * remote help's calls are only its own, so no older answer changes.
 */

import type { HomeCallName, HomeCallOutput } from './calls.js';
import { HOME_DISCOVERY_MINOR } from './discovery.js';
import type { HomeLiveMessage } from './live.js';
import { HOME_MIGRATION_MINOR } from './migration.js';
import { HOME_REMOTE_HELP_MINOR } from './remote-help.js';
import { HOME_RULES_MINOR } from './rules.js';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const bySystem = (v: Json | undefined): boolean =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  typeof v.by === 'object' &&
  v.by !== null &&
  !Array.isArray(v.by) &&
  v.by.who === 'system';

/**
 * A copy without what 2.1 added, however deep: `lastSet` and `overridden` set by the Home box itself, and `scenes` where
 * `scenesAt` says (a room page's top level, a Room widget's view).
 */
function without21(value: Json, scenesHere: boolean): Json {
  if (Array.isArray(value)) return value.map((v) => without21(v, false));
  if (typeof value !== 'object' || value === null) return value;
  const out: { [key: string]: Json } = {};
  for (const [key, v] of Object.entries(value)) {
    if ((key === 'lastSet' || key === 'overridden') && bySystem(v)) continue;
    if (key === 'scenes' && scenesHere) continue;
    out[key] = without21(v, false);
  }
  return out;
}

type JsonObject = { [key: string]: Json };
const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** An object without the keys named. */
function omit(value: Json | undefined, keys: readonly string[]): Json | undefined {
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

/** A copy without what 2.4 added to the answers of calls older than it. */
function without24(call: HomeCallName, value: Json): Json {
  if (!isObject(value)) return value;
  switch (call) {
    case 'pause':
    case 'pause.set':
      return omit(value, ['reason']) as Json;
    case 'overview': {
      const out = omit(value, ['migration']) as JsonObject;
      return out.pause === undefined ? out : { ...out, pause: omit(out.pause, ['reason']) as Json };
    }
    case 'shadow.week':
      return Array.isArray(value.days)
        ? { ...value, days: value.days.map((d) => omit(d, ['matched', 'readings']) as Json) }
        : value;
    case 'import.preview':
      return omit(value, ['automations']) as Json;
    default:
      return value;
  }
}

/** A copy without what 2.6 added to the answers of calls older than it. */
function without26(call: HomeCallName, value: Json): Json {
  if (!isObject(value)) return value;
  switch (call) {
    case 'devices':
      return Array.isArray(value.rows)
        ? { ...value, rows: value.rows.map((r) => omit(r, ['brand']) as Json) }
        : value;
    case 'device':
      return isObject(value.device) ? { ...value, device: omit(value.device, ['brand']) as Json } : value;
    case 'room':
      return Array.isArray(value.groups)
        ? {
            ...value,
            groups: value.groups.map((g) =>
              isObject(g) && Array.isArray(g.devices)
                ? { ...g, devices: g.devices.map((d) => omit(d, ['brand']) as Json) }
                : g,
            ),
          }
        : value;
    case 'sources':
    case 'sources.set': {
      const next: JsonObject = { ...value };
      if (Array.isArray(value.state)) {
        next.state = value.state.map((s) => omit(s, ['brand']) as Json);
      }
      if (isObject(value.settings)) {
        const settings: JsonObject = { ...value.settings };
        if (isObject(settings.victron)) {
          settings.victron = omit(settings.victron, ['vebusUnit']) as Json;
        }
        if (isObject(settings.shelly) && Array.isArray(settings.shelly.devices)) {
          settings.shelly = {
            ...settings.shelly,
            devices: settings.shelly.devices.map((d) => {
              const stripped = omit(d, ['id', 'auth']);
              if (isObject(stripped) && stripped.generation === 4) {
                return { ...stripped, generation: 3 };
              }
              return stripped as Json;
            }),
          };
        }
        next.settings = settings;
      }
      return next;
    }
    default:
      return value;
  }
}

/** An answer's output as an asker at `minor` of major 2 may hear it. Unchanged for an asker at 2.6 or later. */
export function answerForMinor<N extends HomeCallName>(
  call: N,
  output: HomeCallOutput<N>,
  minor: number,
): HomeCallOutput<N> {
  if (minor >= HOME_DISCOVERY_MINOR) return output;
  const before26 = without26(call, output as Json);
  if (minor >= HOME_MIGRATION_MINOR) return before26 as HomeCallOutput<N>;
  const before24 = without24(call, before26);
  if (minor >= HOME_RULES_MINOR) return before24 as HomeCallOutput<N>;
  const scenesHere = call === 'room' || (call === 'widget' && (output as { view?: string }).view === 'room');
  return without21(before24, scenesHere) as HomeCallOutput<N>;
}

/** A live message as an asker at `minor` of major 2 may hear it; null when it shouldn't hear it at all. */
export function liveForMinor(message: HomeLiveMessage, minor: number): HomeLiveMessage | null {
  if (minor >= HOME_REMOTE_HELP_MINOR) return message;
  const before27 = without27Live(message);
  if (before27 === null || minor >= HOME_DISCOVERY_MINOR) return before27;
  const before26 = without26Live(before27);
  if (before26 === null || minor >= HOME_MIGRATION_MINOR) return before26;
  const before24 = without24Live(before26);
  if (before24 === null || minor >= HOME_RULES_MINOR) return before24;
  return without21Live(before24);
}

/** A live message without what 2.7 added; null when nothing is left of it. */
function without27Live(message: HomeLiveMessage): HomeLiveMessage | null {
  if (message.kind !== 'changed') return message;
  const what = message.what.filter((w) => w !== 'remote_help');
  return what.length > 0 ? { ...message, what } : null;
}

/** A live message without what 2.6 added; null when nothing is left of it. */
function without26Live(message: HomeLiveMessage): HomeLiveMessage | null {
  if (message.kind !== 'changed') return message;
  const what = message.what.filter((w) => w !== 'discovery');
  return what.length > 0 ? { ...message, what } : null;
}

/** A live message without what 2.4 added; null when nothing is left of it. */
function without24Live(message: HomeLiveMessage): HomeLiveMessage | null {
  switch (message.kind) {
    case 'control':
      return omit(message as Json, ['reason']) as HomeLiveMessage;
    case 'changed': {
      const what = message.what.filter((w) => w !== 'migration');
      return what.length > 0 ? { ...message, what } : null;
    }
    default:
      return message;
  }
}

/** A live message without what 2.1 added; null when nothing is left of it. */
function without21Live(message: HomeLiveMessage): HomeLiveMessage | null {
  switch (message.kind) {
    case 'rule_ran':
      return null;
    case 'changed': {
      const what = message.what.filter((w) => w !== 'rules' && w !== 'scenes');
      return what.length > 0 ? { ...message, what } : null;
    }
    case 'values':
      return without21(message as Json, false) as HomeLiveMessage;
    default:
      return message;
  }
}
