/**
 * Examples of Home API 2.31 in a made-up home (Willow Lane, invented): the operator has a doorbell camera at the front
 * door on one console and a garden gate camera on another source. Noor, the owner, gave Saar (a member) snapshots and
 * streams of the front door for 30 days; Daan's grant stopped opening anything when his role changed. A routine turns
 * the hall light on when someone rings, through the front door's camera row in the workshop. The snapshot is 33,000
 * invented bytes with a JPEG's first and last markers, not a picture. `examples.ts` puts these with the rest.
 */
import type { HomeCallName } from './calls.js';

const AT = '2026-12-17T21:40:00+01:00';
const HELD = '2026-12-17T21:40:30+01:00';

export const CAMERA_PEOPLE = {
  noor: 'hp_noorvisseraaaaaa',
  saar: 'hp_saarjansenaaaaaa',
  daan: 'hp_daanmulderaaaaaa',
} as const;
export const CAMERA_REFS = {
  saarFrontDoor: 'cg_saarfrontdooraaa',
  saarRenewed: 'cg_saarfrontdoorbbb',
  daanFrontDoor: 'cg_daanfrontdooraaa',
  snapshot: 'sn_ZnJvbnQtZG9vci1zbmFwMQ',
  session: 'cs_ZnJvbnQtZG9vci1s',
  ringSource: 'he_frontdoorringaaa',
  ringRule: 'hr_hallringlightaaa',
} as const;
/** A console's stream on the example network; its alias is invented. */
export const CAMERA_STREAM_URL = 'rtsps://10.100.0.20:7441/Hm4qWz8RtYp2LsXc?enableSrtp';

/** The invented snapshot: FF D8 FF, zeros, then FF D9, 33,000 bytes in two pieces. */
export const FRONT_DOOR_SNAPSHOT = {
  bytes: 33_000,
  sha256: '13151e76c5665233c7be667286cde7f943b6985fdae3f48c179630035a9635bb',
  pieces: [`/9j/${'AAAA'.repeat(10_921)}AAA=`, `${'AAAA'.repeat(76)}AAD/2Q==`],
} as const;

const piece = (index: 0 | 1) =>
  ({
    status: 'piece',
    snapshot: CAMERA_REFS.snapshot,
    source: 'porch',
    camera: 'front-door',
    quality: 'standard',
    contentType: 'image/jpeg',
    taken: AT,
    holds: HELD,
    bytes: FRONT_DOOR_SNAPSHOT.bytes,
    sha256: FRONT_DOOR_SNAPSHOT.sha256,
    count: 2,
    index,
    data: FRONT_DOOR_SNAPSHOT.pieces[index],
  }) as const;
export const FRONT_DOOR_PIECES = [piece(0), piece(1)] as const;

/** What Saar sees: the front door with both media her grant opens, the garden gate with none. */
export const SAAR_CAMERAS = [
  {
    source: 'porch',
    camera: 'front-door',
    name: 'Front door',
    live: true,
    connected: true,
    active: ['person'],
    last: { kind: 'doorbell', at: '2026-12-17T21:38:12+01:00' },
    media: ['snapshot', 'stream'],
    snapshot: ['standard', 'high'],
    stream: ['low'],
  },
  {
    source: 'garden',
    camera: 'gate',
    name: 'Garden gate',
    live: false,
    connected: true,
    active: [],
    last: null,
    media: [],
    snapshot: [],
    stream: [],
  },
] as const;

export const CAMERA_GRANTS = [
  {
    grant: CAMERA_REFS.saarFrontDoor,
    person: CAMERA_PEOPLE.saar,
    name: 'Saar',
    role: 'member',
    roleNow: 'member',
    source: 'porch',
    camera: 'front-door',
    ops: ['snapshot', 'stream'],
    from: '2026-12-10T09:00:00+01:00',
    until: '2027-01-09T09:00:00+01:00',
  },
  {
    grant: CAMERA_REFS.daanFrontDoor,
    person: CAMERA_PEOPLE.daan,
    name: 'Daan',
    role: 'admin',
    roleNow: 'member',
    source: 'porch',
    camera: 'front-door',
    ops: ['snapshot'],
    from: '2026-12-01T09:00:00+01:00',
    until: '2026-12-31T09:00:00+01:00',
  },
] as const;

/** The front door's camera row as the workshop lists it to the owner from 2.31. */
export const FRONT_DOOR_RING_SOURCE = {
  source: CAMERA_REFS.ringSource,
  kind: 'camera',
  name: 'Front door ring',
  value: 'event.front-ring',
  state: 'ready',
  methods: [],
  fields: [
    {
      field: { type: 'choice', field: 'kind', name: 'What', options: ['doorbell', 'person'] },
      value: 'event.front-ring-kind',
      exposed: true,
    },
  ],
  rules: [{ rule: CAMERA_REFS.ringRule, name: 'Hall light when someone rings' }],
  last: '2026-12-17T21:38:12+01:00',
  revision: 2,
} as const;

export const CAMERA_CALL_EXAMPLES = {
  cameras: { input: {}, output: { cameras: SAAR_CAMERAS, next: null } },
  'cameras.snapshot': {
    input: { action: 'take', source: 'porch', camera: 'front-door', quality: 'standard' },
    output: FRONT_DOOR_PIECES[0],
  },
  'cameras.stream.open': {
    input: { source: 'porch', camera: 'front-door', quality: 'low', seconds: 300 },
    output: {
      status: 'open',
      session: CAMERA_REFS.session,
      source: 'porch',
      camera: 'front-door',
      quality: 'low',
      url: CAMERA_STREAM_URL,
      until: '2026-12-17T21:45:00+01:00',
    },
  },
  'cameras.stream.close': { input: { session: CAMERA_REFS.session }, output: { status: 'closed' } },
  'cameras.access': {
    input: {},
    output: { status: 'grants', revision: 7, grants: CAMERA_GRANTS, next: null },
  },
  'cameras.access.set': {
    input: {
      revision: 7,
      person: CAMERA_PEOPLE.saar,
      source: 'porch',
      camera: 'front-door',
      ops: ['snapshot', 'stream'],
      days: 30,
    },
    output: {
      status: 'granted',
      revision: 8,
      grant: {
        ...CAMERA_GRANTS[0],
        grant: CAMERA_REFS.saarRenewed,
        from: AT,
        until: '2027-01-16T21:40:00+01:00',
      },
    },
  },
  'cameras.access.revoke': {
    input: { revision: 8, grant: CAMERA_REFS.daanFrontDoor },
    output: { status: 'revoked', revision: 9 },
  },
} as const satisfies {
  // Live view's example is with the rest of 2.41 (`camera-live-examples.ts`).
  [N in Exclude<Extract<HomeCallName, `cameras${string}`>, 'cameras.live'>]: {
    input: unknown;
    output: unknown;
  };
};

/** Inputs the Home box refuses before anything else (`invalid_input`). */
export const CAMERAS_REFUSED = [
  { call: 'cameras', input: { screen: true }, why: 'nothing but a page' },
  {
    call: 'cameras.snapshot',
    input: { action: 'take', source: 'porch', camera: 'front-door', quality: 'low' },
    why: 'a stream’s quality',
  },
  {
    call: 'cameras.snapshot',
    input: { action: 'take', source: 'porch', camera: 'Front Door', quality: 'standard' },
    why: 'the operator’s key, not a name',
  },
  {
    call: 'cameras.snapshot',
    input: { action: 'piece', snapshot: CAMERA_REFS.snapshot, index: 0 },
    why: 'the first piece comes with the picture',
  },
  {
    call: 'cameras.snapshot',
    input: { action: 'piece', snapshot: CAMERA_REFS.snapshot, index: 64 },
    why: 'no more pieces than 2 MiB',
  },
  {
    call: 'cameras.stream.open',
    input: { source: 'porch', camera: 'front-door', quality: 'low', seconds: 5 },
    why: 'at least 10 seconds',
  },
  {
    call: 'cameras.stream.open',
    input: { source: 'porch', camera: 'front-door', quality: 'low', seconds: 1801 },
    why: 'at most 30 minutes',
  },
  { call: 'cameras.stream.close', input: { session: 'cs_short' }, why: 'a session the box made' },
  {
    call: 'cameras.access.set',
    input: { ...CAMERA_CALL_EXAMPLES['cameras.access.set'].input, days: 91 },
    why: 'at most 90 days',
  },
  {
    call: 'cameras.access.set',
    input: { ...CAMERA_CALL_EXAMPLES['cameras.access.set'].input, ops: [] },
    why: 'some media',
  },
  {
    call: 'cameras.access.set',
    input: { ...CAMERA_CALL_EXAMPLES['cameras.access.set'].input, role: 'admin' },
    why: 'the role is the box’s own, never the input’s',
  },
  {
    call: 'cameras.access.revoke',
    input: { grant: CAMERA_REFS.daanFrontDoor },
    why: 'names the revision seen',
  },
] as const satisfies readonly { call: HomeCallName; input: unknown; why: string }[];
