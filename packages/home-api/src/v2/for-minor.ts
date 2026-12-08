/**
 * Answers and live messages as an asker at an older minor of Home API 2 may hear them. The Home box makes each at its
 * own minor and passes it through these with the asker's: a field or a word a newer minor added never reaches an asker
 * below it. From 2.1 that means an asker at 2.0 hears nothing of rules and scenes: no scene buttons on a room page or a
 * Room widget, no `lastSet` or `overridden` whose doer is the Home box itself (`system`), no `rules` or `scenes` in a
 * `changed` message and no `rule_ran`. Its calls stay `unknown_call` below 2.1 (`readCall`).
 */

import type { HomeCallName, HomeCallOutput } from './calls.js';
import type { HomeLiveMessage } from './live.js';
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

/** An answer's output as an asker at `minor` of major 2 may hear it. Unchanged for an asker at 2.1 or later. */
export function answerForMinor<N extends HomeCallName>(
  call: N,
  output: HomeCallOutput<N>,
  minor: number,
): HomeCallOutput<N> {
  if (minor >= HOME_RULES_MINOR) return output;
  const scenesHere = call === 'room' || (call === 'widget' && (output as { view?: string }).view === 'room');
  return without21(output as Json, scenesHere) as HomeCallOutput<N>;
}

/** A live message as an asker at `minor` of major 2 may hear it; null when it shouldn't hear it at all. */
export function liveForMinor(message: HomeLiveMessage, minor: number): HomeLiveMessage | null {
  if (minor >= HOME_RULES_MINOR) return message;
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
