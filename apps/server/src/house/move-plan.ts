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
  type houseCapabilities,
  type houseDevices,
  type houses,
} from '../db/schema/index';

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

/** Whether `after` lets a member see or use the capability whom `before` didn't let. */
function looserThan(before: CapabilityClassification, after: CapabilityClassification): boolean {
  const looser = (a: Gate, b: Gate) =>
    OPENNESS[b] > OPENNESS[a] || (OPENNESS[a] === 1 && OPENNESS[b] === 1 && a !== b);
  if (looser(before.seenWith, after.seenWith) || looser(before.actedWith, after.actedWith)) return true;
  if (before.modeActedWith && after.modeActedWith && looser(before.modeActedWith, after.modeActedWith))
    return true;
  return (before.doorKind !== null && after.doorKind === null) || (before.needsClass && !after.needsClass);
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
 * House's strictness for it carried over. A door stays a door and a control still waiting on the owner's mark stays
 * owner-only, whatever the native integration calls it (its names lose the door words House saw in the entity id).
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
}): MovedCapability {
  const { dev, cap, native, roomName } = input;
  const classify = (meta: HouseCapabilityMeta, side: 'before' | 'after') =>
    classifyCapability({
      kind: input.match.kind,
      engine: side === 'before' ? dev.engine : 'native',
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
      needsClass: meta.needsClass,
    });
  const before = classify(cap.meta, 'before');
  const meta: HouseCapabilityMeta = {
    ...native.meta,
    haDomain: native.meta.haDomain ?? cap.meta.haDomain ?? null,
    ...(before.doorKind !== null && !native.meta.doorKind ? { doorKind: before.doorKind } : {}),
    ...(before.needsClass ? { needsClass: true } : {}),
  };
  const classified = classify(meta, 'after');
  return { meta, readOnly: native.readOnly, classified, looser: looserThan(before, classified) };
}

/**
 * What a moved capability keeps from House's view when its native source syncs it again: the door kind and the owner's
 * pending mark carried at the switch, when the native meta doesn't say otherwise.
 */
export function keepMovedStrictness(
  stored: HouseCapabilityMeta,
  fresh: HouseCapabilityMeta,
): HouseCapabilityMeta {
  return {
    ...fresh,
    ...(stored.doorKind && !fresh.doorKind ? { doorKind: stored.doorKind } : {}),
    ...(stored.needsClass && fresh.needsClass === undefined ? { needsClass: true } : {}),
  };
}

/**
 * Why a saved plan no longer fits the devices, or null: since prepare, the native device's capabilities changed (one
 * came, went or changed kind) or the Home Assistant device's did. The owner prepares again and sees the new plan.
 */
export function planStaleReason(
  plan: Pick<
    HouseMoveDevicePlan,
    'matchedCapabilities' | 'unmatchedHaCapabilities' | 'unmatchedNativeCapabilities'
  >,
  haNow: readonly Pick<CapabilityRow, 'id' | 'kind'>[],
  nativeNow: readonly { key: string; kind: HouseCapabilityKind }[],
): 'native_capabilities_changed' | 'ha_capabilities_changed' | null {
  const plannedNative = new Map<string, HouseCapabilityKind>([
    ...plan.matchedCapabilities.map((m) => [m.nativeCapabilityKey, m.kind] as const),
    ...plan.unmatchedNativeCapabilities.map((u) => [u.capabilityKey, u.kind] as const),
  ]);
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
  nativeNow: (deviceKey: string, capabilityKey: string) => NativeCapabilityNow | null;
}): Map<string, MovingEntityRewriteTarget> {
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
      });
      const info: HouseAutomationCapabilityInfo = {
        deviceId: dev.id,
        capabilityId: cap.id,
        deviceName: dev.name,
        capabilityName: m.nativeName,
        roomName,
        entityId: null,
        kind: m.kind,
        engine: 'native',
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

/** Whether a definition's house triggers or steps name one of these House devices. */
function namesHouseDevice(definition: unknown, deviceIds: ReadonlySet<string>): boolean {
  if (deviceIds.size === 0 || !definition || typeof definition !== 'object') return false;
  const d = definition as { triggers?: unknown; steps?: unknown };
  const named = (list: unknown, inner: 'trigger' | 'step') =>
    Array.isArray(list) &&
    list.some((item) => {
      const it = item as Record<string, unknown> | null;
      const target = it?.kind === 'house' ? (it[inner] as { deviceId?: unknown } | undefined) : undefined;
      return typeof target?.deviceId === 'string' && deviceIds.has(target.deviceId);
    });
  return named(d.triggers, 'trigger') || named(d.steps, 'step');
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
  refusal: Pick<HouseMoveBlock, 'refusalCode' | 'entityId' | 'allowlistCode'> & { stepId: string | null };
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
  },
): Promise<OlderAutomationRewrite[]> {
  const copies = input.nativeCopyDeviceIds ?? new Set<string>();
  if ((!input.haConnectionId || input.entities.size === 0) && copies.size === 0) return [];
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
    const onCopy = namesHouseDevice(live?.definition, copies) || namesHouseDevice(row.draftJson, copies);
    if (!liveResult?.relevant && !draftResult?.relevant && !onCopy) continue;

    let refusal: OlderAutomationRewrite['refusal'] = onCopy
      ? { refusalCode: 'names_native_copy', stepId: null }
      : { stepId: null };
    for (const res of [liveResult, draftResult]) {
      if (res?.relevant && !res.canRewrite && !refusal.refusalCode) {
        refusal = {
          refusalCode: res.refusalCode,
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
        ...(r.refusal.entityId ? { entityId: r.refusal.entityId } : {}),
        ...(r.refusal.allowlistCode ? { allowlistCode: r.refusal.allowlistCode } : {}),
      });
  }
  return { plans, blocks };
}
