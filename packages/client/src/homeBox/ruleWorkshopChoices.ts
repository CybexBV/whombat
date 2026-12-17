/**
 * Helpers and event sources in the automation editor (Home API 2.21, `rules.workshop`): what the editor may offer of
 * them beside the home's devices, and when it may ask the Home box for them. Pure: the web and the phone share it.
 *
 * - Only owners and admins, live on the home network or the box's own Link, at 2.21 or later, read them; elsewhere the
 *   editor offers what it always did and keeps a rule's helper or event as it is.
 * - Each helper and each event value becomes one more value of the editor (`HomeEditorValue`), in groups after the
 *   rooms: a start reads a helper, an event source or a payload field the owner lets rules read; a condition reads the
 *   same but a webhook's or MQTT message's own value, which is `received` only while its run starts; a step sets only a
 *   helper a rule may set. The scene editor never gets them.
 * - What crosses into the choices is a name, a value id and its shape. A text helper's text, a preset's text, a
 *   source's methods, payload, topic or token never do.
 * - From 2.29 (`rules.helpers`) a helper may be a counter or a number without a unit. A start or condition tests it
 *   above or below a number, and a step sets it to a number between its ends, as any number; it has no unit to show.
 */
import type { Reading, Unit, ValueRange } from '@whombat/home-api';
import {
  EVENT_DEVICE,
  type EventSourceRow,
  HELPER_DEVICE,
  HELPER_TEXT_STATES,
  HELPER_TIMER_STATES,
  type HelperSpec,
  HOME_RULES_WORKSHOP_MINOR,
  type HomeRole,
  type HomeRoute,
  helperWritableRange,
  type PayloadField,
  type RulesHelperReading,
  type RulesHelperRow,
  type RulesHelperSpec,
  workshopRouteAllowed,
} from '@whombat/home-api/v2';
import {
  type HomeEditorChoices,
  type HomeEditorDevice,
  type HomeEditorRoom,
  type HomeEditorUse,
  type HomeEditorValue,
  type HomeValueReads,
  homeEventValue,
  homeHelperValue,
} from './ruleForm';

/* When the editor reads them ------------------------------------------------------------------------------------- */

/**
 * Whether the editor reads helpers and sources now (`read`), keeps what it read while the session is away for a moment
 * (`keep`), or has none (`none`: not an owner or admin, a Home box below 2.21, or a session through a Whombat).
 */
export type HomeRuleWorkshopReach = 'read' | 'keep' | 'none';

export function homeRuleWorkshopReach(at: {
  role: HomeRole | null | undefined;
  minor: number | null | undefined;
  /** The session's route while it is open; null while it isn't. */
  route: HomeRoute | null | undefined;
}): HomeRuleWorkshopReach {
  if ((at.role !== 'owner' && at.role !== 'admin') || (at.minor ?? 0) < HOME_RULES_WORKSHOP_MINOR)
    return 'none';
  if (!at.route) return 'keep';
  return workshopRouteAllowed(at.route) ? 'read' : 'none';
}

/* What the editor keeps of them ---------------------------------------------------------------------------------- */

/** A helper as the editor offers it. */
export interface HomeRuleHelper {
  value: string;
  word: string;
  name: string;
  kind: RulesHelperSpec['kind'];
  reads: HomeValueReads;
  /** What a step may set it to; null when no rule sets it (a schedule, a derived value, a text without presets). */
  range: ValueRange | null;
  /** What it reads now; a text helper's reads only its word (`custom` for text a person typed). */
  reading: Reading | null;
}

/** An event source as the editor offers it, with the payload fields rules may read. */
export interface HomeRuleEventSource {
  source: string;
  name: string;
  kind: EventSourceRow['kind'];
  value: string;
  state: EventSourceRow['state'];
  /** The automations the owner lets hear it. */
  rules: readonly string[];
  fields: readonly { value: string; name: string; reads: HomeValueReads }[];
}

export interface HomeRuleWorkshopValues {
  helpers: readonly HomeRuleHelper[];
  sources: readonly HomeRuleEventSource[];
}

/**
 * The editor's number range and reading carry a unit only to show it beside the field and the reading, and an empty one
 * shows none: a counter and a number without a unit (2.29) have no unit, which the contract's `Unit` can't say.
 */
const NO_UNIT = '' as Unit;

/** What a helper reads as, for a test: a timer reads `finished` too, a text `empty`, `custom` or a preset's word. */
function helperReads(spec: RulesHelperSpec): HomeValueReads {
  switch (spec.kind) {
    case 'toggle':
    case 'schedule':
      return { kind: 'on' };
    case 'number':
      return { kind: 'number', unit: spec.range.unit ?? '' };
    case 'counter':
      return { kind: 'number', unit: '' };
    case 'choice':
      return { kind: 'state', states: [...spec.options] };
    case 'text':
      return { kind: 'state', states: [...HELPER_TEXT_STATES, ...spec.presets.map((p) => p.word)] };
    case 'timer':
      return { kind: 'state', states: [...HELPER_TIMER_STATES] };
    case 'derived':
      switch (spec.of.op) {
        case 'threshold':
        case 'any_on':
        case 'all_on':
          return { kind: 'on' };
        case 'any_open':
        case 'all_open':
          return { kind: 'open' };
        default:
          return { kind: 'number', unit: spec.of.unit };
      }
  }
}

function fieldReads(field: PayloadField): HomeValueReads {
  switch (field.type) {
    case 'number':
      return { kind: 'number', unit: field.unit };
    case 'switch':
      return { kind: 'on' };
    case 'choice':
      return { kind: 'state', states: [...field.options] };
  }
}

/** A source's own value: a calendar is on while one of its events goes on; a webhook or message `received` a moment. */
function sourceReads(kind: EventSourceRow['kind']): HomeValueReads {
  // `received` first: it is what a start waits for.
  return kind === 'calendar' ? { kind: 'on' } : { kind: 'state', states: ['received', 'idle'] };
}

/** What a step may set a helper to, as the editor's range: a counter a whole number between its ends. */
function helperRange(spec: RulesHelperSpec): ValueRange | null {
  if (spec.kind === 'counter')
    return { kind: 'number', min: spec.min, max: spec.max, step: 1, unit: NO_UNIT };
  if (spec.kind === 'number' && spec.range.unit === null)
    return { kind: 'number', min: spec.range.min, max: spec.range.max, step: spec.range.step, unit: NO_UNIT };
  return helperWritableRange(spec as HelperSpec);
}

/** What a helper reads now as the editor reads a value: a count or an amount is a number without a unit. */
function helperReading(reading: RulesHelperReading | null): Reading | null {
  if (!reading) return null;
  if (reading.kind === 'count' || reading.kind === 'amount')
    return { kind: 'number', value: reading.value, unit: NO_UNIT };
  return reading;
}

/**
 * The helpers and sources as the editor keeps them, from the workshop's rows (or 2.29's, with every kind): only names,
 * value ids and shapes, and only the payload fields the owner lets rules read. A helper or source whose value isn't one
 * (a newer Home box's) is left out.
 */
export function homeRuleWorkshopValues(
  helpers: readonly Omit<RulesHelperRow, 'imported'>[],
  sources: readonly EventSourceRow[],
): HomeRuleWorkshopValues {
  return {
    helpers: helpers
      .filter((h) => homeHelperValue(h.value))
      .map((h) => ({
        value: h.value,
        word: h.helper,
        name: h.name,
        kind: h.spec.kind,
        reads: helperReads(h.spec),
        range: helperRange(h.spec),
        reading: helperReading(h.reading),
      })),
    sources: sources
      .filter((s) => homeEventValue(s.value))
      .map((s) => ({
        source: s.source,
        name: s.name,
        kind: s.kind,
        value: s.value,
        state: s.state,
        rules: s.rules.map((r) => r.rule),
        fields: s.fields
          .filter((f) => f.exposed && homeEventValue(f.value))
          .map((f) => ({ value: f.value, name: f.field.name, reads: fieldReads(f.field) })),
      })),
  };
}

/* The editor's choices with them --------------------------------------------------------------------------------- */

const wordOf = (value: string, device: string) => value.slice(device.length + 1);

/** The groups' names and the helpers' and events' own states, in the page's language. */
export interface HomeRuleChoiceWords {
  helpers: string;
  events: string;
  states: {
    timer: Readonly<Record<(typeof HELPER_TIMER_STATES)[number], string>>;
    text: Readonly<Record<(typeof HELPER_TEXT_STATES)[number], string>>;
    event: Readonly<Record<'received' | 'idle', string>>;
  };
}

/** A shape with the words its own states read as: a timer's `idle` is “Stopped”, an event's “Waiting”. */
function said(reads: HomeValueReads, words: Readonly<Record<string, string>>): HomeValueReads {
  return reads.kind === 'state' ? { ...reads, said: words } : reads;
}

/**
 * The automation editor's choices: the home's (`base`) with the helpers and sources as values of their own, grouped
 * after the rooms by where a part may use them. Without them (`values` null) it is `base` itself.
 */
export function homeRuleChoices(
  base: HomeEditorChoices,
  values: HomeRuleWorkshopValues | null,
  words: HomeRuleChoiceWords,
): HomeEditorChoices {
  if (!values || (!values.helpers.length && !values.sources.length)) return base;
  const own = new Map<string, HomeEditorValue>();
  /** Whether the value is new to the choices: one the home's devices already name keeps the device's. */
  const fresh = (v: HomeEditorValue) => {
    if (base.value(v.id) || own.has(v.id)) return false;
    own.set(v.id, v);
    return true;
  };
  const helpers = values.helpers
    .map(
      (h): HomeEditorValue => ({
        id: h.value,
        device: HELPER_DEVICE,
        word: h.word,
        name: h.name,
        // Its own name only: “Hall timer”, not “Helpers · Hall timer”.
        deviceName: h.name,
        reading: h.reading,
        range: h.range,
        writable: h.range !== null,
        reads:
          h.kind === 'timer'
            ? said(h.reads, words.states.timer)
            : h.kind === 'text'
              ? said(h.reads, words.states.text)
              : h.reads,
      }),
    )
    .filter(fresh);
  const event = (id: string, name: string, deviceName: string, reads: HomeValueReads): HomeEditorValue => ({
    id,
    device: EVENT_DEVICE,
    word: wordOf(id, EVENT_DEVICE),
    name,
    deviceName,
    reading: null,
    range: null,
    writable: false,
    reads,
  });
  // One device a source: its own value first, then its fields (“Doorbell · Button”).
  const sources = values.sources.flatMap((s) => {
    const list = [
      event(s.value, s.name, s.name, said(sourceReads(s.kind), words.states.event)),
      ...s.fields.map((f) => event(f.value, f.name, s.name, f.reads)),
    ].filter(fresh);
    // A webhook's or message's own value is `received` only while its run starts: no condition reads it.
    const momentary = s.kind === 'calendar' ? null : s.value;
    return list.length
      ? [{ device: { id: s.source, name: s.name, room: null, values: list }, momentary }]
      : [];
  });
  // A group's id is no room's: room ids have no `~`.
  const helperGroup = (writable: boolean): HomeEditorRoom[] => {
    const list = writable ? helpers.filter((v) => v.writable) : helpers;
    if (!list.length) return [];
    const device: HomeEditorDevice = { id: HELPER_DEVICE, name: words.helpers, room: null, values: list };
    return [{ id: '~helpers', name: words.helpers, devices: [device] }];
  };
  const eventGroup = (condition: boolean): HomeEditorRoom[] => {
    const devices = sources
      .map(({ device, momentary }) => ({
        ...device,
        values: condition ? device.values.filter((v) => v.id !== momentary) : device.values,
      }))
      .filter((d) => d.values.length > 0);
    return devices.length ? [{ id: '~events', name: words.events, devices }] : [];
  };
  const more: Record<HomeEditorUse, readonly HomeEditorRoom[]> = {
    when: [...helperGroup(false), ...eventGroup(false)],
    read: [...helperGroup(false), ...eventGroup(true)],
    // Nothing sets an event.
    set: helperGroup(true),
  };
  return { ...base, more, value: (id) => base.value(id) ?? own.get(id) ?? null };
}

/* Notes beside an event ------------------------------------------------------------------------------------------ */

/**
 * Why a start or condition on an event may not hear it now: nobody may hear the source (`off`), the owner hasn't let
 * this automation hear it (`not_permitted`, `new` for one not saved yet), or it can't pass anything on now
 * (`not_ready`). Null when it would, for a value that isn't an event's, and when the editor has no sources.
 */
export type HomeRuleEventNote = {
  note: 'off' | 'not_permitted' | 'new' | 'not_ready';
  source: string;
  name: string;
} | null;

export function homeRuleEventNote(
  value: string | null,
  values: HomeRuleWorkshopValues | null,
  rule: string | null,
): HomeRuleEventNote {
  if (!value || !values || !homeEventValue(value)) return null;
  const s = values.sources.find((x) => x.value === value || x.fields.some((f) => f.value === value));
  if (!s) return null;
  const at = { source: s.source, name: s.name };
  if (s.state === 'off') return { note: 'off', ...at };
  if (!rule) return { note: 'new', ...at };
  if (!s.rules.includes(rule)) return { note: 'not_permitted', ...at };
  if (s.state === 'not_ready') return { note: 'not_ready', ...at };
  return null;
}
