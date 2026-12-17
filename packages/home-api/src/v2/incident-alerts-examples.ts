/**
 * Examples of Home API 2.30 in a made-up home (Alder Court, invented): a rule raises an incident when the garage
 * freezer warms up, for admins and the owner only, breaking through quiet hours, and resolves it when the freezer is
 * cold again; another raises one when the cellar leak sensor is wet and closes the cellar valve when an admin answers
 * “Close the valve”. Ines opens and answers alerts on her phone, keeps quiet hours, and says yes to the front door
 * keypad and no to a tracker the operator bound to her. `examples.ts` puts these with the rest.
 */
import type { HomeCallName } from './calls.js';

const AT = '2026-12-17T21:40:00+01:00';

export const ALERT_PEOPLE = {
  ines: 'hp_inesbakkeraaaaaa',
  joris: 'hp_jorisvermeulenaa',
} as const;
export const ALERT_WAYS = { inesPixel: 'hw_inespixelaaaaaaa', inesTablet: 'hw_inestabletaaaaaa' } as const;
export const ALERT_RULES = { freezer: 'hr_garagefreezeraaa', cellar: 'hr_cellarleakaaaaaa' } as const;
/** Refs as the pushes carried them, and an incident as the Home box names it to its recipients. */
export const ALERT_REFS = {
  cellarOpen: 'Y2VsbGFyLWxlYWstcmV2MQ',
  freezerOpen: 'ZnJlZXplci13YXJtLXJldg',
  incident: 'aW5jaWRlbnQtY2VsbGFyLWxlYWstMDAwMDAwMDAwMDA',
} as const;
export const PRESENCE_INPUT_REFS = {
  keypad: 'pi_ZnJvbnQtZG9vci1rZXlwYW',
  tracker: 'pi_d2lmaS10cmFja2VyLXBob2',
} as const;

const freezerOpen = {
  do: 'notify',
  to: { everyone: true },
  title: 'The garage freezer is warming up',
  says: 'It has read above −12 °C for ten minutes.',
  urgent: true,
  incident: {
    key: 'garage_freezer',
    change: 'open',
    quiet: 'break_through',
    roles: ['owner', 'admin'],
    minRole: 'admin',
    actions: [{ id: 'door_shut', label: 'Door is shut' }],
    expiresInS: 3600,
  },
} as const;

const freezerResolved = {
  do: 'notify',
  to: { everyone: true },
  title: 'The garage freezer is cold again',
  says: 'It reads below −16 °C.',
  urgent: false,
  incident: {
    key: 'garage_freezer',
    change: 'resolved',
    quiet: 'respect',
    roles: ['owner', 'admin'],
    minRole: 'admin',
    actions: [],
    expiresInS: 600,
  },
} as const;

/** Warm freezer: open, and resolved once it is cold again. Only admins and the owner hear of it. */
export const FREEZER_BODY = {
  kind: 'steps',
  when: [{ on: 'value', value: 'garage-freezer.temperature', test: { is: 'above', than: -12 }, for: 600 }],
  onlyIf: [],
  do: [freezerOpen],
  until: {
    when: { on: 'value', value: 'garage-freezer.temperature', test: { is: 'below', than: -16 } },
    do: [freezerResolved],
  },
} as const;

/** Wet cellar: tell Ines at once, and close the valve when an admin answers “Close the valve”. */
export const CELLAR_BODY = {
  kind: 'steps',
  when: [{ on: 'value', value: 'cellar-leak.water', test: { is: 'on', on: true } }],
  onlyIf: [],
  do: [
    {
      do: 'notify',
      to: { people: [ALERT_PEOPLE.ines] },
      title: 'Water in the cellar',
      says: 'The cellar leak sensor is wet.',
      urgent: true,
      incident: {
        key: 'cellar_leak',
        change: 'open',
        quiet: 'break_through',
        minRole: 'member',
        actions: [{ id: 'close_valve', label: 'Close the valve', minRole: 'admin' }],
        expiresInS: 1800,
      },
    },
  ],
  until: {
    when: { on: 'alert_answer', incident: 'cellar_leak', action: 'close_valve' },
    do: [{ do: 'set', device: 'cellar-valve', control: 'on', value: false }],
  },
} as const;

const stamp = { by: 'Ines Bakker', at: '2026-12-15T10:00:00+01:00' } as const;

/** The run that closed the valve: started by Ines's authorised answer. */
export const CELLAR_ANSWER_RUN = {
  run: 'hn_cellarvalveaaaaa',
  at: AT,
  because: {
    by: 'when',
    part: 'until',
    when: { on: 'alert_answer', incident: 'cellar_leak', action: 'close_valve' },
    reading: null,
  },
  outcome: 'done',
  notMet: null,
} as const;

/** The cellar rule in full, as a 2.30 app reads it. */
export const CELLAR_RULE = {
  rule: ALERT_RULES.cellar,
  name: 'Wet cellar',
  says: 'When the cellar leak sensor is wet, alert Ines at once; when an admin answers “Close the valve”, close it.',
  on: true,
  kind: 'steps',
  rooms: ['cellar'],
  sets: ['cellar-valve.on'],
  takesOver: [],
  lastRun: CELLAR_ANSWER_RUN,
  problem: null,
  made: stamp,
  changed: stamp,
  editable: true,
  body: CELLAR_BODY,
  settings: [],
  runs: [CELLAR_ANSWER_RUN],
} as const;

/** One freezer run per 2.30 reason, as `rules.runs` lists them. */
export const FREEZER_RUNS = {
  runs: [
    {
      run: 'hn_freezerquietaaaa',
      at: '2026-12-17T23:10:00+01:00',
      because: {
        by: 'when',
        part: 'do',
        when: FREEZER_BODY.when[0],
        reading: { kind: 'number', value: -11.5, unit: '°C' },
      },
      outcome: 'done',
      notMet: null,
      sent: [],
      notified: [
        { to: { everyone: true }, title: freezerOpen.title, urgent: true, reached: 1, why: 'quiet_hours' },
      ],
    },
    {
      run: 'hn_freezerheldaaaaa',
      at: '2026-12-17T20:00:00+01:00',
      because: {
        by: 'when',
        part: 'do',
        when: FREEZER_BODY.when[0],
        reading: { kind: 'number', value: -11.8, unit: '°C' },
      },
      outcome: 'done',
      notMet: null,
      sent: [],
      notified: [{ to: { everyone: true }, title: freezerOpen.title, urgent: true, reached: 0, why: 'held' }],
    },
    {
      run: 'hn_freezeragainaaaa',
      at: '2026-12-17T20:05:00+01:00',
      because: {
        by: 'when',
        part: 'do',
        when: FREEZER_BODY.when[0],
        reading: { kind: 'number', value: -11.7, unit: '°C' },
      },
      outcome: 'done',
      notMet: null,
      sent: [],
      notified: [
        { to: { everyone: true }, title: freezerOpen.title, urgent: true, reached: 0, why: 'duplicate' },
        { to: { everyone: true }, title: freezerOpen.title, urgent: true, reached: 0, why: 'not_in_role' },
      ],
    },
  ],
  next: null,
} as const;

/** Ines's quiet hours, through midnight in her own time zone. */
export const INES_QUIET = { from: '22:30', to: '07:00', timeZone: 'Europe/Amsterdam' } as const;

/** What Ines's phone may show of the cellar alert it opened, before anyone answered. */
export const OPENED_CELLAR = {
  incident: ALERT_REFS.incident,
  revision: 1,
  state: 'open',
  title: 'Water in the cellar',
  says: 'The cellar leak sensor is wet.',
  urgency: 'urgent',
  actions: [
    { id: 'acknowledge', label: 'Acknowledge' },
    { id: 'close_valve', label: 'Close the valve' },
  ],
  answered: false,
  expires: '2026-12-17T22:10:00+01:00',
  late: false,
} as const;

const keypad = {
  ref: PRESENCE_INPUT_REFS.keypad,
  kind: 'webhook',
  via: 'wifi',
  name: 'Front door keypad',
  freshSeconds: 1800,
  consent: 'given',
  since: '2026-12-16T18:00:00+01:00',
  counts: true,
} as const;
const tracker = {
  ref: PRESENCE_INPUT_REFS.tracker,
  kind: 'mqtt',
  via: 'wifi',
  name: null,
  freshSeconds: 900,
  consent: 'pending',
  since: null,
  counts: false,
} as const;

/** One input and one answer for every 2.30 call. */
export const INCIDENT_ALERT_CALL_EXAMPLES = {
  'notify.alert.open': {
    input: { ref: ALERT_REFS.cellarOpen },
    output: { status: 'alert', alert: OPENED_CELLAR },
  },
  'notify.alert.reply': {
    input: { ref: ALERT_REFS.cellarOpen, action: 'close_valve' },
    output: {
      status: 'answered',
      incident: ALERT_REFS.incident,
      revision: 1,
      action: 'close_valve',
      again: false,
    },
  },
  'presence.inputs': {
    input: {},
    output: { revision: 3, sharing: true, inputs: [keypad, tracker] },
  },
  'presence.inputs.set': {
    input: { revision: 3, ref: PRESENCE_INPUT_REFS.tracker, consent: false },
    output: {
      status: 'inputs',
      revision: 4,
      sharing: true,
      inputs: [keypad, { ...tracker, consent: 'revoked', since: AT }],
    },
  },
} as const satisfies Partial<Record<HomeCallName, { input: unknown; output: unknown }>>;

/** Other answers of the 2.30 calls. */
export const INCIDENT_ALERT_ANSWERS = {
  unknown: { status: 'unknown' },
  late: {
    status: 'alert',
    alert: { ...OPENED_CELLAR, revision: 2, actions: [], late: true },
  },
  again: {
    status: 'answered',
    incident: ALERT_REFS.incident,
    revision: 1,
    action: 'close_valve',
    again: true,
  },
  alreadyAnswered: { status: 'refused', why: 'already_answered' },
  stale: { status: 'refused', why: 'stale', revision: 5 },
} as const;

const draft = (body: unknown) => ({ name: 'Wet cellar', body, takesOver: [] });

/** Inputs of 2.30's calls and rule parts every Home box must refuse with `invalid_input`. */
export const INCIDENT_ALERTS_REFUSED = [
  { call: 'notify.alert.open', input: { ref: 'short' }, why: 'a ref is the push’s 22 characters' },
  {
    call: 'notify.alert.open',
    input: { ref: ALERT_REFS.cellarOpen, way: ALERT_WAYS.inesTablet },
    why: 'the device is the session’s own, never named',
  },
  {
    call: 'notify.alert.reply',
    input: { ref: ALERT_REFS.cellarOpen, action: 'Close valve' },
    why: 'an answer is a fixed word',
  },
  {
    call: 'notify.alert.reply',
    input: { ref: ALERT_REFS.cellarOpen, action: 'close_valve', person: ALERT_PEOPLE.joris },
    why: 'nobody answers for someone else',
  },
  {
    call: 'presence.inputs.set',
    input: { revision: 3, ref: 'net/tracker/phone-a', consent: true },
    why: 'an input is named by its opaque ref, never its topic',
  },
  {
    call: 'presence.inputs.set',
    input: { revision: 3, ref: PRESENCE_INPUT_REFS.tracker, consent: true, person: ALERT_PEOPLE.joris },
    why: 'nobody consents for someone else',
  },
  {
    call: 'presence.inputs.set',
    input: { ref: PRESENCE_INPUT_REFS.tracker, consent: true },
    why: 'names a revision',
  },
  {
    call: 'notify.settings.set',
    input: { quiet: { from: '22:00', to: '22:00', timeZone: 'Europe/Amsterdam' } },
    why: 'quiet hours have a length',
  },
  {
    call: 'notify.settings.set',
    input: { quiet: { ...INES_QUIET, person: ALERT_PEOPLE.joris } },
    why: 'quiet hours are the caller’s own',
  },
  {
    call: 'rules.draft',
    input: draft({
      ...CELLAR_BODY,
      do: [{ ...CELLAR_BODY.do[0], urgent: false }],
    }),
    why: 'only an urgent alert breaks through quiet hours',
  },
  {
    call: 'rules.draft',
    input: draft({
      ...CELLAR_BODY,
      do: [{ ...CELLAR_BODY.do[0], incident: { ...CELLAR_BODY.do[0].incident, roles: ['admin'] } }],
    }),
    why: 'roles narrow only everyone',
  },
  {
    call: 'rules.draft',
    input: draft({
      ...FREEZER_BODY,
      until: {
        ...FREEZER_BODY.until,
        do: [
          {
            ...freezerResolved,
            incident: { ...freezerResolved.incident, actions: [{ id: 'x', label: 'X' }] },
          },
        ],
      },
    }),
    why: 'a resolution offers no answers',
  },
  {
    call: 'rules.draft',
    input: draft({
      ...FREEZER_BODY,
      do: [
        {
          ...freezerOpen,
          incident: { ...freezerOpen.incident, actions: [{ id: 'acknowledge', label: 'OK' }] },
        },
      ],
    }),
    why: 'acknowledge is always offered, never the rule’s own',
  },
  {
    call: 'rules.draft',
    input: draft({
      ...FREEZER_BODY,
      do: [{ ...freezerOpen, incident: { ...freezerOpen.incident, expiresInS: 30 } }],
    }),
    why: 'answers last at least a minute',
  },
  {
    call: 'rules.draft',
    input: draft({
      ...CELLAR_BODY,
      until: {
        ...CELLAR_BODY.until,
        when: { on: 'alert_answer', incident: 'cellar_leak', action: 'open_valve' },
      },
    }),
    why: 'a trigger waits only for an answer the rule offers',
  },
  {
    call: 'rules.draft',
    input: draft({
      ...CELLAR_BODY,
      until: {
        ...CELLAR_BODY.until,
        when: { on: 'alert_answer', incident: 'garage_freezer', action: 'acknowledge' },
      },
    }),
    why: 'a trigger hears only the rule’s own incidents',
  },
  {
    call: 'rules.draft',
    input: draft({
      ...FREEZER_BODY,
      do: [{ ...freezerOpen, incident: { key: 'garage_freezer', change: 'open' } }],
    }),
    why: 'every incident field is explicit',
  },
] as const satisfies readonly { call: HomeCallName; input: unknown; why: string }[];
