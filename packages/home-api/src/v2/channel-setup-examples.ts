/**
 * Examples of Home API 2.25's channel review (`device-channels.ts`) and local push setup (`push-setup.ts`), in the
 * design's made-up home: Linden Lane, owned by Mara Okafor, on Thursday 17 December 2026. The landing lamp was
 * commissioned twice over Matter, so nobody writes it until Mara chooses; she chose the hall switch's record for its
 * second gang last week; the porch light's Hue copy reads while Zigbee writes it; the study lamp is only a guess from
 * Bring in. A local broker the operator provisioned carries the garden sensor, and the kitchen's ESPHome node runs the
 * dimmer and a temperature sensor with a key the operator provisioned; a second key waits for its rotation. All names,
 * references and tokens are invented. `examples.ts` puts one of each call with the rest; the tests read each.
 */

const MARA = 'Mara Okafor';
const NOW = '2026-12-17T10:00:00+01:00';
const EXPIRES = '2026-12-17T10:05:00+01:00';
const CHOSE = '2026-12-10T19:12:00+01:00';
const READ = '2026-12-17T09:59:40+01:00';
const REVISION = 41;
const PUSH_REVISION = 17;

export const CHANNEL_REFS = {
  landingRadio: 'pr_landinglampaaaaa',
  porchRadio: 'pr_porchlightaaaaaa',
  landingOutput: 'po_landinglampaaaaa',
  hallGangOne: 'po_hallswitchgangaa',
  hallGangTwo: 'po_hallswitchgangbb',
  kitchenOutput: 'po_kitchendimmeraaa',
  landingTie: 'pt_landinglampaaaaa',
  hallTie: 'pt_hallswitchgangb2',
  landingEvening: 'hr_landingeveningaa',
  hallMorning: 'hr_hallmorningaaaaa',
  kitchenNight: 'hr_kitchennightaaaa',
  kitchenScene: 'hs_kitchennightaaaa',
} as const;

export const PUSH_REFS = {
  broker: 'pc_localbrokeraaaaa',
  kitchenKey: 'pk_kitchennodekeyaa',
  kitchenKeyNext: 'pk_kitchennodekeyab',
  kitchenNode: 'pn_kitchennodeaaaaa',
  gardenNode: 'pn_gardennodeaaaaaa',
  shedPlug: 'pd_shedplugaaaaaaaa',
  gardenTemp: 'pd_gardentempaaaaaa',
  hallFan: 'pd_hallfanaaaaaaaaa',
  hallMotion: 'pd_hallmotionaaaaaa',
  porchBulb: 'pd_porchbulbaaaaaaa',
  kitchenDimmer: 'pd_kitchendimmeraaa',
  kitchenButton: 'pd_kitchenbuttonaaa',
  gardenSensorEndpoint: 'pe_gardensensoraaaa',
  kitchenDimmerEndpoint: 'pe_kitchendimmeraaa',
  kitchenTempEndpoint: 'pe_kitchentempaaaaa',
} as const;

/** Tokens a preview gives: random, single-use. */
export const SETUP_TOKENS = {
  landing: '5e0c'.repeat(16),
  hallRevoke: '7a41'.repeat(16),
  pushAdd: '2b9d'.repeat(16),
  keyRotate: 'c3f8'.repeat(16),
} as const;

const fresh = { availability: 'available', at: READ } as const;
const onOff = {
  direction: 'read_write',
  valueType: 'boolean',
  unit: null,
  step: null,
  range: null,
  states: null,
  feedback: 'reported',
} as const;
const level = { ...onOff, valueType: 'number', unit: '%', step: 1, range: { min: 0, max: 100 } } as const;
const exact = { match: 'exact', hardware: 'reported', swaps: 0 } as const;

/** One value of each kind the apps explain. */
export const CHANNEL_ROWS = {
  landingTie: {
    value: 'landing-lamp.on',
    device: 'landing-lamp',
    name: 'Landing lamp',
    room: 'landing',
    protocol: 'matter',
    identity: {
      ...exact,
      interview: 'done',
      radio: CHANNEL_REFS.landingRadio,
      output: CHANNEL_REFS.landingOutput,
      gang: null,
    },
    terms: onOff,
    fresh,
    writer: { state: 'tie', tie: CHANNEL_REFS.landingTie },
    rules: 1,
    held: 1,
  },
  landingCopy: {
    value: 'landing-lamp-2.on',
    device: 'landing-lamp-2',
    name: 'Landing lamp (found again)',
    room: 'landing',
    protocol: 'matter',
    identity: {
      ...exact,
      interview: 'done',
      radio: CHANNEL_REFS.landingRadio,
      output: CHANNEL_REFS.landingOutput,
      gang: null,
    },
    terms: onOff,
    fresh,
    writer: { state: 'tie', tie: CHANNEL_REFS.landingTie },
    rules: 0,
    held: 0,
  },
  hallChosen: {
    value: 'hall-switch.on-l2',
    device: 'hall-switch',
    name: 'Hall switch',
    room: 'hall',
    protocol: 'shelly',
    identity: {
      ...exact,
      interview: 'not_needed',
      radio: null,
      output: CHANNEL_REFS.hallGangTwo,
      gang: { number: 2, of: 2 },
    },
    terms: onOff,
    fresh,
    writer: { state: 'chosen', tie: CHANNEL_REFS.hallTie },
    rules: 1,
    held: 0,
  },
  hallNotChosen: {
    value: 'hall-switch-old.on',
    device: 'hall-switch-old',
    name: 'Hall switch (before the move)',
    room: 'hall',
    protocol: 'shelly',
    identity: {
      ...exact,
      interview: 'not_needed',
      radio: null,
      output: CHANNEL_REFS.hallGangTwo,
      gang: { number: 2, of: 2 },
    },
    terms: onOff,
    fresh,
    writer: { state: 'not_chosen', tie: CHANNEL_REFS.hallTie, writer: 'hall-switch' },
    rules: 0,
    held: 0,
  },
  porchSecondary: {
    value: 'porch-light-hue.on',
    device: 'porch-light-hue',
    name: 'Porch light (Hue)',
    room: 'porch',
    protocol: 'hue',
    identity: { ...exact, interview: 'not_needed', radio: CHANNEL_REFS.porchRadio, output: null, gang: null },
    terms: onOff,
    fresh,
    writer: { state: 'secondary', writer: 'porch-light' },
    rules: 0,
    held: 0,
  },
  kitchenWrites: {
    value: 'kitchen-dimmer.level',
    device: 'kitchen-dimmer',
    name: 'Kitchen dimmer',
    room: 'kitchen',
    protocol: 'esphome',
    identity: {
      ...exact,
      interview: 'not_needed',
      radio: null,
      output: CHANNEL_REFS.kitchenOutput,
      gang: null,
      swaps: 1,
    },
    terms: level,
    fresh,
    writer: { state: 'writes' },
    rules: 1,
    held: 1,
  },
  studyGuess: {
    value: 'study-lamp.on',
    device: 'study-lamp',
    name: 'Study lamp',
    room: 'study',
    protocol: 'connector',
    identity: {
      match: 'inferred',
      hardware: 'none',
      interview: 'not_needed',
      radio: null,
      output: null,
      gang: null,
      swaps: 0,
    },
    terms: onOff,
    fresh: { availability: 'unknown', at: null },
    writer: { state: 'read_only', why: 'inferred' },
    rules: 0,
    held: 0,
  },
  gardenReads: {
    value: 'garden-sensor.temperature',
    device: 'garden-sensor',
    name: 'Garden sensor',
    room: null,
    protocol: 'mqtt',
    identity: { ...exact, interview: 'not_needed', radio: null, output: null, gang: null },
    terms: {
      direction: 'read',
      valueType: 'number',
      unit: '°C',
      step: 0.1,
      range: { min: -40, max: 80 },
      states: null,
      feedback: 'reported',
    },
    fresh,
    writer: { state: 'read_only', why: 'reads_only' },
    rules: 0,
    held: 0,
  },
} as const;

export const CHANNEL_TIES = {
  landing: {
    tie: CHANNEL_REFS.landingTie,
    scope: 'radio',
    state: 'waiting',
    lapsed: false,
    claimants: [
      {
        device: 'landing-lamp',
        name: 'Landing lamp',
        room: 'landing',
        protocol: 'matter',
        values: 2,
        availability: 'available',
      },
      {
        device: 'landing-lamp-2',
        name: 'Landing lamp (found again)',
        room: 'landing',
        protocol: 'matter',
        values: 2,
        availability: 'available',
      },
    ],
    values: 4,
    rules: 1,
    chosen: null,
  },
  hall: {
    tie: CHANNEL_REFS.hallTie,
    scope: 'output',
    state: 'chosen',
    lapsed: false,
    claimants: [
      {
        device: 'hall-switch',
        name: 'Hall switch',
        room: 'hall',
        protocol: 'shelly',
        values: 1,
        availability: 'available',
      },
      {
        device: 'hall-switch-old',
        name: 'Hall switch (before the move)',
        room: 'hall',
        protocol: 'shelly',
        values: 1,
        availability: 'available',
      },
    ],
    values: 2,
    rules: 1,
    chosen: { device: 'hall-switch', by: MARA, at: CHOSE },
  },
} as const;

export const CHANNEL_SUMMARY = {
  revision: REVISION,
  checked: NOW,
  values: 25,
  writes: 14,
  readOnly: 6,
  inferred: 1,
  secondary: 2,
  unavailable: 1,
  stale: 0,
  ties: { waiting: 1, lapsed: 0, chosen: 1 },
  held: 2,
} as const;

const landingRule = { rule: CHANNEL_REFS.landingEvening, name: 'Landing lamp in the evening' } as const;

export const CHANNEL_EXAMPLES = {
  summary: { input: { action: 'summary' }, output: { status: 'summary', summary: CHANNEL_SUMMARY } },
  channels: {
    input: { action: 'channels', limit: 50 },
    output: { status: 'channels', revision: REVISION, rows: Object.values(CHANNEL_ROWS), next: 'ch-page-2' },
  },
  channel: {
    input: { action: 'channel', value: 'landing-lamp.on' },
    output: {
      status: 'channel',
      revision: REVISION,
      channel: CHANNEL_ROWS.landingTie,
      tie: CHANNEL_TIES.landing,
      rules: [{ ...landingRule, scene: null, held: true }],
      rulesMore: 0,
    },
  },
  ties: {
    input: { action: 'ties', limit: 20 },
    output: {
      status: 'ties',
      revision: REVISION,
      ties: [CHANNEL_TIES.landing, CHANNEL_TIES.hall],
      next: null,
    },
  },
  approvals: {
    input: { action: 'approvals', limit: 32 },
    output: {
      status: 'approvals',
      revision: REVISION,
      approvals: [
        {
          ...landingRule,
          values: [
            { value: 'landing-lamp.on', scene: null, why: 'writer_unconfirmed' },
            { value: 'landing-lamp.level', scene: null, why: 'writer_unconfirmed' },
          ],
          valuesMore: 0,
          next: ['choose_writer', 'check_rule', 'reapprove'],
        },
        {
          rule: CHANNEL_REFS.kitchenNight,
          name: 'Kitchen night light',
          values: [
            { value: 'kitchen-dimmer.level', scene: CHANNEL_REFS.kitchenScene, why: 'device_replaced' },
          ],
          valuesMore: 0,
          next: ['check_rule', 'reapprove'],
        },
      ],
      next: null,
    },
  },
  /** Mara previews the landing lamp's first record as its one writer. */
  writerPreview: {
    input: {
      action: 'writer.preview',
      tie: CHANNEL_REFS.landingTie,
      revision: REVISION,
      choose: { kind: 'confirm', device: 'landing-lamp' },
    },
    output: {
      status: 'preview',
      tie: CHANNEL_REFS.landingTie,
      revision: REVISION,
      choose: { kind: 'confirm', device: 'landing-lamp' },
      confirm: SETUP_TOKENS.landing,
      expires: EXPIRES,
      values: [
        { value: 'landing-lamp.on', device: 'landing-lamp', gang: null, before: 'tie', after: 'chosen' },
        { value: 'landing-lamp.level', device: 'landing-lamp', gang: null, before: 'tie', after: 'chosen' },
        {
          value: 'landing-lamp-2.on',
          device: 'landing-lamp-2',
          gang: null,
          before: 'tie',
          after: 'not_chosen',
        },
        {
          value: 'landing-lamp-2.level',
          device: 'landing-lamp-2',
          gang: null,
          before: 'tie',
          after: 'not_chosen',
        },
      ],
      valuesMore: 0,
      rules: [{ ...landingRule, effect: 'held', values: 2 }],
      rulesMore: 0,
    },
  },
  /** She confirms it: the lamp has one writer, and its evening rule stays held until she checks and switches it. */
  writerConfirm: {
    input: { action: 'writer.confirm', confirm: SETUP_TOKENS.landing, request: 'rq_landing_writer_1' },
    output: {
      status: 'saved',
      request: 'rq_landing_writer_1',
      again: false,
      tie: {
        ...CHANNEL_TIES.landing,
        state: 'chosen',
        chosen: { device: 'landing-lamp', by: MARA, at: '2026-12-17T10:01:10+01:00' },
      },
      summary: {
        ...CHANNEL_SUMMARY,
        revision: REVISION + 1,
        checked: '2026-12-17T10:01:10+01:00',
        writes: 16,
        readOnly: 6,
        ties: { waiting: 0, lapsed: 0, chosen: 2 },
      },
    },
  },
  /** A lost answer asked again: the same request and token, answered as the first time. */
  writerConfirmAgain: {
    input: { action: 'writer.confirm', confirm: SETUP_TOKENS.landing, request: 'rq_landing_writer_1' },
    output: {
      status: 'saved',
      request: 'rq_landing_writer_1',
      again: true,
      tie: {
        ...CHANNEL_TIES.landing,
        state: 'chosen',
        chosen: { device: 'landing-lamp', by: MARA, at: '2026-12-17T10:01:10+01:00' },
      },
      summary: {
        ...CHANNEL_SUMMARY,
        revision: REVISION + 1,
        checked: '2026-12-17T10:01:40+01:00',
        writes: 16,
        readOnly: 6,
        ties: { waiting: 0, lapsed: 0, chosen: 2 },
      },
    },
  },
  /** Revoking her choice for the hall switch's gang: nobody writes it until she chooses again. */
  revokePreview: {
    input: {
      action: 'writer.preview',
      tie: CHANNEL_REFS.hallTie,
      revision: REVISION,
      choose: { kind: 'revoke' },
    },
    output: {
      status: 'preview',
      tie: CHANNEL_REFS.hallTie,
      revision: REVISION,
      choose: { kind: 'revoke' },
      confirm: SETUP_TOKENS.hallRevoke,
      expires: EXPIRES,
      values: [
        {
          value: 'hall-switch.on-l2',
          device: 'hall-switch',
          gang: { number: 2, of: 2 },
          before: 'chosen',
          after: 'tie',
        },
        {
          value: 'hall-switch-old.on',
          device: 'hall-switch-old',
          gang: { number: 2, of: 2 },
          before: 'not_chosen',
          after: 'tie',
        },
      ],
      valuesMore: 0,
      rules: [
        { rule: CHANNEL_REFS.hallMorning, name: 'Hall lights in the morning', effect: 'refused', values: 1 },
      ],
      rulesMore: 0,
    },
  },
  /** A confirmation after the equipment changed since its preview: nothing changes, Mara previews again. */
  confirmStale: {
    input: { action: 'writer.confirm', confirm: SETUP_TOKENS.hallRevoke, request: 'rq_hall_revoke_1' },
    output: { status: 'refused', why: 'stale', revision: REVISION + 2 },
  },
  /** The porch light's Hue copy doesn't claim the landing lamp: nothing to preview. */
  notClaimant: {
    input: {
      action: 'writer.preview',
      tie: CHANNEL_REFS.landingTie,
      revision: REVISION,
      choose: { kind: 'confirm', device: 'porch-light-hue' },
    },
    output: { status: 'refused', why: 'not_claimant', revision: REVISION },
  },
} as const;

/* Local push setup ----------------------------------------------------------------------------------------------- */

const kitchenNode = { node: PUSH_REFS.kitchenNode, entities: 2, max: 48 } as const;

export const PUSH_SUMMARY = {
  revision: PUSH_REVISION,
  checked: NOW,
  connections: [
    {
      connection: PUSH_REFS.broker,
      name: 'Home broker',
      state: 'connected',
      since: '2026-12-17T07:12:00+01:00',
      sessions: 3,
      candidates: 5,
      endpoints: 1,
    },
  ],
  nodes: 2,
  keys: 1,
  capacity: {
    mqtt: { endpoints: 1, max: 48 },
    esphome: { endpoints: 2, max: 48, nodes: 1, nodesMax: 32 },
  },
  candidates: { ready: 2, unsupported: 1, ambiguous: 1, native_route: 1, unavailable: 0, changed: 0 },
  endpoints: { live: 2, waiting: 1, stopped: 0 },
} as const;

const noIgnored = { retained: 0, stale: 0, early: 0, invalid: 0 } as const;

export const PUSH_EXAMPLES = {
  summary: { input: { action: 'summary' }, output: { status: 'summary', summary: PUSH_SUMMARY } },
  nodes: {
    input: { action: 'nodes', limit: 50 },
    output: {
      status: 'nodes',
      revision: PUSH_REVISION,
      nodes: [
        {
          node: PUSH_REFS.kitchenNode,
          name: 'kitchen-node',
          state: 'connected',
          key: { key: PUSH_REFS.kitchenKey, name: 'Kitchen node key', state: 'current' },
          since: '2026-12-17T07:12:05+01:00',
          capacity: kitchenNode,
          candidates: 3,
        },
        {
          node: PUSH_REFS.gardenNode,
          name: 'garden-node',
          state: 'no_key',
          key: null,
          since: null,
          capacity: { node: PUSH_REFS.gardenNode, entities: 0, max: 48 },
          candidates: 0,
        },
      ],
      next: null,
    },
  },
  keys: {
    input: { action: 'keys', limit: 50 },
    output: {
      status: 'keys',
      revision: PUSH_REVISION,
      keys: [
        {
          key: PUSH_REFS.kitchenKey,
          name: 'Kitchen node key',
          node: PUSH_REFS.kitchenNode,
          added: '2026-12-01T12:00:00+01:00',
        },
        {
          key: PUSH_REFS.kitchenKeyNext,
          name: 'Kitchen node key, December',
          node: null,
          added: '2026-12-16T20:00:00+01:00',
        },
      ],
      next: null,
    },
  },
  candidates: {
    input: { action: 'candidates', limit: 50 },
    output: {
      status: 'candidates',
      revision: PUSH_REVISION,
      candidates: [
        {
          candidate: PUSH_REFS.shedPlug,
          family: 'mqtt',
          connection: PUSH_REFS.broker,
          node: null,
          name: 'Shed plug',
          type: 'switch',
          unit: null,
          canWrite: true,
          status: 'ready',
          unsupported: [],
          unsupportedMore: 0,
          fresh,
          endpoint: null,
          seen: READ,
        },
        {
          candidate: PUSH_REFS.kitchenButton,
          family: 'esphome',
          connection: null,
          node: PUSH_REFS.kitchenNode,
          name: 'Kitchen button',
          type: 'binary',
          unit: null,
          canWrite: false,
          status: 'ready',
          unsupported: [],
          unsupportedMore: 0,
          fresh,
          endpoint: null,
          seen: READ,
        },
        {
          candidate: PUSH_REFS.hallFan,
          family: 'mqtt',
          connection: PUSH_REFS.broker,
          node: null,
          name: 'Hall fan',
          type: 'switch',
          unit: null,
          canWrite: true,
          status: 'unsupported',
          unsupported: ['optimistic', 'retained'],
          unsupportedMore: 0,
          fresh,
          endpoint: null,
          seen: READ,
        },
        {
          candidate: PUSH_REFS.hallMotion,
          family: 'mqtt',
          connection: PUSH_REFS.broker,
          node: null,
          name: 'Hall motion',
          type: 'binary',
          unit: null,
          canWrite: false,
          status: 'ambiguous',
          unsupported: [],
          unsupportedMore: 0,
          fresh,
          endpoint: null,
          seen: READ,
        },
        {
          candidate: PUSH_REFS.porchBulb,
          family: 'mqtt',
          connection: PUSH_REFS.broker,
          node: null,
          name: 'Porch bulb',
          type: 'dimmer',
          unit: null,
          canWrite: true,
          status: 'native_route',
          unsupported: [],
          unsupportedMore: 0,
          fresh,
          endpoint: null,
          seen: READ,
        },
        {
          candidate: PUSH_REFS.gardenTemp,
          family: 'mqtt',
          connection: PUSH_REFS.broker,
          node: null,
          name: 'Garden temperature',
          type: 'sensor',
          unit: '°C',
          canWrite: false,
          status: 'added',
          unsupported: [],
          unsupportedMore: 0,
          fresh,
          endpoint: PUSH_REFS.gardenSensorEndpoint,
          seen: READ,
        },
        {
          candidate: PUSH_REFS.kitchenDimmer,
          family: 'esphome',
          connection: null,
          node: PUSH_REFS.kitchenNode,
          name: 'Kitchen dimmer',
          type: 'dimmer',
          unit: null,
          canWrite: true,
          status: 'added',
          unsupported: [],
          unsupportedMore: 0,
          fresh,
          endpoint: PUSH_REFS.kitchenDimmerEndpoint,
          seen: READ,
        },
      ],
      next: null,
    },
  },
  endpoints: {
    input: { action: 'endpoints', limit: 50 },
    output: {
      status: 'endpoints',
      revision: PUSH_REVISION,
      endpoints: [
        {
          endpoint: PUSH_REFS.gardenSensorEndpoint,
          family: 'mqtt',
          connection: PUSH_REFS.broker,
          node: null,
          device: 'garden-sensor',
          values: ['garden-sensor.temperature'],
          name: 'Garden temperature',
          type: 'sensor',
          unit: '°C',
          write: null,
          status: 'live',
          fresh,
          ignored: { ...noIgnored, retained: 1 },
          commands: { sent: 0, refused: 0 },
          added: '2026-12-02T18:30:00+01:00',
        },
        {
          endpoint: PUSH_REFS.kitchenDimmerEndpoint,
          family: 'esphome',
          connection: null,
          node: PUSH_REFS.kitchenNode,
          device: 'kitchen-dimmer',
          values: ['kitchen-dimmer.on', 'kitchen-dimmer.level'],
          name: 'Kitchen dimmer',
          type: 'dimmer',
          unit: null,
          write: 'allowed',
          status: 'live',
          fresh,
          ignored: noIgnored,
          commands: { sent: 12, refused: 1 },
          added: '2026-12-01T12:05:00+01:00',
        },
        {
          endpoint: PUSH_REFS.kitchenTempEndpoint,
          family: 'esphome',
          connection: null,
          node: PUSH_REFS.kitchenNode,
          device: 'kitchen-climate',
          values: ['kitchen-climate.temperature'],
          name: 'Kitchen temperature',
          type: 'sensor',
          unit: '°C',
          write: null,
          status: 'waiting',
          fresh: { availability: 'unknown', at: null },
          ignored: { ...noIgnored, stale: 2 },
          commands: { sent: 0, refused: 0 },
          added: '2026-12-01T12:05:00+01:00',
        },
      ],
      next: null,
    },
  },
  /** Mara adds the shed plug with its writes at Ask me, and the kitchen button read-only: it fits. */
  addPreview: {
    input: {
      action: 'preview',
      revision: PUSH_REVISION,
      change: {
        kind: 'add',
        candidates: [
          { candidate: PUSH_REFS.shedPlug, write: true },
          { candidate: PUSH_REFS.kitchenButton, write: false },
        ],
      },
    },
    output: {
      status: 'preview',
      revision: PUSH_REVISION,
      change: {
        kind: 'add',
        candidates: [
          { candidate: PUSH_REFS.shedPlug, write: true },
          { candidate: PUSH_REFS.kitchenButton, write: false },
        ],
      },
      fits: true,
      confirm: SETUP_TOKENS.pushAdd,
      expires: EXPIRES,
      capacity: {
        mqtt: { endpoints: 2, max: 48 },
        esphome: { endpoints: 3, max: 48, nodes: 1, nodesMax: 32 },
      },
      nodes: [{ ...kitchenNode, entities: 3 }],
      endpoints: [
        {
          candidate: PUSH_REFS.shedPlug,
          endpoint: null,
          family: 'mqtt',
          name: 'Shed plug',
          effect: 'add',
          write: 'ask',
        },
        {
          candidate: PUSH_REFS.kitchenButton,
          endpoint: null,
          family: 'esphome',
          name: 'Kitchen button',
          effect: 'add',
          write: null,
        },
      ],
      endpointsMore: 0,
      rules: [],
      rulesMore: 0,
    },
  },
  /** With the broker's budget nearly full the same addition doesn't fit: no token, and nothing set up stops. */
  addOverBudget: {
    input: {
      action: 'preview',
      revision: PUSH_REVISION,
      change: {
        kind: 'add',
        candidates: [
          { candidate: PUSH_REFS.shedPlug, write: true },
          { candidate: PUSH_REFS.kitchenButton, write: false },
        ],
      },
    },
    output: {
      status: 'preview',
      revision: PUSH_REVISION,
      change: {
        kind: 'add',
        candidates: [
          { candidate: PUSH_REFS.shedPlug, write: true },
          { candidate: PUSH_REFS.kitchenButton, write: false },
        ],
      },
      fits: false,
      confirm: null,
      expires: null,
      capacity: {
        mqtt: { endpoints: 49, max: 48 },
        esphome: { endpoints: 3, max: 48, nodes: 1, nodesMax: 32 },
      },
      nodes: [{ ...kitchenNode, entities: 3 }],
      endpoints: [
        {
          candidate: PUSH_REFS.shedPlug,
          endpoint: null,
          family: 'mqtt',
          name: 'Shed plug',
          effect: 'add',
          write: 'ask',
        },
        {
          candidate: PUSH_REFS.kitchenButton,
          endpoint: null,
          family: 'esphome',
          name: 'Kitchen button',
          effect: 'add',
          write: null,
        },
      ],
      endpointsMore: 0,
      rules: [],
      rulesMore: 0,
    },
  },
  /** Rotating the kitchen node to the key the operator provisioned: its endpoints wait for it, keeping everything. */
  keyRotatePreview: {
    input: {
      action: 'preview',
      revision: PUSH_REVISION,
      change: { kind: 'key.set', node: PUSH_REFS.kitchenNode, key: PUSH_REFS.kitchenKeyNext },
    },
    output: {
      status: 'preview',
      revision: PUSH_REVISION,
      change: { kind: 'key.set', node: PUSH_REFS.kitchenNode, key: PUSH_REFS.kitchenKeyNext },
      fits: true,
      confirm: SETUP_TOKENS.keyRotate,
      expires: EXPIRES,
      capacity: PUSH_SUMMARY.capacity,
      nodes: [],
      endpoints: [
        {
          candidate: null,
          endpoint: PUSH_REFS.kitchenDimmerEndpoint,
          family: 'esphome',
          name: 'Kitchen dimmer',
          effect: 'offline_until_key',
          write: null,
        },
        {
          candidate: null,
          endpoint: PUSH_REFS.kitchenTempEndpoint,
          family: 'esphome',
          name: 'Kitchen temperature',
          effect: 'offline_until_key',
          write: null,
        },
      ],
      endpointsMore: 0,
      rules: [{ rule: CHANNEL_REFS.kitchenNight, name: 'Kitchen night light', effect: 'refused', values: 1 }],
      rulesMore: 0,
    },
  },
  keyRotateConfirm: {
    input: { action: 'confirm', confirm: SETUP_TOKENS.keyRotate, request: 'rq_kitchen_key_1' },
    output: {
      status: 'saved',
      request: 'rq_kitchen_key_1',
      again: false,
      summary: {
        ...PUSH_SUMMARY,
        revision: PUSH_REVISION + 1,
        checked: '2026-12-17T10:02:00+01:00',
        endpoints: { live: 1, waiting: 0, stopped: 2 },
      },
    },
  },
  /** Revoking the broker connection: its endpoints go offline until the operator provisions it again. */
  connectionRevokePreview: {
    input: {
      action: 'preview',
      revision: PUSH_REVISION,
      change: { kind: 'connection.revoke', connection: PUSH_REFS.broker },
    },
    output: {
      status: 'preview',
      revision: PUSH_REVISION,
      change: { kind: 'connection.revoke', connection: PUSH_REFS.broker },
      fits: true,
      confirm: '9d02'.repeat(16),
      expires: EXPIRES,
      capacity: PUSH_SUMMARY.capacity,
      nodes: [],
      endpoints: [
        {
          candidate: null,
          endpoint: PUSH_REFS.gardenSensorEndpoint,
          family: 'mqtt',
          name: 'Garden temperature',
          effect: 'offline',
          write: null,
        },
      ],
      endpointsMore: 0,
      rules: [],
      rulesMore: 0,
    },
  },
  /** A token past its five minutes: nothing changes. */
  confirmExpired: {
    input: { action: 'confirm', confirm: SETUP_TOKENS.pushAdd, request: 'rq_shed_plug_add_1' },
    output: { status: 'refused', why: 'expired', revision: PUSH_REVISION },
  },
  /** An ambiguous identity is never added. */
  addAmbiguous: {
    input: {
      action: 'preview',
      revision: PUSH_REVISION,
      change: { kind: 'add', candidates: [{ candidate: PUSH_REFS.hallMotion, write: false }] },
    },
    output: { status: 'refused', why: 'ambiguous', revision: PUSH_REVISION },
  },
} as const;

export const CHANNEL_SETUP_CALL_EXAMPLES = {
  'devices.channels': CHANNEL_EXAMPLES.summary,
  'push.setup': PUSH_EXAMPLES.summary,
} as const;

/** Inputs the calls refuse before anything reads them (`invalid_input`). */
export const CHANNEL_SETUP_REFUSED = [
  {
    call: 'devices.channels',
    input: { action: 'channel', value: 'zigbee/0x00158d0001a2b3c4' },
    why: 'a value is the Home box’s own id, never a radio address',
  },
  {
    call: 'devices.channels',
    input: { action: 'channels', limit: 51 },
    why: 'a page holds at most 50 rows',
  },
  {
    call: 'devices.channels',
    input: { action: 'writer.preview', tie: CHANNEL_REFS.landingTie, choose: { kind: 'revoke' } },
    why: 'a preview names the revision the owner saw',
  },
  {
    call: 'devices.channels',
    input: {
      action: 'writer.preview',
      tie: CHANNEL_REFS.landingTie,
      revision: REVISION,
      choose: { kind: 'confirm', device: 'landing-lamp', ieee: '0x00158d0001a2b3c4' },
    },
    why: 'a choice names a device record and nothing of its hardware',
  },
  {
    call: 'devices.channels',
    input: { action: 'writer.confirm', confirm: 'yes', request: 'rq_landing_writer_1' },
    why: 'a confirmation carries the preview’s token',
  },
  {
    call: 'devices.channels',
    input: { action: 'writer.confirm', confirm: SETUP_TOKENS.landing },
    why: 'a confirmation carries a request id',
  },
  {
    call: 'push.setup',
    input: { action: 'candidates', topic: 'zigbee2mqtt/hall' },
    why: 'no topic crosses',
  },
  {
    call: 'push.setup',
    input: { action: 'endpoints', limit: 51 },
    why: 'a page holds at most 50 rows',
  },
  {
    call: 'push.setup',
    input: {
      action: 'preview',
      revision: PUSH_REVISION,
      change: { kind: 'add', candidates: [{ candidate: 'homeassistant/light/hall/config', write: true }] },
    },
    why: 'a candidate is the Home box’s own reference',
  },
  {
    call: 'push.setup',
    input: {
      action: 'preview',
      revision: PUSH_REVISION,
      change: { kind: 'add', candidates: [{ candidate: PUSH_REFS.shedPlug, write: 'allowed' }] },
    },
    why: 'an addition is read-only or Ask me, never allowed',
  },
  {
    call: 'push.setup',
    input: {
      action: 'preview',
      revision: PUSH_REVISION,
      change: {
        kind: 'add',
        candidates: [
          { candidate: PUSH_REFS.shedPlug, write: true },
          { candidate: PUSH_REFS.shedPlug, write: false },
        ],
      },
    },
    why: 'each candidate once',
  },
  {
    call: 'push.setup',
    input: {
      action: 'preview',
      revision: PUSH_REVISION,
      change: {
        kind: 'key.set',
        node: PUSH_REFS.kitchenNode,
        key: 'QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI=',
      },
    },
    why: 'a key is the operator’s reference, never the key',
  },
  {
    call: 'push.setup',
    input: {
      action: 'preview',
      revision: PUSH_REVISION,
      change: {
        kind: 'key.set',
        node: PUSH_REFS.kitchenNode,
        key: PUSH_REFS.kitchenKeyNext,
        address: '10.100.20.42',
      },
    },
    why: 'no address crosses',
  },
  {
    call: 'push.setup',
    input: {
      action: 'preview',
      revision: PUSH_REVISION,
      change: { kind: 'connection.add', socket: '/run/example/broker.sock' },
    },
    why: 'the operator provisions connections, outside the app',
  },
] as const;
