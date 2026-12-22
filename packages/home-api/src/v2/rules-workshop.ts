/**
 * Home API 2.21: the routine workshop (`rules.workshop`), one call for the owner and admins with an `action` in and a
 * `status` out.
 *
 * - **Reusable scripts.** A template is a rule of steps (`StepsBody`) with typed parameters. Each parameter is bound to
 *   explicit fields of explicit steps (`TemplateSlot`), never to text inside them, so using a template only puts typed
 *   values in typed places and the result is an ordinary `RuleBody`. Using one makes a rule that starts off, after the
 *   person reviewed it (`instantiate`, then `instance.save`), as `rules.reuse` does. From 2.30 its `notify` steps
 *   may be incident alerts, but it holds no answer trigger (`alert_answer`). An app below 2.30 reads such a template
 *   without its incident parts and can't save over it: the Home box answers its `template.save` with
 *   `ruleEditRefusal` of the stored body, so it never drops roles, quiet hours, answers or expiry.
 * - **Helpers.** Toggles, numbers, choices, short texts, standalone timers, weekly schedules and values derived from
 *   others by a fixed operator. Each is a value `helper.<word>` that rules read and, where it may be set, set, with
 *   the `value` triggers, conditions and `set` steps rules already have. The Home box keeps and runs them itself.
 * - **Event permissions.** The webhook, MQTT and calendar sources the box's operator provisioned are listed by an
 *   opaque id and a name, never their token, path, topic, payload match or file. The owner chooses which rules hear
 *   each and which of its declared, bounded payload fields rules may read; nobody adds a source here.
 * - **Checks before and after.** A dry run says what a rule would do now without sending anything: whether each
 *   condition holds, the values it would change and to what, and who its messages would reach. `deliveries` says who
 *   a run's messages reached, and `skipped` why a rule did not act when it might have.
 * - **Safe undo.** Every save answers an undo ticket. Undo puts back what was there only while nothing changed since,
 *   and a rule it made only while it is still off.
 * - **Manual override.** From 2.32 a template may offer one (`hold`, `TemplateHold`): after a person changes a value
 *   the rule set, the rule leaves it alone for a while. The person sees it in the review and may choose another length
 *   within the template's bounds (`instantiate`'s `hold`); the save keeps exactly what the review showed. Below 2.32 a
 *   template's own length applies, as 2.31 kept the box's occupancy templates' 15 minutes, and its answers leave the
 *   hold out (`lighting-for-minor.ts`); the Home box answers its `template.save` over a template that offers one with
 *   `templateHoldEditRefusal`, so it never drops the override.
 *
 * Everything is answered from the Home box's own store: no internet, AI, Whombat or Home Assistant is needed, and a
 * linked Whombat's assistant or screen never asks it. No input carries free JSON, a secret or an expression.
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import {
  Count,
  DeviceId,
  deviceOfValue,
  Name,
  Reading,
  RoomId,
  RuleId,
  SceneId,
  StateWord,
  Timestamp,
  Unit,
  ValueId,
} from '../common.js';
import { RequestId, type ValueRange, ValueWord } from '../control.js';
import { ButtonPress, ButtonRef } from './button-steps.js';
import { PlaceMode } from './mode.js';
import { HOME_PEOPLE_MAX, PersonId } from './people.js';
import {
  ClockTime,
  RULE_NOTIFY_SAYS_MAX,
  RULE_NOTIFY_TITLE_MAX,
  RULE_STEPS_MAX,
  RuleNotifyTitle,
  RuleNotifyTo,
  RuleRunId,
  RuleSentence,
  RuleWhen,
  RunReading,
  StepsBody,
  Weekdays,
} from './rules.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';
import { cameraFieldsHold } from './workshop-cameras.js';

/** The minor of major 2 that brought the routine workshop. */
export const HOME_RULES_WORKSHOP_MINOR = 21;

/**
 * The routes a workshop call may come by: the home network and the box's own Link, never through a Whombat's relay,
 * so the box's local editor stays the household's own.
 */
export const RULES_WORKSHOP_ROUTES = ['home_network', 'own_link'] as const satisfies readonly HomeRoute[];
export function workshopRouteAllowed(route: HomeRoute): boolean {
  return (RULES_WORKSHOP_ROUTES as readonly HomeRoute[]).includes(route);
}

/** The longest manual override a template offers: a day. */
export const TEMPLATE_HOLD_MAX_SECONDS = 86_400;

/** The most templates a household keeps, besides the box's own. */
export const WORKSHOP_TEMPLATES_MAX = 64;
/** The most helpers a Home box keeps. */
export const WORKSHOP_HELPERS_MAX = 128;
/** The most parameters one template has, and the most fields one parameter fills. */
export const TEMPLATE_PARAMS_MAX = 12;
export const TEMPLATE_SLOTS_MAX = 8;
/** How long a save can be undone, by the person who made it. */
export const WORKSHOP_UNDO_MINUTES = 30;
/** How long an `instantiate` review waits for `instance.save`. */
export const WORKSHOP_REVIEW_MINUTES = 10;
/** The most rules one event source lets hear it, and the most payload fields it declares. */
export const EVENT_SOURCE_RULES_MAX = 32;
/** The most rules a helper or a refusal names; a helper counts the rest (`usedByMore`). */
export const WORKSHOP_RULE_REFS_MAX = 32;
export const EVENT_SOURCE_FIELDS_MAX = 8;
/** The most inputs one derived value reads. */
export const DERIVED_INPUTS_MAX = 16;
/** The longest text a text helper holds. */
export const HELPER_TEXT_MAX = 120;
/** The most expected changes and messages one dry run lists; the rest is counted. */
export const DRY_RUN_CHANGES_MAX = 96;
export const DRY_RUN_MESSAGES_MAX = 8;

export const TemplateId = z.string().regex(/^hk_[a-z2-7]{16}$/);
export type TemplateId = z.infer<typeof TemplateId>;
export const EventSourceId = z.string().regex(/^he_[a-z2-7]{16}$/);
export type EventSourceId = z.infer<typeof EventSourceId>;
/** A revision a save names, so an edit made meanwhile is never overwritten (`conflict`). */
export const WorkshopRevision = z.int().min(1).max(1_000_000_000);

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const AboutText = z
  .string()
  .trim()
  .min(1)
  .max(280)
  .regex(/^[^\p{Cc}]*$/u, 'one line');
/** Plain text a person sees, on one line, with no control characters. */
export const HelperText = z
  .string()
  .trim()
  .min(1)
  .max(HELPER_TEXT_MAX)
  .regex(/^[^\p{Cc}]*$/u, 'one line');

/* Helpers -------------------------------------------------------------------------------------------------------- */

/**
 * Helpers are values of the device `helper`, which the Home box never gives a real device, as `sun` holds the sun's
 * values: `helper.<word>`.
 */
export const HELPER_DEVICE = 'helper';
export const HelperValueId = z.string().regex(/^helper\.[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/);
export type HelperValueId = z.infer<typeof HelperValueId>;
export function helperValueId(word: ValueWord): HelperValueId {
  return `${HELPER_DEVICE}.${word}`;
}

/** The text helper's states besides its presets' words: nothing in it, or text a person typed. */
export const HELPER_TEXT_STATES = ['empty', 'custom'] as const;
/** A timer's states. Only running out makes it `finished`; a rule or a person sets the others. */
export const HELPER_TIMER_STATES = ['idle', 'active', 'paused', 'finished'] as const;
export const HELPER_TIMER_SET = ['active', 'paused', 'idle'] as const;

const Seconds = z.int().min(1).max(86_400);
const NumberBounds = z
  .strictObject({ min: z.number(), max: z.number(), step: z.number().positive(), unit: Unit })
  .refine((r) => r.min < r.max && r.step <= r.max - r.min, 'min below max, a step fits');
const StateWords = z.array(StateWord).min(2).max(16).refine(unique, 'each once');
const DerivedInputs = z.array(ValueId).min(2).max(DERIVED_INPUTS_MAX).refine(unique, 'each once');
/** After how long without a new reading an input stops counting. */
const StaleAfter = z.int().min(60).max(86_400);

/**
 * A value worked out from others by a fixed operator, never an expression: the lowest, highest, mean or sum of numbers
 * in one unit; on while a number is above `above` until it falls below `below`; or whether any or all of some switches
 * or contacts are on or open. It is unknown until `atLeast` inputs read fresh.
 */
export const DerivedOf = z.discriminatedUnion('op', [
  z
    .strictObject({
      op: z.enum(['min', 'max', 'mean', 'sum']),
      inputs: DerivedInputs,
      unit: Unit,
      atLeast: z.int().min(1).max(DERIVED_INPUTS_MAX),
      staleAfter: StaleAfter,
    })
    .refine((d) => d.atLeast <= d.inputs.length, 'at most every input'),
  z
    .strictObject({
      op: z.literal('threshold'),
      input: ValueId,
      above: z.number(),
      below: z.number(),
      staleAfter: StaleAfter,
    })
    .refine((d) => d.below <= d.above, 'below at most above'),
  z
    .strictObject({
      op: z.enum(['any_on', 'all_on', 'any_open', 'all_open']),
      inputs: DerivedInputs,
      atLeast: z.int().min(1).max(DERIVED_INPUTS_MAX),
      staleAfter: StaleAfter,
    })
    .refine((d) => d.atLeast <= d.inputs.length, 'at most every input'),
]);
export type DerivedOf = z.infer<typeof DerivedOf>;

/** One block of a weekly schedule: on from `from` to `to` on these days, `to` before `from` going through midnight. */
export const ScheduleBlock = z
  .strictObject({ days: Weekdays, from: ClockTime, to: ClockTime })
  .refine((b) => b.from !== b.to, 'from and to differ');

/**
 * What a helper is. `initial` is what it holds after a restart; null keeps what it had (unknown the first time).
 * A text's presets are words with their text, which rules set and test; text a person types reads `custom`.
 */
export const HelperSpec = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('toggle'), initial: z.boolean().nullable() }),
  z
    .strictObject({ kind: z.literal('number'), range: NumberBounds, initial: z.number().nullable() })
    .refine(
      (h) => h.initial === null || (h.initial >= h.range.min && h.initial <= h.range.max),
      'initial in range',
    ),
  z
    .strictObject({ kind: z.literal('choice'), options: StateWords, initial: StateWord.nullable() })
    .refine((h) => h.initial === null || h.options.includes(h.initial), 'initial is an option'),
  z.strictObject({
    kind: z.literal('text'),
    presets: z
      .array(z.strictObject({ word: StateWord, text: HelperText }))
      .max(16)
      .refine((all) => unique(all.map((p) => p.word)), 'each word once')
      .refine(
        (all) => all.every((p) => !(HELPER_TEXT_STATES as readonly string[]).includes(p.word)),
        'empty and custom are taken',
      ),
  }),
  z.strictObject({ kind: z.literal('timer'), seconds: Seconds, keepsAcrossRestart: z.boolean() }),
  z.strictObject({
    kind: z.literal('schedule'),
    blocks: z.array(ScheduleBlock).min(1).max(28),
  }),
  z.strictObject({ kind: z.literal('derived'), of: DerivedOf }),
]);
export type HelperSpec = z.infer<typeof HelperSpec>;

/** What a rule reads of a helper, as a `Reading`'s kind. */
export function helperReadingKind(spec: HelperSpec): 'on' | 'number' | 'state' | 'open' {
  switch (spec.kind) {
    case 'toggle':
    case 'schedule':
      return 'on';
    case 'number':
      return 'number';
    case 'choice':
    case 'text':
    case 'timer':
      return 'state';
    case 'derived':
      if (spec.of.op === 'threshold' || spec.of.op === 'any_on' || spec.of.op === 'all_on') return 'on';
      if (spec.of.op === 'any_open' || spec.of.op === 'all_open') return 'open';
      return 'number';
  }
}

/**
 * What a rule's `set` step may set a helper to, as control's range; null when no rule sets it (a schedule, a derived
 * value, a text without presets). A timer set `active` starts for its `seconds` again, `paused` holds it, `idle`
 * stops it; a text set `empty` clears it or a preset's word writes that preset's text.
 */
export function helperWritableRange(spec: HelperSpec): ValueRange | null {
  switch (spec.kind) {
    case 'toggle':
      return { kind: 'on' };
    case 'number':
      return { kind: 'number', ...spec.range };
    case 'choice':
      return { kind: 'state', states: [...spec.options] };
    case 'text':
      return spec.presets.length
        ? { kind: 'state', states: ['empty', ...spec.presets.map((p) => p.word)] }
        : null;
    case 'timer':
      return { kind: 'state', states: [...HELPER_TIMER_SET] };
    case 'schedule':
    case 'derived':
      return null;
  }
}

/** A helper as the workshop lists it, with what it reads now (null: unknown). */
export const HelperRow = z
  .strictObject({
    helper: ValueWord,
    value: HelperValueId,
    name: Name,
    spec: HelperSpec,
    reading: Reading.nullable(),
    /** A text helper's text; null for an empty one and for every other kind. */
    text: HelperText.nullable(),
    /** When a running timer runs out; null otherwise. */
    endsAt: Timestamp.nullable(),
    /** The rules that read or set it. */
    usedBy: z.array(RuleId).max(WORKSHOP_RULE_REFS_MAX),
    usedByMore: Count,
    problem: z
      .discriminatedUnion('problem', [
        z.strictObject({ problem: z.literal('input_gone'), value: ValueId }),
        z.strictObject({ problem: z.literal('stale') }),
        z.strictObject({ problem: z.literal('cycle'), value: ValueId }),
      ])
      .nullable(),
    revision: WorkshopRevision,
  })
  .refine((h) => h.value === helperValueId(h.helper), 'its own value')
  .refine((h) => h.spec.kind === 'text' || h.text === null, 'text only for a text')
  .refine((h) => h.spec.kind === 'timer' || h.endsAt === null, 'endsAt only for a timer');
export type HelperRow = z.infer<typeof HelperRow>;

/** What a person sets a helper to by hand. A schedule and a derived value are never set. */
export const HelperSetTo = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('toggle'), on: z.boolean() }),
  z.strictObject({ kind: z.literal('number'), value: z.number() }),
  z.strictObject({ kind: z.literal('choice'), value: StateWord }),
  z.strictObject({ kind: z.literal('text'), text: HelperText.nullable() }),
  z.strictObject({
    kind: z.literal('timer'),
    do: z.enum(['start', 'pause', 'resume', 'cancel']),
    /** For `start` only: this run's length instead of the timer's own. */
    seconds: Seconds.optional(),
  }),
]);
export type HelperSetTo = z.infer<typeof HelperSetTo>;

/* Event sources -------------------------------------------------------------------------------------------------- */

/** Event sources' values are those of the device `event`, which the Home box never gives a real device. */
export const EVENT_DEVICE = 'event';
export const EventValueId = z.string().regex(/^event\.[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/);
export type EventValueId = z.infer<typeof EventValueId>;

/**
 * A payload field the operator declared for a source, typed and bounded: a number in a range, on or off, or one of a
 * few words. Free text never crosses: it could carry a secret or words meant to steer someone.
 */
export const PayloadField = z.discriminatedUnion('type', [
  z
    .strictObject({
      type: z.literal('number'),
      field: ValueWord,
      name: Name,
      min: z.number(),
      max: z.number(),
      unit: Unit,
    })
    .refine((f) => f.min < f.max, 'min below max'),
  z.strictObject({ type: z.literal('switch'), field: ValueWord, name: Name }),
  z.strictObject({ type: z.literal('choice'), field: ValueWord, name: Name, options: StateWords }),
]);
export type PayloadField = z.infer<typeof PayloadField>;

const RuleRef = z.strictObject({ rule: RuleId, name: Name });

/**
 * A provisioned source. Rules hear it through its `value`: a webhook's, an MQTT message's or (from 2.31) a camera
 * row's reads state `received` for the moment its rules run and `idle` otherwise; a calendar's reads on while one of
 * its events is going on. A field rules may read (`exposed`) has a value of its own holding the last accepted event's
 * field. `state`: whether it can deliver now (`not_ready`: its listener, broker, feed or camera isn't there, or the
 * camera can't report what the row takes; `off`: nobody may hear it). A camera row's fields are choices named `kind`,
 * `area` or `zone` (`cameraFieldsHold`); it never carries a picture, a stream or the event's own id. Below 2.31 camera
 * rows aren't listed (`withoutCameraSources`).
 */
export const EventSourceRow = z
  .strictObject({
    source: EventSourceId,
    kind: z.enum(['webhook', 'mqtt', 'calendar', 'camera']),
    name: Name,
    value: EventValueId,
    state: z.enum(['ready', 'not_ready', 'off']),
    /** A webhook's methods; empty for the others. */
    methods: z
      .array(z.enum(['POST', 'PUT']))
      .max(2)
      .refine(unique, 'each once'),
    fields: z
      .array(z.strictObject({ field: PayloadField, value: EventValueId, exposed: z.boolean() }))
      .max(EVENT_SOURCE_FIELDS_MAX)
      .refine((all) => unique(all.map((f) => f.field.field)), 'each field once'),
    rules: z.array(RuleRef).max(EVENT_SOURCE_RULES_MAX),
    last: Timestamp.nullable(),
    revision: WorkshopRevision,
  })
  .refine((s) => s.kind === 'webhook' || s.methods.length === 0, 'methods are a webhook’s')
  .refine((s) => s.kind !== 'calendar' || s.fields.length === 0, 'a calendar has no payload')
  .refine((s) => s.kind !== 'camera' || cameraFieldsHold(s.fields.map((f) => f.field)), 'a camera’s fields');
export type EventSourceRow = z.infer<typeof EventSourceRow>;

/* Templates ------------------------------------------------------------------------------------------------------ */

/** The part of a template's body a slot is in; `until_when` has one element, index 0. */
export const TemplatePart = z.enum(['when', 'onlyIf', 'do', 'until_when', 'until_do']);
export type TemplatePart = z.infer<typeof TemplatePart>;
export const TemplateField = z.enum([
  'target',
  'value',
  'source',
  'than',
  'for',
  'at',
  'from',
  'to',
  'days',
  'offset',
  'seconds',
  'scene',
  'mode',
  'recipients',
  'title',
  'says',
  /* From 2.54: a `button` start's button and its press, together. */
  'button',
]);
export type TemplateField = z.infer<typeof TemplateField>;

/** One field of one explicit trigger, condition or step that a parameter fills. */
export const TemplateSlot = z.strictObject({
  part: TemplatePart,
  index: z
    .int()
    .min(0)
    .max(RULE_STEPS_MAX - 1),
  field: TemplateField,
});
export type TemplateSlot = z.infer<typeof TemplateSlot>;

/** A writable value of a device: what a `set` step names. */
export const TargetArg = z.strictObject({ device: DeviceId, control: ValueWord });

export const PARAM_FIELDS = {
  target: ['target'],
  source: ['source'],
  button: ['button'],
  number: ['value', 'than'],
  switch: ['value'],
  choice: ['value'],
  duration: ['for', 'seconds'],
  time: ['at', 'from', 'to'],
  days: ['days'],
  offset: ['offset'],
  scene: ['scene'],
  mode: ['mode'],
  recipients: ['recipients'],
  message: ['title', 'says'],
} as const satisfies Record<string, readonly TemplateField[]>;
export type TemplateParamKind = keyof typeof PARAM_FIELDS;
export const TEMPLATE_PARAM_KINDS = Object.keys(PARAM_FIELDS) as [TemplateParamKind, ...TemplateParamKind[]];

const ParamBase = {
  param: ValueWord,
  name: Name,
  /** Without an argument, the body's own value stays; a required parameter must have one. */
  required: z.boolean(),
  at: z.array(TemplateSlot).min(1).max(TEMPLATE_SLOTS_MAX),
};
const Offset = z.int().min(-240).max(240);
const READS = ['number', 'on', 'open', 'presence', 'state'] as const;
const RANGES = ['on', 'open', 'number', 'state', 'colour'] as const;

/** A typed parameter of a template: what kind of value it takes, within what, and the fields it fills. */
export const TemplateParam = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('target'),
    ...ParamBase,
    ranges: z.array(z.enum(RANGES)).min(1).max(RANGES.length).refine(unique, 'each once'),
  }),
  z.strictObject({
    kind: z.literal('source'),
    ...ParamBase,
    reads: z.array(z.enum(READS)).min(1).max(READS.length).refine(unique, 'each once'),
  }),
  z
    .strictObject({
      kind: z.literal('number'),
      ...ParamBase,
      min: z.number(),
      max: z.number(),
      step: z.number().positive(),
    })
    .refine((p) => p.min < p.max && p.step <= p.max - p.min, 'min below max, a step fits'),
  /* From 2.54: a button and how it is pushed. A template with one is left out below 2.54. */
  z.strictObject({ kind: z.literal('button'), ...ParamBase }),
  z.strictObject({ kind: z.literal('switch'), ...ParamBase }),
  z.strictObject({ kind: z.literal('choice'), ...ParamBase, options: StateWords }),
  z
    .strictObject({ kind: z.literal('duration'), ...ParamBase, min: Seconds, max: Seconds })
    .refine((p) => p.min <= p.max, 'min at most max'),
  z.strictObject({ kind: z.literal('time'), ...ParamBase }),
  z.strictObject({ kind: z.literal('days'), ...ParamBase }),
  z.strictObject({ kind: z.literal('offset'), ...ParamBase }),
  z.strictObject({ kind: z.literal('scene'), ...ParamBase }),
  z.strictObject({ kind: z.literal('mode'), ...ParamBase }),
  z.strictObject({ kind: z.literal('recipients'), ...ParamBase }),
  z.strictObject({ kind: z.literal('message'), ...ParamBase, max: z.int().min(1).max(RULE_NOTIFY_SAYS_MAX) }),
]);
export type TemplateParam = z.infer<typeof TemplateParam>;

/** A value for one parameter, of the parameter's kind. */
export const TemplateArgValue = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('target'), ...TargetArg.shape }),
  z.strictObject({ kind: z.literal('source'), value: ValueId }),
  z.strictObject({ kind: z.literal('button'), button: ButtonRef, press: ButtonPress }),
  z.strictObject({ kind: z.literal('number'), value: z.number() }),
  z.strictObject({ kind: z.literal('switch'), value: z.boolean() }),
  z.strictObject({ kind: z.literal('choice'), value: StateWord }),
  z.strictObject({ kind: z.literal('duration'), seconds: Seconds }),
  z.strictObject({ kind: z.literal('time'), at: ClockTime }),
  z.strictObject({ kind: z.literal('days'), days: Weekdays }),
  z.strictObject({ kind: z.literal('offset'), minutes: Offset }),
  z.strictObject({ kind: z.literal('scene'), scene: SceneId }),
  z.strictObject({ kind: z.literal('mode'), mode: PlaceMode }),
  z.strictObject({ kind: z.literal('recipients'), to: RuleNotifyTo }),
  z.strictObject({
    kind: z.literal('message'),
    text: z
      .string()
      .trim()
      .min(1)
      .max(RULE_NOTIFY_SAYS_MAX)
      .regex(/^[^\p{Cc}]*$/u, 'one line'),
  }),
]);
export type TemplateArgValue = z.infer<typeof TemplateArgValue>;
export const TemplateArg = z.strictObject({ param: ValueWord, value: TemplateArgValue });
export type TemplateArg = z.infer<typeof TemplateArg>;

type Body = z.infer<typeof StepsBody>;
type Element = Record<string, unknown>;

/** The element a slot points at, or null when the body has none there. */
function slotElement(body: Body, slot: TemplateSlot): Element | null {
  const list: readonly unknown[] | null =
    slot.part === 'when'
      ? body.when
      : slot.part === 'onlyIf'
        ? body.onlyIf
        : slot.part === 'do'
          ? body.do
          : slot.part === 'until_do'
            ? (body.until?.do ?? null)
            : body.until
              ? [body.until.when]
              : null;
  const element = list?.[slot.index];
  return element && typeof element === 'object' ? (element as Element) : null;
}

/** Whether `field` names a field the element at `slot` has, by the element's kind. */
function slotFieldFits(element: Element, part: TemplatePart, field: TemplateField): boolean {
  const test = (element.test ?? null) as { is?: string } | null;
  if (part === 'do' || part === 'until_do') {
    switch (element.do) {
      case 'set':
        return field === 'target' || field === 'value';
      case 'wait':
        return field === 'seconds';
      case 'scene':
        return field === 'scene';
      case 'mode':
        return field === 'mode';
      case 'notify':
        return field === 'recipients' || field === 'title' || field === 'says';
      default:
        return false;
    }
  }
  if (part === 'onlyIf') {
    if (element.if === 'value')
      return field === 'source' || (field === 'than' && (test?.is === 'above' || test?.is === 'below'));
    if (element.if === 'time') return field === 'from' || field === 'to' || field === 'days';
    return false;
  }
  switch (element.on) {
    case 'value':
      return (
        field === 'source' ||
        field === 'for' ||
        (field === 'than' && (test?.is === 'above' || test?.is === 'below'))
      );
    case 'time':
      return field === 'at' || field === 'days';
    case 'sun':
      return field === 'offset' || field === 'days';
    case 'mode':
      return field === 'mode';
    case 'button':
      return field === 'button';
    default:
      return false;
  }
}

/** A parameter's own bounds, against the field it fills: a wait lasts at most an hour, a title 80 characters. */
function paramFitsField(param: TemplateParam, field: TemplateField): boolean {
  if (param.kind === 'duration' && field === 'seconds') return param.max <= 3600;
  if (param.kind === 'message' && field === 'title') return param.max <= RULE_NOTIFY_TITLE_MAX;
  return true;
}

/**
 * Why a template's parameters don't fit its body, as paths: a slot pointing at nothing or at a field that element
 * hasn't, a field of the wrong kind for its parameter, a field filled twice, or a parameter named twice. Empty when it
 * fits. Pure, so the apps check a template the same way the Home box does.
 */
export function templateSlotProblems(body: Body, params: readonly TemplateParam[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const names = new Set<string>();
  params.forEach((param, p) => {
    if (names.has(param.param)) problems.push(`params.${p}.param`);
    names.add(param.param);
    param.at.forEach((slot, s) => {
      const path = `params.${p}.at.${s}`;
      const key = `${slot.part}.${slot.index}.${slot.field}`;
      const element = slotElement(body, slot);
      const fields: readonly TemplateField[] = PARAM_FIELDS[param.kind];
      if (
        !element ||
        !fields.includes(slot.field) ||
        !slotFieldFits(element, slot.part, slot.field) ||
        !paramFitsField(param, slot.field) ||
        seen.has(key)
      )
        problems.push(path);
      seen.add(key);
    });
  });
  return problems;
}

const fitsSlots = (t: { body: Body; params: readonly TemplateParam[] }, ctx: z.RefinementCtx) => {
  for (const path of templateSlotProblems(t.body, t.params))
    ctx.addIssue({ code: 'custom', message: 'parameter does not fit the body', path: path.split('.') });
  // An answer trigger acts on one rule's own alert, so it belongs to the rule made from a template, not the template.
  // Leaving it out also keeps every parameter's place the same for an app below 2.30, which hears a body without one.
  t.body.when.forEach((w, i) => {
    if (w.on === 'alert_answer')
      ctx.addIssue({
        code: 'custom',
        message: 'a template has no answer trigger',
        path: ['body', 'when', i],
      });
  });
  if (t.body.until?.when.on === 'alert_answer')
    ctx.addIssue({
      code: 'custom',
      message: 'a template has no answer trigger',
      path: ['body', 'until', 'when'],
    });
};
const TemplateParams = z.array(TemplateParam).max(TEMPLATE_PARAMS_MAX);

const HoldSeconds = z.int().min(0).max(TEMPLATE_HOLD_MAX_SECONDS);
/** Whether a person's change holds off the rule for that value (`device`) or for every value the rule sets (`rule`). */
export const HoldScope = z.enum(['device', 'rule']);

/**
 * From 2.32, a template's manual override: after a person changes a value a rule made from it set (a light switched by
 * hand), the rule leaves that value (`device`) or all it sets (`rule`) alone for `seconds`. The person may choose
 * another length from `min` to `max` when they use it; with `min` 0 they may switch it off.
 */
export const TemplateHold = z
  .strictObject({ name: Name, seconds: HoldSeconds, min: HoldSeconds, max: HoldSeconds, scope: HoldScope })
  .refine((h) => h.min <= h.seconds && h.seconds <= h.max, 'min ≤ seconds ≤ max');
export type TemplateHold = z.infer<typeof TemplateHold>;

/** The override a review shows and its save keeps; null for none. */
export const ReviewedHold = z.strictObject({ seconds: HoldSeconds.min(1), scope: HoldScope });
export type ReviewedHold = z.infer<typeof ReviewedHold>;

/** Origin shared by saved templates and their summaries. */
export const SAVED_TEMPLATE_ORIGIN = 'household' as const;

/** A template in full. The box's own (`built_in`) are not changed or removed here. */
export const WorkshopTemplate = z
  .strictObject({
    template: TemplateId,
    name: Name,
    about: AboutText,
    origin: z.enum(['built_in', SAVED_TEMPLATE_ORIGIN]),
    body: StepsBody,
    params: TemplateParams,
    /** From 2.32: the manual override it offers; absent for none. */
    hold: TemplateHold.optional(),
    revision: WorkshopRevision,
    changed: z.strictObject({ by: Name, at: Timestamp }).nullable(),
  })
  .superRefine(fitsSlots);
export type WorkshopTemplate = z.infer<typeof WorkshopTemplate>;

const TemplateSummary = z.strictObject({
  template: TemplateId,
  name: Name,
  about: AboutText,
  origin: z.enum(['built_in', SAVED_TEMPLATE_ORIGIN]),
  params: z
    .array(
      z.strictObject({
        param: ValueWord,
        name: Name,
        kind: z.enum(TEMPLATE_PARAM_KINDS),
        required: z.boolean(),
      }),
    )
    .max(TEMPLATE_PARAMS_MAX),
  revision: WorkshopRevision,
});

/** Why `instantiate` couldn't put a value in its place: the first three are the Home box's own checks. */
export const InstanceProblemWhy = z.enum([
  'not_found',
  'not_controllable',
  'not_readable',
  'missing',
  'unknown_param',
  'wrong_kind',
  'out_of_range',
  'twice',
  'invalid_body',
]);
export const InstanceProblem = z.strictObject({ param: ValueWord.nullable(), why: InstanceProblemWhy });
export type InstanceProblem = z.infer<typeof InstanceProblem>;

function argFits(param: TemplateParam, value: TemplateArgValue): boolean {
  switch (param.kind) {
    case 'number': {
      if (value.kind !== 'number') return false;
      const steps = (value.value - param.min) / param.step;
      return (
        value.value >= param.min && value.value <= param.max && Math.abs(steps - Math.round(steps)) < 1e-9
      );
    }
    case 'choice':
      return value.kind === 'choice' && param.options.includes(value.value);
    case 'duration':
      return value.kind === 'duration' && value.seconds >= param.min && value.seconds <= param.max;
    case 'message':
      return value.kind === 'message' && value.text.length <= param.max;
    default:
      return true;
  }
}

/** The body's field at `slot` set to the argument; the element was checked against its parameter already. */
function fillSlot(element: Element, field: TemplateField, value: TemplateArgValue): void {
  const test = element.test as Record<string, unknown> | undefined;
  switch (value.kind) {
    case 'target':
      element.device = value.device;
      element.control = value.control;
      return;
    case 'source':
      element.value = value.value;
      return;
    case 'number':
      if (field === 'than' && test) test.than = value.value;
      else element.value = value.value;
      return;
    case 'switch':
    case 'choice':
      element.value = value.value;
      return;
    case 'duration':
      element[field === 'for' ? 'for' : 'seconds'] = value.seconds;
      return;
    case 'time':
      element[field] = value.at;
      return;
    case 'days':
      element.days = [...value.days];
      return;
    case 'offset':
      element.offset = value.minutes;
      return;
    case 'scene':
      element.scene = value.scene;
      return;
    case 'mode':
      element.to = value.mode;
      return;
    case 'recipients':
      element.to = value.to;
      return;
    case 'message':
      element[field] = value.text;
      return;
    case 'button':
      element.button = value.button;
      element.press = value.press;
      return;
    default:
      // A new kind of answer must fill its slot: a forgotten one would keep the template's own, unseen.
      value satisfies never;
  }
}

/**
 * The rule body a template makes with these arguments, worked out the same way on the Home box and in the apps: each
 * argument goes in the fields its parameter names and nowhere else, then the whole is read again as a rule. The Home
 * box then checks the devices, values, scenes and people it names (`not_found`, `not_controllable`, `not_readable`).
 * From 2.32 `hold` is the person's length of the template's manual override (its own when left out): one the template
 * doesn't offer is `unknown_param` and one outside its bounds `out_of_range`, both with no `param`. For a template
 * that offers one, the result says the override the save keeps (null: none).
 */
export function instantiateTemplate(
  template: { body: Body; params: readonly TemplateParam[]; hold?: TemplateHold },
  args: readonly TemplateArg[],
  hold?: number,
): { ok: true; body: Body; hold?: ReviewedHold | null } | { ok: false; problems: InstanceProblem[] } {
  const problems: InstanceProblem[] = [];
  // A hold is no parameter of the body, so its problems name none: a template without one, or a length out of bounds.
  const offered = template.hold;
  if (hold !== undefined && !offered) problems.push({ param: null, why: 'unknown_param' });
  else if (hold !== undefined && offered && (hold < offered.min || hold > offered.max))
    problems.push({ param: null, why: 'out_of_range' });
  const given = new Map<string, TemplateArgValue>();
  for (const arg of args) {
    const param = template.params.find((p) => p.param === arg.param);
    if (!param) problems.push({ param: arg.param, why: 'unknown_param' });
    else if (given.has(arg.param)) problems.push({ param: arg.param, why: 'twice' });
    else if (param.kind !== arg.value.kind) problems.push({ param: arg.param, why: 'wrong_kind' });
    else if (!argFits(param, arg.value)) problems.push({ param: arg.param, why: 'out_of_range' });
    given.set(arg.param, arg.value);
  }
  for (const param of template.params)
    if (param.required && !given.has(param.param)) problems.push({ param: param.param, why: 'missing' });
  if (problems.length) return { ok: false, problems };
  if (templateSlotProblems(template.body, template.params).length)
    return { ok: false, problems: [{ param: null, why: 'invalid_body' }] };
  // A JSON copy: the body is plain data, and the phone's engine may lack `structuredClone`.
  const body = JSON.parse(JSON.stringify(template.body)) as Body;
  for (const param of template.params) {
    const value = given.get(param.param);
    if (!value) continue;
    for (const slot of param.at) {
      const element = slotElement(body, slot);
      if (element) fillSlot(element, slot.field, value);
    }
  }
  const read = StepsBody.safeParse(body);
  if (!read.success) return { ok: false, problems: [{ param: null, why: 'invalid_body' }] };
  if (!offered) return { ok: true, body: read.data };
  const seconds = hold ?? offered.seconds;
  return { ok: true, body: read.data, hold: seconds > 0 ? { seconds, scope: offered.scope } : null };
}

/* Dry runs, deliveries and skipped runs -------------------------------------------------------------------------- */

/** A reading the workshop may show: whether someone is present is never one. */
const ShownReading = RunReading.refine((r) => r.kind !== 'presence', 'presence stays private');
const ShownWhen = RuleWhen.nullable();

/** What a dry run is of: a saved rule, or an `instantiate` review not saved yet. */
export const DryRunOf = z.discriminatedUnion('of', [
  z.strictObject({ of: z.literal('rule'), rule: RuleId }),
  z.strictObject({ of: z.literal('review'), review: RequestId }),
]);

/** A value a dry run expects to change, as control would take it now. */
export const ExpectedChange = z
  .strictObject({
    step: z
      .int()
      .min(0)
      .max(RULE_STEPS_MAX - 1),
    /** Set by its own step, by a scene it applies, or a helper. */
    via: z.enum(['set', 'scene', 'helper']),
    device: DeviceId,
    value: ValueId,
    name: Name,
    now: Reading.nullable(),
    wanted: Reading,
    expect: z.enum(['change', 'already', 'refused', 'unknown']),
    refused: z.enum(['out_of_range', 'read_only', 'unreachable', 'not_for_scenes', 'paused']).nullable(),
  })
  .refine((c) => deviceOfValue(c.value) === c.device, 'the device’s own value')
  .refine((c) => (c.expect === 'refused') === (c.refused !== null), 'a reason only when refused');
export type ExpectedChange = z.infer<typeof ExpectedChange>;

/** Who a message would reach now, or why it wouldn't reach that person. */
export const MESSAGE_WOULD = ['deliver', 'muted', 'no_devices', 'link_off', 'rate_limited'] as const;
/** How a message did for one person: sent to their phones, waiting to be sent, or why not. */
export const MESSAGE_STATUS = [
  'sent',
  'pending',
  'link_off',
  'no_devices',
  'muted',
  'rate_limited',
  'unreachable',
] as const;
const Recipient = { person: PersonId, name: Name };

export const DryRun = z
  .strictObject({
    of: DryRunOf,
    part: z.enum(['do', 'until']),
    at: Timestamp,
    /** A dry run never sends anything. */
    sent: z.literal(0),
    /** Whether it would act if it started now: it would, what must hold doesn't, control is paused, it is off. */
    would: z.enum(['act', 'not_met', 'paused', 'off']),
    /** Each trigger: when it would start the rule next (null: on a change, not a time), and whether it may. */
    triggers: z
      .array(z.strictObject({ when: ShownWhen, next: Timestamp.nullable(), permitted: z.boolean() }))
      .max(8),
    /** Each condition, in order: whether it holds now (null: unknown) and what it read. */
    conditions: z
      .array(z.strictObject({ holds: z.boolean().nullable(), reading: ShownReading.nullable() }))
      .max(8),
    changes: z.array(ExpectedChange).max(DRY_RUN_CHANGES_MAX),
    changesMore: Count,
    mode: z.strictObject({ now: PlaceMode, to: PlaceMode }).nullable(),
    messages: z
      .array(
        z.strictObject({
          step: z
            .int()
            .min(0)
            .max(RULE_STEPS_MAX - 1),
          title: RuleNotifyTitle,
          urgent: z.boolean(),
          recipients: z
            .array(z.strictObject({ ...Recipient, would: z.enum(MESSAGE_WOULD) }))
            .max(HOME_PEOPLE_MAX),
        }),
      )
      .max(DRY_RUN_MESSAGES_MAX),
    messagesMore: Count,
    /** The waits on its way, in seconds. */
    waits: z
      .int()
      .min(0)
      .max(RULE_STEPS_MAX * 3600),
  })
  .refine(fitsHomePage);
export type DryRun = z.infer<typeof DryRun>;

/** Why a rule didn't act when one of its triggers came. */
export const SkipWhy = z.discriminatedUnion('why', [
  z.strictObject({ why: z.literal('off') }),
  z.strictObject({ why: z.literal('paused') }),
  /** The condition at `index` didn't hold, with what it read (a private one without). */
  z.strictObject({
    why: z.literal('not_met'),
    index: z.int().min(0).max(7),
    reading: ShownReading.nullable(),
  }),
  z.strictObject({ why: z.literal('already_running') }),
  z.strictObject({ why: z.literal('queue_full') }),
  z.strictObject({ why: z.literal('not_permitted'), source: EventSourceId }),
  z.strictObject({ why: z.literal('source_not_ready'), source: EventSourceId }),
  z.strictObject({ why: z.literal('stale'), value: ValueId }),
  z.strictObject({ why: z.literal('helper_unknown'), value: HelperValueId }),
  z.strictObject({ why: z.literal('needs_place') }),
  z.strictObject({ why: z.literal('backed_off') }),
  z.strictObject({ why: z.literal('cooldown') }),
  /** From 2.59: it starts from or looks at the alarm, which only rehearses. Below it: `not_met`, without a reading. */
  z.strictObject({ why: z.literal('alarm_rehearsal') }),
  /** The Home box wasn't running when it should have, from `down` on. */
  z.strictObject({ why: z.literal('missed'), down: Timestamp }),
]);
export type SkipWhy = z.infer<typeof SkipWhy>;

export const SkippedRun = z.strictObject({
  at: Timestamp,
  part: z.enum(['do', 'until']),
  because: ShownWhen,
  skip: SkipWhy,
});

/* Saves and undo ------------------------------------------------------------------------------------------------- */

/** What a save made, and what an undo put back. */
export const WorkshopSaved = z.discriminatedUnion('what', [
  /** A rule from a template: always off. */
  z.strictObject({ what: z.literal('rule'), rule: RuleId, on: z.literal(false) }),
  z.strictObject({ what: z.literal('template'), template: TemplateId }),
  z.strictObject({ what: z.literal('template_removed'), template: TemplateId }),
  z.strictObject({ what: z.literal('helper'), helper: ValueWord }),
  z.strictObject({ what: z.literal('helper_removed'), helper: ValueWord }),
  z.strictObject({ what: z.literal('permissions'), source: EventSourceId }),
]);
export type WorkshopSaved = z.infer<typeof WorkshopSaved>;

/**
 * Why the workshop didn't do it: gone, changed since the revision named (`conflict`), past its time (`expired`), too
 * many, still used by rules (`in_use`, with them), the box's own template (`not_editable`), a derived value reading
 * itself (`cycle`), an undo of a rule someone switched on (`rule_on`) or of something changed since (`changed_since`).
 */
export const WorkshopRefused = z.strictObject({
  status: z.literal('refused'),
  why: z.enum([
    'not_found',
    'conflict',
    'expired',
    'full',
    'in_use',
    'not_editable',
    'cycle',
    'rule_on',
    'changed_since',
  ]),
  usedBy: z.array(RuleRef).max(WORKSHOP_RULE_REFS_MAX),
});

/* The call ------------------------------------------------------------------------------------------------------- */

const TemplateEdit = z.strictObject({
  action: z.literal('template.save'),
  /** Absent for a new one. */
  template: TemplateId.optional(),
  revision: WorkshopRevision.optional(),
  name: Name,
  about: AboutText,
  body: StepsBody,
  params: TemplateParams,
  /** From 2.32: the manual override it offers. */
  hold: TemplateHold.optional(),
});

export const RulesWorkshopInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('templates'), after: Cursor.optional() }),
  z.strictObject({ action: z.literal('template'), template: TemplateId }),
  TemplateEdit.superRefine(fitsSlots).refine(
    (t) => (t.template === undefined) === (t.revision === undefined),
    'a change names its revision',
  ),
  z.strictObject({ action: z.literal('template.remove'), template: TemplateId, revision: WorkshopRevision }),
  z.strictObject({
    action: z.literal('instantiate'),
    template: TemplateId,
    revision: WorkshopRevision,
    name: Name,
    args: z.array(TemplateArg).max(TEMPLATE_PARAMS_MAX),
    /** From 2.32: the length of the template's manual override, in seconds (0: none); its own when left out. */
    hold: HoldSeconds.optional(),
  }),
  z.strictObject({ action: z.literal('instance.save'), review: RequestId }),
  z.strictObject({ action: z.literal('cancel'), review: RequestId }),
  z.strictObject({ action: z.literal('helpers'), after: Cursor.optional() }),
  z.strictObject({
    action: z.literal('helper.save'),
    helper: ValueWord,
    /** Null for a new one. */
    revision: WorkshopRevision.nullable(),
    name: Name,
    spec: HelperSpec,
  }),
  z.strictObject({ action: z.literal('helper.remove'), helper: ValueWord, revision: WorkshopRevision }),
  z.strictObject({ action: z.literal('helper.set'), helper: ValueWord, request: RequestId, to: HelperSetTo }),
  z.strictObject({ action: z.literal('sources'), after: Cursor.optional() }),
  z.strictObject({
    action: z.literal('source.permissions.set'),
    source: EventSourceId,
    revision: WorkshopRevision,
    rules: z.array(RuleId).max(EVENT_SOURCE_RULES_MAX).refine(unique, 'each once'),
    /** The declared fields rules may read; the others stay unread. */
    fields: z.array(ValueWord).max(EVENT_SOURCE_FIELDS_MAX).refine(unique, 'each once'),
  }),
  z.strictObject({ action: z.literal('dry_run'), of: DryRunOf, part: z.enum(['do', 'until']) }),
  z.strictObject({ action: z.literal('deliveries'), rule: RuleId, run: RuleRunId }),
  z.strictObject({ action: z.literal('skipped'), rule: RuleId, after: Cursor.optional() }),
  z.strictObject({ action: z.literal('undo'), undo: RequestId }),
]);
export type RulesWorkshopInput = z.infer<typeof RulesWorkshopInput>;

/** Changing who hears an event source is the owner's; the rest of the workshop is the owner's and admins'. */
export function rulesWorkshopNeed(input: unknown): 'owner' | 'admin' {
  return typeof input === 'object' &&
    input !== null &&
    (input as { action?: unknown }).action === 'source.permissions.set'
    ? 'owner'
    : 'admin';
}

const Undo = { undo: RequestId, undoUntil: Timestamp };

export const RulesWorkshopOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('templates'),
      templates: z.array(TemplateSummary).max(32),
      next: Cursor.nullable(),
    })
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('template'), template: WorkshopTemplate }),
  z
    .strictObject({
      status: z.literal('instance'),
      template: TemplateId,
      name: Name,
      /** Null while a problem stands; the review then can't be saved. */
      body: StepsBody.nullable(),
      says: RuleSentence.nullable(),
      rooms: z.array(RoomId).max(16),
      problems: z.array(InstanceProblem).max(TEMPLATE_PARAMS_MAX + 1),
      review: RequestId.nullable(),
      expires: Timestamp.nullable(),
      dryRun: DryRun.nullable(),
      /** From 2.32, always there: the manual override its save keeps, null for none. */
      hold: ReviewedHold.nullable().optional(),
    })
    .refine((i) => (i.review === null) === i.problems.length > 0, 'a review only without problems')
    .refine(
      (i) => i.review === null || (i.body !== null && i.says !== null && i.expires !== null),
      'a review is whole',
    )
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('helpers'),
      helpers: z.array(HelperRow).max(50),
      next: Cursor.nullable(),
    })
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('helper'), helper: HelperRow, request: RequestId, again: z.boolean() }),
  z
    .strictObject({
      status: z.literal('sources'),
      sources: z.array(EventSourceRow).max(32),
      next: Cursor.nullable(),
    })
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('dry_run'), dryRun: DryRun }),
  z
    .strictObject({
      status: z.literal('deliveries'),
      rule: RuleId,
      run: RuleRunId,
      at: Timestamp,
      messages: z
        .array(
          z.strictObject({
            part: z.enum(['do', 'until']),
            step: z
              .int()
              .min(0)
              .max(RULE_STEPS_MAX - 1),
            to: RuleNotifyTo,
            title: RuleNotifyTitle,
            urgent: z.boolean(),
            recipients: z
              .array(
                z.strictObject({
                  ...Recipient,
                  status: z.enum(MESSAGE_STATUS),
                  /** Phones and browsers it went to. */
                  devices: Count,
                  at: Timestamp.nullable(),
                }),
              )
              .max(HOME_PEOPLE_MAX),
          }),
        )
        .max(2 * RULE_STEPS_MAX),
    })
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('skipped'),
      rule: RuleId,
      skips: z.array(SkippedRun).max(50),
      next: Cursor.nullable(),
    })
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('saved'), saved: WorkshopSaved, ...Undo }),
  z.strictObject({ status: z.literal('undone'), saved: WorkshopSaved }),
  z.strictObject({ status: z.literal('cancelled') }),
  WorkshopRefused,
]);
export type RulesWorkshopOutput = z.infer<typeof RulesWorkshopOutput>;
