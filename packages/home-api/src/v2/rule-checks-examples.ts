/**
 * Examples of Home API 2.14's rule checks (`rule-checks.ts`) in the design's made-up home, Linden Lane: the hall light
 * rule, still off, matched what Home Assistant did four times this week; the living room's wind rule came in from one
 * Home Assistant automation with more than the API can say, so it can't be changed here and is still waiting to fire.
 * `examples.ts` merges these with the rest.
 */
import { RULE_CALL_EXAMPLES as RULES_1 } from './rules-examples.js';

const MARA = 'Mara Okafor';
const made = { by: MARA, at: '2026-12-09T20:15:00+01:00' } as const;
const WIND_RULE = 'hr_blindswindaaaaaa';

const hallCheck = {
  state: 'matched',
  matched: 4,
  differed: 0,
  since: '2026-12-07T00:00:00+01:00',
  last: {
    at: '2026-12-13T18:42:00+01:00',
    home: 'Would have turned the hall light on.',
    ha: 'Turned the hall light on.',
  },
} as const;

/** Rule rows as an asker at 2.14 hears them. */
export const RULE_CHECK_ROWS = {
  hall: { ...RULES_1['rules.switch'].output, on: false, editable: true, check: hallCheck },
  wind: {
    rule: WIND_RULE,
    name: 'Blinds up in wind',
    says: 'When the wind stays above 12 m/s for a minute, the living room blinds open fully and stay open until it calms.',
    on: false,
    kind: 'steps',
    rooms: ['living-room'],
    sets: ['living-room-blind-left.closed'],
    takesOver: [
      {
        entity: 'automation.living_room_blinds_wind',
        name: 'Living room blinds: wind',
        state: 'on',
        switched: null,
      },
    ],
    lastRun: null,
    problem: null,
    made,
    changed: made,
    editable: false,
    check: { state: 'waiting', matched: 0, differed: 0, since: '2026-12-07T00:00:00+01:00' },
    group: 'automation.living_room_blinds_wind',
  },
} as const;

export const RULE_CHECK_CALL_EXAMPLES = {
  'rules.check': {
    input: { rule: RULES_1['rules.switch'].input.rule },
    output: {
      rule: RULES_1['rules.switch'].input.rule,
      check: hallCheck,
      comparisons: [
        {
          at: '2026-12-13T18:42:00+01:00',
          home: 'Would have turned the hall light on.',
          ha: 'Turned the hall light on.',
          verdict: 'match',
        },
        {
          at: '2026-12-12T23:10:00+01:00',
          home: 'Would have turned the hall light off.',
          ha: 'Home Assistant’s automation didn’t run; the light was off already.',
          verdict: 'unknown',
        },
      ],
    },
  },
} as const;

export const RULE_CHECK_ERRORS = {
  ruleNotEditable: { code: 'rule_not_editable', rule: WIND_RULE },
  checkNeeded: { code: 'check_needed', rule: WIND_RULE, state: 'waiting' },
} as const;

/** Rule check inputs every Home box must refuse with `invalid_input`. */
export const RULE_CHECK_REFUSED = [
  { call: 'rules.check', input: { rule: 'automation.hall_motion_light' }, why: 'a rule by Home’s own id' },
  {
    call: 'rules.switch',
    input: { rule: WIND_RULE, on: true, anyway: 'yes' },
    why: 'taking over anyway is a yes or no',
  },
] as const;
