/**
 * What a device move needs from the database, shared by the preview (what the owner sees before a move) and the switch
 * (the commit that moves): the house's view of each moving Home Assistant entity once the device runs natively, and the
 * older Whombat automations that name those entities, rewritten to the house device or refused with a reason.
 */
import {
  type AutomationDefinition,
  AutomationDefinition as AutomationDefinitionSchema,
  type CapabilityClassification,
  classifyCapability,
  type HouseAutomationCapabilityInfo,
  type HouseCapabilityGate,
  type HouseCapabilityKind,
  type HouseCapabilityMeta,
  type HouseEngineKind,
  type HouseMoveAutomationPlan,
  type HouseMoveBlock,
  type HouseMoveDevicePlan,
  type HouseTempUnit,
  type MovingEntityRewriteTarget,
  rewriteOlderAutomation,
} from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  automations,
  automationVersions,
  catalogConnections,
  type houseCapabilities,
  type houseDevices,
  houseForYou,
  type houseMoves,
  housePermissions,
  houseSources,
  type houses,
} from '../db/schema/index';
import type { Services } from '../services';
import { readHaEntityStates } from './ha-inventory';

type DeviceRow = typeof houseDevices.$inferSelect;
type CapabilityRow = typeof houseCapabilities.$inferSelect;
type HouseRow = typeof houses.$inferSelect;

/** What the native integration says about one of its capabilities now. */
export interface NativeCapabilityNow {
  name: string;
  readOnly: boolean;
  meta: HouseCapabilityMeta;
}

type Gate = HouseCapabilityGate;
/** How far members get past a gate: the owner gaining a control nobody had (a read-only bridge) opens nothing to them. */
const OPENNESS: Record<Gate, number> = {
  none: 0,
  owner: 0,
  doors: 1,
  cameras: 1,
  alerts: 1,
  technical: 1,
  see: 2,
  use: 2,
};

/** Binary readings that warn of danger: who sees them is a safety question. */
const SAFETY_CLASSES = new Set(['smoke', 'gas', 'carbon_monoxide', 'safety', 'moisture', 'heat']);

/** Doors, locks, gates, alarms and safety readings: where who may see or use something is a security question. */
function sensitive(
  kind: HouseCapabilityKind,
  meta: Pick<HouseCapabilityMeta, 'deviceClass'>,
  ...classified: CapabilityClassification[]
): boolean {
  if (kind === 'lock' || kind === 'alarm') return true;
  if (kind === 'binary' && SAFETY_CLASSES.has(meta.deviceClass?.toLowerCase() ?? '')) return true;
  return classified.some((c) => c.doorKind !== null || c.seenWith === 'doors' || c.actedWith === 'doors');
}

/**
 * Whether `after` lets a member see or use a sensitive capability whom `before` didn't let, or drops what House kept
 * strict (a door kind). An everyday lamp members can use once it runs natively (a read-only bridge let nobody use it)
 * is no security loss.
 */
function looserThan(
  before: CapabilityClassification,
  after: CapabilityClassification,
  isSensitive: boolean,
): boolean {
  if (before.doorKind !== null && after.doorKind === null) return true;
  if (!isSensitive) return false;
  const looser = (a: Gate, b: Gate) =>
    OPENNESS[b] > OPENNESS[a] || (OPENNESS[a] === 1 && OPENNESS[b] === 1 && a !== b);
  if (looser(before.seenWith, after.seenWith) || looser(before.actedWith, after.actedWith)) return true;
  return Boolean(
    before.modeActedWith && after.modeActedWith && looser(before.modeActedWith, after.modeActedWith),
  );
}

/** A matched capability once the device runs natively, and whether members would get more of it than now. */
export interface MovedCapability {
  meta: HouseCapabilityMeta;
  readOnly: boolean;
  classified: CapabilityClassification;
  looser: boolean;
}

/**
 * A matched capability as it will be once the device runs natively: the native meta with Home Assistant's domain, and
 * House's strictness for it carried over. A door stays a door, whatever the native integration calls it (its names
 * lose the door words House saw in the entity id).
 * `looser` when members would still see or use it more than now: the switch refuses then.
 */
export function movedCapability(input: {
  dev: Pick<DeviceRow, 'engine' | 'placement' | 'deviceClass' | 'ownerSetClass' | 'name'>;
  cap: Pick<CapabilityRow, 'kind' | 'name' | 'entityId' | 'readOnly' | 'meta'>;
  native: NativeCapabilityNow;
  match: Pick<HouseMoveDevicePlan['matchedCapabilities'][number], 'kind' | 'nativeName'>;
  roomName: string | null;
  haSourceReadOnly: boolean;
  nativeSourceReadOnly: boolean;
  targetEngine?: HouseEngineKind;
}): MovedCapability {
  const { dev, cap, native, roomName } = input;
  const targetEngine: HouseEngineKind = input.targetEngine ?? 'native';
  const classify = (meta: HouseCapabilityMeta, side: 'before' | 'after') =>
    classifyCapability({
      kind: input.match.kind,
      engine: side === 'before' ? dev.engine : targetEngine,
      placement: dev.placement,
      deviceClass: dev.deviceClass,
      ownerSetClass: dev.ownerSetClass,
      entityDeviceClass: meta.deviceClass,
      doorKind: meta.doorKind,
      haDomain: meta.haDomain,
      name: side === 'before' ? cap.name : native.name,
      entityId: side === 'before' ? cap.entityId : null,
      deviceName: side === 'before' ? null : dev.name,
      roomName,
      readOnly:
        side === 'before'
          ? cap.readOnly || input.haSourceReadOnly
          : native.readOnly || input.nativeSourceReadOnly,
      needsCode: meta.needsCode,
      entityCategory: meta.entityCategory,
    });
  const before = classify(cap.meta, 'before');
  const meta: HouseCapabilityMeta = {
    ...native.meta,
    haDomain: native.meta.haDomain ?? cap.meta.haDomain ?? null,
    ...(before.doorKind !== null && !native.meta.doorKind ? { doorKind: before.doorKind } : {}),
  };
  const classified = classify(meta, 'after');
  const looser = looserThan(before, classified, sensitive(input.match.kind, cap.meta, before, classified));
  return { meta, readOnly: native.readOnly, classified, looser };
}

/**
 * What a moved capability keeps from House's view when its native source syncs it again: the door kind carried at the
 * switch, when the native meta doesn't say otherwise.
 */
export function keepMovedStrictness(
  stored: HouseCapabilityMeta,
  fresh: HouseCapabilityMeta,
): HouseCapabilityMeta {
  return {
    ...fresh,
    ...(stored.doorKind && !fresh.doorKind ? { doorKind: stored.doorKind } : {}),
  };
}

type StalePlan = Pick<
  HouseMoveDevicePlan,
  'matchedCapabilities' | 'unmatchedHaCapabilities' | 'unmatchedNativeCapabilities'
>;

/**
 * Why a saved plan no longer fits the devices, or null: since prepare, the native device's capabilities changed (one
 * came, went or changed kind) or the Home Assistant device's did. The owner prepares again and sees the new plan.
 */
export function planStaleReason(
  plan: StalePlan,
  haNow: readonly Pick<CapabilityRow, 'id' | 'kind'>[],
  nativeNow: readonly { key: string; kind: HouseCapabilityKind }[],
  /** Every plan moving onto the same native device, when several share it: together they account for all of it. */
  group: readonly StalePlan[] = [plan],
): 'native_capabilities_changed' | 'ha_capabilities_changed' | null {
  const plannedNative = new Map<string, HouseCapabilityKind>(
    group.flatMap((p) => [
      ...p.matchedCapabilities.map((m) => [m.nativeCapabilityKey, m.kind] as const),
      ...p.unmatchedNativeCapabilities.map((u) => [u.capabilityKey, u.kind] as const),
    ]),
  );
  if (plannedNative.size !== nativeNow.length || nativeNow.some((c) => plannedNative.get(c.key) !== c.kind))
    return 'native_capabilities_changed';
  const plannedHa = new Map<string, HouseCapabilityKind>([
    ...plan.matchedCapabilities.map((m) => [m.haCapabilityId, m.kind] as const),
    ...plan.unmatchedHaCapabilities.map((u) => [u.capabilityId, u.kind] as const),
  ]);
  if (plannedHa.size !== haNow.length || haNow.some((c) => plannedHa.get(c.id) !== c.kind))
    return 'ha_capabilities_changed';
  return null;
}

/**
 * Every Home Assistant entity of the moving devices, keyed by entity id (lower case): a matched one with the house's
 * view of its capability after the move, an unmatched one marked so (an automation naming it stops the move).
 */
export function moveRewriteTargets(input: {
  plans: readonly HouseMoveDevicePlan[];
  devices: ReadonlyMap<string, DeviceRow>;
  capabilities: ReadonlyMap<string, readonly CapabilityRow[]>;
  roomNames: ReadonlyMap<string, string>;
  nativeTempUnit: HouseTempUnit;
  haSourceReadOnly: boolean;
  nativeSourceReadOnly: boolean;
  targetEngine?: HouseEngineKind;
  nativeNow: (deviceKey: string, capabilityKey: string) => NativeCapabilityNow | null;
}): Map<string, MovingEntityRewriteTarget> {
  const targetEngine: HouseEngineKind = input.targetEngine ?? 'native';
  const out = new Map<string, MovingEntityRewriteTarget>();
  for (const plan of input.plans) {
    const dev = input.devices.get(plan.deviceId);
    if (!dev) continue;
    const caps = input.capabilities.get(dev.id) ?? [];
    const capById = new Map(caps.map((c) => [c.id, c]));
    const roomName = dev.roomId ? (input.roomNames.get(dev.roomId) ?? null) : null;

    for (const m of plan.matchedCapabilities) {
      const cap = capById.get(m.haCapabilityId);
      if (!cap || !m.haEntityId) continue;
      const native = input.nativeNow(plan.nativeDeviceKey, m.nativeCapabilityKey);
      // A capability the native device no longer has can't take an automation: it stops the move, as unmatched.
      if (!native) continue;
      const { meta, classified } = movedCapability({
        dev,
        cap,
        native,
        match: m,
        roomName,
        haSourceReadOnly: input.haSourceReadOnly,
        nativeSourceReadOnly: input.nativeSourceReadOnly,
        targetEngine,
      });
      const info: HouseAutomationCapabilityInfo = {
        deviceId: dev.id,
        capabilityId: cap.id,
        deviceName: dev.name,
        capabilityName: m.nativeName,
        roomName,
        entityId: null,
        kind: m.kind,
        engine: targetEngine,
        placement: dev.placement,
        deviceClass: dev.deviceClass,
        ownerSetClass: dev.ownerSetClass,
        available: true,
        readOnly: classified.readOnly,
        seenWith: classified.seenWith,
        actedWith: classified.actedWith,
        meta: { ...meta, doorKind: classified.doorKind },
        deviceClimateLimits: dev.climateLimits,
        sourceTempUnit: input.nativeTempUnit,
      };
      const key = m.haEntityId.toLowerCase();
      out.set(key, {
        haEntityId: key,
        matched: true,
        deviceId: dev.id,
        capabilityId: cap.id,
        capabilityInfo: info,
      });
    }

    // What the native device doesn't have can't be rewritten: an automation naming it keeps the device on the bridge.
    const unmatched = [
      ...plan.unmatchedHaCapabilities.map((u) => ({ entityId: u.entityId, capabilityId: u.capabilityId })),
      ...plan.haEntityIds.map((entityId) => ({ entityId, capabilityId: caps[0]?.id ?? null })),
    ];
    for (const u of unmatched) {
      if (!u.entityId || !u.capabilityId) continue;
      const key = u.entityId.toLowerCase();
      if (out.has(key)) continue;
      out.set(key, {
        haEntityId: key,
        matched: false,
        deviceId: dev.id,
        capabilityId: u.capabilityId,
        capabilityInfo: null,
      });
    }
  }
  return out;
}

/**
 * The first House device or capability among these that a definition's house triggers or steps name: its id, or null.
 */
function namedInHouse(definition: unknown, ids: ReadonlySet<string>): string | null {
  if (ids.size === 0 || !definition || typeof definition !== 'object') return null;
  const d = definition as { triggers?: unknown; steps?: unknown };
  for (const [list, inner] of [
    [d.triggers, 'trigger'],
    [d.steps, 'step'],
  ] as const) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const it = item as Record<string, unknown> | null;
      const target =
        it?.kind === 'house'
          ? (it[inner] as { deviceId?: unknown; capabilityId?: unknown } | undefined)
          : undefined;
      for (const id of [target?.capabilityId, target?.deviceId])
        if (typeof id === 'string' && ids.has(id)) return id;
    }
  }
  return null;
}

/** Each moving device's Home Assistant capabilities the native device has no partner for, with their entity ids. */
export function droppedCapabilitiesOf(
  plans: readonly HouseMoveDevicePlan[],
  capabilities: ReadonlyMap<string, readonly Pick<CapabilityRow, 'id' | 'entityId'>[]>,
): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const plan of plans) {
    const kept = new Set(plan.matchedCapabilities.map((m) => m.haCapabilityId));
    for (const c of capabilities.get(plan.deviceId) ?? []) if (!kept.has(c.id)) out.set(c.id, c.entityId);
  }
  return out;
}

/** One older Whombat automation that names a moving entity: its rewrite, or why it can't be rewritten. */
export interface OlderAutomationRewrite {
  automationId: string;
  name: string;
  published: boolean;
  currentVersion: number | null;
  /** The highest version number it has, for the next one. */
  latestVersion: number;
  draft: Record<string, unknown> | null;
  /** The rewritten live definition, when the live version names a moving entity. */
  live: AutomationDefinition | null;
  /** The rewritten draft, when the draft names a moving entity. */
  rewrittenDraft: AutomationDefinition | null;
  refusal: Pick<HouseMoveBlock, 'refusalCode' | 'entityId' | 'allowlistCode' | 'deviceId'> & {
    stepId: string | null;
  };
}

/**
 * The burrow's older automations (live version and draft) that name a moving Home Assistant entity, each rewritten to
 * the house device or refused. A draft that doesn't parse is the person's unfinished work: it is left alone.
 */
export async function olderAutomationRewrites(
  db: Db | Tx,
  input: {
    burrowId: string;
    haConnectionId: string | null;
    entities: ReadonlyMap<string, MovingEntityRewriteTarget>;
    house: Pick<HouseRow, 'climateLimits' | 'temperatureUnit'>;
    /** Rows the native integration already added for the moving devices: the switch absorbs them. */
    nativeCopyDeviceIds?: ReadonlySet<string>;
    /** Maps each native copy device id back to its moving Home Assistant device id. */
    nativeCopyToHaDeviceId?: ReadonlyMap<string, string>;
    /** Capabilities the switch drops (no native partner), by id, with their Home Assistant entity ids. */
    droppedCapabilities?: ReadonlyMap<string, string | null>;
    /** Maps each dropped capability id back to its moving Home Assistant device id. */
    droppedCapabilityToDeviceId?: ReadonlyMap<string, string>;
  },
): Promise<OlderAutomationRewrite[]> {
  const copies = input.nativeCopyDeviceIds ?? new Set<string>();
  const dropped = input.droppedCapabilities ?? new Map<string, string | null>();
  const droppedIds = new Set(dropped.keys());
  if ((!input.haConnectionId || input.entities.size === 0) && copies.size === 0 && dropped.size === 0)
    return [];
  const rows = await db
    .select()
    .from(automations)
    .where(and(eq(automations.burrowId, input.burrowId), isNull(automations.deletedAt)));
  if (rows.length === 0) return [];
  const versions = await db
    .select({
      automationId: automationVersions.automationId,
      n: automationVersions.n,
      definition: automationVersions.definition,
    })
    .from(automationVersions)
    .where(
      inArray(
        automationVersions.automationId,
        rows.map((r) => r.id),
      ),
    );
  const byAutomation = new Map<string, (typeof versions)[number][]>();
  for (const v of versions) {
    const list = byAutomation.get(v.automationId) ?? [];
    list.push(v);
    byAutomation.set(v.automationId, list);
  }

  const out: OlderAutomationRewrite[] = [];
  for (const row of rows) {
    const vers = byAutomation.get(row.id) ?? [];
    const latestVersion = vers.reduce((max, v) => Math.max(max, v.n), 0);
    const live = row.currentVersion !== null ? vers.find((v) => v.n === row.currentVersion) : undefined;
    const draft = row.draftJson ? AutomationDefinitionSchema.safeParse(row.draftJson) : null;
    const rewrite = (definition: AutomationDefinition) =>
      input.haConnectionId
        ? rewriteOlderAutomation({
            definition,
            haConnectionId: input.haConnectionId,
            entities: input.entities,
            houseClimateLimits: input.house.climateLimits,
            houseTempUnit: input.house.temperatureUnit,
          })
        : null;
    const liveResult = live ? rewrite(live.definition) : null;
    const draftResult = draft?.success ? rewrite(draft.data) : null;
    // Made on the native integration's own copy of a moving device: the switch absorbs that copy, so this one would
    // point at nothing. The move waits until the owner changes it.
    const onCopyId = namedInHouse(live?.definition, copies) ?? namedInHouse(row.draftJson, copies);
    const onCopy = onCopyId !== null;
    // Made on House's copy of a capability the native device doesn't have (a Whombat replacement of a Home Assistant
    // automation, say): the switch would drop what it listens to or switches.
    const onDropped = namedInHouse(live?.definition, droppedIds) ?? namedInHouse(row.draftJson, droppedIds);
    if (!liveResult?.relevant && !draftResult?.relevant && !onCopy && onDropped === null) continue;

    const droppedEntity = onDropped === null ? null : (dropped.get(onDropped) ?? null);
    const onCopyDeviceId = onCopyId ? input.nativeCopyToHaDeviceId?.get(onCopyId) : undefined;
    const onDroppedDeviceId = onDropped ? input.droppedCapabilityToDeviceId?.get(onDropped) : undefined;
    let refusal: OlderAutomationRewrite['refusal'] = onCopy
      ? {
          refusalCode: 'names_native_copy',
          ...(onCopyDeviceId ? { deviceId: onCopyDeviceId } : {}),
          stepId: null,
        }
      : onDropped !== null
        ? {
            refusalCode: 'unmatched_entity',
            ...(onDroppedDeviceId ? { deviceId: onDroppedDeviceId } : {}),
            ...(droppedEntity ? { entityId: droppedEntity } : {}),
            stepId: null,
          }
        : { stepId: null };
    for (const res of [liveResult, draftResult]) {
      if (res?.relevant && !res.canRewrite && !refusal.refusalCode) {
        const refDeviceId = res.entityId
          ? input.entities.get(res.entityId.toLowerCase())?.deviceId
          : undefined;
        refusal = {
          refusalCode: res.refusalCode,
          ...(refDeviceId ? { deviceId: refDeviceId } : {}),
          ...(res.entityId ? { entityId: res.entityId } : {}),
          ...(res.allowlistCode ? { allowlistCode: res.allowlistCode } : {}),
          stepId: res.stepId,
        };
      }
    }
    out.push({
      automationId: row.id,
      name: row.name,
      published: row.status === 'published',
      currentVersion: row.currentVersion,
      latestVersion,
      draft: (row.draftJson as Record<string, unknown> | null) ?? null,
      live: liveResult?.relevant && liveResult.canRewrite ? liveResult.definition : null,
      rewrittenDraft: draftResult?.relevant && draftResult.canRewrite ? draftResult.definition : null,
      refusal,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.automationId.localeCompare(b.automationId));
}

/** The plan rows and blocks the owner sees for the older automations a move rewrites or that stop it. */
export function olderAutomationPlans(rewrites: readonly OlderAutomationRewrite[]): {
  plans: HouseMoveAutomationPlan[];
  blocks: HouseMoveBlock[];
} {
  const plans: HouseMoveAutomationPlan[] = [];
  const blocks: HouseMoveBlock[] = [];
  for (const r of rewrites) {
    const refused = r.refusal.refusalCode ?? null;
    plans.push({
      automationId: r.automationId,
      name: r.name.slice(0, 160) || r.automationId,
      enabled: r.published,
      canRewrite: refused === null,
      refusalCode: refused,
      entityId: r.refusal.entityId ?? null,
      stepId: r.refusal.stepId ?? null,
      allowlistCode: r.refusal.allowlistCode ?? null,
    });
    if (refused)
      blocks.push({
        code: 'automation_cannot_rewrite',
        automationId: r.automationId,
        automationName: r.name.slice(0, 160),
        refusalCode: refused,
        ...(r.refusal.deviceId ? { deviceId: r.refusal.deviceId } : {}),
        ...(r.refusal.entityId ? { entityId: r.refusal.entityId } : {}),
        ...(r.refusal.allowlistCode ? { allowlistCode: r.refusal.allowlistCode } : {}),
      });
  }
  return { plans, blocks };
}

/**
 * What stops the switch dropping a moving device's Home Assistant capabilities the native device has no partner for:
 * a door, lock, alarm or climate control (the household would lose it), and a For you door tile on one (the tile would
 * point at nothing). A reading nothing uses goes; an automation that uses one is refused in `olderAutomationRewrites`.
 */
export async function leftoverBlocks(
  db: Db | Tx,
  input: {
    houseId: string;
    plans: readonly HouseMoveDevicePlan[];
    devices: ReadonlyMap<string, DeviceRow>;
    capabilities: ReadonlyMap<string, readonly CapabilityRow[]>;
    roomNames: ReadonlyMap<string, string>;
    haSourceReadOnly: boolean;
  },
): Promise<HouseMoveBlock[]> {
  const blocks: HouseMoveBlock[] = [];
  const dropped = new Map<string, { dev: DeviceRow; cap: CapabilityRow }>();
  for (const plan of input.plans) {
    const dev = input.devices.get(plan.deviceId);
    if (!dev) continue;
    const kept = new Set(plan.matchedCapabilities.map((m) => m.haCapabilityId));
    const roomName = dev.roomId ? (input.roomNames.get(dev.roomId) ?? null) : null;
    for (const cap of input.capabilities.get(dev.id) ?? []) {
      if (kept.has(cap.id)) continue;
      dropped.set(cap.id, { dev, cap });
      if (!guardedControl(dev, cap, roomName, input.haSourceReadOnly)) continue;
      blocks.push({
        code: 'move_unmatched_control',
        deviceId: dev.id,
        deviceName: dev.name.slice(0, 120),
        capabilityId: cap.id,
        capabilityName: cap.name.slice(0, 120),
        ...(cap.entityId ? { entityId: cap.entityId } : {}),
      });
    }
  }
  if (dropped.size === 0) return blocks;
  const [own, defaults] = await Promise.all([
    db.select({ tiles: houseForYou.tiles }).from(houseForYou).where(eq(houseForYou.houseId, input.houseId)),
    db
      .select({ tiles: housePermissions.defaultForYou })
      .from(housePermissions)
      .where(eq(housePermissions.houseId, input.houseId)),
  ]);
  const onTiles = new Set(
    [...own, ...defaults].flatMap((r) => r.tiles).flatMap((t) => (t.kind === 'door' ? [t.capabilityId] : [])),
  );
  for (const [id, { dev, cap }] of dropped) {
    if (!onTiles.has(id)) continue;
    blocks.push({
      code: 'unmatched_capability_in_use',
      deviceId: dev.id,
      deviceName: dev.name.slice(0, 120),
      capabilityId: cap.id,
      capabilityName: cap.name.slice(0, 120),
      ...(cap.entityId ? { entityId: cap.entityId } : {}),
    });
  }
  return blocks;
}

/** A door, lock, alarm or climate control: what a household can't simply lose with a move. */
export function guardedControl(
  dev: DeviceRow,
  cap: CapabilityRow,
  roomName: string | null,
  haReadOnly: boolean,
): boolean {
  if (cap.kind === 'lock' || cap.kind === 'alarm' || cap.kind === 'climate') return true;
  if (cap.kind === 'sensor' || cap.kind === 'binary' || cap.kind === 'energy') return false;
  const c = classifyCapability({
    kind: cap.kind,
    engine: dev.engine,
    placement: dev.placement,
    deviceClass: dev.deviceClass,
    ownerSetClass: dev.ownerSetClass,
    entityDeviceClass: cap.meta.deviceClass,
    doorKind: cap.meta.doorKind,
    haDomain: cap.meta.haDomain,
    name: cap.name,
    entityId: cap.entityId,
    roomName,
    readOnly: cap.readOnly || haReadOnly,
    needsCode: cap.meta.needsCode,
    entityCategory: cap.meta.entityCategory,
  });
  return c.doorKind !== null;
}

/**
 * The moved devices Home Assistant answers for again, from its states of their entities now: a device counts when one
 * of its entities has a state other than `unavailable`. Move back of a take-over integration waits for every one.
 */
export function devicesAnsweringInHa(
  devices: readonly { deviceId: string; entityIds: readonly string[] }[],
  states: ReadonlyMap<string, string>,
): string[] {
  return devices
    .filter((d) =>
      d.entityIds.some((e) => {
        const state = states.get(e.toLowerCase());
        return state !== undefined && state !== 'unavailable';
      }),
    )
    .map((d) => d.deviceId);
}

/**
 * For a take-over move between the switch and the confirm, the moved devices Home Assistant answers for now (read once
 * from Home Assistant); null for any other move, which goes back whatever Home Assistant does.
 */
export async function haAnsweringDeviceIdsFor(
  services: Services,
  move: Pick<typeof houseMoves.$inferSelect, 'sharing' | 'state' | 'haSourceId' | 'plan'>,
): Promise<string[] | null> {
  if (move.sharing !== 'takeover' || (move.state !== 'switched' && move.state !== 'checked')) return null;
  const [src] = await services.db
    .select({ connectionId: houseSources.connectionId })
    .from(houseSources)
    .where(eq(houseSources.id, move.haSourceId));
  const [conn] = src?.connectionId
    ? await services.db.select().from(catalogConnections).where(eq(catalogConnections.id, src.connectionId))
    : [];
  if (conn?.catalogId !== 'homeassistant' || conn.status !== 'active') return [];
  const devices = move.plan.map((p) => ({ deviceId: p.deviceId, entityIds: p.haEntityIds }));
  const states = await readHaEntityStates(
    services,
    conn,
    devices.flatMap((d) => d.entityIds),
  );
  return states ? devicesAnsweringInHa(devices, states) : [];
}
