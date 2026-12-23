/**
 * Answers and live messages as an asker at an older minor of Home API 2 may hear them. The Home box makes each at its
 * own minor and passes it through these with the asker's: a field or a word a newer minor added never reaches an asker
 * below it. From 2.1 that means an asker at 2.0 hears nothing of rules and scenes: no scene buttons on a room page or a
 * Room widget, no `lastSet` or `overridden` whose doer is the Home box itself (`system`), no `rules` or `scenes` in a
 * `changed` message and no `rule_ran`. Its calls stay `unknown_call` below 2.1 (`readCall`). From 2.4 an asker at 2.3 or
 * below hears nothing of the move from Home Assistant: no `migration` card on the overview, no pause `reason` (on
 * `pause`, `pause.set`, the overview and the `control` message), no shadow day's `matched` or `readings`, no `automations` on Bring in's preview, and no
 * `migration` in a `changed` message. From 2.7 an asker at 2.6 or below hears no `remote_help` in a `changed` message;
 * remote help's calls are only its own, so no older answer changes. From 2.8 an asker at 2.7 or below hears nothing of
 * the new makers (`zigbee`, `hue`, `matter`, `homewizard`, `p1`), new units (`K`, `m³`), `colour` readings/ranges,
 * device `health` or `voice` exposure, Shelly channels past 4, new discovery needs/problems, energy `sources`/`period`
 * bars, ranged `history` fields, 2.8's live messages (`zigbee_permit_join`, `zigbee_joined`, `zigbee_left`,
 * `matter_commissioning`, `health`/`voice`/`mode`/`presence`/`favourites`/`notify` in `changed`), `notified` on
 * `RuleRun`, `mode`/`presence` triggers or conditions, `mode`/`notify` or colour `set` steps in rules, colour `sets`
 * in scenes, 2.8 readings in rule runs and `scenes.apply` (kept valid for 2.7 while `ruleEditRefusal` prevents an
 * older app from overwriting a 2.8 rule), or `person_gone` problems. From 2.9 an asker at 2.8 or below hears nothing of
 * device connectors: no device whose maker is `connector` (anywhere a device or a maker is listed; a found device a
 * connector reads is `unsupported`, with no maker), no `connector` on a device row, no found device's `support`, no
 * item found by `ssdp`, `dhcp` or `usb`, no discovery page's `next`, none
 * of 2.9's live messages (`connector_build`, `connector_setup`) and no `connectors` or `builder` in `changed`. The
 * Home box answers such an asker's `device` call for a connector's device with `not_found` itself. From 2.14 an asker
 * at 2.13 or below hears no rule row's `editable`, `check` or `group`, no `move_ai` message, no `dashboards` or
 * `move_ai` in `changed`, and 2.14's errors as `unsupported_version` (`errorForMinor`): a rule it couldn't edit
 * without losing part of it, or take over before its check, stays as it is. From 2.15 an asker at 2.14 hears no
 * `dashboard` answer's `page`, a dashboard summary of at most 32 pages, and no dashboard the AI move suggests past
 * 2.14's limits on a whole dashboard; the Home box answers its `dashboard` whole, or `too_big` for a dashboard past
 * those limits, and brings in within them. From 2.16 an asker at 2.15 or below hears a `dashboards` list of at most 16
 * (its own personal ones and its start kept), no “All off” chip, no light row's `control` or `level`, no `floors` and no
 * missing floor in a `dashboard` answer, at most 48 lights listed, no suggestion of the AI move whose dashboard it
 * couldn't read (`dashboardFitsBefore216`), and no `dashboards` or `safety` in `move.ai.decide`'s answer, which
 * reaches it as the refusal it had when `safety` names any (`moveAiDecideRefusalForMinor`). The Home box answers its
 * `dashboard` as 2.15 resolved it, or `too_big` for a dashboard it couldn't read, brings in within 2.15's rules, and
 * refuses its save over a dashboard that holds what 2.15 can't say (`dashboardSaveRefusalForMinor`). From 2.17 an
 * asker at 2.16 or below hears a step of a run that a scene from Home Assistant may not set as refused `read_only`,
 * never `not_for_scenes`. From 2.22 an asker at 2.21 or below hears no `recommended` on `ha.dashboards`, no `sources` on
 * Bring in's preview and no `start` on `dashboards.bringIn`'s answer. From 2.28 an asker at 2.27 or below hears no
 * `accepted` on `rules.save`, `rules.switch` or `scenes.save`, no `operations` on Bring in's preview or commit, and no
 * `operation` on an error (`errorForMinor`): a save or switch an operation refuses reaches it as `invalid_input`,
 * `not_controllable` or `expired`, as it did before 2.28. From 2.30 an asker at 2.29 or below hears an incident alert as
 * its plain message, no `alert_answer` trigger, a run an answer started as a program's (`alert_answered`), the nearest
 * older reason for a run's message and no duplicate, and no quiet hours (`incident-for-minor.ts`); such a rule says
 * `editable: false` and can't be saved over. From 2.31 an asker at 2.30 or below reads the workshop's event sources
 * without camera rows (`withoutCameraSources`); the camera calls themselves are unknown to it. From 2.32 an asker at
 * 2.31 or below hears a rule's `time` condition without months and a whole day as ending at 23:59, a `set` step
 * without its fade and floor, a template and its review without their manual override, a season that was a reason as
 * none, and a review's new option problems as `unknown_option` (`lighting-for-minor.ts`); such a rule says
 * `editable: false` and can't be saved over, and `rules.lighting` is unknown to it. From 2.35 an asker at 2.34 or
 * below hears a rule's steps without its media steps, a list left empty as one wait of a second and an until of media
 * steps only as none (`media-for-minor.ts`); such a rule says `editable: false` and can't be saved over, and the media,
 * online account and maintenance review calls are unknown to it. From 2.37 an asker at 2.36 or below hears no rule
 * row's `burst` (`without237`); `equipment.review` is unknown to it. From 2.40 an asker at 2.39 or below hears a scene
 * without its media steps, no scene of media steps only and no press's media outcomes (`media-scene-for-minor.ts`);
 * the Home box refuses its edit of such a scene and applies only the values it can show. Below 2.41 a camera row
 * has no live view and `cameras.live` is unknown. Below 2.42 an account
 * provider's sign-in remains `not_offered` and the owner cannot call `online.signIn`. Below 2.43 a water setup
 * page with a flow switch is refused (`waterFlowSetupRefusal`, `waterFlowAnswerRefusal`). An older app would
 * otherwise let a person save the flow switch as a valve position switch.
 */

import { HOME_ACCESS_MINOR } from '../access-words.js';
import { HISTORY_POINTS_MAX } from '../calls.js';
import { MAKERS_BEFORE_2_8, UNITS_BEFORE_2_8 } from '../common.js';
import type { HomeApiVersion } from '../version.js';
import { withoutAccess } from './access-for-minor.js';
import { runBefore259, withoutAlarmParts } from './alarm-for-minor.js';
import { HOME_ALARM_LIVE_MINOR } from './alarm-model.js';
import { HOME_ASSISTANT_CHOICE_MINOR } from './assistant-choice.js';
import { answerBeforeBring } from './bring-for-minor.js';
import { HOME_BUILD_CANCEL_MINOR, HOME_CLIENT_CHECK_MINOR } from './builder.js';
import { HOME_BUTTONS_MINOR } from './button-steps.js';
import { liveWithoutButtonParts, withoutButtonParts } from './buttons-for-minor.js';
import type { HomeCallName, HomeCallOutput } from './calls.js';
import { HOME_CAMERA_LIVE_MINOR, withoutCameraLive } from './camera-live.js';
import { HOME_CAMERAS_MINOR } from './cameras.js';
import { HOME_BRING_MINOR, HOME_SOURCES_SETUP_MINOR } from './connections-setup.js';
import { HOME_CONNECTOR_ADDRESS_MINOR } from './connector-address.js';
import { connectorsBeforeAddress, directoryBeforeAddress } from './connector-address-for-minor.js';
import { HOME_CONNECTOR_REPAIR_MINOR } from './connector-repair.js';
import { type Build, HOME_CONNECTOR_SETUP_MINOR, HOME_CONNECTORS_MINOR } from './connectors.js';
import { DASHBOARD_PAGE_LIGHTS_MAX_2_15, HOME_DASHBOARD_LIGHTS_MINOR } from './dashboard-lights.js';
import { HOME_DASHBOARD_PAGES_MINOR } from './dashboard-pages.js';
import {
  DASHBOARD_WHOLE_PAGES_MAX,
  type DashboardPage,
  type DashboardsList,
  dashboardFitsBefore216,
  dashboardFitsWhole,
  dashboardNeedsAccess,
  dashboardNeedsLayout,
  dashboardNeedsWidgets,
  dashboardPagesBefore216,
  HOME_DASHBOARD_LAYOUT_MINOR,
  HOME_DASHBOARD_WIDGETS_MINOR,
  HOME_DASHBOARDS_MAX,
  HOME_DASHBOARDS_MINOR,
} from './dashboards.js';
import { HOME_DISCOVERY_MINOR } from './discovery.js';
import { type EnergyPricesOutput, energyPriceHighlights } from './energy-prices.js';
import { HOME_ENERGY_PROVIDERS_MINOR } from './energy-providers.js';
import { HOME_EQUIPMENT_MINOR } from './equipment-review.js';
import type { HomeError } from './errors.js';
import { HOME_DEVICE_WIFI_MINOR } from './health.js';
import { liveWithoutIncidentParts, withoutIncidentParts } from './incident-for-minor.js';
import { HOME_INCIDENT_ALERTS_MINOR } from './incident-steps.js';
import { HOME_LIGHTING_MINOR } from './light-steps.js';
import {
  lightingErrorBefore232,
  liveWithoutLightingParts,
  withoutLightingParts,
} from './lighting-for-minor.js';
import { CHANGED_WHAT_2_12, CHANGED_WHAT_2_13, type HomeLiveMessage } from './live.js';
import { withoutMediaParts } from './media-for-minor.js';
import { HOME_MEDIA_SCENE_MINOR } from './media-scene.js';
import { withoutSceneMedia } from './media-scene-for-minor.js';
import { HOME_MEDIA_MINOR } from './media-steps.js';
import { HOME_MIGRATION_MINOR } from './migration.js';
import { HOME_MOVE_AI_MINOR, type MoveAiDecided } from './move-ai.js';
import { HOME_MOVE_AI_OUTCOMES_MINOR } from './move-ai-outcomes.js';
import { HOME_MOVE_IN_MINOR } from './move-in.js';
import { HOME_NATIVE_CONTROL_MINOR, targetChoiceForMinor, targetsPageForMinor } from './native-control.js';
import { HOME_NOTIFY_APP_MINOR, HOME_NOTIFY_PREVIEWS_MINOR } from './notify.js';
import { HOME_ONLINE_SIGN_IN_MINOR, onlineWithoutSignIn } from './online-sign-in.js';
import { HOME_OPERATION_REVIEWS_MINOR } from './operation-reviews.js';
import type { HomeRole } from './people.js';
import { HOME_PERSONAL_DASHBOARDS_MINOR } from './personal-dashboards.js';
import { HOME_PRESENCE_LOCATION_MINOR } from './presence-location.js';
import { HOME_ARRIVAL_MINOR, HOME_PLACES_MINOR, withoutArrival } from './presence-places.js';
import { HOME_REMOTE_HELP_MINOR } from './remote-help.js';
import { HOME_RULE_CHECKS_MINOR, RULE_ROW_2_14 } from './rule-checks.js';
import {
  HOME_RULES_MINOR,
  type RuleDo,
  type RuleIf,
  type RuleWhen,
  ruleDoUses28,
  ruleIfUses28,
  ruleWhenUses28,
} from './rules.js';
import { HOME_RUN_NOT_FOR_SCENES_MINOR } from './run-not-for-scenes.js';
import { connectorsBeforeSources, directoryBeforeSources } from './sources-for-minor.js';
import { HOME_TARGETS_MINOR } from './targets.js';
import { withoutCameraSources } from './workshop-cameras.js';

const CHANGED_212 = new Set<string>(CHANGED_WHAT_2_12);
const CHANGED_213 = new Set<string>(CHANGED_WHAT_2_13);
/** What 2.59 brought: an older reader takes a `changed` only with topics it knows. */
const CHANGED_259: ReadonlySet<string> = new Set(['alarm', 'safety']);
/** Dashboards, the AI move and rule checks all came with 2.14. */
const HOME_2_14_MINOR = Math.min(HOME_DASHBOARDS_MINOR, HOME_MOVE_AI_MINOR, HOME_RULE_CHECKS_MINOR);
/** The whole list, a page's lights with their level and the “All off” chip, and decide's outcomes came with 2.16. */
const HOME_2_16_MINOR = Math.min(
  HOME_PERSONAL_DASHBOARDS_MINOR,
  HOME_DASHBOARD_LIGHTS_MINOR,
  HOME_MOVE_AI_OUTCOMES_MINOR,
);
/** The error codes only 2.14 has; `not_found` and `full` gained words of 2.14 too. */
const ERRORS_2_14 = new Set<string>(['conflict', 'rule_not_editable', 'check_needed', 'move_ai']);
const NOT_FOUND_2_14 = new Set<string>(['dashboard', 'proposal']);
const HOME_2_8_MINOR = 8;
const MAKERS_2_7 = new Set<string>(MAKERS_BEFORE_2_8);
const UNITS_2_7 = new Set<string>(UNITS_BEFORE_2_8);
const NEW_SOURCE_KEYS_2_8 = ['zigbee', 'hue', 'matter', 'homewizard', 'p1'] as const;
const NEW_DISCOVERY_NEEDS_2_8 = new Set(['press_link_button', 'enable_local_api']);
const CHANGED_28 = new Set(['health', 'voice', 'mode', 'presence', 'favourites', 'notify']);
const NEW_DISCOVERY_VIAS_2_9 = new Set(['ssdp', 'dhcp', 'usb']);
const CHANGED_29 = new Set(['connectors', 'builder']);

/** Core uses the same limit for live readings, whose public messages carry no maker. */
export function deviceMinimumMinor(maker: string): number {
  if (maker === 'connector') return HOME_CONNECTORS_MINOR;
  return MAKERS_2_7.has(maker) ? 0 : HOME_2_8_MINOR;
}

/** Whether a device with `maker` can be represented to an asker at `minor` of Home API 2. */
export function deviceVisibleForMinor(maker: string, minor: number): boolean {
  return minor >= deviceMinimumMinor(maker);
}

/**
 * Refusal for `device` / `devices.update` when the maker is newer than the asker's minor
 * (whose strict schema rejects unknown `maker` and `source.via` enum values); null when visible.
 */
export function deviceNotFoundForMinor(
  maker: string,
  minor: number,
): { code: 'not_found'; what: 'device' } | null {
  return deviceVisibleForMinor(maker, minor) ? null : { code: 'not_found', what: 'device' };
}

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

function isNew28Reading(v: Json | undefined): boolean {
  if (!isObject(v)) return false;
  if (v.kind === 'colour') return true;
  if (v.kind === 'number' && typeof v.unit === 'string' && !UNITS_2_7.has(v.unit)) return true;
  return false;
}

function isNew28Value(v: Json | undefined): boolean {
  return isObject(v) && (isNew28Reading(v.reading) || isNew28Reading(v.range));
}

function sanitizeValue27(v: Json): Json {
  if (!isObject(v)) return v;
  let next: JsonObject = v;
  if (isNew28Reading(next.reading)) {
    next = { ...next, reading: null };
  }
  if (isNew28Reading(next.range)) {
    next = { ...next, range: null, ...(next.writable !== undefined ? { writable: false } : {}) };
  }
  if (isObject(next.lastSet) && isNew28Reading(next.lastSet.wanted)) {
    next = { ...next, lastSet: null };
  }
  return next;
}

function sanitizeRow27(row: Json): Json {
  if (!isObject(row)) return row;
  const out = omit(row, ['health', 'voice']) as JsonObject;
  if (out.main !== undefined && out.main !== null) {
    out.main = sanitizeValue27(out.main);
  }
  if (Array.isArray(out.more)) {
    out.more = out.more.filter((v) => !isNew28Value(v)).map(sanitizeValue27);
  }
  return out;
}

function sanitizeFacts27(facts: Json[]): Json[] {
  return facts.filter((f) => !(isObject(f) && f.fact === 'stands_out' && isNew28Reading(f.reading)));
}

function sanitizeDifference27(diff: Json): Json {
  if (!isObject(diff)) return diff;
  let next: JsonObject = diff;
  if (isNew28Reading(next.home)) next = { ...next, home: null };
  if (isNew28Reading(next.homeAssistant)) next = { ...next, homeAssistant: null };
  return next;
}

function isMaker27(entry: Json): boolean {
  return !isObject(entry) || typeof entry.maker !== 'string' || MAKERS_2_7.has(entry.maker);
}

const is28When = (w: Json | undefined): boolean => isObject(w) && ruleWhenUses28(w as unknown as RuleWhen);

const is28If = (c: Json | undefined): boolean => isObject(c) && ruleIfUses28(c as unknown as RuleIf);

const is28Do = (d: Json | undefined): boolean => isObject(d) && ruleDoUses28(d as unknown as RuleDo);

const is28SceneSet = (s: Json | undefined): boolean => isObject(s) && isObject(s.value);

/** Downgrades a `RunSummary` or `RuleRun` so a 2.7 asker never sees 2.8 triggers, conditions, readings or `notified`. */
function without28RunSummary(run: Json): Json {
  if (!isObject(run)) return run;
  let next: JsonObject = 'notified' in run ? (omit(run, ['notified']) as JsonObject) : run;
  if (isObject(run.because)) {
    if (run.because.by === 'when') {
      if (is28When(run.because.when)) {
        const on = (run.because.when as JsonObject).on;
        next = {
          ...next,
          because: {
            by: 'program',
            reason: on === 'mode' ? 'mode_changed' : 'presence_changed',
            figures: [],
          },
        };
      } else if (isNew28Reading(run.because.reading)) {
        next = { ...next, because: { ...run.because, reading: null } };
      }
    } else if (run.because.by === 'program' && Array.isArray(run.because.figures)) {
      const figures = run.because.figures.filter((f) => !(isObject(f) && isNew28Reading(f.reading)));
      if (figures.length !== run.because.figures.length) {
        next = { ...next, because: { ...run.because, figures } };
      }
    }
  }
  if (isObject(run.notMet)) {
    if (is28If(run.notMet.onlyIf)) {
      next = { ...next, notMet: null };
    } else if (isNew28Reading(run.notMet.reading)) {
      next = { ...next, notMet: { ...run.notMet, reading: null } };
    }
  }
  if (Array.isArray(run.sent)) {
    const sent = run.sent.filter((s) => !(isObject(s) && isNew28Reading(s.wanted)));
    if (sent.length !== run.sent.length) {
      next = { ...next, sent };
    }
  }
  return next;
}

/** Downgrades a `RuleBody` so a 2.7 asker parses it cleanly without seeing 2.8 triggers, conditions or steps. */
function without28RuleBody(body: Json): Json {
  if (!isObject(body) || body.kind !== 'steps') return body;
  const when = Array.isArray(body.when) ? body.when : [];
  const onlyIf = Array.isArray(body.onlyIf) ? body.onlyIf : [];
  const steps = Array.isArray(body.do) ? body.do : [];
  const until = isObject(body.until) ? body.until : null;
  const untilUses28 =
    until !== null &&
    (is28When(until.when) || (Array.isArray(until.do) && until.do.some((step) => is28Do(step))));
  if (!when.some(is28When) && !onlyIf.some(is28If) && !steps.some(is28Do) && !untilUses28) {
    return body;
  }
  const safeWhen = when.filter((w) => !is28When(w));
  const safeOnlyIf: Json[] = [];
  for (const cond of onlyIf) {
    if (!is28If(cond)) {
      safeOnlyIf.push(cond);
    } else if (isObject(cond) && cond.if === 'any' && Array.isArray(cond.of)) {
      const inner = cond.of.filter((c) => !is28If(c));
      if (inner.length >= 2) safeOnlyIf.push({ if: 'any', of: inner });
      else if (inner.length === 1 && inner[0] !== undefined) safeOnlyIf.push(inner[0]);
    }
  }
  const safeDo = steps.filter((d) => !is28Do(d));
  return {
    ...body,
    when: safeWhen.length > 0 ? safeWhen : [{ on: 'start' }],
    onlyIf: safeOnlyIf,
    do: safeDo.length > 0 ? safeDo : [{ do: 'wait', seconds: 1 }],
    until: untilUses28 ? null : (body.until ?? null),
  };
}

function without28RuleRow(row: Json): Json {
  if (!isObject(row)) return row;
  let next: JsonObject = row;
  if (isObject(row.lastRun)) {
    const lastRun = without28RunSummary(row.lastRun);
    if (lastRun !== row.lastRun) next = { ...next, lastRun };
  }
  if (isObject(row.problem) && row.problem.problem === 'person_gone') {
    next = { ...next, problem: null };
  }
  return next;
}

function without28RuleDetail(detail: Json): Json {
  if (!isObject(detail)) return detail;
  const row = without28RuleRow(detail) as JsonObject;
  const body = detail.body !== undefined ? without28RuleBody(detail.body) : undefined;
  const runs = Array.isArray(detail.runs) ? detail.runs.map(without28RunSummary) : detail.runs;
  return { ...row, ...(body !== undefined ? { body } : {}), ...(runs !== undefined ? { runs } : {}) };
}

/**
 * Strips 2.8 colour entries from `sets`. When none remain: returns `null` for a scene list (so the scene is left out),
 * or keeps the first entry's device and control with `'unsupported'` (a valid 2.7 `StateWord`) for `scenes.save` and
 * `scenes.draft` so `SceneSets`'s non-empty contract still holds.
 */
function sanitizeSceneSets27(sets: Json[], fallback: boolean): Json[] | null {
  if (!sets.some(is28SceneSet)) return sets;
  const safe = sets.filter((s) => !is28SceneSet(s));
  if (safe.length > 0) return safe;
  if (!fallback) return null;
  const first = sets[0];
  if (isObject(first) && typeof first.device === 'string' && typeof first.control === 'string') {
    return [{ device: first.device, control: first.control, value: 'unsupported' }];
  }
  return safe;
}

function without28Scene(scene: Json, fallback: boolean): Json | null {
  if (!isObject(scene)) return scene;
  let next: JsonObject = scene;
  if (Array.isArray(scene.sets)) {
    const sets = sanitizeSceneSets27(scene.sets, fallback);
    if (sets === null) return null;
    if (sets !== scene.sets) next = { ...next, sets };
  }
  if (isObject(scene.problem) && scene.problem.problem === 'person_gone') {
    next = { ...next, problem: null };
  }
  return next;
}

/**
 * A copy without what 2.9 added, however deep: every listed entry whose maker is `connector` (a device row, a maker's
 * count, a maker in a `makers` list), and `connector` beside any `maker`.
 */
function withoutConnectorMaker(value: Json): Json {
  if (Array.isArray(value)) {
    return value
      .filter((entry) => !(isObject(entry) && entry.maker === 'connector'))
      .map((entry) => withoutConnectorMaker(entry));
  }
  if (!isObject(value)) return value;
  const out: JsonObject = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'connector' && 'maker' in value) continue;
    out[key] =
      key === 'makers' && Array.isArray(entry)
        ? withoutConnectorMaker(entry.filter((m) => m !== 'connector'))
        : withoutConnectorMaker(entry);
  }
  return out;
}

/** A copy without what 2.9 added to the answers of calls older than it. */
function without29(call: HomeCallName, value: Json): Json {
  if (!isObject(value)) return value;
  switch (call) {
    case 'room': {
      const out = withoutConnectorMaker(value) as JsonObject;
      if (Array.isArray(out.groups)) {
        out.groups = out.groups.filter(
          (g) => !(isObject(g) && Array.isArray(g.devices) && g.devices.length === 0),
        );
      }
      return out;
    }
    case 'discovery.addManual':
      return isObject(value.device) && value.device.maker === 'connector'
        ? { ...value, device: null }
        : withoutConnectorMaker(value);
    case 'discovery':
    case 'discovery.scan': {
      const out = omit(value, ['next']) as JsonObject;
      if (Array.isArray(out.items)) {
        out.items = out.items
          .filter(
            (item) =>
              !(isObject(item) && typeof item.via === 'string' && NEW_DISCOVERY_VIAS_2_9.has(item.via)),
          )
          .map((item) => {
            if (!isObject(item)) return item;
            const next = omit(item, ['support']) as JsonObject;
            // 2.8 has no `connector` maker: a found device a connector reads is one Home can't read, as 2.8 knew it.
            return next.maker === 'connector' ? { ...next, maker: null, category: 'unsupported' } : next;
          });
      }
      return out;
    }
    default:
      return withoutConnectorMaker(value);
  }
}

/** A copy without what 2.8 added to the answers of calls older than it. */
function without28(call: HomeCallName, value: Json): Json {
  if (!isObject(value)) return value;
  switch (call) {
    case 'overview': {
      const out = omit(value, ['health']) as JsonObject;
      if (isObject(out.noRoom) && Array.isArray(out.noRoom.kinds)) {
        out.noRoom = { ...out.noRoom, kinds: out.noRoom.kinds.filter(isMaker27) };
      }
      if (Array.isArray(out.floors)) {
        out.floors = out.floors.map((floor) =>
          isObject(floor) && Array.isArray(floor.rooms)
            ? {
                ...floor,
                rooms: floor.rooms.map((room) =>
                  isObject(room) && Array.isArray(room.facts)
                    ? { ...room, facts: sanitizeFacts27(room.facts) }
                    : room,
                ),
              }
            : floor,
        );
      }
      return out;
    }
    case 'room': {
      const out: JsonObject = { ...value };
      if (isObject(out.room) && Array.isArray(out.room.facts)) {
        out.room = { ...out.room, facts: sanitizeFacts27(out.room.facts) };
      }
      if (Array.isArray(out.groups)) {
        out.groups = out.groups
          .map((g) =>
            isObject(g) && Array.isArray(g.devices)
              ? { ...g, devices: g.devices.filter(isMaker27).map(sanitizeRow27) }
              : g,
          )
          .filter((g) => !(isObject(g) && Array.isArray(g.devices) && g.devices.length === 0));
      }
      return out;
    }
    case 'devices': {
      const out: JsonObject = { ...value };
      if (Array.isArray(out.rows)) {
        out.rows = out.rows.filter(isMaker27).map(sanitizeRow27);
      }
      if (isObject(out.counts) && Array.isArray(out.counts.makers)) {
        let droppedCount = 0;
        const keptMakers: Json[] = [];
        for (const m of out.counts.makers) {
          if (isMaker27(m)) {
            keptMakers.push(m);
          } else if (isObject(m) && typeof m.count === 'number') {
            droppedCount += m.count;
          }
        }
        const all =
          typeof out.counts.all === 'number' && droppedCount > 0
            ? Math.max(0, out.counts.all - droppedCount)
            : out.counts.all;
        out.counts = { ...out.counts, ...(all !== undefined ? { all } : {}), makers: keptMakers };
      }
      return out;
    }
    case 'device': {
      const out = omit(value, ['health']) as JsonObject;
      if (isObject(out.device)) {
        out.device = sanitizeRow27(out.device);
      }
      if (Array.isArray(out.values)) {
        const compatible = out.values.filter((v) => !isNew28Value(v)).map(sanitizeValue27);
        out.values = compatible.length > 0 ? compatible : out.values.map(sanitizeValue27);
      }
      if (
        isObject(out.source) &&
        out.source.via === 'shelly' &&
        isObject(out.source.sends) &&
        Array.isArray(out.source.sends.channels) &&
        out.source.sends.channels.length > 4
      ) {
        out.source = {
          ...out.source,
          sends: { ...out.source.sends, channels: out.source.sends.channels.slice(0, 4) },
        };
      }
      return out;
    }
    case 'devices.update':
      return isObject(value.device) ? { ...value, device: sanitizeRow27(value.device) } : value;
    case 'discovery':
    case 'discovery.scan': {
      if (!Array.isArray(value.items)) return value;
      return {
        ...value,
        items: value.items.map((item) => {
          if (!isObject(item)) return item;
          let next: JsonObject = item;
          if (typeof next.maker === 'string' && !MAKERS_2_7.has(next.maker)) {
            next = { ...next, maker: null, category: 'unsupported' };
          }
          if (typeof next.needs === 'string' && NEW_DISCOVERY_NEEDS_2_8.has(next.needs)) {
            next = {
              ...next,
              needs: null,
              ...(next.state === 'needs_step' ? { state: 'new' } : {}),
            };
          }
          return next;
        }),
      };
    }
    case 'discovery.add': {
      const out: JsonObject = { ...value };
      if (Array.isArray(out.added)) {
        out.added = out.added.filter(isMaker27).map(sanitizeRow27);
      }
      if (Array.isArray(out.needsAttention)) {
        out.needsAttention = out.needsAttention.filter(
          (a) => !(isObject(a) && typeof a.need === 'string' && NEW_DISCOVERY_NEEDS_2_8.has(a.need)),
        );
      }
      return out;
    }
    case 'discovery.addManual': {
      let out: JsonObject = value;
      if (out.problem === 'local_api_disabled') {
        out = { ...out, problem: 'unreachable' };
      }
      if (isObject(out.device)) {
        out = {
          ...out,
          device: isMaker27(out.device) ? sanitizeRow27(out.device) : null,
        };
      }
      return out;
    }
    case 'sources':
    case 'sources.set': {
      const out: JsonObject = { ...value };
      if (isObject(out.settings)) {
        out.settings = omit(out.settings, NEW_SOURCE_KEYS_2_8) as Json;
      }
      if (Array.isArray(out.state)) {
        out.state = out.state.filter(isMaker27);
      }
      return out;
    }
    case 'energy': {
      const out = omit(value, ['sources', 'period']) as JsonObject;
      if (Array.isArray(out.readEvery)) {
        out.readEvery = out.readEvery.filter(isMaker27);
      }
      return out;
    }
    case 'history': {
      const out = omit(value, ['range', 'tier', 'to']) as JsonObject;
      if (Array.isArray(out.series)) {
        const cleaned = out.series
          .filter((s) => !(isObject(s) && typeof s.unit === 'string' && !UNITS_2_7.has(s.unit)))
          .map((s) => {
            if (!isObject(s)) return s;
            const stripped = omit(s, ['min', 'max']) as JsonObject;
            if (Array.isArray(stripped.home) && stripped.home.length > HISTORY_POINTS_MAX) {
              stripped.home = stripped.home.slice(0, HISTORY_POINTS_MAX);
            }
            if (Array.isArray(stripped.homeAssistant) && stripped.homeAssistant.length > HISTORY_POINTS_MAX) {
              stripped.homeAssistant = stripped.homeAssistant.slice(0, HISTORY_POINTS_MAX);
            }
            return stripped;
          });
        if (cleaned.length > 0) {
          out.series = cleaned;
        } else {
          out.series = out.series.filter(isObject).map((s) => ({
            value: s.value ?? 'unknown.value',
            unit: '%',
            home: [],
            homeAssistant: null,
          }));
        }
      }
      return out;
    }
    case 'settings':
      return Array.isArray(value.reads) ? { ...value, reads: value.reads.filter(isMaker27) } : value;
    case 'compare':
      return Array.isArray(value.differences)
        ? { ...value, differences: value.differences.filter(isMaker27).map(sanitizeDifference27) }
        : value;
    case 'compare.homeIsRight':
      return isObject(value.difference)
        ? { ...value, difference: sanitizeDifference27(value.difference) }
        : value;
    case 'compare.mapping':
      return Array.isArray(value.rows) ? { ...value, rows: value.rows.filter(isMaker27) } : value;
    case 'shadow.check':
      return Array.isArray(value.makers) ? { ...value, makers: value.makers.filter(isMaker27) } : value;
    case 'shadow.week': {
      const out: JsonObject = { ...value };
      if (Array.isArray(out.days)) {
        out.days = out.days.map((d) =>
          isObject(d) && Array.isArray(d.makers)
            ? { ...d, makers: d.makers.filter((m) => typeof m === 'string' && MAKERS_2_7.has(m)) }
            : d,
        );
      }
      if (isObject(out.needs) && Array.isArray(out.needs.makers)) {
        out.needs = {
          ...out.needs,
          makers: out.needs.makers.filter((m) => typeof m === 'string' && MAKERS_2_7.has(m)),
        };
      }
      return out;
    }
    case 'import.preview':
      return Array.isArray(value.makers) ? { ...value, makers: value.makers.filter(isMaker27) } : value;
    case 'control':
      return isNew28Reading(value.reading) ? { ...value, reading: null } : value;
    case 'rules':
      return Array.isArray(value.rules) ? { ...value, rules: value.rules.map(without28RuleRow) } : value;
    case 'rules.switch':
      return without28RuleRow(value);
    case 'rule':
    case 'rules.save':
      return without28RuleDetail(value);
    case 'rules.draft':
      return isObject(value.body) ? { ...value, body: without28RuleBody(value.body) } : value;
    case 'rules.runs':
      return Array.isArray(value.runs) ? { ...value, runs: value.runs.map(without28RunSummary) } : value;
    case 'scenes': {
      if (!Array.isArray(value.scenes)) return value;
      const kept: Json[] = [];
      let changed = false;
      for (const scene of value.scenes) {
        const next = without28Scene(scene, false);
        if (next === null) {
          changed = true;
          continue;
        }
        if (next !== scene) changed = true;
        kept.push(next);
      }
      if (!changed) return value;
      const dropped = value.scenes.length - kept.length;
      const total =
        typeof value.total === 'number' && dropped > 0 ? Math.max(0, value.total - dropped) : value.total;
      return { ...value, scenes: kept, ...(total !== undefined ? { total } : {}) };
    }
    case 'scenes.save':
    case 'scenes.draft':
      return without28Scene(value, true) ?? value;
    case 'scenes.apply': {
      if (!Array.isArray(value.values)) return value;
      const has28 = value.values.some((v) => isObject(v) && isNew28Reading(v.reading));
      if (!has28) return value;
      return {
        ...value,
        values: value.values.map((v) =>
          isObject(v) && isNew28Reading(v.reading) ? { ...v, reading: null } : v,
        ),
      };
    }
    case 'widget': {
      let next: JsonObject = value;
      if (isObject(next.setpoint) && isNew28Reading(next.setpoint.range)) {
        next = { ...next, setpoint: null };
      }
      if (Array.isArray(next.attention)) {
        const attention = next.attention.map(sanitizeValue27);
        next = { ...next, attention };
      }
      return next;
    }
    default:
      return value;
  }
}

/** A copy without what 2.14 added to a rule row: `editable`, `check` and `group`. */
function without214(call: HomeCallName, value: Json): Json {
  if (!isObject(value)) return value;
  switch (call) {
    case 'rules':
      return Array.isArray(value.rules)
        ? { ...value, rules: value.rules.map((r) => omit(r, RULE_ROW_2_14) as Json) }
        : value;
    case 'rule':
    case 'rules.save':
    case 'rules.switch':
      return omit(value, RULE_ROW_2_14) as Json;
    default:
      return value;
  }
}

/**
 * A copy without what 2.15 added: a `dashboard` answer's `page`, summaries past 2.14's 32 pages, and dashboards the AI
 * move suggests past 2.14's limits on a whole dashboard, which a 2.14 reader can't read. Such a suggestion is still
 * the run's (in its counts, and in Accept all); a newer app shows it.
 */
function without215<N extends HomeCallName>(call: N, given: HomeCallOutput<N>): HomeCallOutput<N> {
  switch (call) {
    case 'dashboard': {
      const { page, ...whole } = given as HomeCallOutput<'dashboard'>;
      return whole as HomeCallOutput<N>;
    }
    case 'dashboards': {
      const list = given as HomeCallOutput<'dashboards'>;
      return {
        ...list,
        dashboards: list.dashboards.map((d) => ({
          ...d,
          pages: Math.min(d.pages, DASHBOARD_WHOLE_PAGES_MAX),
        })),
      } as HomeCallOutput<N>;
    }
    case 'move.ai.proposals': {
      const out = given as HomeCallOutput<'move.ai.proposals'>;
      const items = out.items.filter(
        (p) => p.kind !== 'dashboard' || dashboardFitsWhole(p.payload.dashboard.pages),
      );
      return (items.length === out.items.length ? out : { ...out, items }) as HomeCallOutput<N>;
    }
    default:
      return given;
  }
}

/**
 * The `dashboards` list as 2.15 had it, at most 16: the asker's own personal ones and their start stay, and the last
 * shared ones are left out, as many as it takes; the start only while it is listed.
 */
function dashboardsListBefore216(list: DashboardsList): DashboardsList {
  if (list.dashboards.length <= HOME_DASHBOARDS_MAX) return list;
  const kept = (d: DashboardsList['dashboards'][number]) => !d.shared || d.id === list.start;
  let room = HOME_DASHBOARDS_MAX - list.dashboards.filter(kept).length;
  const dashboards = list.dashboards.filter((d) => kept(d) || room-- > 0).slice(0, HOME_DASHBOARDS_MAX);
  const start = list.start !== null && dashboards.some((d) => d.id === list.start) ? list.start : null;
  return { dashboards, start };
}

/** A dashboard as an asker below 2.16 hears it: without “All off” chips. */
function dashboardBefore216<D extends { pages: readonly DashboardPage[] }>(dashboard: D): D {
  const pages = dashboardPagesBefore216(dashboard.pages);
  return pages === dashboard.pages ? dashboard : { ...dashboard, pages };
}

/**
 * A copy without what 2.16 added, each part from its own minor: the list past 16, “All off” chips, a light row's
 * `control` and `level`, `floors`, missing floors and lights past 48 in a `dashboard` answer, the AI move's dashboard
 * suggestions such an asker couldn't read, and `move.ai.decide`'s `dashboards` and `safety`.
 */
/**
 * `rules.runs` as 2.16 says it: a step left out because a scene from Home Assistant may not set it is refused
 * `read_only`, which a 2.16 reader knows; everything else stays as it is, the same object when nothing changes.
 */
function without217<N extends HomeCallName>(call: N, given: HomeCallOutput<N>): HomeCallOutput<N> {
  if (call !== 'rules.runs') return given;
  const out = given as HomeCallOutput<'rules.runs'>;
  if (!out.runs.some((run) => run.sent.some((s) => s.refused === 'not_for_scenes'))) return given;
  const runs = out.runs.map((run) =>
    run.sent.some((s) => s.refused === 'not_for_scenes')
      ? {
          ...run,
          sent: run.sent.map((s) =>
            s.refused === 'not_for_scenes' ? { ...s, refused: 'read_only' as const } : s,
          ),
        }
      : run,
  );
  return { ...out, runs } as HomeCallOutput<N>;
}

function without216<N extends HomeCallName>(
  call: N,
  given: HomeCallOutput<N>,
  minor: number,
): HomeCallOutput<N> {
  switch (call) {
    case 'dashboards': {
      if (minor >= HOME_PERSONAL_DASHBOARDS_MINOR) return given;
      return dashboardsListBefore216(given as HomeCallOutput<'dashboards'>) as HomeCallOutput<N>;
    }
    case 'dashboard': {
      if (minor >= HOME_DASHBOARD_LIGHTS_MINOR) return given;
      const { floors: _floors, ...view } = given as HomeCallOutput<'dashboard'>;
      return {
        ...view,
        dashboard: dashboardBefore216(view.dashboard),
        lights: view.lights
          .slice(0, DASHBOARD_PAGE_LIGHTS_MAX_2_15)
          .map(({ control: _control, level: _level, ...light }) => light),
        missing: view.missing.filter((m) => m.kind !== 'floor'),
      } as HomeCallOutput<N>;
    }
    case 'dashboards.save': {
      if (minor >= HOME_DASHBOARD_LIGHTS_MINOR) return given;
      return dashboardBefore216(given as HomeCallOutput<'dashboards.save'>) as HomeCallOutput<N>;
    }
    case 'dashboards.bringIn': {
      if (minor >= HOME_DASHBOARD_LIGHTS_MINOR) return given;
      const out = given as HomeCallOutput<'dashboards.bringIn'>;
      const dashboard = dashboardBefore216(out.dashboard);
      return (dashboard === out.dashboard ? out : { ...out, dashboard }) as HomeCallOutput<N>;
    }
    case 'move.ai.proposals': {
      if (minor >= HOME_DASHBOARD_LIGHTS_MINOR) return given;
      const out = given as HomeCallOutput<'move.ai.proposals'>;
      const items = out.items.filter(
        (p) => p.kind !== 'dashboard' || dashboardFitsBefore216(p.payload.dashboard.pages),
      );
      return (items.length === out.items.length ? out : { ...out, items }) as HomeCallOutput<N>;
    }
    case 'move.ai.decide': {
      if (minor >= HOME_MOVE_AI_OUTCOMES_MINOR) return given;
      const {
        dashboards: _dashboards,
        safety: _safety,
        ...decided
      } = given as HomeCallOutput<'move.ai.decide'>;
      return decided as HomeCallOutput<N>;
    }
    default:
      return given;
  }
}

function buildBefore221({ repairs: _repairs, result, ...build }: Build): Build {
  return {
    ...build,
    result: result && { ...result, actions: result.actions.map(({ action, label }) => ({ action, label })) },
  };
}

function without221<N extends HomeCallName>(call: N, given: HomeCallOutput<N>): HomeCallOutput<N> {
  if (call === 'connectors.build.start' || call === 'connectors.build.cancel') {
    return buildBefore221(given as Build) as HomeCallOutput<N>;
  }
  if (call === 'builder.status' || call === 'builder.learning.set' || call === 'builder.signout') {
    const status = given as HomeCallOutput<'builder.status'>;
    if (status.build) return { ...status, build: buildBefore221(status.build) } as HomeCallOutput<N>;
  }
  return given;
}

/**
 * A copy without what 2.22 added to older calls' answers: `ha.dashboards`' `recommended`, Bring in's preview `sources`
 * and `dashboards.bringIn`'s `start`.
 */
function without222<N extends HomeCallName>(call: N, given: HomeCallOutput<N>): HomeCallOutput<N> {
  switch (call) {
    case 'ha.dashboards': {
      const { recommended: _recommended, ...out } = given as HomeCallOutput<'ha.dashboards'>;
      return out as HomeCallOutput<N>;
    }
    case 'import.preview': {
      const { sources: _sources, ...out } = given as HomeCallOutput<'import.preview'>;
      return out as HomeCallOutput<N>;
    }
    case 'dashboards.bringIn': {
      const { start: _start, ...out } = given as HomeCallOutput<'dashboards.bringIn'>;
      return out as HomeCallOutput<N>;
    }
    default:
      return given;
  }
}

/**
 * A copy without what 2.28 added to older calls' answers: the grant a save or switch stored (`accepted`) and the
 * operations Bring in counted (`operations`).
 */
function without228<N extends HomeCallName>(call: N, given: HomeCallOutput<N>): HomeCallOutput<N> {
  switch (call) {
    case 'rules.save':
    case 'rules.switch':
    case 'scenes.save': {
      const { accepted: _accepted, ...out } = given as HomeCallOutput<
        'rules.save' | 'rules.switch' | 'scenes.save'
      >;
      return out as HomeCallOutput<N>;
    }
    case 'import.preview':
    case 'import.commit': {
      const { operations: _operations, ...out } = given as HomeCallOutput<'import.preview' | 'import.commit'>;
      return out as HomeCallOutput<N>;
    }
    default:
      return given;
  }
}

/** A rule row without what 2.37 added (`burst`): the same object when it has none. */
function rowWithout237<R>(row: R): R {
  if (typeof row !== 'object' || row === null || !('burst' in row)) return row;
  const { burst: _burst, ...rest } = row as R & { burst?: unknown };
  return rest as R;
}

/** A copy without what 2.37 added to older calls' answers: a rule row's `burst`, wherever a rule row is answered. */
function without237<N extends HomeCallName>(call: N, given: HomeCallOutput<N>): HomeCallOutput<N> {
  switch (call) {
    case 'rules': {
      const list = given as HomeCallOutput<'rules'>;
      const rules = list.rules.map(rowWithout237);
      return (rules.some((r, i) => r !== list.rules[i]) ? { ...list, rules } : given) as HomeCallOutput<N>;
    }
    case 'rule':
    case 'rules.save':
    case 'rules.switch':
      return rowWithout237(given);
    default:
      return given;
  }
}

function without238<N extends HomeCallName>(call: N, given: HomeCallOutput<N>): HomeCallOutput<N> {
  if (call === 'dashboard') {
    const { forecast: _forecast, ...view } = given as HomeCallOutput<'dashboard'>;
    return {
      ...view,
      values: view.values.map(({ observed: _observed, fresh: _fresh, ...value }) => value),
    } as HomeCallOutput<N>;
  }
  if (call === 'move.ai.proposals') {
    const out = given as HomeCallOutput<'move.ai.proposals'>;
    return {
      ...out,
      items: out.items.filter(
        (p) => p.kind !== 'dashboard' || !dashboardNeedsWidgets(p.payload.dashboard.pages),
      ),
    } as HomeCallOutput<N>;
  }
  return given;
}

/** 2.48 can only show market prices for days whose export credit depends on the individual quarter. */
export function energyPricesForMinor(output: EnergyPricesOutput, minor: number): EnergyPricesOutput {
  if (minor >= HOME_ENERGY_PROVIDERS_MINOR || !output.days.some((day) => day.conditionalExport))
    return output;
  const days = output.days.map(({ conditionalExport, ...day }) =>
    conditionalExport
      ? {
          ...day,
          settlement: null,
          intervals: day.intervals.map((p) => ({ ...p, importPerKwh: null, exportPerKwh: null })),
        }
      : day,
  );
  // The current and next quarters can straddle midnight, as can any cheapest window.
  return { ...output, days, ...energyPriceHighlights(output.asOf, days) };
}

/** An answer's output as an asker at `minor` of major 2 may hear it. New calls are gated by readCall before dispatch. */
export function answerForMinor<N extends HomeCallName>(
  call: N,
  given: HomeCallOutput<N>,
  minor: number,
): HomeCallOutput<N> {
  if (minor < HOME_BUTTONS_MINOR) given = withoutButtonParts(call, given);
  if (minor < HOME_BRING_MINOR) given = answerBeforeBring(call, given);
  if (minor < HOME_CONNECTOR_ADDRESS_MINOR) {
    if (call === 'connectors.directory')
      given = directoryBeforeAddress(given as HomeCallOutput<'connectors.directory'>) as HomeCallOutput<N>;
    if (call === 'connectors')
      given = connectorsBeforeAddress(given as HomeCallOutput<'connectors'>) as HomeCallOutput<N>;
  }
  if (minor < HOME_SOURCES_SETUP_MINOR) {
    if (call === 'connectors.directory')
      given = directoryBeforeSources(given as HomeCallOutput<'connectors.directory'>) as HomeCallOutput<N>;
    if (call === 'connectors')
      given = connectorsBeforeSources(given as HomeCallOutput<'connectors'>) as HomeCallOutput<N>;
  }
  if (minor < HOME_ACCESS_MINOR) given = withoutAccess(call, given);
  if (minor < HOME_ALARM_LIVE_MINOR) given = withoutAlarmParts(call, given);
  if (call === 'energy.prices')
    return energyPricesForMinor(given as HomeCallOutput<'energy.prices'>, minor) as HomeCallOutput<N>;
  if (call === 'targets')
    return targetsPageForMinor(given as HomeCallOutput<'targets'>, minor) as HomeCallOutput<N>;
  if (call === 'targets.choose')
    return targetChoiceForMinor(given as HomeCallOutput<'targets.choose'>, minor) as HomeCallOutput<N>;
  if (call === 'presence' && minor < HOME_PLACES_MINOR) {
    const { places: _places, ...rest } = given as HomeCallOutput<'presence'>;
    given = rest as HomeCallOutput<N>;
  }
  if (call === 'presence.places' && minor < HOME_ARRIVAL_MINOR)
    return withoutArrival(given as HomeCallOutput<'presence.places'>) as HomeCallOutput<N>;
  if (call === 'rule' && minor < HOME_PLACES_MINOR) {
    const rule = given as HomeCallOutput<'rule'>;
    if (
      rule.body?.kind === 'steps' &&
      [...rule.body.when, ...(rule.body.until ? [rule.body.until.when] : [])].some(
        (t) => t.on === 'presence' && (t.place || t.first),
      )
    ) {
      given = {
        ...rule,
        editable: false,
        body: without28RuleBody(rule.body as unknown as Json),
      } as HomeCallOutput<N>;
    }
  }
  if (call === 'presence' && minor < HOME_PRESENCE_LOCATION_MINOR) {
    const { location: _location, liveLocation: _liveLocation, ...list } = given as HomeCallOutput<'presence'>;
    return list as HomeCallOutput<N>;
  }
  if (call === 'connectors' && minor < HOME_CONNECTOR_SETUP_MINOR) {
    const { setup: _setup, ...list } = given as HomeCallOutput<'connectors'>;
    return list as HomeCallOutput<N>;
  }
  if (call === 'notify.devices' && minor < HOME_NOTIFY_PREVIEWS_MINOR) {
    const list = given as HomeCallOutput<'notify.devices'>;
    return {
      ...list,
      devices: list.devices.map(({ app, previews: _previews, ...device }) =>
        app && minor >= HOME_NOTIFY_APP_MINOR ? { ...device, app } : device,
      ),
    } as HomeCallOutput<N>;
  }
  let before247 = given;
  if (call === 'device' && minor < HOME_DEVICE_WIFI_MINOR) {
    const { wifi: _wifi, ...page } = given as HomeCallOutput<'device'>;
    before247 = page as HomeCallOutput<N>;
  }
  if (call === 'device' && minor < HOME_ASSISTANT_CHOICE_MINOR) {
    const { assistantRule: _checked, ...page } = before247 as HomeCallOutput<'device'>;
    before247 = page as HomeCallOutput<N>;
  }
  const before242 =
    minor < HOME_ONLINE_SIGN_IN_MINOR && call === 'online'
      ? (onlineWithoutSignIn(given as HomeCallOutput<'online'>) as HomeCallOutput<N>)
      : before247;
  const before241 = minor < HOME_CAMERA_LIVE_MINOR ? withoutCameraLive(call, before242) : before242;
  const before240 = minor < HOME_MEDIA_SCENE_MINOR ? withoutSceneMedia(call, before241) : before241;
  let before239 = before240;
  if (minor < HOME_DASHBOARD_LAYOUT_MINOR) {
    if (call === 'dashboard') {
      const view = before240 as HomeCallOutput<'dashboard'>;
      before239 = {
        ...view,
        values: view.values.map(({ changed: _changed, ...v }) => v),
      } as HomeCallOutput<N>;
    } else if (call === 'move.ai.proposals') {
      const out = before240 as HomeCallOutput<'move.ai.proposals'>;
      before239 = {
        ...out,
        items: out.items.filter(
          (p) => p.kind !== 'dashboard' || !dashboardNeedsLayout(p.payload.dashboard.pages),
        ),
      } as HomeCallOutput<N>;
    }
  }
  const before238 = minor < HOME_DASHBOARD_WIDGETS_MINOR ? without238(call, before239) : before239;
  const before237 = minor < HOME_EQUIPMENT_MINOR ? without237(call, before238) : before238;
  const before235 = minor < HOME_MEDIA_MINOR ? withoutMediaParts(call, before237) : before237;
  const before232 = minor < HOME_LIGHTING_MINOR ? withoutLightingParts(call, before235) : before235;
  const before231 = minor < HOME_CAMERAS_MINOR ? withoutCameraSources(call, before232) : before232;
  const before230 = minor < HOME_INCIDENT_ALERTS_MINOR ? withoutIncidentParts(call, before231) : before231;
  const before228 = minor < HOME_OPERATION_REVIEWS_MINOR ? without228(call, before230) : before230;
  const before222 = minor < HOME_MOVE_IN_MINOR ? without222(call, before228) : before228;
  const before221 = minor < HOME_CONNECTOR_REPAIR_MINOR ? without221(call, before222) : before222;
  const before217 = minor < HOME_RUN_NOT_FOR_SCENES_MINOR ? without217(call, before221) : before221;
  const before216 = minor < HOME_2_16_MINOR ? without216(call, before217, minor) : before217;
  const before215 = minor < HOME_DASHBOARD_PAGES_MINOR ? without215(call, before216) : before216;
  const output = (
    minor < HOME_RULE_CHECKS_MINOR ? without214(call, before215 as Json) : before215
  ) as HomeCallOutput<N>;
  if (minor < HOME_TARGETS_MINOR && call === 'lights.off') {
    const { report, ...legacy } = output as HomeCallOutput<'lights.off'>;
    return legacy as HomeCallOutput<N>;
  }
  if (minor >= HOME_CLIENT_CHECK_MINOR) return output;
  if (call === 'builder.status' || call === 'builder.learning.set' || call === 'builder.signout') {
    const { canCancel, build, ...status } = output as HomeCallOutput<'builder.status'>;
    return {
      ...status,
      ...(minor >= HOME_BUILD_CANCEL_MINOR && canCancel !== undefined ? { canCancel } : {}),
      build: build?.problem === 'client_unverified' ? { ...build, problem: 'ai_unavailable' } : build,
    } as HomeCallOutput<N>;
  }
  if (
    call.startsWith('builder.signin.') &&
    (output as HomeCallOutput<'builder.signin.start'>).problem === 'client_unverified'
  ) {
    return { ...output, problem: 'unreachable' } as HomeCallOutput<N>;
  }
  if (
    (call === 'connectors.build.start' || call === 'connectors.build.cancel') &&
    (output as HomeCallOutput<'connectors.build.start'>).problem === 'client_unverified'
  ) {
    return { ...output, problem: 'ai_unavailable' } as HomeCallOutput<N>;
  }
  if (minor >= HOME_CONNECTORS_MINOR) return output;
  const before29 = without29(call, output as Json);
  if (minor >= HOME_2_8_MINOR) return before29 as HomeCallOutput<N>;
  const before28 = without28(call, before29);
  if (minor >= HOME_DISCOVERY_MINOR) return before28 as HomeCallOutput<N>;
  const before26 = without26(call, before28);
  if (minor >= HOME_MIGRATION_MINOR) return before26 as HomeCallOutput<N>;
  const before24 = without24(call, before26);
  if (minor >= HOME_RULES_MINOR) return before24 as HomeCallOutput<N>;
  const scenesHere = call === 'room' || (call === 'widget' && (output as { view?: string }).view === 'room');
  return without21(before24, scenesHere) as HomeCallOutput<N>;
}

/**
 * `move.ai.decide` for an asker at `minor`: null when it hears the answer (through `answerForMinor`), or the refusal an
 * asker below 2.16 had when the answer lists safety items (`safety`): `not_allowed` (`owner`) to anyone but the owner,
 * `invalid_input` at `accept` to the owner. What the call decided stays decided either way.
 */
export function moveAiDecideRefusalForMinor(
  decided: MoveAiDecided,
  minor: number,
  role: HomeRole,
): HomeError | null {
  if (minor >= HOME_MOVE_AI_OUTCOMES_MINOR || !decided.safety?.length) return null;
  return role === 'owner'
    ? { code: 'invalid_input', paths: ['accept'] }
    : { code: 'not_allowed', need: 'owner' };
}

/**
 * Whether the Home box refuses a save from an asker at `minor` that would replace the dashboard kept as `stored`: below
 * 2.16, one holding what 2.15 can't say (an “All off” chip, more lights than 2.15 kept), which its app never saw and
 * would leave out. It answers `unsupported_version`, so the app says to update, and nothing changes.
 */
export function dashboardSaveRefusalForMinor(
  stored: readonly DashboardPage[],
  minor: number,
  homeBox: HomeApiVersion,
): HomeError | null {
  if (minor < HOME_ACCESS_MINOR && dashboardNeedsAccess(stored))
    return { code: 'unsupported_version', homeBox, whoMustUpdate: 'whombat' };
  if (minor < HOME_DASHBOARD_LAYOUT_MINOR && dashboardNeedsLayout(stored))
    return { code: 'unsupported_version', homeBox, whoMustUpdate: 'whombat' };
  if (minor < HOME_DASHBOARD_WIDGETS_MINOR && dashboardNeedsWidgets(stored))
    return { code: 'unsupported_version', homeBox, whoMustUpdate: 'whombat' };
  if (minor >= HOME_DASHBOARD_LIGHTS_MINOR || dashboardFitsBefore216(stored)) return null;
  return { code: 'unsupported_version', homeBox, whoMustUpdate: 'whombat' };
}

/**
 * An error as an asker at `minor` of major 2 may hear it. 2.14's words come from 2.14's calls, except two that answer
 * older ones (`rule_not_editable` from `rules.draft`, `check_needed` from `rules.switch`): an older asker hears those as
 * `unsupported_version`, the Home box's own version, so its app says to update and changes nothing. Below 2.28 an error
 * has no `operation`: the same error without why. Below 2.32 its `operation` names 2.32's option problems as
 * `unknown_option`. Below 2.46 held controls, blocked settings and connector reviews read as `unsupported_version`.
 */
export function errorForMinor(error: HomeError, minor: number, homeBox: HomeApiVersion): HomeError {
  if (
    minor < HOME_NATIVE_CONTROL_MINOR &&
    (error.code === 'held' ||
      error.code === 'confirm_control' ||
      (error.code === 'not_controllable' && error.why === 'held'))
  )
    return { code: 'unsupported_version', homeBox, whoMustUpdate: 'whombat' };
  const before232 = minor < HOME_LIGHTING_MINOR ? lightingErrorBefore232(error) : error;
  const fitted = minor < HOME_OPERATION_REVIEWS_MINOR ? withoutOperation(before232) : before232;
  if (minor >= HOME_2_14_MINOR) return fitted;
  const new214 =
    ERRORS_2_14.has(fitted.code) ||
    (fitted.code === 'not_found' && NOT_FOUND_2_14.has(fitted.what)) ||
    (fitted.code === 'full' && fitted.what === 'dashboards');
  return new214 ? { code: 'unsupported_version', homeBox, whoMustUpdate: 'whombat' } : fitted;
}

function withoutOperation(error: HomeError): HomeError {
  if (error.code !== 'invalid_input' && error.code !== 'not_controllable' && error.code !== 'expired')
    return error;
  if (error.operation === undefined) return error;
  const { operation: _operation, ...older } = error;
  return older;
}

/** A live message as an asker at `minor` of major 2 may hear it; null when it shouldn't hear it at all. */
export function liveForMinor(message: HomeLiveMessage, minor: number): HomeLiveMessage | null {
  if (minor < HOME_BUTTONS_MINOR) {
    const older = liveWithoutButtonParts(message);
    if (older === null) return null;
    message = older;
  }
  if (minor < HOME_ACCESS_MINOR && message.kind === 'changed' && message.what.includes('access')) {
    // Such an app reads a gate as a contact among the devices: that is what changed for it.
    const what = [...new Set(message.what.map((w) => (w === 'access' ? ('devices' as const) : w)))];
    message = { ...message, what };
  }
  if (minor < HOME_ALARM_LIVE_MINOR && message.kind === 'changed') {
    const what = message.what.filter((w) => !CHANGED_259.has(w));
    if (!what.length) return null;
    if (what.length !== message.what.length) message = { ...message, what };
  }
  if (minor < HOME_ALARM_LIVE_MINOR && message.kind === 'rule_ran') {
    const run = runBefore259(message.run as Json) as typeof message.run;
    if (run !== message.run) message = { ...message, run };
  }
  if (minor < HOME_LIGHTING_MINOR) message = liveWithoutLightingParts(message);
  if (minor < HOME_INCIDENT_ALERTS_MINOR) message = liveWithoutIncidentParts(message);
  if (minor < HOME_MOVE_AI_MINOR && message.kind === 'move_ai') return null;
  if (minor < HOME_2_14_MINOR && message.kind === 'changed') {
    let what = message.what.filter((w) => CHANGED_213.has(w));
    // A 2.13 reader allows as many entries as 2.13 had topics: past that, keep each once, in first-seen order.
    if (what.length > CHANGED_WHAT_2_13.length) what = [...new Set(what)];
    if (!what.length) return null;
    if (what.length !== message.what.length) message = { ...message, what };
  }
  if (minor < HOME_TARGETS_MINOR && message.kind === 'changed') {
    // The old reader allows at most 20 entries. Keep each known topic once, in first-seen order.
    const what = [...new Set(message.what.filter((w) => CHANGED_212.has(w)))];
    if (!what.length) return null;
    message = { ...message, what };
  }
  if (
    minor >= HOME_CONNECTORS_MINOR &&
    minor < HOME_CLIENT_CHECK_MINOR &&
    message.kind === 'connector_build' &&
    message.problem === 'client_unverified'
  ) {
    return { ...message, problem: 'ai_unavailable' };
  }
  if (minor >= HOME_CONNECTORS_MINOR) return message;
  const before29 = without29Live(message);
  if (before29 === null || minor >= HOME_2_8_MINOR) return before29;
  const before28 = without28Live(before29);
  if (before28 === null || minor >= HOME_REMOTE_HELP_MINOR) return before28;
  const before27 = without27Live(before28);
  if (before27 === null || minor >= HOME_DISCOVERY_MINOR) return before27;
  const before26 = without26Live(before27);
  if (before26 === null || minor >= HOME_MIGRATION_MINOR) return before26;
  const before24 = without24Live(before26);
  if (before24 === null || minor >= HOME_RULES_MINOR) return before24;
  return without21Live(before24);
}

/** A live message without what 2.9 added; null when nothing is left of it. */
function without29Live(message: HomeLiveMessage): HomeLiveMessage | null {
  switch (message.kind) {
    case 'connector_build':
    case 'connector_setup':
      return null;
    case 'changed': {
      const what = message.what.filter((w) => !CHANGED_29.has(w));
      return what.length > 0 ? { ...message, what } : null;
    }
    default:
      return message;
  }
}

/** A live message without what 2.8 added; null when nothing is left of it. */
function without28Live(message: HomeLiveMessage): HomeLiveMessage | null {
  switch (message.kind) {
    case 'zigbee_permit_join':
    case 'zigbee_joined':
    case 'zigbee_left':
    case 'matter_commissioning':
      return null;
    case 'changed': {
      const what = message.what.filter((w) => !CHANGED_28.has(w));
      return what.length > 0 ? { ...message, what } : null;
    }
    case 'values': {
      const changes = message.changes
        .filter((c) => !isNew28Reading(c.reading as Json))
        .map((c) => {
          if (c.overridden && isNew28Reading(c.overridden.wanted as Json)) {
            const { overridden: _o, ...rest } = c;
            return rest;
          }
          return c;
        });
      return changes.length > 0 ? { ...message, changes } : null;
    }
    case 'rule_ran':
      return { ...message, run: without28RunSummary(message.run as Json) as typeof message.run };
    default:
      return message;
  }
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
