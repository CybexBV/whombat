/**
 * What a device move needs from the database, shared by the preview (what the owner sees before a move) and the switch
 * (the commit that moves): the house's view of each moving Home Assistant entity once the device runs natively, and the
 * older Whombat automations that name those entities, rewritten to the house device or refused with a reason.
 */
import {
  type AutomationDefinition,
  AutomationDefinition as AutomationDefinitionSchema,
  classifyCapability,
  type HouseAutomationCapabilityInfo,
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

/** A matched capability as it will be once the device runs natively: the native meta, with Home Assistant's domain kept. */
export function movedCapabilityMeta(
  cap: Pick<CapabilityRow, 'meta'>,
  native: NativeCapabilityNow | null,
  match: Pick<HouseMoveDevicePlan['matchedCapabilities'][number], 'deviceClass' | 'unit'>,
): HouseCapabilityMeta {
  if (native) return { ...native.meta, haDomain: native.meta.haDomain ?? cap.meta.haDomain ?? null };
  return {
    ...cap.meta,
    deviceClass: match.deviceClass ?? cap.meta.deviceClass,
    unit: match.unit ?? cap.meta.unit,
  };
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
      const meta = movedCapabilityMeta(cap, native, m);
      const readOnly = native ? native.readOnly : cap.readOnly;
      const classified = classifyCapability({
        kind: m.kind,
        engine: 'native',
        placement: dev.placement,
        deviceClass: dev.deviceClass,
        ownerSetClass: dev.ownerSetClass,
        entityDeviceClass: meta.deviceClass,
        doorKind: meta.doorKind,
        haDomain: meta.haDomain,
        name: m.nativeName,
        entityId: null,
        roomName,
        readOnly,
        needsCode: meta.needsCode,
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
  },
): Promise<OlderAutomationRewrite[]> {
  if (!input.haConnectionId || input.entities.size === 0) return [];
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
      rewriteOlderAutomation({
        definition,
        haConnectionId: input.haConnectionId as string,
        entities: input.entities,
        houseClimateLimits: input.house.climateLimits,
        houseTempUnit: input.house.temperatureUnit,
      });
    const liveResult = live ? rewrite(live.definition) : null;
    const draftResult = draft?.success ? rewrite(draft.data) : null;
    if (!liveResult?.relevant && !draftResult?.relevant) continue;

    let refusal: OlderAutomationRewrite['refusal'] = { stepId: null };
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
