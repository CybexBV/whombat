/**
 * Examples of Home API 2.26's groups (`groups.ts`), in the design's made-up home: Linden Lane, owned by Mara Okafor, on
 * Thursday 17 December 2026. The last Bring in found a fourth motion sensor in the hall's motion group while the
 * landing's sensor reports nothing; a ceiling spot left the kitchen; the study's power group gained a smart lock that
 * nobody reviewed, and its fan moved to the guest room; the outdoor temperature is a median, which no helper works out,
 * of two thermometers and one Home has no value for. Mara made the living room's lights and the garden's lights as
 * local groups. All names, references and tokens are invented. `examples.ts` puts one of each call with the rest; the
 * tests read each.
 */

const MARA = 'Mara Okafor';
const NOW = '2026-12-17T10:00:00+01:00';
const EXPIRES = '2026-12-17T10:05:00+01:00';
const REVIEWED = '2026-12-02T20:15:00+01:00';
const MADE = '2026-12-09T18:40:00+01:00';
const REVISION = 52;

export const GROUP_REFS = {
  hallMotion: 'hg_hallmotionaaaaaa',
  kitchenArea: 'hg_kitchenlightsaaa',
  studyPower: 'hg_studypoweraaaaaa',
  outdoorTemp: 'hg_outdoortempaaaaa',
  livingLights: 'hg_livinglightsaaaa',
  gardenLights: 'hg_gardenlightsaaaa',
  hallNight: 'hr_hallnightlightaa',
  studyNight: 'hr_studynightaaaaaa',
  kitchenMorning: 'hr_kitchenmorningaa',
  livingEvening: 'hr_livingeveningaaa',
  kitchenDinner: 'hs_kitchendinneraaa',
} as const;

const TARGETS = {
  kitchenCeiling: 'ht_kitchenceilingaa',
  kitchenPendant: 'ht_kitchenpendantaa',
  kitchenSpot: 'ht_kitchenstripaaaa',
  studyDesk: 'ht_studydeskaaaaaaa',
  studyFan: 'ht_studyfanaaaaaaaa',
  livingCeiling: 'ht_livingceilingaaa',
  livingFloor: 'ht_livingfloorlampa',
  livingReading: 'ht_livingreadingaaa',
  livingShelf: 'ht_livingshelfaaaaa',
  gardenPath: 'ht_gardenpathaaaaaa',
  gardenWall: 'ht_gardenwallaaaaaa',
} as const;

/** Tokens a preview gives: random, single-use. */
export const GROUP_TOKENS = {
  studyApprove: '9d1e'.repeat(16),
  hallApprove: '41c7'.repeat(16),
  bedroomCreate: 'e2a0'.repeat(16),
  livingEdit: '6b3f'.repeat(16),
  gardenRemove: '0c58'.repeat(16),
} as const;

const kept = { change: 'kept' } as const;
const member = { problem: null, inverted: false, depth: 0 } as const;
const sensor = { ...member, kind: 'sensor', target: null, write: 'reads' } as const;
const light = { ...member, kind: 'light', write: 'allowed' } as const;

/** The members of each group, as the detail and the members page list them. */
export const GROUP_MEMBERS = {
  hallMotion: [
    {
      ...sensor,
      value: 'porch-motion.motion',
      device: 'porch-motion',
      name: 'Porch motion',
      room: 'hall',
      change: { change: 'added' },
      depth: 1,
    },
    {
      ...sensor,
      value: 'landing-motion.motion',
      device: 'landing-motion',
      name: 'Landing motion',
      room: 'landing',
      change: kept,
      problem: 'unavailable',
    },
    {
      ...sensor,
      value: 'hall-motion.motion',
      device: 'hall-motion',
      name: 'Hall motion',
      room: 'hall',
      change: kept,
    },
    {
      ...sensor,
      value: 'stairs-motion.motion',
      device: 'stairs-motion',
      name: 'Stairs motion',
      room: 'hall',
      change: kept,
    },
  ],
  kitchenArea: [
    {
      ...light,
      value: 'kitchen-spot.on',
      device: 'kitchen-spot',
      target: TARGETS.kitchenSpot,
      name: 'Kitchen spot',
      room: 'kitchen',
      write: 'none',
      change: { change: 'removed' },
    },
    {
      ...light,
      value: 'kitchen-ceiling.on',
      device: 'kitchen-ceiling',
      target: TARGETS.kitchenCeiling,
      name: 'Kitchen ceiling',
      room: 'kitchen',
      change: kept,
    },
    {
      ...light,
      value: 'kitchen-pendant.on',
      device: 'kitchen-pendant',
      target: TARGETS.kitchenPendant,
      name: 'Kitchen pendant',
      room: 'kitchen',
      change: kept,
    },
  ],
  studyPower: [
    {
      ...member,
      value: 'study-lock.on',
      device: 'study-lock',
      target: null,
      name: 'Study lock',
      room: 'study',
      kind: 'unknown',
      write: 'pending',
      change: { change: 'added' },
    },
    {
      ...member,
      value: 'study-fan.on',
      device: 'study-fan',
      target: TARGETS.studyFan,
      name: 'Study fan',
      room: 'guest-room',
      kind: 'ventilation',
      write: 'allowed',
      change: { change: 'moved', from: 'study' },
    },
    {
      ...member,
      value: 'study-desk-lamp.on',
      device: 'study-desk-lamp',
      target: TARGETS.studyDesk,
      name: 'Study desk lamp',
      room: 'study',
      kind: 'plug',
      write: 'allowed',
      change: kept,
    },
  ],
  outdoorTemp: [
    {
      ...member,
      value: null,
      device: null,
      target: null,
      name: 'Shed thermometer',
      room: null,
      kind: 'sensor',
      write: 'none',
      change: kept,
      problem: 'no_value',
    },
    {
      ...sensor,
      value: 'garden-temp.temperature',
      device: 'garden-temp',
      name: 'Garden temperature',
      room: 'garden',
      change: kept,
    },
    {
      ...sensor,
      value: 'porch-temp.temperature',
      device: 'porch-temp',
      name: 'Porch temperature',
      room: 'hall',
      change: kept,
    },
  ],
  livingLights: [
    {
      ...light,
      value: 'living-ceiling.on',
      device: 'living-ceiling',
      target: TARGETS.livingCeiling,
      name: 'Living ceiling',
      room: 'living-room',
      change: kept,
    },
    {
      ...light,
      value: 'living-floor-lamp.on',
      device: 'living-floor-lamp',
      target: TARGETS.livingFloor,
      name: 'Floor lamp',
      room: 'living-room',
      change: kept,
    },
    {
      ...light,
      value: 'living-reading-lamp.on',
      device: 'living-reading-lamp',
      target: TARGETS.livingReading,
      name: 'Reading lamp',
      room: 'living-room',
      change: kept,
    },
  ],
} as const;

const reviewedByMara = { by: MARA, at: REVIEWED } as const;
const madeByMara = { by: MARA, at: MADE } as const;

/** One group of each source the apps explain. */
export const GROUP_ROWS = {
  hallMotion: {
    group: GROUP_REFS.hallMotion,
    name: 'Hall motion',
    source: 'group',
    mode: 'any',
    room: null,
    version: 7,
    review: 'changed',
    reads: 'helper.hall-motion',
    helper: 'kept_live',
    blocked: [],
    members: { total: 4, added: 1, removed: 0, moved: 0, unmatched: 0 },
    writes: { allowed: 0, pending: 0 },
    rules: 1,
    held: 0,
    reviewed: reviewedByMara,
  },
  kitchenArea: {
    group: GROUP_REFS.kitchenArea,
    name: 'Kitchen',
    source: 'area',
    mode: 'members',
    room: 'kitchen',
    version: 4,
    review: 'changed',
    reads: null,
    helper: 'none',
    blocked: [],
    members: { total: 3, added: 0, removed: 1, moved: 0, unmatched: 0 },
    writes: { allowed: 2, pending: 0 },
    rules: 2,
    held: 0,
    reviewed: reviewedByMara,
  },
  studyPower: {
    group: GROUP_REFS.studyPower,
    name: 'Study power',
    source: 'group',
    mode: 'any',
    room: null,
    version: 3,
    review: 'changed',
    reads: 'helper.study-power',
    helper: 'installed',
    blocked: [],
    members: { total: 3, added: 1, removed: 0, moved: 1, unmatched: 0 },
    writes: { allowed: 2, pending: 1 },
    rules: 1,
    held: 0,
    reviewed: reviewedByMara,
  },
  outdoorTemp: {
    group: GROUP_REFS.outdoorTemp,
    name: 'Outdoor temperature',
    source: 'aggregate',
    mode: 'median',
    room: null,
    version: 2,
    review: 'reviewed',
    reads: null,
    helper: 'refused',
    blocked: ['operator', 'no_value'],
    members: { total: 3, added: 0, removed: 0, moved: 0, unmatched: 1 },
    writes: { allowed: 0, pending: 0 },
    rules: 0,
    held: 0,
    reviewed: reviewedByMara,
  },
  livingLights: {
    group: GROUP_REFS.livingLights,
    name: 'Living room lights',
    source: 'local',
    mode: 'members',
    room: 'living-room',
    version: 1,
    review: 'reviewed',
    reads: 'helper.living-lights-on',
    helper: 'installed',
    blocked: [],
    members: { total: 3, added: 0, removed: 0, moved: 0, unmatched: 0 },
    writes: { allowed: 3, pending: 0 },
    rules: 1,
    held: 0,
    reviewed: madeByMara,
  },
  gardenLights: {
    group: GROUP_REFS.gardenLights,
    name: 'Garden lights',
    source: 'local',
    mode: 'members',
    room: 'garden',
    version: 2,
    review: 'reviewed',
    reads: null,
    helper: 'none',
    blocked: [],
    members: { total: 2, added: 0, removed: 0, moved: 0, unmatched: 0 },
    writes: { allowed: 2, pending: 0 },
    rules: 0,
    held: 0,
    reviewed: madeByMara,
  },
} as const;

export const GROUPS_SUMMARY = {
  revision: REVISION,
  checked: NOW,
  record: 'ok',
  groups: { group: 2, aggregate: 1, area: 1, local: 2 },
  review: { new: 0, changed: 3, gone: 0 },
  pending: 1,
  unmatched: 1,
  held: 0,
} as const;

/** The study's power group after Mara approved the lock: the rule that switches it at night is held. */
const studyApproved = {
  ...GROUP_ROWS.studyPower,
  version: 4,
  review: 'reviewed',
  members: { total: 3, added: 0, removed: 0, moved: 0, unmatched: 0 },
  writes: { allowed: 3, pending: 0 },
  held: 1,
  reviewed: { by: MARA, at: NOW },
} as const;

const studyNight = { rule: GROUP_REFS.studyNight, name: 'Study off at night' } as const;
const livingEvening = { rule: GROUP_REFS.livingEvening, name: 'Living room at dusk' } as const;

/** One example of each action; `examples.ts` uses `summary` as the call's example. */
export const GROUP_EXAMPLES = {
  summary: { input: { action: 'summary' }, output: { status: 'summary', summary: GROUPS_SUMMARY } },
  groups: {
    input: { action: 'groups', limit: 40 },
    output: { status: 'groups', revision: REVISION, rows: Object.values(GROUP_ROWS), next: null },
  },
  /** The study's power group: a lock joined it that nobody reviewed, so nothing writes the lock through it yet. */
  group: {
    input: { action: 'group', group: GROUP_REFS.studyPower },
    output: {
      status: 'group',
      revision: REVISION,
      group: GROUP_ROWS.studyPower,
      members: GROUP_MEMBERS.studyPower,
      membersMore: 0,
      effects: [{ action: 'power', reaches: 2, pending: 1, rules: 1, scenes: 0 }],
      rules: [{ ...studyNight, uses: 'writes', scene: null, state: 'covered' }],
      rulesMore: 0,
      next: ['approve'],
    },
  },
  /** The hall's motion group: a fourth sensor joined, the landing's reports nothing; readers need no permission. */
  motion: {
    input: { action: 'group', group: GROUP_REFS.hallMotion },
    output: {
      status: 'group',
      revision: REVISION,
      group: GROUP_ROWS.hallMotion,
      members: GROUP_MEMBERS.hallMotion,
      membersMore: 0,
      effects: [],
      rules: [
        {
          rule: GROUP_REFS.hallNight,
          name: 'Hall night light',
          uses: 'reads',
          scene: null,
          state: 'covered',
        },
      ],
      rulesMore: 0,
      next: ['approve'],
    },
  },
  /** The kitchen's lights as Bring in's steps selected them: the spot left, and nothing writes it through them now. */
  members: {
    input: { action: 'members', group: GROUP_REFS.kitchenArea, limit: 64 },
    output: {
      status: 'members',
      revision: REVISION,
      group: GROUP_REFS.kitchenArea,
      version: 4,
      members: GROUP_MEMBERS.kitchenArea,
      next: null,
    },
  },
  /** Mara previews approving the lock: the night rule would reach it, so it stays held until someone checks it. */
  approvePreview: {
    input: {
      action: 'preview',
      revision: REVISION,
      change: { kind: 'approve', group: GROUP_REFS.studyPower, version: 3 },
    },
    output: {
      status: 'preview',
      revision: REVISION,
      change: { kind: 'approve', group: GROUP_REFS.studyPower, version: 3 },
      group: GROUP_REFS.studyPower,
      version: 3,
      confirm: GROUP_TOKENS.studyApprove,
      expires: EXPIRES,
      members: [
        {
          value: 'study-lock.on',
          name: 'Study lock',
          room: 'study',
          change: 'added',
          before: 'pending',
          after: 'allowed',
        },
        {
          value: 'study-fan.on',
          name: 'Study fan',
          room: 'guest-room',
          change: 'moved',
          before: 'allowed',
          after: 'allowed',
        },
        {
          value: 'study-desk-lamp.on',
          name: 'Study desk lamp',
          room: 'study',
          change: 'kept',
          before: 'allowed',
          after: 'allowed',
        },
      ],
      membersMore: 0,
      writes: { gained: 1, lost: 0 },
      reads: { before: 'helper.study-power', after: 'helper.study-power', helper: 'unchanged' },
      rules: [{ ...studyNight, effect: 'held', members: 1 }],
      rulesMore: 0,
    },
  },
  /** Approving the hall's new sensor redefines the helper a switched-on rule reads; no write changes. */
  motionPreview: {
    input: {
      action: 'preview',
      revision: REVISION,
      change: { kind: 'approve', group: GROUP_REFS.hallMotion, version: 7 },
    },
    output: {
      status: 'preview',
      revision: REVISION,
      change: { kind: 'approve', group: GROUP_REFS.hallMotion, version: 7 },
      group: GROUP_REFS.hallMotion,
      version: 7,
      confirm: GROUP_TOKENS.hallApprove,
      expires: EXPIRES,
      members: [
        {
          value: 'porch-motion.motion',
          name: 'Porch motion',
          room: 'hall',
          change: 'added',
          before: 'reads',
          after: 'reads',
        },
        {
          value: 'landing-motion.motion',
          name: 'Landing motion',
          room: 'landing',
          change: 'kept',
          before: 'reads',
          after: 'reads',
        },
        {
          value: 'hall-motion.motion',
          name: 'Hall motion',
          room: 'hall',
          change: 'kept',
          before: 'reads',
          after: 'reads',
        },
        {
          value: 'stairs-motion.motion',
          name: 'Stairs motion',
          room: 'hall',
          change: 'kept',
          before: 'reads',
          after: 'reads',
        },
      ],
      membersMore: 0,
      writes: { gained: 0, lost: 0 },
      reads: { before: 'helper.hall-motion', after: 'helper.hall-motion', helper: 'updated' },
      rules: [{ rule: GROUP_REFS.hallNight, name: 'Hall night light', effect: 'reads_changed', members: 1 }],
      rulesMore: 0,
    },
  },
  /** Mara makes the bedroom's two lamps a group from scratch, with an any-on reading. */
  createPreview: {
    input: {
      action: 'preview',
      revision: REVISION,
      change: {
        kind: 'create',
        name: 'Bedroom lamps',
        room: 'bedroom',
        members: ['bedroom-left-lamp.on', 'bedroom-right-lamp.on'],
        reads: { op: 'any_on', helper: 'bedroom-lamps-on' },
      },
    },
    output: {
      status: 'preview',
      revision: REVISION,
      change: {
        kind: 'create',
        name: 'Bedroom lamps',
        room: 'bedroom',
        members: ['bedroom-left-lamp.on', 'bedroom-right-lamp.on'],
        reads: { op: 'any_on', helper: 'bedroom-lamps-on' },
      },
      group: null,
      version: null,
      confirm: GROUP_TOKENS.bedroomCreate,
      expires: EXPIRES,
      members: [
        {
          value: 'bedroom-left-lamp.on',
          name: 'Left lamp',
          room: 'bedroom',
          change: 'added',
          before: 'none',
          after: 'allowed',
        },
        {
          value: 'bedroom-right-lamp.on',
          name: 'Right lamp',
          room: 'bedroom',
          change: 'added',
          before: 'none',
          after: 'allowed',
        },
      ],
      membersMore: 0,
      writes: { gained: 2, lost: 0 },
      reads: { before: null, after: 'helper.bedroom-lamps-on', helper: 'installed' },
      rules: [],
      rulesMore: 0,
    },
  },
  /** Adding the shelf light to the living room's lights: the dusk rule that switches them stays held for a check. */
  editPreview: {
    input: {
      action: 'preview',
      revision: REVISION,
      change: { kind: 'edit', group: GROUP_REFS.livingLights, version: 1, add: ['living-shelf-light.on'] },
    },
    output: {
      status: 'preview',
      revision: REVISION,
      change: {
        kind: 'edit',
        group: GROUP_REFS.livingLights,
        version: 1,
        add: ['living-shelf-light.on'],
        remove: [],
      },
      group: GROUP_REFS.livingLights,
      version: 1,
      confirm: GROUP_TOKENS.livingEdit,
      expires: EXPIRES,
      members: [
        {
          value: 'living-shelf-light.on',
          name: 'Shelf light',
          room: 'living-room',
          change: 'added',
          before: 'none',
          after: 'allowed',
        },
        {
          value: 'living-ceiling.on',
          name: 'Living ceiling',
          room: 'living-room',
          change: 'kept',
          before: 'allowed',
          after: 'allowed',
        },
        {
          value: 'living-floor-lamp.on',
          name: 'Floor lamp',
          room: 'living-room',
          change: 'kept',
          before: 'allowed',
          after: 'allowed',
        },
        {
          value: 'living-reading-lamp.on',
          name: 'Reading lamp',
          room: 'living-room',
          change: 'kept',
          before: 'allowed',
          after: 'allowed',
        },
      ],
      membersMore: 0,
      writes: { gained: 1, lost: 0 },
      reads: { before: 'helper.living-lights-on', after: 'helper.living-lights-on', helper: 'updated' },
      rules: [{ ...livingEvening, effect: 'held', members: 1 }],
      rulesMore: 0,
    },
  },
  /** Removing the garden's lights, which no rule or scene uses. */
  removePreview: {
    input: {
      action: 'preview',
      revision: REVISION,
      change: { kind: 'remove', group: GROUP_REFS.gardenLights, version: 2 },
    },
    output: {
      status: 'preview',
      revision: REVISION,
      change: { kind: 'remove', group: GROUP_REFS.gardenLights, version: 2 },
      group: GROUP_REFS.gardenLights,
      version: 2,
      confirm: GROUP_TOKENS.gardenRemove,
      expires: EXPIRES,
      members: [
        {
          value: 'garden-path.on',
          name: 'Path lights',
          room: 'garden',
          change: 'kept',
          before: 'allowed',
          after: 'none',
        },
        {
          value: 'garden-wall.on',
          name: 'Wall light',
          room: 'garden',
          change: 'kept',
          before: 'allowed',
          after: 'none',
        },
      ],
      membersMore: 0,
      writes: { gained: 0, lost: 2 },
      reads: { before: null, after: null, helper: 'unchanged' },
      rules: [],
      rulesMore: 0,
    },
  },
  /** Mara confirms the lock: the group writes it now, and the night rule waits for a check. */
  confirm: {
    input: { action: 'confirm', confirm: GROUP_TOKENS.studyApprove, request: 'rq_study_lock_1' },
    output: {
      status: 'saved',
      request: 'rq_study_lock_1',
      again: false,
      change: 'approve',
      group: studyApproved,
      summary: {
        ...GROUPS_SUMMARY,
        revision: REVISION + 1,
        review: { new: 0, changed: 2, gone: 0 },
        pending: 0,
        held: 1,
      },
    },
  },
  /** The same token after a Bring in changed the group again: Mara reads it and previews again. */
  stale: {
    input: { action: 'confirm', confirm: GROUP_TOKENS.hallApprove, request: 'rq_hall_motion_1' },
    output: { status: 'refused', why: 'stale', revision: REVISION + 2 },
  },
} as const;

export const GROUP_CALL_EXAMPLES = { groups: GROUP_EXAMPLES.summary } as const;

/** Inputs the call refuses before anything reads them (`invalid_input`). */
export const GROUPS_REFUSED = [
  {
    call: 'groups',
    input: { action: 'group', group: 'group.study_power' },
    why: 'a group is the Home box’s own reference, never Home Assistant’s entity',
  },
  {
    call: 'groups',
    input: {
      action: 'preview',
      revision: REVISION,
      change: {
        kind: 'create',
        name: 'Kitchen',
        room: 'kitchen',
        members: ['light.kitchen_ceiling'],
        reads: null,
      },
    },
    why: 'a member is a Home value, never Home Assistant’s entity',
  },
  {
    call: 'groups',
    input: { action: 'preview', change: { kind: 'approve', group: GROUP_REFS.studyPower, version: 3 } },
    why: 'a preview names the revision the owner saw',
  },
  {
    call: 'groups',
    input: {
      action: 'preview',
      revision: REVISION,
      change: { kind: 'approve', group: GROUP_REFS.studyPower },
    },
    why: 'an approval names the group’s version',
  },
  {
    call: 'groups',
    input: {
      action: 'preview',
      revision: REVISION,
      change: { kind: 'approve', group: GROUP_REFS.studyPower, version: 3, area_id: 'study' },
    },
    why: 'a change carries nothing of Home Assistant’s',
  },
  {
    call: 'groups',
    input: {
      action: 'preview',
      revision: REVISION,
      change: {
        kind: 'create',
        name: 'Every light',
        room: null,
        members: Array.from({ length: 33 }, (_, i) => `lamp-${i}.on`),
        reads: null,
      },
    },
    why: 'a local group has at most 32 members',
  },
  {
    call: 'groups',
    input: {
      action: 'preview',
      revision: REVISION,
      change: {
        kind: 'create',
        name: 'Bedroom lamps',
        room: null,
        members: ['bedroom-left-lamp.on', 'bedroom-left-lamp.on'],
        reads: null,
      },
    },
    why: 'each member once',
  },
  {
    call: 'groups',
    input: {
      action: 'preview',
      revision: REVISION,
      change: {
        kind: 'create',
        name: 'Porch',
        room: null,
        members: ['porch-light.on'],
        reads: { op: 'any_on', helper: 'porch-on' },
      },
    },
    why: 'a reading needs two to sixteen members',
  },
  {
    call: 'groups',
    input: {
      action: 'preview',
      revision: REVISION,
      change: { kind: 'create', name: 'Porch', room: null, members: [], reads: null },
    },
    why: 'a group has a member',
  },
  {
    call: 'groups',
    input: {
      action: 'preview',
      revision: REVISION,
      change: { kind: 'edit', group: GROUP_REFS.livingLights, version: 1 },
    },
    why: 'an edit changes something',
  },
  {
    call: 'groups',
    input: {
      action: 'preview',
      revision: REVISION,
      change: {
        kind: 'edit',
        group: GROUP_REFS.livingLights,
        version: 1,
        add: ['living-ceiling.on'],
        remove: ['living-ceiling.on'],
      },
    },
    why: 'a member is added or removed, not both',
  },
  {
    call: 'groups',
    input: {
      action: 'preview',
      revision: REVISION,
      change: {
        kind: 'create',
        name: 'Bedroom lamps',
        room: null,
        members: ['bedroom-left-lamp.on', 'bedroom-right-lamp.on'],
        reads: { op: 'any_on', helper: 'Bedroom lamps' },
      },
    },
    why: 'a helper word is one word of the helper alphabet',
  },
  {
    call: 'groups',
    input: { action: 'confirm', confirm: 'yes', request: 'rq_study_lock_1' },
    why: 'a confirmation carries the preview’s token',
  },
  {
    call: 'groups',
    input: { action: 'groups', limit: 41 },
    why: 'a page holds at most 40 groups',
  },
  {
    call: 'groups',
    input: { action: 'members', group: GROUP_REFS.kitchenArea, limit: 65 },
    why: 'a page holds at most 64 members',
  },
] as const;
