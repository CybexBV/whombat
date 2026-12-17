/**
 * Home API 2.25: setting up local push devices (`push.setup`), one call with an `action` in and a `status` out, for the
 * owner alone on the home network or the box's own Link (`device-channels.ts` says why, and holds what both calls of
 * 2.25 share).
 *
 * - **What the operator provisioned.** The box's operator gives the Home box its local MQTT broker connections and its
 *   ESPHome encryption keys, outside the app. The owner sees each by an opaque reference and the operator's name for it
 *   (`pc_…` a broker connection, `pk_…` a key), never a socket, a path, an address, a login or a key.
 * - **Exactly what was found.** Through an approved connection Home lists the MQTT discovery configs it found, and
 *   through an approved key the entities an ESPHome node advertised after its encrypted handshake, each as a candidate
 *   (`pd_…`): its name to show, type, unit, whether it can be written, whether its identity is exact, ambiguous or
 *   already reached by a more native route, its availability, and every field Home can't use yet. Never its topic, its
 *   unique id, its object id or its node's address or MAC.
 * - **Capacity before saving.** Each family has its own tested budget of endpoints, and ESPHome a budget of nodes and of
 *   entities per node. Every preview says the capacity after the change and whether it fits; a change that doesn't fit
 *   has no token, and nothing already set up stops because an addition was refused.
 * - **Only explicit changes.** The owner adds candidates (each read-only, or with its writes at Ask me, never allowed),
 *   removes endpoints, sets or rotates a node's key to another the operator provisioned, revokes a node's key, or
 *   revokes a broker connection. Each goes in two steps, as in `devices.channels`: a preview of every endpoint and
 *   rule it touches with a token, then the confirmation with that token and a request id.
 *
 * Commands to push devices are never queued, retried or replayed after a reconnect; an endpoint needs a fresh report in
 * the session before Home writes it, and a retained or stale message never counts as one. Changes reach the owner as
 * `changed` with `devices`, `discovery` and `connectors` (2.0's, 2.6's and 2.9's).
 */
import { z } from 'zod';
import {
  ActionPermission,
  Count,
  DeviceId,
  deviceOfValue,
  Name,
  Timestamp,
  Unit,
  ValueId,
} from '../common.js';
import { RequestId } from '../control.js';
import {
  ChannelFreshness,
  type ChannelSetupAsker,
  SetupConfirm,
  SetupRevision,
  setupView,
  WriterPreviewRule,
} from './device-channels.js';
import { MoveInCursor } from './move-in.js';
import { fitsHomePage } from './targets.js';

/* References ----------------------------------------------------------------------------------------------------- */

/**
 * The Home box's own references, random, made once and kept: a broker connection and an ESPHome key the operator
 * provisioned, an ESPHome node, a candidate Home found, and an endpoint the owner added.
 */
export const PushConnectionRef = z.string().regex(/^pc_[a-z2-7]{16}$/);
export type PushConnectionRef = z.infer<typeof PushConnectionRef>;
export const PushKeyRef = z.string().regex(/^pk_[a-z2-7]{16}$/);
export type PushKeyRef = z.infer<typeof PushKeyRef>;
export const PushNodeRef = z.string().regex(/^pn_[a-z2-7]{16}$/);
export type PushNodeRef = z.infer<typeof PushNodeRef>;
export const PushCandidateRef = z.string().regex(/^pd_[a-z2-7]{16}$/);
export type PushCandidateRef = z.infer<typeof PushCandidateRef>;
export const PushEndpointRef = z.string().regex(/^pe_[a-z2-7]{16}$/);
export type PushEndpointRef = z.infer<typeof PushEndpointRef>;

export const PUSH_FAMILIES = ['mqtt', 'esphome'] as const;
export const PushFamily = z.enum(PUSH_FAMILIES);
export type PushFamily = z.infer<typeof PushFamily>;

/** What an endpoint is; only a switch, a light or a dimmer can be written. A sensor reads a number in a unit. */
export const PUSH_ENDPOINT_TYPES = ['switch', 'light', 'dimmer', 'binary', 'contact', 'sensor'] as const;
export const PushEndpointType = z.enum(PUSH_ENDPOINT_TYPES);
export type PushEndpointType = z.infer<typeof PushEndpointType>;
export const PUSH_WRITABLE_TYPES = [
  'switch',
  'light',
  'dimmer',
] as const satisfies readonly PushEndpointType[];
const writable = (type: PushEndpointType) =>
  (PUSH_WRITABLE_TYPES as readonly PushEndpointType[]).includes(type);

/* Capacity ------------------------------------------------------------------------------------------------------- */

/** Each family's tested budget of endpoints now, and ESPHome's of nodes and of entities on one node. */
export const PUSH_FAMILY_ENDPOINTS_MAX = 48;
export const ESPHOME_NODES_MAX = 32;
export const ESPHOME_NODE_ENTITIES_MAX = 48;
/**
 * The highest budget a Home box may say. A box raises its budget only after measuring it; the apps show the box's
 * numbers and never assume these.
 */
export const PUSH_BUDGET_CEILING = 512;
const Budget = z.int().min(1).max(PUSH_BUDGET_CEILING);

/** Endpoints in use by family, nodes in use, and the budgets the Home box says. */
export const PushCapacity = z.strictObject({
  mqtt: z.strictObject({ endpoints: Count, max: Budget }),
  esphome: z.strictObject({ endpoints: Count, max: Budget, nodes: Count, nodesMax: Budget }),
});
export type PushCapacity = z.infer<typeof PushCapacity>;

/** One ESPHome node's entities in use and its budget. */
export const NodeCapacity = z.strictObject({ node: PushNodeRef, entities: Count, max: Budget });
export type NodeCapacity = z.infer<typeof NodeCapacity>;

/** Whether a capacity is within every budget: each family's, ESPHome's nodes and each node's. */
export function pushCapacityFits(capacity: PushCapacity, nodes: readonly NodeCapacity[] = []): boolean {
  return (
    capacity.mqtt.endpoints <= capacity.mqtt.max &&
    capacity.esphome.endpoints <= capacity.esphome.max &&
    capacity.esphome.nodes <= capacity.esphome.nodesMax &&
    nodes.every((n) => n.entities <= n.max)
  );
}

/**
 * The capacity after adding endpoints and removing others: `add` and `remove` count by family, and by node for
 * ESPHome. A node with no entity left stops counting. Nothing else changes capacity.
 */
export function pushCapacityAfter(
  capacity: PushCapacity,
  nodes: readonly NodeCapacity[],
  change: {
    readonly add: readonly { readonly family: PushFamily; readonly node: PushNodeRef | null }[];
    readonly remove: readonly { readonly family: PushFamily; readonly node: PushNodeRef | null }[];
  },
): { readonly capacity: PushCapacity; readonly nodes: readonly NodeCapacity[]; readonly fits: boolean } {
  const count = (family: PushFamily) =>
    change.add.filter((e) => e.family === family).length -
    change.remove.filter((e) => e.family === family).length;
  const byNode = new Map(nodes.map((n) => [n.node, { ...n }]));
  const touched = new Set<PushNodeRef>();
  for (const [list, sign] of [
    [change.add, 1],
    [change.remove, -1],
  ] as const) {
    for (const e of list) {
      if (e.family !== 'esphome' || e.node === null) continue;
      const n = byNode.get(e.node) ?? { node: e.node, entities: 0, max: ESPHOME_NODE_ENTITIES_MAX };
      byNode.set(e.node, { ...n, entities: Math.max(0, n.entities + sign) });
      touched.add(e.node);
    }
  }
  const before = new Set(nodes.filter((n) => n.entities > 0).map((n) => n.node));
  const after = [...byNode.values()].filter((n) => n.entities > 0).map((n) => n.node);
  const nodesNow =
    capacity.esphome.nodes -
    [...before].filter((n) => !after.includes(n)).length +
    after.filter((n) => !before.has(n)).length;
  const next: PushCapacity = {
    mqtt: { ...capacity.mqtt, endpoints: Math.max(0, capacity.mqtt.endpoints + count('mqtt')) },
    esphome: {
      ...capacity.esphome,
      endpoints: Math.max(0, capacity.esphome.endpoints + count('esphome')),
      nodes: Math.max(0, nodesNow),
    },
  };
  const changed = [...byNode.values()].filter((n) => touched.has(n.node));
  return { capacity: next, nodes: changed, fits: pushCapacityFits(next, changed) };
}

/* What was provisioned ------------------------------------------------------------------------------------------- */

/**
 * A local MQTT broker connection the operator provisioned: the operator's name for it, how its session goes, and how
 * many candidates and endpoints it carries. `denied`: the broker refused a subscription Home needs; `revoked`: the owner
 * revoked it, and its endpoints are offline until the operator provisions it again.
 */
export const PushConnection = z.strictObject({
  connection: PushConnectionRef,
  name: Name,
  state: z.enum(['connected', 'connecting', 'unreachable', 'refused', 'denied', 'revoked']),
  since: Timestamp.nullable(),
  /** Sessions since Home started, each a clean one: nothing carries over a reconnect. */
  sessions: Count,
  candidates: Count,
  endpoints: Count,
});
export type PushConnection = z.infer<typeof PushConnection>;

/** The most broker connections a Home box keeps. */
export const PUSH_CONNECTIONS_MAX = 4;

/** An ESPHome encryption key the operator provisioned, by the operator's name for it, and the node using it. */
export const PushKey = z.strictObject({
  key: PushKeyRef,
  name: Name,
  node: PushNodeRef.nullable(),
  added: Timestamp,
});
export type PushKey = z.infer<typeof PushKey>;

/**
 * An ESPHome node Home heard announce itself on the home network or set up with a key. `state`: `connected` (encrypted,
 * its identity checked and its entities listed), `connecting`, `no_key` (no key set: Home never connects without one),
 * `handshake_failed` (the key doesn't match), `identity_changed` (another node answered: Home stops until the owner
 * adds the new one), `plaintext_refused`, `password_unsupported`, `timeout`, or `key_revoked`. Its name is the node's
 * own, to show.
 */
export const PushNode = z
  .strictObject({
    node: PushNodeRef,
    name: Name,
    state: z.enum([
      'connected',
      'connecting',
      'no_key',
      'handshake_failed',
      'identity_changed',
      'plaintext_refused',
      'password_unsupported',
      'timeout',
      'key_revoked',
    ]),
    key: z
      .strictObject({ key: PushKeyRef, name: Name, state: z.enum(['current', 'rotating', 'revoked']) })
      .nullable(),
    since: Timestamp.nullable(),
    capacity: NodeCapacity,
    candidates: Count,
  })
  .refine((n) => n.capacity.node === n.node, 'its own capacity')
  .refine((n) => (n.key === null) === (n.state === 'no_key'), 'only a node without a key waits for one')
  .refine((n) => (n.key?.state === 'revoked') === (n.state === 'key_revoked'), 'a revoked key stops the node')
  .refine((n) => n.state !== 'connected' || n.key?.state === 'current', 'connected with its current key');
export type PushNode = z.infer<typeof PushNode>;

/* What was found ------------------------------------------------------------------------------------------------- */

/**
 * What Home can't use of a candidate yet, for the apps' plain words: MQTT discovery that is abbreviated, templated
 * beyond one JSON field, optimistic, retained, of a light schema or device-based form Home doesn't read, with
 * wildcards, an off delay, a unit or class Home doesn't know, a command or availability Home won't use, or a cover,
 * climate, colour or colour temperature; ESPHome entities that assume their state, lack brightness, or are of a type
 * Home doesn't read; and nodes without encryption or with the legacy password.
 */
export const PUSH_UNSUPPORTED = [
  'abbreviated',
  'template',
  'optimistic',
  'retained',
  'light_schema',
  'device_discovery',
  'wildcard',
  'off_delay',
  'unit',
  'device_class',
  'command',
  'availability',
  'cover',
  'climate',
  'colour',
  'colour_temperature',
  'assumed_state',
  'brightness',
  'entity_type',
  'plaintext',
  'password',
] as const;
export const PushUnsupported = z.enum(PUSH_UNSUPPORTED);
export type PushUnsupported = z.infer<typeof PushUnsupported>;
export const CANDIDATE_UNSUPPORTED_MAX = 8;

/**
 * Its status: `ready` to add; `unsupported` (see `unsupported`); `ambiguous` (two configs or entities claim one
 * identity, or one aliases another: neither is offered); `native_route` (Home already reaches the same radio by a more
 * native route, which writes it); `unavailable` or `stale` (no fresh, live sign of it now); `added` (it is an endpoint);
 * `changed` (its config changed since the endpoint was added: the endpoint stops until the owner adds it again).
 */
export const PUSH_CANDIDATE_STATUSES = [
  'ready',
  'unsupported',
  'ambiguous',
  'native_route',
  'unavailable',
  'stale',
  'added',
  'changed',
] as const;
export const PushCandidateStatus = z.enum(PUSH_CANDIDATE_STATUSES);
export type PushCandidateStatus = z.infer<typeof PushCandidateStatus>;

export const PushCandidate = z
  .strictObject({
    candidate: PushCandidateRef,
    family: PushFamily,
    /** The broker connection it was found through (MQTT), or its node (ESPHome). */
    connection: PushConnectionRef.nullable(),
    node: PushNodeRef.nullable(),
    /** Its name as announced: text to show, never an instruction. */
    name: Name,
    type: PushEndpointType,
    unit: Unit.nullable(),
    canWrite: z.boolean(),
    status: PushCandidateStatus,
    unsupported: z.array(PushUnsupported).max(CANDIDATE_UNSUPPORTED_MAX),
    unsupportedMore: Count,
    fresh: ChannelFreshness,
    /** The endpoint it is, once added. */
    endpoint: PushEndpointRef.nullable(),
    seen: Timestamp,
  })
  .refine(
    (c) =>
      c.family === 'mqtt'
        ? c.connection !== null && c.node === null
        : c.node !== null && c.connection === null,
    'found through its own family’s route',
  )
  .refine((c) => (c.type === 'sensor') === (c.unit !== null), 'a sensor reads in a unit')
  .refine((c) => !c.canWrite || writable(c.type), 'only a switch, a light or a dimmer is written')
  .refine(
    (c) => (c.status === 'unsupported') === c.unsupported.length + c.unsupportedMore > 0,
    'unsupported says what',
  )
  .refine((c) => new Set(c.unsupported).size === c.unsupported.length, 'each field once')
  .refine(
    (c) => (c.endpoint !== null) === (c.status === 'added' || c.status === 'changed'),
    'an added one names it',
  )
  .refine((c) => c.status !== 'ready' || c.fresh.availability === 'available', 'ready on a fresh, live sign');
export type PushCandidate = z.infer<typeof PushCandidate>;

/* What was added ------------------------------------------------------------------------------------------------- */

/**
 * An endpoint's status now: `live` (a fresh report this session), `waiting` (usable, no fresh report yet this session:
 * nothing is written until one comes), `settling` (just usable; early reports are a restarting bridge's cache),
 * `offline`, `unavailable` (it says so), `expired` (no report in time), `changed` or `removed` (its config changed or
 * went: it stops until the owner adds it again), `denied` (the broker refused a topic it needs), `identity_changed`
 * (another node answered), `key_revoked` and `no_key`.
 */
export const PUSH_ENDPOINT_STATUSES = [
  'live',
  'waiting',
  'settling',
  'offline',
  'unavailable',
  'expired',
  'changed',
  'removed',
  'denied',
  'identity_changed',
  'key_revoked',
  'no_key',
] as const;
export const PushEndpointStatus = z.enum(PUSH_ENDPOINT_STATUSES);
export type PushEndpointStatus = z.infer<typeof PushEndpointStatus>;

/**
 * An endpoint the owner added: its Home device and values (what dashboards and rules name), its write permission (null:
 * read-only; else what the owner chose, `connectors.permission.set` as for any connector), its status and freshness,
 * and the messages Home ignored this session because they could not count as a report: retained copies, stale or
 * early ones, and ones that didn't read.
 */
export const PushEndpointRow = z
  .strictObject({
    endpoint: PushEndpointRef,
    family: PushFamily,
    connection: PushConnectionRef.nullable(),
    node: PushNodeRef.nullable(),
    device: DeviceId,
    values: z.array(ValueId).min(1).max(2),
    name: Name,
    type: PushEndpointType,
    unit: Unit.nullable(),
    write: ActionPermission.nullable(),
    status: PushEndpointStatus,
    fresh: ChannelFreshness,
    ignored: z.strictObject({ retained: Count, stale: Count, early: Count, invalid: Count }),
    commands: z.strictObject({ sent: Count, refused: Count }),
    added: Timestamp,
  })
  .refine(
    (e) =>
      e.family === 'mqtt'
        ? e.connection !== null && e.node === null
        : e.node !== null && e.connection === null,
    'reached through its own family’s route',
  )
  .refine((e) => e.values.every((v) => deviceOfValue(v) === e.device), 'values of its device')
  .refine((e) => new Set(e.values).size === e.values.length, 'each value once')
  .refine((e) => (e.type === 'sensor') === (e.unit !== null), 'a sensor reads in a unit')
  .refine((e) => e.write === null || writable(e.type), 'only a switch, a light or a dimmer is written')
  .refine((e) => e.status !== 'live' || e.fresh.availability === 'available', 'live on a fresh report');
export type PushEndpointRow = z.infer<typeof PushEndpointRow>;

/* The summary ---------------------------------------------------------------------------------------------------- */

export const PushSummary = z
  .strictObject({
    revision: SetupRevision,
    checked: Timestamp,
    connections: z.array(PushConnection).max(PUSH_CONNECTIONS_MAX),
    nodes: Count,
    /** Keys the operator provisioned that no node uses yet. */
    keys: Count,
    /** What is set up now; always within every budget. */
    capacity: PushCapacity,
    candidates: z.strictObject({
      ready: Count,
      unsupported: Count,
      ambiguous: Count,
      native_route: Count,
      unavailable: Count,
      changed: Count,
    }),
    endpoints: z.strictObject({ live: Count, waiting: Count, stopped: Count }),
  })
  .refine((s) => pushCapacityFits(s.capacity), 'what is set up fits')
  .refine(
    (s) =>
      s.endpoints.live + s.endpoints.waiting + s.endpoints.stopped ===
      s.capacity.mqtt.endpoints + s.capacity.esphome.endpoints,
    'every endpoint once',
  )
  .refine((s) => new Set(s.connections.map((c) => c.connection)).size === s.connections.length, 'each once');
export type PushSummary = z.infer<typeof PushSummary>;

/* The call ------------------------------------------------------------------------------------------------------- */

/** The most rows one page holds; fewer when more wouldn't fit one message. */
export const PUSH_PAGE_MAX = 50;
/** The fewest rows a page holds while more are left, whatever their names. */
export const PUSH_PAGE_MIN = 20;
/** The most candidates or endpoints one change names, and the most endpoints and rules a preview lists. */
export const PUSH_CHANGE_MAX = 48;
export const PUSH_PREVIEW_RULES_MAX = 32;

const Limit = z.int().min(1).max(PUSH_PAGE_MAX).default(PUSH_PAGE_MAX);
const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;

/**
 * The owner's change: add candidates (`write`: Ask me for its writes, else read-only), remove endpoints, set a node's
 * key (its first, or another to rotate to), revoke a node's key, or revoke a broker connection.
 */
export const PushChange = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('add'),
    candidates: z
      .array(z.strictObject({ candidate: PushCandidateRef, write: z.boolean() }))
      .min(1)
      .max(PUSH_CHANGE_MAX)
      .refine((all) => unique(all.map((c) => c.candidate)), 'each candidate once'),
  }),
  z.strictObject({
    kind: z.literal('remove'),
    endpoints: z.array(PushEndpointRef).min(1).max(PUSH_CHANGE_MAX).refine(unique, 'each endpoint once'),
  }),
  z.strictObject({ kind: z.literal('key.set'), node: PushNodeRef, key: PushKeyRef }),
  z.strictObject({ kind: z.literal('key.revoke'), node: PushNodeRef }),
  z.strictObject({ kind: z.literal('connection.revoke'), connection: PushConnectionRef }),
]);
export type PushChange = z.infer<typeof PushChange>;

export const PushSetupInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('summary') }),
  z.strictObject({ action: z.literal('nodes'), limit: Limit, after: MoveInCursor.optional() }),
  z.strictObject({ action: z.literal('keys'), limit: Limit, after: MoveInCursor.optional() }),
  /** Ready ones first, then by status, connection or node, and name. Filters narrow it, never widen it. */
  z.strictObject({
    action: z.literal('candidates'),
    family: PushFamily.optional(),
    connection: PushConnectionRef.optional(),
    node: PushNodeRef.optional(),
    status: PushCandidateStatus.optional(),
    limit: Limit,
    after: MoveInCursor.optional(),
  }),
  z.strictObject({
    action: z.literal('endpoints'),
    family: PushFamily.optional(),
    node: PushNodeRef.optional(),
    status: PushEndpointStatus.optional(),
    limit: Limit,
    after: MoveInCursor.optional(),
  }),
  /** The owner's: what the change touches and the capacity after it, with a token when it fits. Changes nothing. */
  z.strictObject({ action: z.literal('preview'), revision: SetupRevision, change: PushChange }),
  /** The owner's: make the change a preview showed, once, while its token holds and nothing changed since. */
  z.strictObject({ action: z.literal('confirm'), confirm: SetupConfirm, request: RequestId }),
]);
export type PushSetupInput = z.infer<typeof PushSetupInput>;
export type PushPreviewInput = Extract<PushSetupInput, { action: 'preview' }>;

/**
 * Why the call didn't answer or change, as `devices.channels`' words where they mean the same, and: a node or a broker
 * connection that isn't ready to add from (`not_ready`); a candidate Home can't use (`unsupported`), whose identity is
 * ambiguous (`ambiguous`), that a more native route already reaches (`native_route`), or that is already added
 * (`already_added`); a key another node uses (`key_in_use`); the key the node has (`same_key`); revoking what isn't
 * set (`nothing_to_revoke`). Nothing was changed; `revision` is the one now.
 */
export const PUSH_REFUSALS = [
  'stale',
  'expired',
  'unknown_confirm',
  'request_reused',
  'route',
  'unknown_ref',
  'not_ready',
  'unsupported',
  'ambiguous',
  'native_route',
  'already_added',
  'key_in_use',
  'same_key',
  'nothing_to_revoke',
] as const;
export const PushRefusal = z.enum(PUSH_REFUSALS);
export type PushRefusal = z.infer<typeof PushRefusal>;

/**
 * An endpoint the change touches, by the candidate it adds or the endpoint it changes: `add` (read-only, or with its
 * writes at Ask me), `remove`, `offline_until_key` (its node waits for the new key, keeping its device, history and
 * permissions), or `offline` (its node's key or its broker connection is revoked).
 */
export const PushPreviewEndpoint = z
  .strictObject({
    candidate: PushCandidateRef.nullable(),
    endpoint: PushEndpointRef.nullable(),
    family: PushFamily,
    name: Name,
    effect: z.enum(['add', 'remove', 'offline_until_key', 'offline']),
    /** For an addition: Ask me, or null for read-only. Never allowed: rules can't use a new endpoint by itself. */
    write: z.literal('ask').nullable(),
  })
  .refine(
    (e) => (e.effect === 'add') === (e.candidate !== null && e.endpoint === null),
    'an addition is a candidate',
  )
  .refine(
    (e) => e.effect === 'add' || (e.endpoint !== null && e.candidate === null),
    'a change is an endpoint',
  )
  .refine((e) => e.effect === 'add' || e.write === null, 'only an addition sets writes');
export type PushPreviewEndpoint = z.infer<typeof PushPreviewEndpoint>;

/** Whether a preview's endpoints say what its change does. */
export function pushPreviewHolds(p: {
  readonly change: PushChange;
  readonly endpoints: readonly PushPreviewEndpoint[];
  readonly endpointsMore: number;
}): boolean {
  const { change } = p;
  switch (change.kind) {
    case 'add':
      return (
        p.endpointsMore === 0 &&
        p.endpoints.length === change.candidates.length &&
        change.candidates.every((c) =>
          p.endpoints.some((e) => e.candidate === c.candidate && e.write === (c.write ? 'ask' : null)),
        )
      );
    case 'remove':
      return (
        p.endpointsMore === 0 &&
        p.endpoints.length === change.endpoints.length &&
        p.endpoints.every((e) => e.effect === 'remove' && change.endpoints.includes(e.endpoint ?? ''))
      );
    case 'key.set':
      return p.endpoints.every((e) => e.effect === 'offline_until_key' && e.family === 'esphome');
    case 'key.revoke':
      return p.endpoints.every((e) => e.effect === 'offline' && e.family === 'esphome');
    case 'connection.revoke':
      return p.endpoints.every((e) => e.effect === 'offline' && e.family === 'mqtt');
  }
}

export const PushSetupOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('summary'), summary: PushSummary }),
  z
    .strictObject({
      status: z.literal('nodes'),
      revision: SetupRevision,
      nodes: z.array(PushNode).max(PUSH_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine((p) => unique(p.nodes.map((n) => n.node)), 'each node once')
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('keys'),
      revision: SetupRevision,
      keys: z.array(PushKey).max(PUSH_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine((p) => unique(p.keys.map((k) => k.key)), 'each key once')
    .refine((p) => unique(p.keys.flatMap((k) => (k.node === null ? [] : [k.node]))), 'a node uses one key')
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('candidates'),
      revision: SetupRevision,
      candidates: z.array(PushCandidate).max(PUSH_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine((p) => unique(p.candidates.map((c) => c.candidate)), 'each candidate once')
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('endpoints'),
      revision: SetupRevision,
      endpoints: z.array(PushEndpointRow).max(PUSH_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine((p) => unique(p.endpoints.map((e) => e.endpoint)), 'each endpoint once')
    .refine(fitsHomePage),
  /**
   * What the change touches, the capacity after it and whether it fits. With a token only when it fits: the owner can't
   * confirm a change over a budget, and what is set up keeps working.
   */
  z
    .strictObject({
      status: z.literal('preview'),
      revision: SetupRevision,
      change: PushChange,
      fits: z.boolean(),
      confirm: SetupConfirm.nullable(),
      expires: Timestamp.nullable(),
      capacity: PushCapacity,
      /** The nodes whose entities the change counts. */
      nodes: z.array(NodeCapacity).max(ESPHOME_NODES_MAX),
      endpoints: z.array(PushPreviewEndpoint).max(PUSH_CHANGE_MAX),
      endpointsMore: Count,
      rules: z.array(WriterPreviewRule).max(PUSH_PREVIEW_RULES_MAX),
      rulesMore: Count,
    })
    .refine(
      (p) => p.fits === pushCapacityFits(p.capacity, p.nodes),
      'whether it fits is worked out, not claimed',
    )
    .refine(
      (p) => p.fits === (p.confirm !== null) && p.fits === (p.expires !== null),
      'a token only when it fits',
    )
    .refine((p) => unique(p.nodes.map((n) => n.node)), 'each node once')
    .refine((p) => unique(p.rules.map((r) => r.rule)), 'each rule once')
    .refine(pushPreviewHolds, 'the preview says what the change does')
    .refine(fitsHomePage),
  z.strictObject({
    status: z.literal('saved'),
    request: RequestId,
    again: z.boolean(),
    summary: PushSummary,
  }),
  z.strictObject({ status: z.literal('refused'), why: PushRefusal, revision: SetupRevision }),
]);
export type PushSetupOutput = z.infer<typeof PushSetupOutput>;
export type PushPreview = Extract<PushSetupOutput, { status: 'preview' }>;

/* Checks the Home box makes, in order -------------------------------------------------------------------------- */

/**
 * What the Home box does with a preview of the owner's change, checked in this order: a revision changed since
 * (`stale`); a reference it doesn't know (`unknown_ref`); then for an addition, each candidate in turn: added already,
 * unsupported (or asked to write what can't be written), ambiguous, reached by a more native route, or without a fresh
 * live sign; for a key, a node or key not ready to use, a key another node uses, or the node's own; for a revocation,
 * nothing to revoke. A preview over a budget is no refusal: it answers `fits: false` with no token. A preview changes
 * nothing either way. Confirming is `setupConfirmCheck`.
 */
export function pushPreviewCheck(
  input: PushPreviewInput,
  box: {
    readonly revision: number;
    readonly candidate: (ref: PushCandidateRef) => PushCandidate | null;
    readonly endpoint: (ref: PushEndpointRef) => PushEndpointRow | null;
    readonly node: (ref: PushNodeRef) => PushNode | null;
    readonly key: (ref: PushKeyRef) => PushKey | null;
    readonly connection: (ref: PushConnectionRef) => PushConnection | null;
  },
): { readonly do: 'preview' } | { readonly do: 'refuse'; readonly why: PushRefusal } {
  const refuse = (why: PushRefusal) => ({ do: 'refuse', why }) as const;
  if (input.revision !== box.revision) return refuse('stale');
  const { change } = input;
  switch (change.kind) {
    case 'add': {
      const found = change.candidates.map((c) => ({ ask: c, row: box.candidate(c.candidate) }));
      if (found.some((f) => f.row === null)) return refuse('unknown_ref');
      for (const { ask, row } of found) {
        if (row === null) return refuse('unknown_ref');
        if (row.status === 'added') return refuse('already_added');
        if (row.status === 'unsupported' || (ask.write && !row.canWrite)) return refuse('unsupported');
        if (row.status === 'ambiguous') return refuse('ambiguous');
        if (row.status === 'native_route') return refuse('native_route');
        if (row.status !== 'ready') return refuse('not_ready');
      }
      return { do: 'preview' };
    }
    case 'remove':
      return change.endpoints.every((e) => box.endpoint(e) !== null)
        ? { do: 'preview' }
        : refuse('unknown_ref');
    case 'key.set': {
      const node = box.node(change.node);
      const key = box.key(change.key);
      if (node === null || key === null) return refuse('unknown_ref');
      if (node.key?.key === change.key) return refuse('same_key');
      if (key.node !== null && key.node !== change.node) return refuse('key_in_use');
      if (node.state === 'identity_changed') return refuse('not_ready');
      return { do: 'preview' };
    }
    case 'key.revoke': {
      const node = box.node(change.node);
      if (node === null) return refuse('unknown_ref');
      return node.key === null || node.key.state === 'revoked'
        ? refuse('nothing_to_revoke')
        : { do: 'preview' };
    }
    case 'connection.revoke': {
      const connection = box.connection(change.connection);
      if (connection === null) return refuse('unknown_ref');
      return connection.state === 'revoked' ? refuse('nothing_to_revoke') : { do: 'preview' };
    }
  }
}

/* For the apps --------------------------------------------------------------------------------------------------- */

/** `setupView` for an answer of `push.setup`: its summary, or the summary after a change. */
export function pushSetupView(minor: number, data: unknown, now: number, asker: ChannelSetupAsker) {
  const read = PushSetupOutput.safeParse(data);
  const summary =
    read.success && (read.data.status === 'summary' || read.data.status === 'saved')
      ? read.data.summary
      : null;
  return setupView(minor, summary, now, asker);
}
