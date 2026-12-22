/**
 * Home API 2.53: KNX devices set up in the app (HOM-324). `knx.mapping` (2.47) adds lights only and stays as it is for
 * older apps. `knx.devices` adds, changes and removes lights, switched sockets, blinds, thermostats, floor valves,
 * sensors and wall buttons, by hand or from an ETS project the app reads on the device it runs on.
 *
 * The safety of 2.47 holds for every kind. A new device only listens. Home sends to a point only after it saw that point
 * change on the bus and a person approved a second review of the exact addresses. A preview changes nothing; `apply`
 * takes only the box's own copy of a preview, once, within five minutes, from the person and session that saw it.
 *
 * A device is a list of points. A point is one thing it does (`position`, `set_to`), with the address that reports it
 * (`feedback`), the address that sets it (`command`) and one datapoint type for both. A wall button is a list of keys.
 * One group address may serve several points when the uses fit (`knxUsesFit`); the preview then names the others.
 */
import { z } from 'zod';
import { Count, DeviceId, Name, Reading, RoomId, RuleId, SceneId, Timestamp } from '../common.js';
import { KnxDatapointType, KnxGroupAddress } from '../model.js';
import { HomeNetworkAddress } from '../setup.js';
import { type HomeCallSpec, read } from './call-spec.js';
import { KNX_MAPPING_SECONDS, KnxTunnel } from './knx-mapping.js';

export const HOME_KNX_DEVICES_MINOR = 53;
/** The most devices one preview adds, and the most one page of `status` lists. */
export const KNX_DEVICES_BATCH = 16;
/** How long a review holds, and how recent the proof of a point must be. */
export const KNX_DEVICES_SECONDS = KNX_MAPPING_SECONDS;
/** A device's values and a panel's keys: as many addresses as a KNX `Source` names. */
export const KNX_KEYS_MAX = 16;
export const KNX_LISTEN_SECONDS = 120;
export const KNX_HEARD_MAX = 48;

const Revision = z.string().regex(/^[a-f0-9]{32}$/);
const Confirm = z.string().regex(/^[a-f0-9]{64}$/);
const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;

/* What a device is made of --------------------------------------------------------------------------------------- */

export const KNX_POINTS = [
  'on',
  'level',
  'move',
  'stop',
  'position',
  'slats',
  'temperature',
  'set_to',
  'mode',
  'heat_cool',
  'valve',
  'humidity',
  'opening',
  'brightness',
  'wind',
  'rain',
  'presence',
  'contact',
  'power',
  'energy',
] as const;
export const KnxPoint = z.enum(KNX_POINTS);
export type KnxPoint = z.infer<typeof KnxPoint>;

export const KNX_POINT_DEVICES = ['light', 'switch', 'blind', 'thermostat', 'valve', 'sensor'] as const;
export const KnxPointDevice = z.enum(KNX_POINT_DEVICES);
export type KnxPointDevice = z.infer<typeof KnxPointDevice>;

/**
 * The points each kind may have, in the order the apps show them; `needs` lists sets of points of which the device has
 * at least one whole.
 */
export const KNX_DEVICE_POINTS: Readonly<
  Record<
    KnxPointDevice,
    { readonly points: readonly KnxPoint[]; readonly needs: readonly (readonly KnxPoint[])[] }
  >
> = {
  light: { points: ['on', 'level'], needs: [['on'], ['level']] },
  switch: { points: ['on'], needs: [['on']] },
  blind: { points: ['move', 'stop', 'position', 'slats'], needs: [['move', 'stop'], ['position']] },
  thermostat: {
    points: ['temperature', 'set_to', 'mode', 'heat_cool', 'valve', 'humidity'],
    needs: [['temperature'], ['set_to']],
  },
  valve: { points: ['opening'], needs: [['opening']] },
  sensor: {
    points: [
      'temperature',
      'humidity',
      'brightness',
      'wind',
      'rain',
      'presence',
      'contact',
      'power',
      'energy',
    ],
    needs: [
      ['temperature'],
      ['humidity'],
      ['brightness'],
      ['wind'],
      ['rain'],
      ['presence'],
      ['contact'],
      ['power'],
      ['energy'],
    ],
  },
};

export interface KnxPointSpec {
  /** The word of the Home value it becomes (`<device>.<word>`), the one Bring in gives it. */
  readonly word: string;
  /** Datapoint types a person may choose, the usual one first. ETS projects often carry a plainer one of the same size. */
  readonly types: readonly string[];
  /** The type Home reads and writes it as when it isn't the one chosen: same bits, right meaning. */
  readonly as?: string;
  /** `needed`: never without the address that reports it. `none`: it has none (up/down, stop). */
  readonly feedback: 'needed' | 'none';
  /** Whether Home may ever set it. */
  readonly command: boolean;
  /** Whether it may be the other way round. */
  readonly invert: boolean;
}

export const KNX_POINT_SPECS: Readonly<Record<KnxPoint, KnxPointSpec>> = {
  on: {
    word: 'on',
    types: ['1.001', '1.002', '1.011'],
    as: '1.001',
    feedback: 'needed',
    command: true,
    invert: true,
  },
  level: { word: 'level', types: ['5.001'], feedback: 'needed', command: true, invert: false },
  /** 0 is up and 1 is down; `invert` turns that round. */
  move: {
    word: 'move',
    types: ['1.008', '1.001', '1.007'],
    as: '1.008',
    feedback: 'none',
    command: true,
    invert: true,
  },
  /** Home sends 1, or 0 for 1.010 (start/stop). */
  stop: {
    word: 'move',
    types: ['1.007', '1.010', '1.017', '1.001'],
    feedback: 'none',
    command: true,
    invert: false,
  },
  /** 0 % is open and 100 % closed, as KNX has it and Home shows it; `invert` for an actuator that says it the other way. */
  position: { word: 'position', types: ['5.001'], feedback: 'needed', command: true, invert: true },
  slats: { word: 'slats', types: ['5.001'], feedback: 'needed', command: true, invert: true },
  temperature: { word: 'temperature', types: ['9.001'], feedback: 'needed', command: false, invert: false },
  set_to: { word: 'set-to', types: ['9.001'], feedback: 'needed', command: true, invert: false },
  mode: { word: 'mode', types: ['20.102'], feedback: 'needed', command: true, invert: false },
  /** Read only: heating or cooling is the whole house's, not one thermostat's. */
  heat_cool: {
    word: 'heat-cool',
    types: ['1.100', '1.001'],
    as: '1.100',
    feedback: 'needed',
    command: false,
    invert: false,
  },
  /** How far this thermostat asks its valve to open; the valve itself is a `valve` device. */
  valve: { word: 'heating', types: ['5.001'], feedback: 'needed', command: false, invert: false },
  humidity: {
    word: 'humidity',
    types: ['9.007', '5.001'],
    feedback: 'needed',
    command: false,
    invert: false,
  },
  /** 0 % is shut. */
  opening: { word: 'position', types: ['5.001'], feedback: 'needed', command: true, invert: true },
  brightness: { word: 'light', types: ['9.004', '7.013'], feedback: 'needed', command: false, invert: false },
  wind: { word: 'wind', types: ['9.005', '9.028'], feedback: 'needed', command: false, invert: false },
  rain: {
    word: 'rain',
    types: ['1.002', '1.001', '1.005'],
    as: '1.002',
    feedback: 'needed',
    command: false,
    invert: true,
  },
  presence: {
    word: 'presence',
    types: ['1.018', '1.001', '1.002', '1.011'],
    as: '1.018',
    feedback: 'needed',
    command: false,
    invert: true,
  },
  /** On means open; `invert` for a contact that says 1 when it is shut. */
  contact: {
    word: 'open',
    types: ['1.019', '1.001', '1.002'],
    as: '1.019',
    feedback: 'needed',
    command: false,
    invert: true,
  },
  power: { word: 'power', types: ['14.056', '9.024'], feedback: 'needed', command: false, invert: false },
  energy: { word: 'energy', types: ['13.013', '13.010'], feedback: 'needed', command: false, invert: false },
};

/** The type a point is stored, read and written as. */
export function knxStoredType(point: KnxPoint, dpt: string): string {
  return KNX_POINT_SPECS[point].as ?? dpt;
}

export const KnxPointDraft = z.strictObject({
  point: KnxPoint,
  /** As the person or ETS says it; Home stores `knxStoredType`. */
  dpt: KnxDatapointType,
  /** The address that reports it; null is reviewed as `missing_feedback`, or right for `move` and `stop`. */
  feedback: KnxGroupAddress.nullable(),
  /** The address that sets it; null leaves the point listen-only for good. */
  command: KnxGroupAddress.nullable(),
  /** The other way round. Left out: as KNX has it. */
  invert: z.literal(true).optional(),
});
export type KnxPointDraft = z.infer<typeof KnxPointDraft>;

const Scenes = z
  .array(z.strictObject({ number: z.int().min(1).max(64), name: Name }))
  .max(64)
  .refine((all) => unique(all.map((s) => s.number)), 'each number once');

const keyBase = {
  /** Its place on the device, kept through every change: the value is `<device>.key-<key>`. */
  key: z.int().min(1).max(KNX_KEYS_MAX),
  name: Name,
  address: KnxGroupAddress,
  invert: z.literal(true).optional(),
} as const;

/**
 * One key of a wall button by what it sends:
 * - `press`: a push. `release`: it also sends when it is let go, so Home can tell a short press from a long one.
 * - `switch`: on or off, or each in turn.
 * - `dim`: brighter or darker while held (3.007).
 * - `blind`: up or down (1.008), or a step (1.007, 3.008).
 * - `scene`: a scene number, 1 to 64 as ETS shows it (the bus carries one less). Names are for people; a number without
 *   one still works.
 */
export const KnxKeyDraft = z.discriminatedUnion('sends', [
  z.strictObject({ sends: z.literal('press'), ...keyBase, release: z.boolean() }),
  z.strictObject({ sends: z.literal('switch'), ...keyBase }),
  z.strictObject({ sends: z.literal('dim'), ...keyBase }),
  z.strictObject({ sends: z.literal('blind'), ...keyBase, dpt: z.enum(['1.008', '1.007', '3.008']) }),
  z
    .strictObject({
      sends: z.literal('scene'),
      ...keyBase,
      dpt: z.enum(['17.001', '18.001']),
      scenes: Scenes,
    })
    .refine((k) => k.invert === undefined, { path: ['invert'], message: 'a number has no other way round' }),
]);
export type KnxKeyDraft = z.infer<typeof KnxKeyDraft>;

/**
 * The type a key is read as. A `press` without a release is a trigger: each telegram is a press, unless the same one came
 * less than a second before (a key that repeats while held).
 */
export function knxKeyType(key: KnxKeyDraft): string {
  switch (key.sends) {
    case 'press':
      return key.release ? '1.001' : '1.017';
    case 'switch':
      return '1.001';
    case 'dim':
      return '3.007';
    case 'blind':
    case 'scene':
      return key.dpt;
  }
}

const pointsBase = { name: Name, room: RoomId.nullable() } as const;

export const KnxDeviceDraft = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: KnxPointDevice,
      ...pointsBase,
      points: z.array(KnxPointDraft).min(1).max(KNX_POINTS.length),
    })
    .superRefine((d, ctx) => {
      const may = KNX_DEVICE_POINTS[d.kind].points;
      const seen = new Set<string>();
      for (const [i, p] of d.points.entries()) {
        if (seen.has(p.point) || !may.includes(p.point))
          ctx.addIssue({
            code: 'custom',
            path: ['points', i, 'point'],
            message: 'a point of this kind, once',
          });
        seen.add(p.point);
        const spec = KNX_POINT_SPECS[p.point];
        if (p.command !== null && !spec.command)
          ctx.addIssue({ code: 'custom', path: ['points', i, 'command'], message: 'this is only read' });
        if (p.feedback !== null && spec.feedback === 'none')
          ctx.addIssue({ code: 'custom', path: ['points', i, 'feedback'], message: 'this reports nothing' });
        if (p.invert && !spec.invert)
          ctx.addIssue({
            code: 'custom',
            path: ['points', i, 'invert'],
            message: 'this has no other way round',
          });
      }
    }),
  z
    .strictObject({
      kind: z.literal('button'),
      ...pointsBase,
      keys: z.array(KnxKeyDraft).min(1).max(KNX_KEYS_MAX),
    })
    .refine((d) => unique(d.keys.map((k) => k.key)), { path: ['keys'], message: 'each place once' }),
]);
export type KnxDeviceDraft = z.infer<typeof KnxDeviceDraft>;

/* What Home has -------------------------------------------------------------------------------------------------- */

/**
 * - `read_only`: no address to set it, or a kind Home never sets.
 * - `waiting`: Home listens for proof. `verified`: seen within five minutes; control is still off.
 * - `enabled`: Home may set it. `blocked`: another interface, or a use of the address that doesn't fit.
 */
export const KnxPointControl = z.enum(['read_only', 'waiting', 'verified', 'enabled', 'blocked']);
export type KnxPointControl = z.infer<typeof KnxPointControl>;

/**
 * What proves a point: two different states on its own feedback (`feedback`); for a blind's up/down and stop, its
 * position moving (`position`); for a blind that reports nothing, up and down both heard from its wall button
 * (`wall`). Home can never confirm a command to such a blind.
 */
export const KnxProof = z.enum(['feedback', 'position', 'wall']);
export type KnxProof = z.infer<typeof KnxProof>;

export const KnxMappedPoint = KnxPointDraft.extend({
  control: KnxPointControl,
  /** Null when there is nothing to prove. */
  proof: KnxProof.nullable(),
  reading: Reading.nullable(),
  since: Timestamp.nullable(),
});
export type KnxMappedPoint = z.infer<typeof KnxMappedPoint>;

const mappedBase = {
  device: DeviceId,
  source: z.enum(['manual', 'ets', 'imported']),
  /**
   * Whether `change` takes it. False for an imported device with more than this call can say (colour, several addresses
   * for one point, address patterns): it can still be removed, and renamed on its own page.
   */
  editable: z.boolean(),
} as const;

export const KnxMappedDevice = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: KnxPointDevice,
    ...pointsBase,
    ...mappedBase,
    /** Only those this call can say. */
    points: z.array(KnxMappedPoint).max(KNX_POINTS.length),
  }),
  z.strictObject({
    kind: z.literal('button'),
    ...pointsBase,
    ...mappedBase,
    keys: z.array(KnxKeyDraft).max(KNX_KEYS_MAX),
  }),
]);
export type KnxMappedDevice = z.infer<typeof KnxMappedDevice>;

/* Changes ------------------------------------------------------------------------------------------------------- */

const Points = z.array(KnxPoint).min(1).max(KNX_POINTS.length).refine(unique, 'each point once');

export const KnxDeviceChange = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('add'),
    source: z.enum(['manual', 'ets']),
    devices: z.array(KnxDeviceDraft).min(1).max(KNX_DEVICES_BATCH),
  }),
  /**
   * The whole device as it should be, of the same kind. A point whose addresses, type and direction stay keeps its
   * control. Any other goes back to listening and needs its proof again.
   */
  z.strictObject({ kind: z.literal('change'), device: DeviceId, to: KnxDeviceDraft }),
  /** `move` and `stop` go together. */
  z.strictObject({ kind: z.literal('enable'), device: DeviceId, points: Points }),
  z.strictObject({ kind: z.literal('disable'), device: DeviceId, points: Points }),
  z.strictObject({ kind: z.literal('remove'), device: DeviceId }),
]);
export type KnxDeviceChange = z.infer<typeof KnxDeviceChange>;

export const KnxDevicesInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status'), after: DeviceId.optional() }),
  z.strictObject({ action: z.literal('preview'), revision: Revision, change: KnxDeviceChange }),
  z.strictObject({ action: z.literal('apply'), revision: Revision, confirm: Confirm }),
  /** Hear every group telegram for two minutes, so a person can find an address by using the thing. Again: starts over. */
  z.strictObject({ action: z.literal('listen') }),
  z.strictObject({ action: z.literal('heard') }),
  z.strictObject({ action: z.literal('listen_stop') }),
]);
export type KnxDevicesInput = z.infer<typeof KnxDevicesInput>;

/** Where in a draft: the device's place in the batch (0 for `change`) and its point or key; null for the whole device. */
const where = {
  index: z.int().min(0).lt(KNX_DEVICES_BATCH),
  at: z.union([KnxPoint, z.int().min(1).max(KNX_KEYS_MAX)]).nullable(),
} as const;

export const KNX_DEVICE_ISSUES = [
  'unknown_room',
  /** Not a type this point takes. */
  'unsupported_dpt',
  'missing_feedback',
  /** Neither of the sets of points this kind needs. */
  'missing_point',
  /** Feedback and command are one address, so Home would hear only itself. */
  'same_address',
  'reserved_address',
  /** The same use twice in this batch. */
  'duplicate',
  /** A feedback address that something else is set by, or the other way round. */
  'command_as_feedback',
  /** Used elsewhere with another kind of value or the other way round. */
  'unfit_use',
] as const;
export const KnxDeviceIssue = z.strictObject({
  ...where,
  why: z.enum(KNX_DEVICE_ISSUES),
  address: KnxGroupAddress.nullable(),
  device: DeviceId.nullable(),
});
export type KnxDeviceIssue = z.infer<typeof KnxDeviceIssue>;

/** An address that other devices use too, in a way that fits: `reads` with them, or `drives` them all at once. */
export const KnxSharedUse = z.strictObject({
  ...where,
  address: KnxGroupAddress,
  effect: z.enum(['reads', 'drives']),
  devices: z.array(DeviceId).min(1).max(8),
  /** How many more there are. */
  more: Count,
});
export type KnxSharedUse = z.infer<typeof KnxSharedUse>;

/** One address heard while listening, newest first. The app shows it and lets the person choose; it proves nothing. */
export const KnxHeard = z.strictObject({
  address: KnxGroupAddress,
  /** Who sent it last: a KNX individual address. */
  from: z.string().regex(/^\d{1,2}\.\d{1,2}\.\d{1,3}$/),
  at: Timestamp,
  times: Count,
  /** The telegram's size, which narrows the type: on/off or a dim step, one, two, four bytes, or more. */
  size: z.enum(['bits', 'byte', 'two_bytes', 'four_bytes', 'more']),
  /** The last value as it went over the bus, for `bits` and `byte`. A scene's number is one more. */
  raw: z.int().min(0).max(255).nullable(),
  /** The device here that already uses it. */
  device: DeviceId.nullable(),
});
export type KnxHeard = z.infer<typeof KnxHeard>;

export const KnxDevicesOutput = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('status'),
    revision: Revision,
    interface: HomeNetworkAddress.nullable(),
    tunnel: KnxTunnel,
    /** Every KNX device, the interface left out; `imported` of them came from Home Assistant. */
    mapped: Count,
    imported: Count,
    devices: z.array(KnxMappedDevice).max(KNX_DEVICES_BATCH),
    next: DeviceId.nullable(),
  }),
  z.strictObject({
    status: z.literal('preview'),
    revision: Revision,
    change: KnxDeviceChange,
    /** The device as it is now; null for `add`. */
    now: KnxMappedDevice.nullable(),
    issues: z.array(KnxDeviceIssue).max(256),
    shared: z.array(KnxSharedUse).max(256),
    /** For `change` and `remove`: what uses this device and would miss it. For `enable`: what will set it from then on. */
    used: z.strictObject({ rules: z.array(RuleId).max(64), scenes: z.array(SceneId).max(64) }).nullable(),
    confirm: Confirm.nullable(),
    expires: Timestamp.nullable(),
  }),
  z.strictObject({
    status: z.literal('applied'),
    revision: Revision,
    /** What it made of the devices named; empty after `remove`. */
    devices: z.array(KnxMappedDevice).max(KNX_DEVICES_BATCH),
  }),
  z.strictObject({
    status: z.literal('listening'),
    until: Timestamp.nullable(),
    heard: z.array(KnxHeard).max(KNX_HEARD_MAX),
  }),
  z.strictObject({
    status: z.literal('refused'),
    revision: Revision,
    why: z.enum([
      'stale',
      'expired',
      'not_connected',
      'not_found',
      /** `change` of a device that isn't `editable`, or to another kind. */
      'not_editable',
      /** `enable` of a point that isn't waiting for it. */
      'not_pending',
      'unverified',
      'conflict',
    ]),
  }),
]);
export type KnxDevicesOutput = z.infer<typeof KnxDevicesOutput>;

export const KNX_DEVICES_CALL_SPECS = {
  'knx.devices': {
    ...read(KnxDevicesInput, KnxDevicesOutput),
    need: 'admin',
    changes: 'home_records',
    since: HOME_KNX_DEVICES_MINOR,
  },
} as const satisfies Record<'knx.devices', HomeCallSpec>;

/* One address, several uses -------------------------------------------------------------------------------------- */

export interface KnxAddressUse {
  /** Null for a row of the same batch. */
  readonly device: string | null;
  readonly use: 'feedback' | 'command' | 'button';
  /** The stored type (`knxStoredType`, `knxKeyType`). */
  readonly dpt: string;
  readonly invert: boolean;
}

/**
 * Whether two uses of one group address fit. The box has a rule of its own; the apps and both made-up homes use this
 * copy, and `knx-uses.test.ts` holds the two to the same table.
 * - Feedback is never an address something is set by: Home would take its own telegram for the actuator's word.
 * - Two uses hold the same kind of value: the same main type.
 * - Two commands on one address set everything behind it at once, the same way round. Allowed, and always said.
 * - A button may sit on a command address: that is how a wall switch drives a lamp without Home.
 */
export function knxUsesFit(
  a: KnxAddressUse,
  b: KnxAddressUse,
): 'reads' | 'drives' | 'command_as_feedback' | 'unfit_use' {
  if ((a.use === 'feedback') !== (b.use === 'feedback')) return 'command_as_feedback';
  const main = (dpt: string) => dpt.slice(0, dpt.indexOf('.'));
  if (main(a.dpt) !== main(b.dpt)) return 'unfit_use';
  if (a.use === 'command' && b.use === 'command')
    return a.dpt === b.dpt && a.invert === b.invert ? 'drives' : 'unfit_use';
  return a.use === 'command' || b.use === 'command' ? 'drives' : 'reads';
}

/** The addresses a draft uses, with their place in it. */
export function knxDraftUses(
  draft: KnxDeviceDraft,
): (KnxAddressUse & { readonly at: KnxPoint | number; readonly address: string })[] {
  if (draft.kind === 'button')
    return draft.keys.map((k) => ({
      at: k.key,
      address: k.address,
      device: null,
      use: 'button' as const,
      dpt: knxKeyType(k),
      invert: k.invert === true,
    }));
  return draft.points.flatMap((p) => {
    const base = { at: p.point, device: null, dpt: knxStoredType(p.point, p.dpt), invert: p.invert === true };
    return [
      ...(p.feedback ? [{ ...base, address: p.feedback, use: 'feedback' as const }] : []),
      ...(p.command ? [{ ...base, address: p.command, use: 'command' as const }] : []),
    ];
  });
}

/**
 * The whole check of a batch, shared by the box, both made-up homes and the form. `usesOf` answers what else uses an
 * address now, address patterns included, without the device being changed.
 */
export function knxDeviceIssues(
  drafts: readonly KnxDeviceDraft[],
  rooms: ReadonlySet<string>,
  usesOf: (address: string) => readonly KnxAddressUse[],
): { issues: KnxDeviceIssue[]; shared: KnxSharedUse[] } {
  const issues: KnxDeviceIssue[] = [];
  const shared: KnxSharedUse[] = [];
  const batch = drafts.map(knxDraftUses);
  const prints = batch.map((uses) =>
    uses
      .map((u) => `${u.use} ${u.address}`)
      .sort()
      .join(),
  );
  for (const [index, draft] of drafts.entries()) {
    const report = (
      why: KnxDeviceIssue['why'],
      at: KnxDeviceIssue['at'] = null,
      address: string | null = null,
      device: string | null = null,
    ) => issues.push({ index, at, why, address, device });
    if (draft.room && !rooms.has(draft.room)) report('unknown_room');
    if (draft.kind !== 'button') {
      const has = new Set(draft.points.map((p) => p.point));
      if (!KNX_DEVICE_POINTS[draft.kind].needs.some((set) => set.every((p) => has.has(p))))
        report('missing_point');
      for (const p of draft.points) {
        const spec = KNX_POINT_SPECS[p.point];
        if (!spec.types.includes(p.dpt)) report('unsupported_dpt', p.point);
        if (spec.feedback === 'needed' && !p.feedback) report('missing_feedback', p.point);
        if (spec.feedback === 'none' && !p.command) report('missing_point', p.point);
        if (p.feedback && p.feedback === p.command) report('same_address', p.point, p.feedback);
      }
    }
    for (const [n, use] of (batch[index] ?? []).entries()) {
      if (use.address === '0/0/0') {
        report('reserved_address', use.at, use.address);
        continue;
      }
      const here = batch.flatMap((uses, row) =>
        uses
          .filter((u, m) => u.address === use.address && !(row === index && m === n))
          // A point's own feedback and command on one address are one `same_address`, said above.
          .filter((u) => !(row === index && u.at === use.at))
          .map((u) => ({ ...u, row })),
      );
      for (const other of here) {
        const fit = knxUsesFit(use, other);
        // Two rows may read one status (heating or cooling for the whole house). A second key or command on one
        // address, or a row that uses exactly the same addresses, is something entered twice.
        if (fit === 'command_as_feedback' || fit === 'unfit_use') report(fit, use.at, use.address);
        else if (
          other.row === index ||
          prints[other.row] === prints[index] ||
          (other.use === 'command' && use.use === 'command')
        )
          report('duplicate', use.at, use.address);
      }
      const others = new Map<'reads' | 'drives', Set<string>>();
      for (const other of usesOf(use.address)) {
        const fit = knxUsesFit(use, other);
        if (fit === 'command_as_feedback' || fit === 'unfit_use')
          report(fit, use.at, use.address, other.device);
        else if (other.device !== null) {
          const set = others.get(fit) ?? new Set<string>();
          set.add(other.device);
          others.set(fit, set);
        }
      }
      for (const [effect, set] of others) {
        const devices = [...set].sort();
        shared.push({
          index,
          at: use.at,
          address: use.address,
          effect,
          devices: devices.slice(0, 8),
          more: Math.max(0, devices.length - 8),
        });
      }
    }
  }
  return { issues: issues.slice(0, 256), shared: shared.slice(0, 256) };
}
