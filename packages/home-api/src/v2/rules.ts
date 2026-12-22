/**
 * Rules and scenes, from Home API 2.1: the Home box runs the house by itself.
 *
 * A rule says when it acts (`when`, any of them), only if what holds (`onlyIf`, all of them), what it does (`do`) and,
 * where it undoes it later, when and how (`until`: the hall light goes off again after five quiet minutes). A few jobs
 * are too big for that and run as one of the Home box's own programs with their settings: the energy manager (the car
 * charger and the Victron, each device held while the program drives it) and the floor heating's demand control. A
 * scene sets a few values in one go and belongs to a room or to the whole home.
 *
 * From 2.8, rules also react to and check the home's mode (`mode.ts`) and opt-in presence (`presence.ts`), switch the
 * home's mode (`do: 'mode'`), and send phone messages to everyone or named people (`do: 'notify'`, delivered via
 * `notify.ts` and recorded in `RuleRun.notified`). The Home box writes every rule as one plain sentence (`says`) in
 * the asker's language, including these new parts — for example:
 * - “When everyone leaves while the home is in Home mode (with no guests), switch to Away and tell Mara Okafor: ‘Everyone left — switched to Away.’”
 * - “When the home switches to Night, close the living room blind.”
 * - “When Mara Okafor arrives after sunset, turn the hall light on.”
 * Older apps (below 2.8) still read the rule's sentence, switch and runs cleanly, and cannot overwrite a 2.8 rule via
 * `rules.draft` (`ruleEditRefusal`), so new steps are never lost.
 *
 * From 2.30 a `notify` step may be an incident alert (`incident`, `incident-steps.ts`): which incident, its change,
 * quiet hours, the roles it reaches and the answers it offers; and a rule may act on an answer to one of its own
 * incidents (`when` `{on: 'alert_answer'}`). A run says why such a message waits or went to nobody (`held`,
 * `quiet_hours`, `not_in_role`, `duplicate`). An app below 2.30 reads such a rule's sentence, switch and runs, sees the
 * step as its plain message, and can't save over it (`ruleEditRefusal`), so no incident part or trigger is ever lost.
 *
 * From 2.32 a `time` condition may hold in some months only and over a whole day (a season), and a `set` step to a
 * light value may fade (`transitionMs`) and keep a floor (`minLevel`), each sent exactly or refused
 * (`light-steps.ts`). An app below 2.32 reads such a rule without them and can't save over it (`ruleEditRefusal`).
 *
 * From 2.35 a step may act on a local media player or display (`media`, `media-steps.ts`): the operator's player, the
 * action and the room it expects the player in. It acts only with an owner's or admin's media grant for the rule
 * (`media.ts`). An app below 2.35 reads such a rule without its media steps and can't save over it (`ruleEditRefusal`).
 *
 * From 2.40 a scene may hold ordered media steps besides its values, or media steps only (`SceneRow.media`,
 * `media-scene.ts`), acting under the scene's media grant. An app below 2.40 reads a scene without them, never sees a
 * scene of media steps only, can't edit a scene with them (`sceneEditRefusal`) and applies only its values.
 *
 * People don't write rules. A person tells the assistant in plain words; the assistant drafts the rule
 * (`rules.draft`), the Home box answers it as one plain sentence (`says`) with what it would set, and a person confirms
 * it in their own session (`rules.save`). A new rule starts off; a person switches it on (`rules.switch`). The
 * assistant never saves, switches, deletes or applies anything.
 *
 * Everything runs on the Home box, so it keeps working while Whombat or the internet is away, and goes through
 * control's path: nothing while an owner paused control, only within each value's range, and every command written
 * down with its rule as its doer (`SetBy`'s `system`). The last change wins: a person's control after a rule's stands,
 * with the note control gives (`overridden`).
 *
 * A rule may take over from Home Assistant: switching it on switches its counterparts there off (Home Assistant
 * automations and the energy manager's switches, by entity id), so the two never both run; switching it off or deleting
 * it switches them on again. Each switch is written down. Nothing else of Home Assistant changes.
 */

import { z } from 'zod';
import { HOME_ACCESS_MINOR } from '../access-words.js';
import {
  Count,
  DeviceId,
  HaEntityId,
  Name,
  Reading,
  RoomId,
  RuleId,
  SceneId,
  StateWord,
  Timestamp,
  ValueId,
} from '../common.js';
import { ControlValue, LastSet, RequestId, SetBy, ValueRange, ValueWord } from '../control.js';
import type { HomeApiVersion } from '../version.js';
import { RULE_ACCESS_STEP, ruleDoUses255 } from './access-steps.js';
import { HOME_ALARM_LIVE_MINOR } from './alarm-model.js';
import { RULE_ALARM_IF, RULE_ALARM_STEP, RULE_ALARM_WHEN, ruleUsesAlarm } from './alarm-steps.js';
import {
  HOME_BUTTONS_MINOR,
  RULE_ROOM_OFF_STEP,
  RuleButtonWhen,
  ruleDoUses254,
  ruleWhenUses254,
} from './button-steps.js';
import {
  alertAnswerProblems,
  HOME_INCIDENT_ALERTS_MINOR,
  notifyIncidentProblems,
  RuleAlertAnswerWhen,
  RuleIncident,
} from './incident-steps.js';
import {
  CLOCK_DAY_END,
  HOME_LIGHTING_MINOR,
  LightMinLevel,
  LightTransitionMs,
  RuleMonths,
  ruleDoUses232,
  ruleIfUses232,
  setOptionProblems,
  timeIfProblems,
} from './light-steps.js';
import {
  HOME_MEDIA_SCENE_MINOR,
  SceneMediaDigest,
  SceneMediaOutcomes,
  SceneMediaSteps,
  SceneMediaView,
  sceneApplyOutcomeFits,
  sceneMediaRoomProblems,
} from './media-scene.js';
import { HOME_MEDIA_MINOR, RULE_MEDIA_STEP, ruleDoUses235 } from './media-steps.js';
import { PLACE_MODES, PlaceMode } from './mode.js';
import { PersonId } from './people.js';
import { PresenceReport } from './presence.js';
import { HOME_PLACES_MINOR } from './presence-places.js';
import { RuleBurst } from './rule-burst.js';
import { RuleCheck, RuleGroup } from './rule-checks.js';
import { RUN_REFUSED_BEFORE_2_17 } from './run-not-for-scenes.js';

/** The minor of Home API 2 that brought rules and scenes. An asker below it never sees a word of them. */
export const HOME_RULES_MINOR = 1;
/** The minor of Home API 2 that extended rules with home modes, presence, and phone messages (`notify`). */
export const HOME_RULES_PEOPLE_MINOR = 8;

/** The most named people a single rule `notify` step may target. */
export const RULE_NOTIFY_PEOPLE_MAX = 8;
/** The longest title of a rule's phone message (matches control's `PushPreview` title ceiling). */
export const RULE_NOTIFY_TITLE_MAX = 80;
/** The longest body text of a rule's phone message (trimmed to 160 code points on one line for control's preview). */
export const RULE_NOTIFY_SAYS_MAX = 200;

/** The most rules and scenes a Home box keeps (Home Assistant has 132 automations and 44 scenes in the first home). */
export const RULES_MAX = 400;
export const SCENES_MAX = 200;
/** How long a draft waits for a person to confirm it. */
export const RULE_DRAFT_HOURS = 24;
/** How long a rule's runs are kept, as every command is (90 days). */
export const RULE_RUNS_KEPT_DAYS = 90;
/** The most steps a rule does when it acts, and again when its `until` comes. */
export const RULE_STEPS_MAX = 16;
/** The most values one scene sets. */
export const SCENE_SETS_MAX = 32;
/**
 * The most values one run can send: every step applying a full scene. The lists the Home box answers with are sized
 * from the inputs it takes, so a rule that was valid to save can always be listed and its runs reported.
 */
export const RUN_SENT_MAX = RULE_STEPS_MAX * SCENE_SETS_MAX;
/** The most values a rule may set: its steps and its `until` steps, each a full scene. */
export const RULE_SETS_MAX = 2 * RULE_STEPS_MAX * SCENE_SETS_MAX;

export const RuleDraftId = z.string().regex(/^hd_[a-z2-7]{16}$/);
export type RuleDraftId = z.infer<typeof RuleDraftId>;
export const RuleRunId = z.string().regex(/^hn_[a-z2-7]{16}$/);
export type RuleRunId = z.infer<typeof RuleRunId>;
export const RulesCursor = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** A rule or scene as one plain sentence in the asker's language, which the Home box writes from its parts. */
export const RuleSentence = z.string().trim().min(1).max(600);

/* What a rule reads -------------------------------------------------------------------------------------------- */

/**
 * Values the Home box works out itself, which rules read like any device's: where the sun stands now, in degrees, from
 * the home's place on the map. A Home box that doesn't know its place yet says so on each rule that reads them
 * (`needs_place`). They are no device's, so they never show on a room or device page.
 */
export const SUN_VALUES = ['sun.elevation', 'sun.azimuth'] as const;

/**
 * What a value read when a rule ran: a device's reading, or where the sun stood, in degrees (`sun`), which only rules
 * read. Kept out of `Reading`, so the pages and their units stay as they are.
 */
export const RunReading = z.discriminatedUnion('kind', [
  ...Reading.options,
  z.object({ kind: z.literal('sun'), degrees: z.number().min(-90).max(360) }),
]);
export type RunReading = z.infer<typeof RunReading>;

/** A moment of the day in the home's own time, `07:30`. */
export const ClockTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const Weekday = z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
/** Some days of the week, each once; a rule without `days` holds every day. */
export const Weekdays = z
  .array(Weekday)
  .min(1)
  .max(7)
  .refine((days) => new Set(days).size === days.length, 'each day once');

/** What a value must read: above or below a number (not equal), on or off, open or closed, someone there, a state. */
export const ValueTest = z.discriminatedUnion('is', [
  z.strictObject({ is: z.literal('above'), than: z.number() }),
  z.strictObject({ is: z.literal('below'), than: z.number() }),
  z.strictObject({ is: z.literal('on'), on: z.boolean() }),
  z.strictObject({ is: z.literal('open'), open: z.boolean() }),
  z.strictObject({ is: z.literal('present'), present: z.boolean() }),
  z.strictObject({ is: z.literal('state'), states: z.array(StateWord).min(1).max(8) }),
]);
export type ValueTest = z.infer<typeof ValueTest>;

/** A day's longest wait, in seconds. */
const DaySeconds = z.number().int().min(0).max(86_400);

/**
 * Who a presence trigger or condition watches (2.8): any sharing person (`anyone`), every sharing person (`everyone`),
 * or one named person (`PersonId`). People who did not opt in to presence sharing are never counted.
 *
 * - `when` `{on: 'presence', who: 'everyone', change: 'leaves'}` fires when the last sharing person leaves (everyone
 *   sharing is now `away`; requires at least one sharing person).
 * - `when` `{on: 'presence', who: 'everyone', change: 'arrives'}` fires when the last away person arrives (everyone
 *   sharing is now `home`).
 * - `when` `{on: 'presence', who: 'anyone', change: 'arrives' | 'leaves'}` fires whenever any sharing person arrives
 *   or leaves.
 */
export const RulePresenceWho = z.union([z.literal('anyone'), z.literal('everyone'), PersonId]);
export type RulePresenceWho = z.infer<typeof RulePresenceWho>;

/** Distinct list of home modes for an `onlyIf` mode condition (2.8). */
export const PlaceModeList = z
  .array(PlaceMode)
  .min(1)
  .max(PLACE_MODES.length)
  .refine((modes) => new Set(modes).size === modes.length, 'each mode once');
export type PlaceModeList = z.infer<typeof PlaceModeList>;

/** Who a rule's phone message goes to (2.8): everyone on the Home box, or 1..8 named people (each once). */
export const RuleNotifyTo = z.union([
  z.strictObject({ everyone: z.literal(true) }),
  z.strictObject({
    people: z
      .array(PersonId)
      .min(1)
      .max(RULE_NOTIFY_PEOPLE_MAX)
      .refine((ids) => new Set(ids).size === ids.length, 'each person once'),
  }),
]);
export type RuleNotifyTo = z.infer<typeof RuleNotifyTo>;

export const RuleNotifyTitle = z.string().trim().min(1).max(RULE_NOTIFY_TITLE_MAX);
export const RuleNotifyText = z.string().trim().min(1).max(RULE_NOTIFY_SAYS_MAX);

/**
 * When a rule acts: a value comes to pass its test (and has passed it `for` seconds: the wind above 12 m/s for a
 * minute, nobody in the hall for five), a time of day, sunrise or sunset moved by some minutes, every few minutes,
 * when the Home box starts (after an update or a power cut, so the house is put right), from 2.8 when the home's
 * mode changes (`mode`) or someone arrives or leaves (`presence`), or from 2.30 when someone gives one of the answers
 * one of the rule's own incident alerts offers (`alert_answer`, `incident-steps.ts`).
 */
export const RuleWhen = z.discriminatedUnion('on', [
  z.strictObject({ on: z.literal('value'), value: ValueId, test: ValueTest, for: DaySeconds.optional() }),
  z.strictObject({ on: z.literal('time'), at: ClockTime, days: Weekdays.optional() }),
  z.strictObject({
    on: z.literal('sun'),
    event: z.enum(['sunrise', 'sunset']),
    /** Minutes after it (before it when below zero). */
    offset: z.number().int().min(-240).max(240),
    days: Weekdays.optional(),
  }),
  z.strictObject({ on: z.literal('every'), minutes: z.number().int().min(1).max(1440) }),
  z.strictObject({ on: z.literal('start') }),
  /* From 2.8: home mode change and opt-in presence. */
  z.strictObject({ on: z.literal('mode'), to: PlaceMode }),
  z
    .strictObject({
      on: z.literal('presence'),
      who: RulePresenceWho,
      change: z.enum(['arrives', 'leaves']),
      place: z
        .string()
        .regex(/^pl_[a-z0-9]{16}$/)
        .optional(),
      first: z.literal(true).optional(),
    })
    .refine(
      (t) => !t.first || (t.who === 'anyone' && t.change === 'arrives'),
      'first arrival requires anyone arriving',
    ),
  /* From 2.30: an authorised answer to one of the rule's own incident alerts. */
  RuleAlertAnswerWhen,
  /* From 2.54: a push on any button Home knows (`button-steps.ts`). */
  RuleButtonWhen,
  /* From 2.59: the alarm came into one of these phases (`alarm-steps.ts`). Reading only. */
  z.strictObject(RULE_ALARM_WHEN),
]);
export type RuleWhen = z.infer<typeof RuleWhen>;

const RuleIfOne = z.discriminatedUnion('if', [
  z.strictObject({ if: z.literal('value'), value: ValueId, test: ValueTest }),
  /**
   * Between two times of the day, `to` before `from` going through midnight. From 2.32 only in some `months`, and
   * `00:00` to `24:00` is the whole day, narrowed by days or months (`light-steps.ts`).
   */
  z
    .strictObject({
      if: z.literal('time'),
      from: ClockTime,
      to: z.union([ClockTime, z.literal(CLOCK_DAY_END)]),
      days: Weekdays.optional(),
      months: RuleMonths.optional(),
    })
    .superRefine((cond, ctx) => {
      for (const field of timeIfProblems(cond))
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: 'a whole day starts at 00:00 and names days or months',
        });
    }),
  z.strictObject({ if: z.literal('sun'), is: z.enum(['up', 'down']) }),
  /* From 2.8: home mode (optionally checking guests) and opt-in presence. */
  z.strictObject({ if: z.literal('mode'), is: PlaceModeList, guests: z.boolean().optional() }),
  z.strictObject({ if: z.literal('presence'), who: RulePresenceWho, is: PresenceReport }),
  /* From 2.59. */
  z.strictObject(RULE_ALARM_IF),
]);

/** What must hold when it acts: a value passes its test, the time is between two, the sun is up or down, (from 2.8) the home's mode or someone's presence; or any of a few. */
export const RuleIf = z.discriminatedUnion('if', [
  ...RuleIfOne.options,
  z.strictObject({ if: z.literal('any'), of: z.array(RuleIfOne).min(2).max(8) }),
]);
export type RuleIf = z.infer<typeof RuleIf>;

/**
 * What a rule does: set a device's value as `control` does (within its range, only a value that is writable), apply a
 * scene, wait a while before its next step, or from 2.8 switch the home's mode (`mode`) or send a phone message
 * (`notify`, respecting each recipient's `notify.settings`). From 2.30 a message may be an incident alert
 * (`incident`): only an urgent one breaks through quiet hours, and `roles` narrows only `everyone`. From 2.32 a light
 * value's `set` may fade and keep a floor; the Home box refuses either for a value that isn't a light's or a light that
 * doesn't take it (its review says `unsupported_option`).
 */
export const RuleDo = z.discriminatedUnion('do', [
  z
    .strictObject({
      do: z.literal('set'),
      device: DeviceId,
      control: ValueWord,
      value: ControlValue,
      /* From 2.32: a light value's fade and floor, sent exactly or refused (`light-steps.ts`). */
      transitionMs: LightTransitionMs.optional(),
      minLevel: LightMinLevel.optional(),
    })
    .superRefine((step, ctx) => {
      for (const field of setOptionProblems(step))
        ctx.addIssue({ code: 'custom', path: [field], message: 'does not fit the value' });
    }),
  z.strictObject({ do: z.literal('scene'), scene: SceneId }),
  z.strictObject({ do: z.literal('wait'), seconds: z.number().int().min(1).max(3600) }),
  /* From 2.8: switch the home's mode, or send a phone message via control's `push.send`. */
  z.strictObject({ do: z.literal('mode'), to: PlaceMode }),
  z
    .strictObject({
      do: z.literal('notify'),
      to: RuleNotifyTo,
      title: RuleNotifyTitle,
      says: RuleNotifyText,
      urgent: z.boolean(),
      /* From 2.30: an incident alert, sent only as one, never as a plain message. */
      incident: RuleIncident.optional(),
    })
    .superRefine((step, ctx) => {
      for (const field of notifyIncidentProblems(step))
        ctx.addIssue({ code: 'custom', path: ['incident', field], message: 'does not fit the message' });
    }),
  /* From 2.35: an action on a local media player or display, with the rule's media grant (`media-steps.ts`). */
  z.strictObject(RULE_MEDIA_STEP),
  /* From 2.54: a room's lights off, and the devices let go off with it (`button-steps.ts`). */
  z.strictObject(RULE_ROOM_OFF_STEP),
  /* From 2.55: close or lock a gate, garage door or lock, or open a gate the owner allowed it to (`access-steps.ts`). */
  z.strictObject(RULE_ACCESS_STEP),
  /* From 2.59: arm a partition in a mode its setup lets routines arm. There is no step that disarms. */
  z.strictObject(RULE_ALARM_STEP),
]);
export type RuleDo = z.infer<typeof RuleDo>;

const RuleSteps = z.array(RuleDo).min(1).max(RULE_STEPS_MAX);

/**
 * A rule of its own steps. From 2.30 each `alert_answer` trigger waits for an answer one of its own incident steps
 * offers (`alertAnswerProblems`).
 */
export const StepsBody = z
  .strictObject({
    kind: z.literal('steps'),
    /** Any of these starts it. */
    when: z.array(RuleWhen).min(1).max(8),
    /** All of these must hold, or it does nothing (and says which didn't). */
    onlyIf: z.array(RuleIf).max(8),
    do: RuleSteps,
    /** Once it has acted: when this happens, do these (and the rule is done until it acts again). */
    until: z.strictObject({ when: RuleWhen, do: RuleSteps }).nullable(),
  })
  .superRefine((body, ctx) => {
    for (const at of alertAnswerProblems(body))
      ctx.addIssue({
        code: 'custom',
        path: at.split('.').map((k) => (/^\d+$/.test(k) ? Number(k) : k)),
        message: 'no step offers this answer',
      });
  });

/**
 * The Home box's own programs, for jobs a few steps can't say: the energy manager (charging the car and driving the
 * Victron from the sun, the battery and the price) and the floor heating's demand control (heating when the rooms'
 * valves ask for it).
 */
export const RULE_PROGRAMS = ['energy_manager', 'floor_heating_demand'] as const;
export const RuleProgramName = z.enum(RULE_PROGRAMS);
export type RuleProgramName = z.infer<typeof RuleProgramName>;

/** A program's setting by its word; what it may be the Home box says (`ProgramSettingRow`) and checks. */
export const ProgramSetting = z.strictObject({ word: ValueWord, value: ControlValue });
/** A program's settings, each word once: two values for one setting would leave the Home box guessing. */
export const ProgramSettings = z
  .array(ProgramSetting)
  .max(32)
  .refine((all) => new Set(all.map((x) => x.word)).size === all.length, 'each setting once');

export const ProgramBody = z.strictObject({
  kind: z.literal('program'),
  program: RuleProgramName,
  settings: ProgramSettings,
});

export const RuleBody = z.discriminatedUnion('kind', [StepsBody, ProgramBody]);
export type RuleBody = z.infer<typeof RuleBody>;

/** Whether a `RuleWhen` uses a 2.8 trigger (`mode` or `presence`). */
export function ruleWhenUses28(when: RuleWhen): boolean {
  return when.on === 'mode' || when.on === 'presence';
}

/** Whether a `RuleIf` (including inside `any`) uses a 2.8 condition (`mode` or `presence`). */
export function ruleIfUses28(cond: RuleIf): boolean {
  if (cond.if === 'mode' || cond.if === 'presence') return true;
  if (cond.if === 'any') return cond.of.some((inner) => inner.if === 'mode' || inner.if === 'presence');
  return false;
}

/** Whether a `ControlValue` is a 2.8 colour object (`{ hue, saturation }`). */
export function is28ControlValue(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a `RuleDo` uses a 2.8 step (`mode`, `notify`, or a colour `set`). */
export function ruleDoUses28(step: RuleDo): boolean {
  return step.do === 'mode' || step.do === 'notify' || (step.do === 'set' && is28ControlValue(step.value));
}

/** Whether a `RuleWhen` is 2.30's answer to an incident alert. */
export function ruleWhenUses230(when: RuleWhen): boolean {
  return when.on === 'alert_answer';
}

/** Whether a `RuleDo` is 2.30's incident alert. */
export function ruleDoUses230(step: RuleDo): boolean {
  return step.do === 'notify' && step.incident !== undefined;
}

/** Whether a rule of steps has a 2.32 season, whole day or light option anywhere. */
function stepsUse232(body: Extract<RuleBody, { kind: 'steps' }>): boolean {
  return (
    body.onlyIf.some(ruleIfUses232) ||
    body.do.some(ruleDoUses232) ||
    (body.until?.do.some(ruleDoUses232) ?? false)
  );
}

/** Whether a rule's steps hold a 2.35 media step. */
function stepsUse235(body: Extract<RuleBody, { kind: 'steps' }>): boolean {
  return body.do.some(ruleDoUses235) || (body.until?.do.some(ruleDoUses235) ?? false);
}

/** Whether a rule starts or undoes on a button, or switches a room off (2.54). */
function stepsUse254(body: Extract<RuleBody, { kind: 'steps' }>): boolean {
  return (
    body.when.some(ruleWhenUses254) ||
    body.do.some(ruleDoUses254) ||
    (body.until !== null && (ruleWhenUses254(body.until.when) || body.until.do.some(ruleDoUses254)))
  );
}

/** Whether a rule's steps hold a 2.55 access step. */
function stepsUse255(body: Extract<RuleBody, { kind: 'steps' }>): boolean {
  return body.do.some(ruleDoUses255) || (body.until?.do.some(ruleDoUses255) ?? false);
}

/** The lowest Home API 2 minor that understands every trigger, condition and step in `body`. */
export function ruleBodyMinMinor(body: RuleBody): number {
  if (body.kind !== 'steps') return HOME_RULES_MINOR;
  if (ruleUsesAlarm(body)) return HOME_ALARM_LIVE_MINOR;
  if (stepsUse255(body)) return HOME_ACCESS_MINOR;
  if (stepsUse254(body)) return HOME_BUTTONS_MINOR;
  if (
    [...body.when, ...(body.until ? [body.until.when] : [])].some(
      (t) => t.on === 'presence' && (t.place || t.first),
    )
  )
    return HOME_PLACES_MINOR;
  if (stepsUse235(body)) return HOME_MEDIA_MINOR;
  if (stepsUse232(body)) return HOME_LIGHTING_MINOR;
  if (
    body.when.some(ruleWhenUses230) ||
    body.do.some(ruleDoUses230) ||
    (body.until !== null && (ruleWhenUses230(body.until.when) || body.until.do.some(ruleDoUses230)))
  ) {
    return HOME_INCIDENT_ALERTS_MINOR;
  }
  if (
    body.when.some(ruleWhenUses28) ||
    body.onlyIf.some(ruleIfUses28) ||
    body.do.some(ruleDoUses28) ||
    (body.until !== null && (ruleWhenUses28(body.until.when) || body.until.do.some(ruleDoUses28)))
  ) {
    return HOME_RULES_PEOPLE_MINOR;
  }
  return HOME_RULES_MINOR;
}

/**
 * Whether an asker at `askerMinor` may draft an edit to a rule whose stored body is `existingBody`.
 * Returns an `unsupported_version` refusal when the rule uses parts newer than the asker knows, keeping older apps
 * read-only on those rules rather than letting them save over and lose steps; null when editing is safe.
 */
export function ruleEditRefusal(
  existingBody: RuleBody,
  askerMinor: number,
  homeBox: HomeApiVersion,
): { code: 'unsupported_version'; homeBox: HomeApiVersion; whoMustUpdate: 'whombat' } | null {
  if (ruleBodyMinMinor(existingBody) > askerMinor) {
    return { code: 'unsupported_version', homeBox, whoMustUpdate: 'whombat' };
  }
  return null;
}

/**
 * Whether an asker at `askerMinor` may be offered an edit of a rule whose stored body is `body` (`RuleRow.editable`):
 * not when the rule uses parts newer than it knows, such as 2.30's incident alerts or 2.32's seasons and light
 * options, which it would drop on saving.
 */
export function ruleEditableForMinor(body: RuleBody, askerMinor: number): boolean {
  return ruleBodyMinMinor(body) <= askerMinor;
}

/** A program's setting as a person reads it: its name, what it is now and what it may be. */
export const ProgramSettingRow = z.object({
  word: ValueWord,
  name: Name,
  value: ControlValue,
  range: ValueRange,
});

/* Home Assistant's counterparts ---------------------------------------------------------------------------------- */

/**
 * What the Home box may switch in Home Assistant, by entity id: an automation, or one of the energy manager's switches.
 * Nothing else.
 */
export const HA_COUNTERPART_RE =
  /^(?:automation\.[a-z0-9_]{1,120}|switch\.energie_manager_[a-z0-9_]{1,100})$/;
export const HaCounterpartId = z.string().regex(HA_COUNTERPART_RE);
export type HaCounterpartId = z.infer<typeof HaCounterpartId>;

/**
 * A Home Assistant automation or switch a rule takes over: whether it is on there now (`unknown` while Home Assistant
 * can't be read), and when the Home box last switched it, which way and for whom.
 */
export const HaCounterpart = z.object({
  entity: HaCounterpartId,
  name: Name,
  state: z.enum(['on', 'off', 'unknown']),
  switched: z.object({ to: z.enum(['on', 'off']), at: Timestamp, by: SetBy }).nullable(),
});
export type HaCounterpart = z.infer<typeof HaCounterpart>;

/* How a rule did ------------------------------------------------------------------------------------------------- */

/** What started a run: one of its `when`s with what the value read then, or a program with its reason and figures. */
export const RunBecause = z.discriminatedUnion('by', [
  z.object({
    by: z.literal('when'),
    part: z.enum(['do', 'until']),
    when: RuleWhen,
    reading: RunReading.nullable(),
  }),
  z.object({
    by: z.literal('program'),
    /** The program's word for why (`sun_to_spare`, `cheap_hour`, `rooms_ask_heat`); the apps say it in plain words. */
    reason: StateWord,
    figures: z.array(z.object({ value: ValueId, reading: RunReading })).max(8),
  }),
]);

/**
 * How a run went: it did everything (`done`), some of it (`partly`), nothing because what must hold didn't
 * (`not_met`, with the first that didn't and what it read), nothing because control was paused (`paused`), or nothing
 * because nothing it sent was taken (`failed`). From 2.59 `rehearsal`: nothing, because it starts from or looks at an
 * alarm that only rehearses; it would have run with a live one. Below 2.59 that is heard as `not_met`.
 */
export const RunOutcome = z.enum(['done', 'partly', 'not_met', 'paused', 'failed', 'rehearsal']);

export const RunSummary = z.object({
  run: RuleRunId,
  at: Timestamp,
  because: RunBecause,
  outcome: RunOutcome,
  notMet: z.object({ onlyIf: RuleIf, reading: RunReading.nullable() }).nullable(),
});
export type RunSummary = z.infer<typeof RunSummary>;

/**
 * Why the Home box refused a step of a run: the value is outside its range (`out_of_range`), can't be set
 * (`read_only`), the device didn't answer (`unreachable`), or, from 2.17, a scene Bring in made from Home Assistant may
 * never set it (`not_for_scenes`: a door, gate, lock or valve; `run-not-for-scenes.ts`). Below 2.17 that last one is
 * heard as `read_only`.
 */
export const RunRefused = z.enum([...RUN_REFUSED_BEFORE_2_17, 'not_for_scenes']);
export type RunRefused = z.infer<typeof RunRefused>;

/** What a run sent, one value at a time, and how each went: as a control's `lastSet`, or refused and why. */
export const RunSent = z.object({
  device: DeviceId,
  value: ValueId,
  wanted: Reading,
  request: RequestId,
  state: z.union([LastSet.shape.state, z.literal('refused')]),
  refused: RunRefused.nullable(),
});

/** Why a rule's phone message didn't reach any (or all) phones, as 2.8 to 2.29 say it. */
export const RUN_NOTIFY_WHY_BEFORE_2_30 = [
  'link_off',
  'no_devices',
  'muted',
  'rate_limited',
  'unreachable',
] as const;
/**
 * Why a rule's phone message didn't reach any (or all) phones (2.8). From 2.30, for an incident alert: a copy waits on
 * the Home box for its own Link and goes once it is back, if still allowed and unexpired (`held`); a copy waits for the
 * recipients' quiet hours to end (`quiet_hours`); the people it named are below its least role (`not_in_role`); or the
 * same revision again while the incident is open and unexpired, so nothing was sent (`duplicate`). Below 2.30 they are
 * heard as `link_off`, `muted` and `no_devices`, and a duplicate isn't listed (`answerForMinor`).
 */
export const RUN_NOTIFY_WHY = [
  ...RUN_NOTIFY_WHY_BEFORE_2_30,
  'held',
  'quiet_hours',
  'not_in_role',
  'duplicate',
] as const;
export const RunNotifyWhy = z.enum(RUN_NOTIFY_WHY);
export type RunNotifyWhy = z.infer<typeof RunNotifyWhy>;

/** What one `notify` step of a rule did during a run (2.8): how many phones/browsers took it, or why not. */
export const RunNotified = z.object({
  to: RuleNotifyTo,
  title: RuleNotifyTitle,
  urgent: z.boolean(),
  /**
   * How many registered phones/browsers control accepted the push for: acceptance, never delivery. Whether a
   * recipient's own app opened an incident alert only its `notify.alert.open` records.
   */
  reached: Count,
  /** Why none (or fewer than targeted) were reached; null when delivery succeeded. */
  why: RunNotifyWhy.nullable(),
});
export type RunNotified = z.infer<typeof RunNotified>;

export const RuleRun = RunSummary.extend({
  sent: z.array(RunSent).max(RUN_SENT_MAX),
  /** From 2.8: phone messages sent during this run, how many devices each reached, or why not. Absent below 2.8. */
  notified: z.array(RunNotified).max(RULE_STEPS_MAX).optional(),
});
export type RuleRun = z.infer<typeof RuleRun>;

/**
 * What keeps a rule from doing what it says: a device, scene or (from 2.8) person it names is gone, a value it sets
 * can't be set any more, the Home box doesn't know its place for the sun, or a Home Assistant counterpart couldn't be
 * switched (the Home box tries again until it can).
 */
export const RuleProblem = z.discriminatedUnion('problem', [
  z.object({ problem: z.literal('device_gone'), device: DeviceId }),
  z.object({ problem: z.literal('not_controllable'), value: ValueId }),
  z.object({ problem: z.literal('scene_gone'), scene: SceneId }),
  z.object({ problem: z.literal('needs_place') }),
  z.object({
    problem: z.literal('counterpart'),
    /** 2.46. A paused takeover, even if an earlier handback also failed. */
    ownerDecides: z.literal(true).optional(),
    entity: HaCounterpartId,
    why: z.enum(['not_connected', 'unreachable', 'refused', 'not_found']),
  }),
  /* From 2.8: a person named by a `presence` or `notify` step was removed from the Home box. */
  z.object({ problem: z.literal('person_gone'), person: PersonId }),
  /* From 2.54: a room a `room_off` step names was removed, or a key a rule starts on. */
  z.object({ problem: z.literal('room_gone'), room: RoomId }),
  z.object({ problem: z.literal('button_gone'), value: ValueId }),
]);

/* Rules ---------------------------------------------------------------------------------------------------------- */

/** Who saved or changed something, and when. */
const Stamp = z.object({ by: Name, at: Timestamp });

/** A rule as the Automations tab lists it: its sentence, its switch, its last run and why. */
export const RuleRow = z.object({
  rule: RuleId,
  name: Name,
  says: RuleSentence,
  on: z.boolean(),
  kind: z.enum(['steps', 'program']),
  /** The rooms it acts in, for grouping and the room pages; empty for the whole home. */
  rooms: z.array(RoomId).max(16),
  /** Every value it may set. */
  sets: z.array(ValueId).max(RULE_SETS_MAX),
  takesOver: z.array(HaCounterpart).max(8),
  /** Its last run, of any outcome; null until it first acts. */
  lastRun: RunSummary.nullable(),
  problem: RuleProblem.nullable(),
  made: Stamp,
  changed: Stamp,
  /**
   * From 2.14 (`rule-checks.ts`), always there: false when `RuleBody` can't say this rule in full; the apps show “Can't
   * be changed here” and offer no edit. Absent below 2.14.
   */
  editable: z.boolean().optional(),
  /** From 2.14, for a rule that still has Home Assistant counterparts: how it compares with what they do. */
  check: RuleCheck.optional(),
  /** From 2.14, for rules made from one Home Assistant automation: they take over together. */
  group: RuleGroup.optional(),
  /** From 2.37 (`rule-burst.ts`), when one run can't be sent whole within the routines' rate limits. */
  burst: RuleBurst.optional(),
});
export type RuleRow = z.infer<typeof RuleRow>;

/** A rule in full: what it is made of, a program's settings and its latest runs (what each sent: `rules.runs`). */
export const RuleDetail = RuleRow.extend({
  body: RuleBody,
  settings: z.array(ProgramSettingRow).max(32),
  runs: z.array(RunSummary).max(5),
});
export type RuleDetail = z.infer<typeof RuleDetail>;

export const RulesInput = z.object({
  /** Only the rules that act in this room. */
  room: RoomId.optional(),
  after: RulesCursor.optional(),
  /** At most this many (50 when left out); fewer when more would make the answer too big, and `next` goes on. */
  limit: z.number().int().min(1).max(100).optional(),
});

export const RulesList = z.object({
  /** By room, then name. */
  rules: z.array(RuleRow).max(100),
  total: Count,
  next: RulesCursor.nullable(),
});

export const RuleRunsInput = z.object({
  rule: RuleId,
  after: RulesCursor.optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
/** Newest first; fewer than `limit` when more would make the answer too big, and `next` goes on. */
export const RuleRuns = z.object({ runs: z.array(RuleRun).max(50), next: RulesCursor.nullable() });

/**
 * A rule as the assistant or a person drafts it: a new one, or a change to `rule`. Strict, so nothing rides along. The
 * Home box checks every device, value, range and scene it names before it answers, and refuses a draft it couldn't
 * run (`not_found`, `not_controllable`, `out_of_range`).
 */
export const RuleDraftInput = z.strictObject({
  rule: RuleId.optional(),
  name: Name,
  body: RuleBody,
  /** The Home Assistant automations and energy manager switches it takes over, each once. */
  takesOver: z
    .array(HaCounterpartId)
    .max(8)
    .refine((ids) => new Set(ids).size === ids.length, 'each once'),
});

/** Who drafted it: the person in their own session, or the assistant for its link's person. */
export const DraftBy = z.object({ who: z.enum(['person', 'agent']), name: Name });

/** A draft, waiting for a person to confirm it until `until`: what it would be, as the Home box reads it. */
export const RuleDraft = z.object({
  draft: RuleDraftId,
  rule: RuleId.nullable(),
  name: Name,
  says: RuleSentence,
  body: RuleBody,
  rooms: z.array(RoomId).max(16),
  sets: z.array(ValueId).max(RULE_SETS_MAX),
  takesOver: z.array(HaCounterpart).max(8),
  /** A new rule is saved off; a changed one keeps its switch. */
  willBe: z.enum(['off', 'on']),
  by: DraftBy,
  until: Timestamp,
});
export type RuleDraft = z.infer<typeof RuleDraft>;

/** A person confirms a draft: a new rule is saved off, a change replaces the rule and keeps its switch. */
export const RuleSaveInput = z.strictObject({ draft: RuleDraftId });

/**
 * Switch a rule on or off. Home asks Home Assistant to stop the counterparts first. Uncertain ownership leaves
 * the affected rules off and answers `home_assistant`. From 2.46, only an owner who has seen this problem may
 * take over the same rules and counterparts with `confirmOwnership`. Accepting an unmatched check before the problem
 * appeared cannot settle ownership. When switched off, Home stops locally and asks Home Assistant to resume
 * what it used to run. From 2.14 a rule in a `group` switches with the group and an unmatched check answers
 * `check_needed` unless the owner says `anyway` (`rule-checks.ts`).
 */
export const RuleSwitchInput = z.strictObject({
  rule: RuleId,
  on: z.boolean(),
  anyway: z.boolean().optional(),
  /** 2.46. Accept possible simultaneous control by Home Assistant after Home has raised the problem. */
  confirmOwnership: z.literal(true).optional(),
});

/** The least role `rules.switch` needs for this input: taking over without a matched check (`anyway`) is the owner's. */
export function rulesSwitchNeed(input: unknown): 'owner' | 'admin' {
  if (typeof input !== 'object' || input === null) return 'admin';
  const ask = input as { anyway?: unknown; confirmOwnership?: unknown };
  return ask.anyway === true || ask.confirmOwnership === true ? 'owner' : 'admin';
}

/** Delete a rule: switched off first, so its counterparts in Home Assistant are on again. */
export const RuleDeleteOutput = z.object({
  deleted: z.literal(true),
  handedBack: z.array(HaCounterpartId).max(8),
});

/* Scenes --------------------------------------------------------------------------------------------------------- */

/** A value a scene sets, as `control` names it. */
export const SceneSet = z.strictObject({ device: DeviceId, control: ValueWord, value: ControlValue });
export type SceneSet = z.infer<typeof SceneSet>;

/** Whether any entry in a scene's `sets` uses a 2.8 colour value. */
export function sceneSetsUse28(sets: readonly SceneSet[]): boolean {
  return sets.some((s) => is28ControlValue(s.value));
}

/**
 * Whether an asker at `askerMinor` may draft an edit to a scene whose stored entries are `existingSets` and, from 2.40,
 * whose stored media steps are `existingMedia`. Returns an `unsupported_version` refusal when the scene contains 2.8
 * colour entries or media steps the asker can't show, keeping older apps from saving a stripped list and deleting the
 * scene's colour settings or media steps; null when editing is safe. The Home box asks it too before an older asker
 * saves a draft (`scenes.save`) with media steps, so such an asker never stores one it didn't see.
 */
export function sceneEditRefusal(
  existingSets: readonly SceneSet[],
  askerMinor: number,
  homeBox: HomeApiVersion,
  existingMedia: readonly unknown[] | null = null,
): { code: 'unsupported_version'; homeBox: HomeApiVersion; whoMustUpdate: 'whombat' } | null {
  if (
    (sceneSetsUse28(existingSets) && askerMinor < HOME_RULES_PEOPLE_MINOR) ||
    ((existingMedia?.length ?? 0) > 0 && askerMinor < HOME_MEDIA_SCENE_MINOR)
  ) {
    return { code: 'unsupported_version', homeBox, whoMustUpdate: 'whombat' };
  }
  return null;
}
const eachValueOnce = (all: readonly SceneSet[]) =>
  new Set(all.map((x) => `${x.device}.${x.control}`)).size === all.length;
/** What a scene sets, each value once: two wanted values for one light would leave it to chance which wins. */
export const SceneSets = z
  .array(SceneSet)
  .min(1)
  .max(SCENE_SETS_MAX)
  .refine(eachValueOnce, 'each value once');
/**
 * What a scene sets, as its row, draft and edit carry it: from 2.40 nothing at all when it has media steps
 * (`sceneDoesSomething`), else as `SceneSets`.
 */
const SceneSetsOrNone = z.array(SceneSet).max(SCENE_SETS_MAX).refine(eachValueOnce, 'each value once');

/**
 * A scene sets a value or (2.40) has a media step, and a room's scene's media steps stay in that room
 * (`sceneMediaRoomProblems`). `steps` picks the media steps from where the object keeps them.
 */
function sceneDoesSomething<T extends { sets: readonly SceneSet[]; room: string | null }>(
  steps: (scene: T) => readonly z.infer<typeof SceneMediaSteps>[number][] | undefined,
  base: readonly (string | number)[],
) {
  return (scene: T, ctx: z.RefinementCtx) => {
    const media = steps(scene);
    if (scene.sets.length === 0 && media === undefined)
      ctx.addIssue({ code: 'custom', path: ['sets'], message: 'a scene sets something' });
    for (const path of sceneMediaRoomProblems(scene.room, media, base))
      ctx.addIssue({ code: 'custom', path, message: 'stays in the scene’s room' });
  };
}

export const SceneRow = z
  .object({
    scene: SceneId,
    name: Name,
    says: RuleSentence,
    /** Its room, where it is a button; null for the whole home. */
    room: RoomId.nullable(),
    sets: SceneSetsOrNone,
    /** From 2.40: its media steps, in order, with what they ask of this person (`media-scene.ts`); absent with none. */
    media: SceneMediaView.optional(),
    /** The Home Assistant scene it was brought in from, if it was. */
    from: HaEntityId.nullable(),
    lastApplied: z.object({ at: Timestamp, by: SetBy }).nullable(),
    /** A device it sets is gone or can't be set any more. */
    problem: RuleProblem.nullable(),
    /** The rules that apply it: any of them may, so as many as there can be rules. */
    usedBy: z.array(RuleId).max(RULES_MAX),
  })
  .superRefine(sceneDoesSomething((row) => row.media?.steps, ['media', 'steps']));
export type SceneRow = z.infer<typeof SceneRow>;

export const ScenesInput = z.object({
  room: RoomId.optional(),
  after: RulesCursor.optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
export const ScenesList = z.object({
  scenes: z.array(SceneRow).max(100),
  total: Count,
  next: RulesCursor.nullable(),
});

export const SceneDraftInput = z
  .strictObject({
    scene: SceneId.optional(),
    name: Name,
    room: RoomId.nullable(),
    sets: SceneSetsOrNone,
    /** From 2.40: the scene's media steps, in order; absent with none. */
    media: SceneMediaSteps.optional(),
  })
  .superRefine(sceneDoesSomething((draft) => draft.media, ['media']));

export const SceneDraft = z
  .object({
    draft: RuleDraftId,
    scene: SceneId.nullable(),
    name: Name,
    says: RuleSentence,
    room: RoomId.nullable(),
    sets: SceneSetsOrNone,
    /** From 2.40: the scene's media steps, in order; absent with none. */
    media: SceneMediaSteps.optional(),
    by: DraftBy,
    until: Timestamp,
  })
  .superRefine(sceneDoesSomething((draft) => draft.media, ['media']));

/** Delete a scene; the rules that applied it say so (`scene_gone`) until someone changes them. */
export const SceneDeleteOutput = z.object({
  deleted: z.literal(true),
  usedBy: z.array(RuleId).max(RULES_MAX),
});

/**
 * Apply a scene, as one control per value: a request id per press (the same again after a lost answer sends nothing
 * and answers as before), nothing while paused, each value within its range. A screen applies only the scenes of a
 * room whose Room widget it shows (`screenMayApplyScene`). From 2.40 its media steps follow, in order
 * (`media-scene.ts`); `confirm` is the person's yes to the steps that ask them first, naming the digest of the steps
 * they were shown.
 */
export const SceneApplyInput = z.strictObject({
  scene: SceneId,
  request: RequestId,
  confirm: SceneMediaDigest.optional(),
});

export const SceneApplyOutput = z
  .object({
    scene: SceneId,
    request: RequestId,
    /** Everything reports what was wanted, some is on its way, or some was refused or not confirmed. */
    outcome: z.enum(['confirmed', 'on_its_way', 'partly']),
    /** Each value; from 2.40 none for a scene of media steps only. */
    values: z
      .array(
        z.object({
          value: ValueId,
          outcome: z.enum(['confirmed', 'on_its_way', 'not_confirmed', 'refused']),
          reading: Reading.nullable(),
        }),
      )
      .max(SCENE_SETS_MAX),
    /** From 2.40: how each media step went, in order (`media-scene.ts`); absent for a scene without them. */
    media: SceneMediaOutcomes.optional(),
    at: Timestamp,
    again: z.boolean(),
  })
  .refine((o) => o.values.length > 0 || o.media !== undefined, {
    path: ['values'],
    message: 'a press does something',
  })
  .refine((o) => sceneApplyOutcomeFits(o.outcome, o.media), {
    path: ['outcome'],
    message: 'partly when a step didn’t go',
  });
