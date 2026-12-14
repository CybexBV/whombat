/**
 * Home API 2.16: what `move.ai.decide` made, and which suggestions waited because they are safety items now (Whombat
 * home.md HOM-269).
 *
 * The dashboard an accept saved: `MoveAiDecided.dashboards` gives, for each dashboard suggestion in `applied`, the id of
 * the dashboard it saved while the Home box keeps it and the asker may open it, so the apps offer “Open it” and “Make it
 * my start”.
 *
 * Why an accept didn't go through. A safety suggestion is the owner's, accepted on a call of its own (HOM-253), and the
 * Home box works the mark out again from what Home has now, also after each suggestion the same call applied. Below
 * 2.16 such a suggestion made the call fail: `not_allowed` (`owner`) to an admin and `invalid_input` at `accept` to the
 * owner, with nothing decided when one named was a safety item from the start, or with what the call applied before it
 * still applied. The apps couldn't tell that from any other failure. From 2.16 a safety item never makes the call fail:
 * `MoveAiDecided.safety` lists each suggestion the call named in `accept`, or took for `acceptAllSafe`, that is a safety
 * item now and that this call may not accept (an admin's call, or the owner's beside another accept or with Accept
 * all). Each stays proposed; the apps say it is a safety item now, the owner accepts it on its own, and an admin sees
 * that it needs the owner. The call decides as before: nothing when one it named in `accept` was a safety item before
 * anything was decided, and otherwise the rest; `applied`, `declined` and `stale` say what.
 *
 * An asker below 2.16 hears neither list, and an answer that lists `safety` reaches it as the refusal it got before
 * (`moveAiDecideRefusalForMinor`); what the call decided stays decided, and `changed` tells its app.
 */

/** The minor of major 2 whose `move.ai.decide` answers the dashboards it saved and the suggestions now safety items. */
export const HOME_MOVE_AI_OUTCOMES_MINOR = 16;
