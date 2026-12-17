/**
 * Examples of Home API 2.29's counters, numbers without a unit and imported helpers' outcomes (`rules-helpers.ts`), in
 * the routine workshop's made-up home on Wednesday 16 December 2026. The household counts the guests staying tonight
 * and sets the bathroom fan's level from 0 to 5; the last Bring in found seven helpers: a counter it made, one kept with
 * its rules, a timer an owner changed since, a night-mode toggle a switched-on rule reads, a word the home already
 * uses, a schedule in another time zone and a text helper an automation writes private texts to. All names, words and
 * references are invented. `examples.ts` puts one of each call with the rest; the tests read each.
 */
import { RULE_IDS } from './rules-examples.js';
import { HALL_TIMER } from './rules-workshop-examples.js';

const AT = '2026-12-16T09:12:00+01:00';
const UNDO_UNTIL = '2026-12-16T14:51:00+01:00';

export const IMPORTED_HELPER_REFS = {
  coffee: 'ih_coffeecupsaaaaaa',
  doorbell: 'ih_doorbellringsaaa',
  hallTimer: 'ih_halltimeraaaaaaa',
  nightMode: 'ih_nightmodeaaaaaaa',
  guestMode: 'ih_guestmodeaaaaaaa',
  heating: 'ih_heatingscheduleq',
  alarmNote: 'ih_alarmnoteaaaaaaa',
} as const;

/** A counter people and rules step up and down; it keeps its count across a restart. */
export const GUESTS_TONIGHT = {
  helper: 'guests-tonight',
  value: 'helper.guests-tonight',
  name: 'Guests tonight',
  spec: { kind: 'counter', min: 0, max: 12, step: 1, initial: 0, restore: true },
  reading: { kind: 'count', value: 3 },
  text: null,
  endsAt: null,
  usedBy: [],
  usedByMore: 0,
  problem: null,
  revision: 5,
  imported: null,
} as const;

/** A level that is no measurement: a number without a unit. */
export const FAN_LEVEL = {
  helper: 'bathroom-fan-level',
  value: 'helper.bathroom-fan-level',
  name: 'Bathroom fan level',
  spec: { kind: 'number', range: { min: 0, max: 5, step: 1, unit: null }, initial: 1 },
  reading: { kind: 'amount', value: 2 },
  text: null,
  endsAt: null,
  usedBy: [RULE_IDS.hallMotion],
  usedByMore: 0,
  problem: null,
  revision: 2,
  imported: null,
} as const;

/** A counter Bring in made from Home Assistant's, as any counter. */
export const COFFEE_CUPS = {
  ...GUESTS_TONIGHT,
  helper: 'coffee-cups',
  value: 'helper.coffee-cups',
  name: 'Coffee cups',
  spec: { kind: 'counter', min: 0, max: 1000, step: 1, initial: 0, restore: true },
  reading: { kind: 'count', value: 14 },
  revision: 1,
  imported: IMPORTED_HELPER_REFS.coffee,
} as const;

/** The workshop's hall timer, which Bring in made and an owner lengthened since. */
const HALL_TIMER_IMPORTED = { ...HALL_TIMER, imported: IMPORTED_HELPER_REFS.hallTimer } as const;

const row = { rules: [], rulesMore: 0, behind: 0, takeover: null, refused: null, at: AT } as const;

/** In the order a page lists them: those that need a person first, then by name. */
export const IMPORTED_HELPER_ROWS = {
  alarmNote: {
    ...row,
    ref: IMPORTED_HELPER_REFS.alarmNote,
    name: 'Alarm note',
    kind: 'text',
    word: null,
    outcome: 'refused',
    usable: false,
    refused: 'text_private',
    behind: 1,
    revision: null,
  },
  guestMode: {
    ...row,
    ref: IMPORTED_HELPER_REFS.guestMode,
    name: 'Guest mode',
    kind: 'toggle',
    word: 'guest-mode',
    outcome: 'word_taken',
    usable: false,
    behind: 1,
    revision: null,
  },
  heating: {
    ...row,
    ref: IMPORTED_HELPER_REFS.heating,
    name: 'Heating schedule',
    kind: 'schedule',
    word: 'heating-schedule',
    outcome: 'refused',
    usable: false,
    refused: 'zone_differs',
    behind: 2,
    revision: null,
  },
  nightMode: {
    ...row,
    ref: IMPORTED_HELPER_REFS.nightMode,
    name: 'Night mode',
    kind: 'toggle',
    word: 'night-mode',
    outcome: 'kept_live',
    usable: false,
    behind: 1,
    takeover: 'needs_changed',
    rules: [RULE_IDS.hallMotion],
    revision: 3,
  },
  coffee: {
    ...row,
    ref: IMPORTED_HELPER_REFS.coffee,
    name: 'Coffee cups',
    kind: 'counter',
    word: 'coffee-cups',
    outcome: 'installed',
    usable: true,
    revision: 1,
  },
  doorbell: {
    ...row,
    ref: IMPORTED_HELPER_REFS.doorbell,
    name: 'Doorbell rings',
    kind: 'counter',
    word: null,
    outcome: 'with_rules',
    usable: true,
    revision: null,
  },
  hallTimer: {
    ...row,
    ref: IMPORTED_HELPER_REFS.hallTimer,
    name: 'Hall timer',
    kind: 'timer',
    word: 'hall-timer',
    outcome: 'kept_owner_edit',
    usable: true,
    rules: [RULE_IDS.hallMotion],
    revision: 2,
  },
} as const;

export const IMPORTED_HELPERS_SUMMARY = {
  at: AT,
  record: 'ok',
  outcomes: {
    installed: 1,
    updated: 0,
    unchanged: 0,
    with_rules: 1,
    kept_owner_edit: 1,
    kept_live: 1,
    word_taken: 1,
    refused: 2,
  },
  attention: 4,
} as const;

/** One example of each action; `examples.ts` uses `imported` as the call's example. */
export const RULES_HELPERS_EXAMPLES = {
  helpers: {
    input: { action: 'helpers' },
    output: {
      status: 'helpers',
      helpers: [GUESTS_TONIGHT, FAN_LEVEL, COFFEE_CUPS, HALL_TIMER_IMPORTED],
      next: null,
    },
  },
  save: {
    input: {
      action: 'helper.save',
      helper: 'guests-tonight',
      revision: null,
      name: 'Guests tonight',
      spec: GUESTS_TONIGHT.spec,
    },
    output: {
      status: 'saved',
      saved: { what: 'helper', helper: 'guests-tonight' },
      undo: 'un_helper_0002',
      undoUntil: UNDO_UNTIL,
    },
  },
  /** One more guest arrives: the counter steps up by one. */
  set: {
    input: {
      action: 'helper.set',
      helper: 'guests-tonight',
      request: 'rq_guests_up_1',
      to: { kind: 'counter', change: { do: 'increment' } },
    },
    output: {
      status: 'helper',
      helper: { ...GUESTS_TONIGHT, reading: { kind: 'count', value: 4 } },
      request: 'rq_guests_up_1',
      again: false,
    },
  },
  remove: {
    input: { action: 'helper.remove', helper: 'bathroom-fan-level', revision: 2 },
    output: {
      status: 'refused',
      why: 'in_use',
      usedBy: [{ rule: RULE_IDS.hallMotion, name: 'Hall light on movement' }],
    },
  },
  /** What the last Bring in did with each helper it found: those that need a person first. */
  imported: {
    input: { action: 'imported' },
    output: {
      status: 'imported',
      summary: IMPORTED_HELPERS_SUMMARY,
      rows: Object.values(IMPORTED_HELPER_ROWS),
      next: null,
    },
  },
  /** While the Home box can't read what Bring in recorded, it lists nothing and counts nothing. */
  unreadable: {
    input: { action: 'imported', attention: true },
    output: {
      status: 'imported',
      summary: {
        at: null,
        record: 'unreadable',
        outcomes: {
          installed: 0,
          updated: 0,
          unchanged: 0,
          with_rules: 0,
          kept_owner_edit: 0,
          kept_live: 0,
          word_taken: 0,
          refused: 0,
        },
        attention: 0,
      },
      rows: [],
      next: null,
    },
  },
} as const;

export const RULES_HELPERS_CALL_EXAMPLES = {
  'rules.helpers': RULES_HELPERS_EXAMPLES.imported,
} as const;

/** Inputs the call refuses before the Home box looks at them. */
export const RULES_HELPERS_REFUSED = [
  {
    call: 'rules.helpers',
    input: {
      action: 'helper.save',
      helper: 'guests-tonight',
      revision: null,
      name: 'Guests tonight',
      spec: { kind: 'counter', min: 0, max: 12, step: 0.5, initial: 0, restore: true },
    },
    why: 'a counter counts in whole numbers',
  },
  {
    call: 'rules.helpers',
    input: {
      action: 'helper.save',
      helper: 'guests-tonight',
      revision: null,
      name: 'Guests tonight',
      spec: { kind: 'counter', min: 0, max: 2_000_000, step: 1, initial: 0, restore: true },
    },
    why: 'a counter stays within a million either way',
  },
  {
    call: 'rules.helpers',
    input: {
      action: 'helper.save',
      helper: 'guests-tonight',
      revision: null,
      name: 'Guests tonight',
      spec: { kind: 'counter', min: 0, max: 12, step: 1, initial: 20, restore: true },
    },
    why: 'a counter starts between its ends',
  },
  {
    call: 'rules.helpers',
    input: {
      action: 'helper.save',
      helper: 'bathroom-fan-level',
      revision: 2,
      name: 'Bathroom fan level',
      spec: { kind: 'number', range: { min: 0, max: 5, step: 1, unit: 'rpm' }, initial: 1 },
    },
    why: 'a unit is one Home knows, or none',
  },
  {
    call: 'rules.helpers',
    input: {
      action: 'helper.set',
      helper: 'guests-tonight',
      request: 'rq_guests_set_1',
      to: { kind: 'counter', change: { do: 'set', value: 2.5 } },
    },
    why: 'a counter is set to a whole number',
  },
  {
    call: 'rules.helpers',
    input: { action: 'imported', entity: 'input_text.alarm_note' },
    why: 'Home Assistant’s ids never cross',
  },
] as const;
