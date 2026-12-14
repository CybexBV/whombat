/**
 * Examples of Home API 2.14's AI move (`move-ai.ts`) in the design's made-up home, Linden Lane: Mara let Home sort out
 * the rest of the move with her own Claude plan. It answered one of Bring in's questions, copied the hall tablet's
 * dashboard, rewrote two Home Assistant automations as rules (one about the blinds in wind, so it waits for Mara
 * herself) and says why the doorbell's stays in Home Assistant. `examples.ts` merges these with the rest.
 */
import { MOVE_AI_NEVER_SENDS, MOVE_AI_SENDS } from './move-ai.js';

const STARTED = '2026-12-14T10:02:00+01:00';
const ENDED = '2026-12-14T10:09:00+01:00';
const RUN = 'mv_7Kp3Rw9Xs2';

export const PROPOSAL_IDS = {
  pantry: 'hm_pantrylightaaaaa',
  hallTablet: 'hm_halltabletaaaaaa',
  hallMotion: 'hm_hallmotionaaaaaa',
  blindsWind: 'hm_blindswindaaaaaa',
  doorbell: 'hm_doorbellaaaaaaaa',
} as const;

const disclosure = { to: 'claude', sends: MOVE_AI_SENDS, never: MOVE_AI_NEVER_SENDS } as const;

const counts = { answers: 1, dashboards: 1, rules: 2, stays: 1 } as const;

/** Where the AI move stands once its run is ready. */
export const MOVE_AI_READY = {
  state: 'ready',
  can: { start: true },
  disclosure,
  run: {
    id: RUN,
    parts: ['answers', 'dashboards', 'automations'],
    started: STARTED,
    ended: ENDED,
    step: 'ready',
    counts,
  },
  canCancel: false,
  problem: null,
} as const;

const running = {
  ...MOVE_AI_READY,
  state: 'running',
  can: { start: false, why: 'busy' },
  run: {
    ...MOVE_AI_READY.run,
    ended: null,
    step: 'reading',
    counts: { answers: 0, dashboards: 0, rules: 0, stays: 0 },
  },
  canCancel: true,
} as const;

const hallMotionBody = {
  kind: 'steps',
  when: [{ on: 'value', value: 'hall-motion.present', test: { is: 'present', present: true } }],
  onlyIf: [{ if: 'sun', is: 'down' }],
  do: [{ do: 'set', device: 'hall-ceiling', control: 'on', value: true }],
  until: {
    when: { on: 'value', value: 'hall-motion.present', test: { is: 'present', present: false }, for: 300 },
    do: [{ do: 'set', device: 'hall-ceiling', control: 'on', value: false }],
  },
} as const;

const blindsWindBody = {
  kind: 'steps',
  when: [{ on: 'value', value: 'weather-station.wind', test: { is: 'above', than: 12 }, for: 60 }],
  onlyIf: [],
  do: [{ do: 'set', device: 'living-room-blind-left', control: 'closed', value: 0 }],
  until: null,
} as const;

/** One suggestion of each kind, as `move.ai.proposals` lists them. */
export const PROPOSALS = {
  answer: {
    id: PROPOSAL_IDS.pantry,
    kind: 'answer',
    subject: 'guess:room:knx_light_kitchen_pantry',
    says: 'The pantry light is in the kitchen.',
    why: 'Home Assistant puts it in the Kitchen area and its name says pantry.',
    evidence: [
      { kind: 'entity', ref: 'light.kitchen_pantry', says: 'Named “Kitchen pantry”.' },
      { kind: 'area', ref: 'kitchen', says: 'Its area in Home Assistant.' },
    ],
    confidence: 'high',
    safety: false,
    state: 'proposed',
    payload: { item: 'guess:room:knx_light_kitchen_pantry', answer: 'right', room: 'kitchen' },
  },
  dashboard: {
    id: PROPOSAL_IDS.hallTablet,
    kind: 'dashboard',
    subject: 'Hall tablet',
    says: 'A copy of the hall tablet’s dashboard, with the doorbell camera left out.',
    why: 'Bring in couldn’t copy its custom cards; these show the hall light and movement.',
    evidence: [
      { kind: 'dashboard', ref: 'dashboard-hall', says: 'Four views, six custom cards.' },
      { kind: 'card', ref: 'dashboard-hall/0/2', says: 'A button card for the hall light.' },
      { kind: 'value', ref: 'hall-ceiling.on', says: 'Home’s hall light.' },
    ],
    confidence: 'medium',
    safety: false,
    state: 'proposed',
    payload: {
      dashboard: {
        name: 'Hall tablet',
        shared: true,
        pages: [
          {
            key: 'hall',
            title: 'Hall',
            icon: 'hall',
            accent: 'neutral',
            room: 'hall',
            bar: false,
            sections: [
              { kind: 'lights', lights: ['hall-ceiling.on'], all: false },
              { kind: 'switches', items: [{ value: 'hall-motion.present', label: 'Movement' }] },
            ],
          },
        ],
      },
    },
  },
  rule: {
    id: PROPOSAL_IDS.hallMotion,
    kind: 'rule',
    subject: 'Hall: light on motion',
    says: 'When someone moves in the hall after sunset, the hall light goes on, and off again after five quiet minutes.',
    why: 'This is what the Home Assistant automation does, with the same sensor and light.',
    evidence: [
      {
        kind: 'automation',
        ref: 'automation.hall_motion_light',
        says: 'Triggers on the hall motion sensor.',
      },
      { kind: 'value', ref: 'hall-motion.present', says: 'Home reads the same sensor.' },
      { kind: 'value', ref: 'hall-ceiling.on', says: 'Home switches the same light.' },
    ],
    confidence: 'high',
    safety: false,
    group: 'automation.hall_motion_light',
    state: 'proposed',
    payload: {
      name: 'Hall light on movement',
      body: hallMotionBody,
      takesOver: ['automation.hall_motion_light'],
    },
  },
  safety: {
    id: PROPOSAL_IDS.blindsWind,
    kind: 'rule',
    subject: 'Living room blinds: wind',
    says: 'When the wind stays above 12 m/s for a minute, the living room blind opens fully.',
    why: 'This protects the blind as the Home Assistant automation does.',
    evidence: [
      {
        kind: 'automation',
        ref: 'automation.living_room_blinds_wind',
        says: 'Opens the blind in strong wind.',
      },
      { kind: 'value', ref: 'weather-station.wind', says: 'Home reads the same wind sensor.' },
    ],
    confidence: 'high',
    safety: true,
    group: 'automation.living_room_blinds_wind',
    state: 'proposed',
    payload: {
      name: 'Blinds up in wind',
      body: blindsWindBody,
      takesOver: ['automation.living_room_blinds_wind'],
    },
  },
  stays: {
    id: PROPOSAL_IDS.doorbell,
    kind: 'stays',
    subject: 'Doorbell: notify',
    says: 'The doorbell automation stays in Home Assistant.',
    why: 'Home has no doorbell yet.',
    evidence: [
      { kind: 'automation', ref: 'automation.doorbell_notify', says: 'Uses the doorbell’s camera.' },
    ],
    confidence: 'high',
    safety: false,
    state: 'proposed',
    payload: {
      automation: 'Doorbell: notify',
      reason: 'Home can’t read the doorbell, so Home Assistant keeps sending this message.',
    },
  },
} as const;

export const MOVE_AI_CALL_EXAMPLES = {
  'move.ai': { input: {}, output: MOVE_AI_READY },
  'move.ai.start': {
    input: { parts: ['answers', 'dashboards', 'automations'], consent: true },
    output: running,
  },
  'move.ai.cancel': {
    input: { run: RUN },
    output: {
      ...MOVE_AI_READY,
      state: 'cancelled',
      run: { ...running.run, ended: '2026-12-14T10:04:00+01:00', step: 'dashboards' },
    },
  },
  'move.ai.proposals': {
    input: { limit: 25 },
    output: {
      items: Object.values(PROPOSALS),
      next: null,
      counts: { proposed: 5, accepted: 0, declined: 0, stale: 0, safe: 3 },
    },
  },
  'move.ai.decide': {
    input: { accept: [PROPOSAL_IDS.hallTablet], acceptAllSafe: true, decline: [] },
    output: {
      applied: [PROPOSAL_IDS.pantry, PROPOSAL_IDS.hallTablet, PROPOSAL_IDS.hallMotion],
      declined: [],
      stale: [],
      dashboards: [{ proposal: PROPOSAL_IDS.hallTablet, dashboard: 'hb_hallsuggestedaaa' }],
      safety: [],
    },
  },
} as const;

/**
 * From 2.16: Mara accepts the pantry's answer and the hall's rule together, but since the run the hall's sensor became a
 * door sensor in Home, so Home marks the rule a safety item now. Nothing in the call is decided, and the rule waits for
 * her to accept it on its own. An asker below 2.16 hears this as `invalid_input` at `accept`
 * (`moveAiDecideRefusalForMinor`).
 */
export const MOVE_AI_DECIDED_SAFETY = {
  input: { accept: [PROPOSAL_IDS.pantry, PROPOSAL_IDS.hallMotion], decline: [] },
  output: { applied: [], declined: [], stale: [], dashboards: [], safety: [PROPOSAL_IDS.hallMotion] },
} as const;

export const MOVE_AI_LIVE_EXAMPLES = {
  move_ai: { kind: 'move_ai', run: RUN, step: 'automations', state: 'running', problem: null },
} as const;

export const MOVE_AI_ERRORS = {
  moveAi: { code: 'move_ai', problem: 'learning_off' },
  notFound: { code: 'not_found', what: 'proposal' },
} as const;

/** AI move inputs every Home box must refuse with `invalid_input`. */
export const MOVE_AI_REFUSED = [
  {
    call: 'move.ai.start',
    input: { parts: ['dashboards'], consent: false },
    why: 'a run starts only with the person’s consent',
  },
  { call: 'move.ai.start', input: { parts: [], consent: true }, why: 'a run looks at something' },
  {
    call: 'move.ai.start',
    input: { parts: ['dashboards', 'dashboards'], consent: true },
    why: 'each part once',
  },
  {
    call: 'move.ai.decide',
    input: { accept: [PROPOSAL_IDS.pantry], decline: [PROPOSAL_IDS.pantry] },
    why: 'accept or decline, not both',
  },
  { call: 'move.ai.decide', input: { accept: [], decline: [] }, why: 'decide at least one' },
] as const;
