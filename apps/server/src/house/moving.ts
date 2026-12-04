/**
 * Orchestrators for moving devices off Home Assistant onto Whombat's native integrations and UniFi Protect
 * (session minor 57, owner only):
 * - Strict hardware/protocol matching (`house.move.matches` and `moveOffer` on device detail/inventory)
 * - Preview with capability diffs, HA `search/related` + indirect targets, and Whombat dependants
 * - Four-step durable move flow (`prepare`, `switch`, `check`, `confirm`) + `rollback` ("Move back")
 * - Replacement-automation hook (`notifyHaAutomationReplacementOn` / `Off`) and owner-confirmed HA
 *   automation turn-off (`automation.turn_off` with held admin token or manual fallback)
 */
import {
  appleHomeBridgesForEntities,
  encodeNativeCapabilityId,
  extractHaCoilAddress,
  type HouseHaAutomationHandoff,
  type HouseKnxSetpointShiftOverride,
  type HouseMoveBlock,
  type HouseMoveCheckResult,
  type HouseMoveDevicePlan,
  type HouseMoveGatewayHandover,
  type HouseMoveListResponse,
  type HouseMoveMatchesResponse,
  type HouseMoveMatchItem,
  type HouseMoveOwnerConfirm,
  type HouseMovePrepareBody,
  type HouseMovePreview,
  type HouseMoveRecord,
  type HouseMoveScope,
  type HouseMoveStayingDevice,
  type HouseMoveStayingDeviceReason,
  type HouseServiceNativeDevice,
  integrationMoveScope,
  knxClimateControlModeFromHa,
  knxHaUniqueIdShape,
  matchDeviceCapabilities,
} from '@whombat/core';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import { smartHomePrincipal } from '../automations/home-triggers';
import {
  catalogConnections,
  houseCapabilities,
  houseDevices,
  houseHaAutomationHandoffs,
  houseInventories,
  houseMoves,
  houseRooms,
  houseSources,
} from '../db/schema/index';
import { ApiError, notFound } from '../lib/errors';
import { ok } from '../routes/define';
import type { Services } from '../services';
import {
  protocolKnowsHouseHeatingMoves,
  protocolKnowsHouseMoving,
  protocolKnowsHouseProtect,
  requireHouseOwner,
} from './access';
import {
  ACTIVE_MOVE_STATES,
  formatHouseMoveRecord,
  houseMoveCheck,
  houseMoveConfirm,
  houseMoveHaAutomationHandoffSet,
  houseMoveHaAutomationTurnOffRecord,
  houseMovePrepare,
  houseMoveRollback,
  houseMoveSwitch,
} from './commands-moving';
import { registerHouseHaReplacementListener } from './ha-automations-hook';
import { type SwitchOffHaInHaOutcome, switchOffHaAutomationInHa } from './ha-automations-reader';
import { readHaKnxUiEntityConfigs } from './ha-inventory';
import { entityCapabilityMatch, entityPreview, movedNativeBlocks, movedNativeHolders } from './move-entities';
import { houseMoveGatesFor } from './move-gates';
import { importMovedDevicesHistory } from './move-history';
import { haAnsweringDeviceIdsFor, movedCapability } from './move-plan';
import { loadHouseId, moveIntegrationOfSource, resolveHeldTokenForSource } from './move-targets';
import {
  collectDependantsForMove,
  collectMatchesForHouse,
  projectBlocksForProtocol,
  projectMatchItemForProtocol,
  projectMoveRecordForProtocol,
  projectPreviewForProtocol,
} from './moving-match';
import { houseServiceFor } from './service';

export {
  type HouseMoveGates,
  registerHouseAppleHomeBridgeReady,
  registerHouseAutomationsReady,
  setHouseMoveGatesForTest,
} from './move-gates';
export { computeMoveOffersForHouse } from './moving-match';

// ---------------------------------------------------------------------------------------------------------------
// Endpoint orchestrators
// ---------------------------------------------------------------------------------------------------------------

export async function readHouseMoveMatches(
  services: Services,
  access: BurrowAccess,
  query: { haSourceId?: string; nativeSourceId?: string },
  protocolMinor?: number,
): Promise<HouseMoveMatchesResponse> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  const house = await loadHouseId(services, access.burrow.id);
  const ctx = await collectMatchesForHouse(services, house.id, {
    burrowId: access.burrow.id,
    haSourceId: query.haSourceId,
    nativeSourceId: query.nativeSourceId,
    refreshNative: true,
    includeProtect: protocolKnowsHouseProtect(protocolMinor),
  });
  return {
    houseId: house.id,
    matches: ctx.matches.map((m) => projectMatchItemForProtocol(m, protocolMinor)),
  };
}

export async function readHouseMovePreview(
  services: Services,
  access: BurrowAccess,
  query: {
    scope: HouseMoveScope;
    haSourceId?: string;
    nativeSourceId: string;
    deviceId?: string;
    confirmedHaDeviceId?: string;
    confirmedNativeDeviceKey?: string;
    confirmedDeviceMatch?: boolean;
    gatewayPreviousTarget?: string;
  },
  protocolMinor?: number,
  /**
   * Prepare reuses what the preview just read of Home Assistant; a preview of its own asks again. Prepare also takes
   * the preview unprojected (`raw`), so the plan it saves keeps the handover and owner confirmation an older app
   * doesn't read; it projects only its own answer.
   */
  options: { reuseRelated?: boolean; raw?: boolean } = {},
): Promise<HouseMovePreview> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  if (query.scope === 'matched' && !protocolKnowsHouseHeatingMoves(protocolMinor)) {
    throw new ApiError('bad_request', 'Moving all matched devices requires a newer app.', {
      details: { code: 'invalid_target' },
    });
  }
  await requireHouseOwner(services.db, access);

  const house = await loadHouseId(services, access.burrow.id);
  const ctx = await collectMatchesForHouse(services, house.id, {
    burrowId: access.burrow.id,
    haSourceId: query.haSourceId,
    // For "Move all matched" keep sibling native sources (such as a second Hue bridge) in view so their devices
    // report `other_source` instead of looking unmatched.
    ...(query.scope === 'matched' ? {} : { nativeSourceId: query.nativeSourceId }),
    refreshNative: true,
    includeProtect: protocolKnowsHouseProtect(protocolMinor),
  });

  const nativeSource = ctx.nativeSources.find((s) => s.id === query.nativeSourceId);
  const targetIntegration = nativeSource ? moveIntegrationOfSource(nativeSource) : null;
  if (!nativeSource || !targetIntegration) {
    throw new ApiError('not_found', 'Native integration source not found.', {
      details: { code: 'native_instance_not_found' },
    });
  }
  const haSource = query.haSourceId ? ctx.haSources.find((s) => s.id === query.haSourceId) : ctx.haSources[0];
  if (!haSource) {
    throw new ApiError('bad_request', 'Home Assistant source not found.', {
      details: { code: 'no_ha_source' },
    });
  }

  const nativeDevices = ctx.nativeDevicesBySource.get(nativeSource.id) ?? [];
  const nativeDevicesByKey = new Map(nativeDevices.map((d) => [d.key, d]));
  const firstProtocol = nativeDevices.find((d) => d.identifiers?.protocol)?.identifiers?.protocol ?? null;
  const scopeInfo = integrationMoveScope({
    integration: targetIntegration,
    protocol: firstProtocol,
  });

  const effectiveScope: HouseMoveScope = scopeInfo.sharing === 'takeover' ? 'integration' : query.scope;
  const blocks: HouseMoveBlock[] = [];
  const gates = houseMoveGatesFor(services);

  if (scopeInfo.sharing === 'takeover' && !gates.houseAutomationsReady) {
    blocks.push({ code: 'house_automations_required' });
  }
  if (!(await services.newerAutomations.houseMovingReady())) blocks.push({ code: 'release_gate_closed' });

  const svc = houseServiceFor(services);
  const nativeHealth =
    nativeSource.engine === 'protect'
      ? svc.protect.health(nativeSource.id)
      : svc.native.health(nativeSource.id);
  if (nativeHealth && !nativeHealth.answering) {
    blocks.push({ code: 'native_source_not_answering' });
  }

  const matchByDeviceId = new Map(ctx.matches.map((m) => [m.deviceId, m]));
  const haDevById = new Map(ctx.haDeviceRows.map((d) => [d.id, d]));
  const capsByDeviceId = new Map<string, (typeof ctx.haCapRows)[number][]>();
  for (const c of ctx.haCapRows) {
    const list = capsByDeviceId.get(c.deviceId) ?? [];
    list.push(c);
    capsByDeviceId.set(c.deviceId, list);
  }
  const snapshot = ctx.snapshotByHaSource.get(haSource.id) ?? null;

  let targetMatchItems: HouseMoveMatchItem[] = [];
  const stayingDevices: HouseMoveStayingDevice[] = [];
  let existingMoveId: string | null = null;

  if (effectiveScope === 'device') {
    if (!query.deviceId) {
      throw new ApiError('bad_request', 'Specify a device to preview.', {
        details: { code: 'invalid_target' },
      });
    }
    const existingRow = await services.db
      .select()
      .from(houseDevices)
      .where(and(eq(houseDevices.id, query.deviceId), eq(houseDevices.houseId, house.id)));
    if (!existingRow[0] || existingRow[0].goneAt !== null) {
      throw notFound('Device');
    }
    if (existingRow[0].engine !== 'homeassistant') {
      blocks.push({
        code: 'device_already_moved',
        deviceId: existingRow[0].id,
        deviceName: existingRow[0].name,
      });
    } else {
      const m = matchByDeviceId.get(query.deviceId);
      if (!m || m.status === 'unmatched' || m.nativeSourceId !== nativeSource.id) {
        blocks.push({
          code: 'no_device_match',
          deviceId: existingRow[0].id,
          deviceName: existingRow[0].name,
        });
      } else if (m.status === 'ambiguous') {
        blocks.push({
          code: 'ambiguous_device_match',
          deviceId: existingRow[0].id,
          deviceName: existingRow[0].name,
        });
      } else {
        targetMatchItems = [m];
      }
    }
  } else if (effectiveScope === 'matched') {
    // Move all matched for one shared integration: move every unambiguously matched device on this native source
    // that isn't already mid-move, and list every other device of the same integration as staying in Home Assistant.
    const sameIntegration = ctx.matches.filter(
      (m) =>
        m.haSourceId === haSource.id && ctx.haIntegrationByDeviceId.get(m.deviceId) === targetIntegration,
    );
    for (const m of sameIntegration) {
      if (m.status === 'matched' && m.nativeSourceId === nativeSource.id && !m.activeMoveId) {
        targetMatchItems.push(m);
        continue;
      }
      let reason: HouseMoveStayingDeviceReason;
      if (m.activeMoveId) reason = 'moving';
      else if (m.status === 'matched' && m.nativeSourceId !== nativeSource.id) reason = 'other_source';
      else if (m.status === 'ambiguous') reason = 'ambiguous';
      else reason = 'unmatched';
      stayingDevices.push({ deviceId: m.deviceId, deviceName: m.deviceName, reason });
    }
    stayingDevices.sort(
      (a, b) => a.deviceName.localeCompare(b.deviceName) || a.deviceId.localeCompare(b.deviceId),
    );
    if (targetMatchItems.length === 0) {
      blocks.push({ code: 'no_devices_to_move' });
    }
  } else {
    // Take-over / whole-integration move: gather all devices matched to this native source plus any ambiguous ones.
    targetMatchItems = ctx.matches.filter(
      (m) => m.haSourceId === haSource.id && m.status === 'matched' && m.nativeSourceId === nativeSource.id,
    );
    const ambiguousForInteg = ctx.matches.filter(
      (m) => m.haSourceId === haSource.id && m.status === 'ambiguous',
    );
    for (const amb of ambiguousForInteg) {
      blocks.push({
        code: 'ambiguous_device_match',
        deviceId: amb.deviceId,
        deviceName: amb.deviceName,
      });
    }
    // The whole integration moves or none of it: a device of it Whombat can't find natively would be left behind on
    // a network Home Assistant no longer runs.
    for (const m of ctx.matches) {
      if (m.haSourceId !== haSource.id || m.status !== 'unmatched') continue;
      if (ctx.haIntegrationByDeviceId.get(m.deviceId) !== targetIntegration) continue;
      // A KNX entity without a partner stays in Home Assistant and is named in the preview; only a door, lock, gate,
      // alarm or climate control left behind stops the move (one made in Home Assistant's screens never pairs).
      if (ctx.entities.deviceIds.has(m.deviceId)) continue;
      blocks.push({ code: 'integration_device_unmatched', deviceId: m.deviceId, deviceName: m.deviceName });
    }
    if (targetMatchItems.length === 0 && ambiguousForInteg.length === 0) {
      blocks.push({ code: 'no_devices_to_move' });
    }
  }

  const roomNames = new Map(
    (
      await services.db
        .select({ id: houseRooms.id, name: houseRooms.name })
        .from(houseRooms)
        .where(eq(houseRooms.houseId, house.id))
    ).map((r) => [r.id, r.name]),
  );
  const devicePlans: HouseMoveDevicePlan[] = [];
  let ownerConfirm: HouseMoveOwnerConfirm | undefined;
  for (const item of targetMatchItems) {
    if (item.activeMoveId) {
      existingMoveId = existingMoveId ?? item.activeMoveId;
      blocks.push({
        code: 'move_already_in_progress',
        deviceId: item.deviceId,
        deviceName: item.deviceName,
      });
    }
    const devRow = haDevById.get(item.deviceId);
    const natDev = item.nativeDeviceKey ? nativeDevicesByKey.get(item.nativeDeviceKey) : undefined;
    if (!devRow || !natDev) continue;

    const haCaps = (capsByDeviceId.get(devRow.id) ?? []).sort((a, b) => a.position - b.position);
    const haEntityIds = haCaps.map((c) => c.entityId).filter((e): e is string => Boolean(e));
    if (devRow.entityId && !haEntityIds.includes(devRow.entityId)) {
      haEntityIds.unshift(devRow.entityId);
    }

    const entityPairs = ctx.entities.pairs.get(devRow.id);
    const capMatch = entityPairs
      ? { ...entityCapabilityMatch(entityPairs, haCaps), ambiguous: [], unmatchedNative: [] }
      : matchDeviceCapabilities(
          natDev.key,
          haCaps.map((c) => ({
            id: c.id,
            externalId: c.externalId,
            entityId: c.entityId,
            name: c.name,
            kind: c.kind,
            readOnly: c.readOnly,
            meta: c.meta,
          })),
          natDev.capabilities.map((c) => ({
            key: c.key,
            ...(nativeSource.engine === 'protect' ? { externalId: c.key } : {}),
            name: c.name,
            kind: c.kind,
            readOnly: c.readOnly,
            meta: c.meta,
            ...(c.haUniqueIds ? { haUniqueIds: c.haUniqueIds } : {}),
            ...(c.channel !== undefined ? { channel: c.channel } : {}),
            ...(c.registerAddress !== undefined ? { registerAddress: c.registerAddress } : {}),
          })),
        );
    const deviceBlocks: HouseMoveBlock[] = [];
    const [unclear] = capMatch.ambiguous;
    if (unclear)
      deviceBlocks.push({
        code: 'ambiguous_capability_match',
        deviceId: devRow.id,
        deviceName: devRow.name,
        ...(unclear.entityId ? { entityId: unclear.entityId } : {}),
      });
    if (item.requiresOwnerConfirm || item.proofs.some((p) => p.kind === 'owner_confirm')) {
      const coilSet = new Set<number>();
      for (const m of capMatch.matched) {
        const natCap = natDev.capabilities.find((c) => c.key === m.nativeCapabilityKey);
        const haCap = haCaps.find((c) => c.id === m.haCapabilityId);
        const coil = natCap?.registerAddress ?? extractHaCoilAddress(haCap?.meta.haUniqueId);
        if (coil !== null && coil !== undefined) coilSet.add(coil);
      }
      const sortedCoils = [...coilSet].sort((a, b) => a - b);
      // Owner confirmation must explicitly name the Home Assistant device id and native device key.
      const confirmed =
        query.confirmedHaDeviceId === devRow.id && query.confirmedNativeDeviceKey === natDev.key;
      ownerConfirm = {
        deviceId: devRow.id,
        deviceName: devRow.name,
        nativeDeviceKey: natDev.key,
        nativeDeviceName: natDev.name,
        matchedCoilCount: sortedCoils.length,
        sampleCoils: sortedCoils.slice(0, 5),
        confirmed,
      };
      if (!confirmed) {
        blocks.push({
          code: 'owner_confirmation_required',
          deviceId: devRow.id,
          deviceName: devRow.name,
        });
      }
    }
    const roomName = devRow.roomId ? (roomNames.get(devRow.roomId) ?? null) : null;
    const loosened = capMatch.matched.some((m) => {
      const cap = haCaps.find((c) => c.id === m.haCapabilityId);
      const native = natDev.capabilities.find((c) => c.key === m.nativeCapabilityKey);
      return (
        cap &&
        native &&
        movedCapability({
          dev: devRow,
          cap,
          native,
          match: m,
          roomName,
          haSourceReadOnly: haSource.readOnly,
          nativeSourceReadOnly: nativeSource.readOnly,
          targetEngine: nativeSource.engine,
        }).looser
      );
    });
    if (loosened)
      deviceBlocks.push({ code: 'move_would_loosen_access', deviceId: devRow.id, deviceName: devRow.name });

    const exposedToAppleHome = snapshot
      ? appleHomeBridgesForEntities(snapshot, haEntityIds).length > 0
      : false;
    if (exposedToAppleHome && !gates.appleHomeBridgeReady) {
      deviceBlocks.push({
        code: 'apple_home_bridge_required',
        deviceId: devRow.id,
        deviceName: devRow.name,
      });
    }

    // In Move all matched, one device's own problem puts only that device into stayingDevices (`needs_attention`)
    // instead of blocking the rest of the batch.
    if (effectiveScope === 'matched' && deviceBlocks.length > 0) {
      stayingDevices.push({ deviceId: devRow.id, deviceName: devRow.name, reason: 'needs_attention' });
      continue;
    }
    blocks.push(...deviceBlocks);

    devicePlans.push({
      deviceId: devRow.id,
      deviceName: devRow.name,
      haDeviceId: devRow.deviceExternalId,
      haExternalId: devRow.externalId,
      haEntityIds,
      nativeSourceId: nativeSource.id,
      nativeIntegration: targetIntegration,
      nativeDeviceKey: natDev.key,
      nativeDeviceName: natDev.name,
      proofs: item.proofs,
      matchedCapabilities: capMatch.matched,
      unmatchedHaCapabilities: capMatch.unmatchedHa,
      unmatchedNativeCapabilities: capMatch.unmatchedNative,
      exposedToAppleHome,
    });
  }

  const byEntity = entityPreview({
    matches: ctx.entities,
    scope: effectiveScope,
    haSource,
    integration: targetIntegration,
    devices: ctx.haDeviceRows,
    capabilities: capsByDeviceId,
    roomNames,
    plans: devicePlans,
    nativeDevicesByKey,
    haIntegrationByDeviceId: ctx.haIntegrationByDeviceId,
  });
  if (byEntity) blocks.push(...byEntity.blocks);
  blocks.push(...movedNativeBlocks(devicePlans, await movedNativeHolders(services.db, nativeSource.id)));

  let depResult = await collectDependantsForMove(services, {
    burrowId: access.burrow.id,
    houseId: house.id,
    houseClimateLimits: house.climateLimits,
    houseTempUnit: house.temperatureUnit,
    haSource,
    nativeSource,
    devicePlans,
    deviceRowsById: haDevById,
    capsByDeviceId,
    nativeDevicesByKey,
    snapshot,
    reuseRelated: options.reuseRelated ?? false,
  });
  if (effectiveScope === 'matched' && depResult.blocks.length > 0) {
    const blockedIds = new Set<string>();
    for (const b of depResult.blocks) {
      if (b.deviceId) blockedIds.add(b.deviceId);
    }
    if (blockedIds.size > 0) {
      const keptPlans: HouseMoveDevicePlan[] = [];
      for (const plan of devicePlans) {
        if (blockedIds.has(plan.deviceId)) {
          stayingDevices.push({
            deviceId: plan.deviceId,
            deviceName: plan.deviceName,
            reason: 'needs_attention',
          });
        } else {
          keptPlans.push(plan);
        }
      }
      devicePlans.length = 0;
      devicePlans.push(...keptPlans);
      depResult = await collectDependantsForMove(services, {
        burrowId: access.burrow.id,
        houseId: house.id,
        houseClimateLimits: house.climateLimits,
        houseTempUnit: house.temperatureUnit,
        haSource,
        nativeSource,
        devicePlans,
        deviceRowsById: haDevById,
        capsByDeviceId,
        nativeDevicesByKey,
        snapshot,
        reuseRelated: true,
      });
    }
  }
  const { dependants, blocks: depBlocks } = depResult;
  blocks.push(...depBlocks);
  if (effectiveScope === 'matched') {
    stayingDevices.sort(
      (a, b) => a.deviceName.localeCompare(b.deviceName) || a.deviceId.localeCompare(b.deviceId),
    );
    if (devicePlans.length === 0 && !blocks.some((b) => b.code === 'no_devices_to_move')) {
      blocks.push({ code: 'no_devices_to_move' });
    }
  }

  // NibeGW guided handover: note the gateway's previous target for rollback, tell the owner where to point NibeGW,
  // and require a verified live read before switching.
  let handover: HouseMoveGatewayHandover | undefined;
  if (
    nativeSource.nativeIntegration === 'nibe' &&
    scopeInfo.sharing === 'takeover' &&
    devicePlans.length > 0
  ) {
    let totalReadings = 0;
    let checkedReadings = 0;
    let totalSettings = 0;
    let checkedSettings = 0;
    for (const plan of devicePlans) {
      const natDev = nativeDevicesByKey.get(plan.nativeDeviceKey);
      for (const m of plan.matchedCapabilities) {
        const natCap = natDev?.capabilities.find((c) => c.key === m.nativeCapabilityKey);
        const isReading = natCap
          ? natCap.readOnly
          : m.kind === 'sensor' || m.kind === 'binary' || m.kind === 'energy';
        const state = svc.native.stateOf(nativeSource.id, {
          externalId: encodeNativeCapabilityId(plan.nativeDeviceKey, m.nativeCapabilityKey),
        });
        const live = state?.state.available === true;
        if (isReading) {
          totalReadings += 1;
          if (live) checkedReadings += 1;
        } else {
          totalSettings += 1;
          if (live) checkedSettings += 1;
        }
      }
    }
    const nativeStatus =
      nativeSource.nativeInstanceId && svc.native.connected
        ? await svc.native.status().catch(() => null)
        : null;
    const instInfo = nativeStatus?.instances.find((i) => i.id === nativeSource.nativeInstanceId);
    const gatewayHost = instInfo?.gatewayHost ?? nativeDevices[0]?.identifiers?.gatewayHost ?? null;
    const relayTarget = instInfo?.relay
      ? `${instInfo.relay.targetHost}:${instInfo.relay.targetPort}`
      : (nativeDevices[0]?.identifiers?.relayTarget ?? null);
    const liveReadVerified =
      (nativeHealth ? nativeHealth.answering : true) && (totalReadings === 0 || checkedReadings > 0);
    if (!liveReadVerified && !blocks.some((b) => b.code === 'native_source_not_answering')) {
      blocks.push({ code: 'native_source_not_answering' });
    }
    handover = {
      kind: 'nibegw',
      gatewayHost,
      boxAddress: svc.native.localAddress,
      listenPort: 9999,
      readPort: 9999,
      writePort: 10000,
      previousTarget: query.gatewayPreviousTarget?.trim() || null,
      relayTarget,
      relayReadOnly: true,
      liveReadVerified,
      checkedReadings,
      totalReadings,
      checkedSettings,
      totalSettings,
    };
    const firstPlan = devicePlans[0];
    if (firstPlan) firstPlan.handover = handover;
  }

  const preview: HouseMovePreview = {
    houseId: house.id,
    scope: effectiveScope,
    haSourceId: haSource.id,
    nativeSourceId: nativeSource.id,
    nativeIntegration: targetIntegration,
    sharing: scopeInfo.sharing,
    moveBack: scopeInfo.sharing === 'takeover' ? 'needs_home_assistant' : 'until_confirmed',
    canProceed: blocks.length === 0 && devicePlans.length > 0,
    blocks,
    devices: devicePlans,
    dependants,
    existingMoveId,
    ...(byEntity ? { entities: byEntity.entities } : {}),
    ...(effectiveScope === 'matched' ? { stayingDevices } : {}),
    ...(ownerConfirm ? { ownerConfirm } : {}),
    ...(handover ? { handover } : {}),
  };
  return options.raw ? preview : projectPreviewForProtocol(preview, protocolMinor);
}

export async function listHouseMoves(
  services: Services,
  access: BurrowAccess,
  query: { activeOnly?: boolean },
  protocolMinor?: number,
): Promise<HouseMoveListResponse> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  const house = await loadHouseId(services, access.burrow.id);
  const rows = await services.db
    .select()
    .from(houseMoves)
    .where(
      query.activeOnly
        ? and(eq(houseMoves.houseId, house.id), inArray(houseMoves.state, [...ACTIVE_MOVE_STATES]))
        : eq(houseMoves.houseId, house.id),
    )
    .orderBy(desc(houseMoves.createdAt));

  const knowsProtect = protocolKnowsHouseProtect(protocolMinor);
  const visibleRows = knowsProtect ? rows : rows.filter((r) => r.nativeIntegration !== 'unifi_protect');
  if (visibleRows.length === 0) return { houseId: house.id, moves: [] };

  const handoffRows = await services.db
    .select()
    .from(houseHaAutomationHandoffs)
    .where(
      inArray(
        houseHaAutomationHandoffs.moveId,
        visibleRows.map((r) => r.id),
      ),
    );
  const handoffsByMove = new Map<string, (typeof handoffRows)[number][]>();
  for (const h of handoffRows) {
    const list = handoffsByMove.get(h.moveId) ?? [];
    list.push(h);
    handoffsByMove.set(h.moveId, list);
  }

  return {
    houseId: house.id,
    moves: visibleRows.map((r) =>
      projectMoveRecordForProtocol(formatHouseMoveRecord(r, handoffsByMove.get(r.id) ?? []), protocolMinor),
    ),
  };
}

export async function getHouseMove(
  services: Services,
  access: BurrowAccess,
  moveId: string,
  protocolMinor?: number,
): Promise<{ move: HouseMoveRecord }> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  const house = await loadHouseId(services, access.burrow.id);
  const [row] = await services.db
    .select()
    .from(houseMoves)
    .where(and(eq(houseMoves.id, moveId), eq(houseMoves.houseId, house.id)));
  if (!row || (row.nativeIntegration === 'unifi_protect' && !protocolKnowsHouseProtect(protocolMinor))) {
    throw new ApiError('not_found', 'Move record not found.', {
      details: { code: 'move_not_found' },
    });
  }
  const handoffs = await services.db
    .select()
    .from(houseHaAutomationHandoffs)
    .where(eq(houseHaAutomationHandoffs.moveId, row.id));
  return { move: projectMoveRecordForProtocol(formatHouseMoveRecord(row, handoffs), protocolMinor) };
}

export async function prepareHouseMove(
  services: Services,
  access: BurrowAccess,
  body: HouseMovePrepareBody,
  protocolMinor?: number,
): Promise<{ move: HouseMoveRecord }> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  if (body.scope === 'matched' && !protocolKnowsHouseHeatingMoves(protocolMinor)) {
    throw new ApiError('bad_request', 'Moving all matched devices requires a newer app.', {
      details: { code: 'invalid_target' },
    });
  }
  const preview = await readHouseMovePreview(services, access, body, protocolMinor, {
    reuseRelated: true,
    raw: true,
  });
  if (!preview.canProceed) {
    const projectedBlocks = projectBlocksForProtocol(preview.blocks, protocolMinor);
    const first = projectedBlocks[0];
    const code = first?.code ?? 'move_invalid_state';
    throw new ApiError('conflict', 'This move cannot start yet.', {
      details: { code, blocks: projectedBlocks },
    });
  }

  const saved = ok(
    await services.pipeline.commit(
      houseMovePrepare,
      {
        scope: preview.scope,
        haSourceId: preview.haSourceId,
        nativeSourceId: preview.nativeSourceId,
        nativeIntegration: preview.nativeIntegration,
        sharing: preview.sharing,
        devices: preview.devices,
        dependants: preview.dependants,
      },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
  return { move: projectMoveRecordForProtocol(saved.move, protocolMinor) };
}

export async function switchHouseMove(
  services: Services,
  access: BurrowAccess,
  moveId: string,
  protocolMinor?: number,
): Promise<{ move: HouseMoveRecord }> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  const house = await loadHouseId(services, access.burrow.id);
  const [move] = await services.db
    .select()
    .from(houseMoves)
    .where(and(eq(houseMoves.id, moveId), eq(houseMoves.houseId, house.id)));
  if (!move || (move.nativeIntegration === 'unifi_protect' && !protocolKnowsHouseProtect(protocolMinor))) {
    throw new ApiError('not_found', 'Move record not found.', {
      details: { code: 'move_not_found' },
    });
  }

  await requireHouseMovingGate(services);

  // What the target engine reports for these devices now: the switch writes exactly that, as its next read would.
  // Only a read that succeeds now counts: a device switched to a source that isn't answering would go dark.
  const [nativeSource] = await services.db
    .select()
    .from(houseSources)
    .where(eq(houseSources.id, move.nativeSourceId));
  const wanted = new Set(move.plan.map((p) => p.nativeDeviceKey));
  const svc = houseServiceFor(services);
  // If a KNX move includes thermostats, carry over which HA id shape matched (`_None` -> setpoint vs `_<shift>` ->
  // shift), HA's KNX `temperature_step` / `meta.step` as the shift step in shift mode, and HA's `min_temp`/`max_temp`.
  // Fail closed: if applying these settings fails, refuse the switch so Whombat never writes with the wrong mode or step.
  if (move.nativeIntegration === 'knx' && move.state === 'prepared') {
    const [invRow, haCapRows, haSrcRow] = await Promise.all([
      services.db
        .select({ snapshot: houseInventories.snapshot })
        .from(houseInventories)
        .where(and(eq(houseInventories.houseId, house.id), eq(houseInventories.sourceId, move.haSourceId))),
      services.db
        .select()
        .from(houseCapabilities)
        .where(
          and(eq(houseCapabilities.houseId, house.id), inArray(houseCapabilities.deviceId, move.deviceIds)),
        ),
      services.db.select().from(houseSources).where(eq(houseSources.id, move.haSourceId)),
    ]);
    const uiConfigs = { ...(invRow[0]?.snapshot?.knxUiEntities ?? {}) };
    const capById = new Map(haCapRows.map((c) => [c.id, c]));
    const missingUiEntityIds: string[] = [];
    for (const plan of move.plan) {
      for (const pair of plan.matchedCapabilities) {
        if (pair.kind !== 'climate') continue;
        const haCap = capById.get(pair.haCapabilityId);
        if (
          haCap?.entityId &&
          !uiConfigs[haCap.entityId] &&
          knxHaUniqueIdShape(haCap.meta.haUniqueId).kind === 'made_in_ha_ui'
        ) {
          missingUiEntityIds.push(haCap.entityId);
        }
      }
    }
    if (missingUiEntityIds.length > 0 && haSrcRow[0]?.connectionId) {
      const [connRow] = await services.db
        .select()
        .from(catalogConnections)
        .where(eq(catalogConnections.id, haSrcRow[0].connectionId));
      if (connRow?.catalogId === 'homeassistant' && connRow.status === 'active') {
        const heldTok = await resolveHeldTokenForSource(
          services,
          access.burrow.id,
          house.id,
          move.haSourceId,
        );
        const liveConfigs = await readHaKnxUiEntityConfigs(services, connRow, {
          adminToken: heldTok.token,
          entityIds: missingUiEntityIds,
        });
        Object.assign(uiConfigs, liveConfigs);
      }
    }

    const overrides: HouseKnxSetpointShiftOverride[] = [];
    for (const plan of move.plan) {
      for (const pair of plan.matchedCapabilities) {
        if (pair.kind !== 'climate') continue;
        const haCap = capById.get(pair.haCapabilityId);
        const uiCfg = haCap?.entityId ? uiConfigs[haCap.entityId] : undefined;
        const mode = knxClimateControlModeFromHa(haCap?.meta.haUniqueId, uiCfg);
        // In shift mode, HA's KNX `temperature_step` (also exposed as `target_temp_step` / `meta.step`) is the shift
        // step (`RemoteValueSetpointShift(setpoint_shift_step=temperature_step)`). In setpoint mode, send no shift step.
        const rawStep =
          mode === 'shift' ? (uiCfg?.temperatureStep ?? haCap?.meta.step ?? undefined) : undefined;
        const step =
          rawStep !== undefined && Number.isFinite(rawStep) && rawStep > 0 && rawStep <= 5
            ? rawStep
            : undefined;
        const min = mode === 'shift' && uiCfg?.setpointShiftMin != null ? uiCfg.setpointShiftMin : undefined;
        const max = mode === 'shift' && uiCfg?.setpointShiftMax != null ? uiCfg.setpointShiftMax : undefined;
        const minTemp = uiCfg?.minTemp ?? haCap?.meta.min ?? undefined;
        const maxTemp = uiCfg?.maxTemp ?? haCap?.meta.max ?? undefined;
        if (
          mode !== null ||
          step !== undefined ||
          min !== undefined ||
          max !== undefined ||
          minTemp !== undefined ||
          maxTemp !== undefined
        ) {
          overrides.push({
            capabilityKey: pair.nativeCapabilityKey,
            ...(mode !== null ? { mode } : {}),
            ...(step !== undefined ? { step } : {}),
            ...(min !== undefined ? { min } : {}),
            ...(max !== undefined ? { max } : {}),
            ...(minTemp !== undefined ? { minTemp } : {}),
            ...(maxTemp !== undefined ? { maxTemp } : {}),
          });
        }
      }
    }
    if (overrides.length > 0) {
      if (!nativeSource?.nativeInstanceId || !svc.native.connected) {
        throw new ApiError('conflict', 'The native integration isn’t answering now: try again in a moment.', {
          details: { code: 'native_source_not_answering' },
        });
      }
      try {
        await svc.native.configureInstance(nativeSource.nativeInstanceId, {
          kind: 'knx_setpoint_shifts',
          overrides,
        });
      } catch {
        throw new ApiError(
          'conflict',
          'Could not apply KNX thermostat settings before switching: try again in a moment.',
          { details: { code: 'native_source_not_answering' } },
        );
      }
    }
  }

  let freshDevices: HouseServiceNativeDevice[] | null = null;
  if (nativeSource?.engine === 'protect') {
    freshDevices = await svc.protect.fetchMoveDevices(nativeSource.id, nativeSource.connectionId);
  } else if (nativeSource?.nativeInstanceId && svc.native.connected) {
    const fresh = await svc.native.fetchInstanceDevices(nativeSource.nativeInstanceId);
    freshDevices = fresh?.devices ?? null;
  }
  if (!freshDevices)
    throw new ApiError('conflict', 'The native integration isn’t answering now: try again in a moment.', {
      details: { code: 'native_source_not_answering' },
    });
  const nativeDevices = freshDevices
    .filter((d) => wanted.has(d.key))
    .map((d) => ({ key: d.key, name: d.name, capabilities: d.capabilities }));

  const switched = ok(
    await services.pipeline.commit(
      houseMoveSwitch,
      { moveId: move.id, nativeDevices },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
  await importMovedDevicesHistory(services, switched.move);
  return { move: projectMoveRecordForProtocol(switched.move, protocolMinor) };
}

/** Refuses a switch while the release the box would go back to can't read what a move writes. */
async function requireHouseMovingGate(services: Services): Promise<void> {
  if (await services.newerAutomations.houseMovingReady()) return;
  throw new ApiError('conflict', 'Moving devices to Whombat becomes available after the next update.', {
    details: { code: 'release_gate_closed' },
  });
}

export async function checkHouseMove(
  services: Services,
  access: BurrowAccess,
  moveId: string,
  protocolMinor?: number,
): Promise<{ move: HouseMoveRecord }> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  const house = await loadHouseId(services, access.burrow.id);
  const [move] = await services.db
    .select()
    .from(houseMoves)
    .where(and(eq(houseMoves.id, moveId), eq(houseMoves.houseId, house.id)));
  if (!move || (move.nativeIntegration === 'unifi_protect' && !protocolKnowsHouseProtect(protocolMinor))) {
    throw new ApiError('not_found', 'Move record not found.', {
      details: { code: 'move_not_found' },
    });
  }
  if (move.state !== 'switched' && move.state !== 'checked') {
    throw new ApiError('conflict', 'Check is only available after switching to Whombat.', {
      details: { code: 'move_invalid_state', state: move.state },
    });
  }

  const [nativeSource] = await services.db
    .select()
    .from(houseSources)
    .where(eq(houseSources.id, move.nativeSourceId));
  const svc = houseServiceFor(services);

  const isProtect = nativeSource?.engine === 'protect';
  if (isProtect && nativeSource) {
    await svc.protect.refresh(nativeSource.id, nativeSource.connectionId, { force: true });
  } else if (nativeSource?.nativeInstanceId && svc.native.connected) {
    await svc.native.fetchInstanceDevices(nativeSource.nativeInstanceId);
  }
  const health = isProtect ? svc.protect.health(move.nativeSourceId) : svc.native.health(move.nativeSourceId);
  const nativeAnswering = health ? health.answering : true;

  const [devRows, capRows] = await Promise.all([
    services.db
      .select()
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, house.id), inArray(houseDevices.id, move.deviceIds))),
    services.db
      .select()
      .from(houseCapabilities)
      .where(
        and(eq(houseCapabilities.houseId, house.id), inArray(houseCapabilities.deviceId, move.deviceIds)),
      ),
  ]);

  const capsByDev = new Map<string, (typeof capRows)[number][]>();
  for (const c of capRows) {
    const list = capsByDev.get(c.deviceId) ?? [];
    list.push(c);
    capsByDev.set(c.deviceId, list);
  }

  // Every moved capability has to answer through Whombat (one live reading doesn't mean the switch works); a device
  // that moved none counts its new ones.
  const deviceChecks: HouseMoveCheckResult['devices'] = devRows.map((d) => {
    const all = capsByDev.get(d.id) ?? [];
    const moved = all.filter((c) => c.originHaEntityId !== null);
    const caps = moved.length ? moved : all;
    let liveCapabilities = 0;
    let liveReadings = 0;
    let totalReadings = 0;
    let liveSettings = 0;
    let totalSettings = 0;
    let latestChanged: string | null = null;
    for (const c of caps) {
      if (c.readOnly) totalReadings += 1;
      else totalSettings += 1;
      const reading = isProtect
        ? svc.protect.stateOf(move.nativeSourceId, { externalId: c.externalId })
        : svc.native.stateOf(move.nativeSourceId, { externalId: c.externalId });
      if (reading?.state.available) {
        liveCapabilities += 1;
        if (c.readOnly) liveReadings += 1;
        else liveSettings += 1;
        if (reading.state.lastChanged && (!latestChanged || reading.state.lastChanged > latestChanged)) {
          latestChanged = reading.state.lastChanged;
        }
      }
    }
    return {
      deviceId: d.id,
      name: d.name,
      available:
        nativeAnswering && d.goneAt === null && d.missingSince === null && liveCapabilities === caps.length,
      liveCapabilities,
      totalCapabilities: caps.length,
      liveReadings,
      totalReadings,
      liveSettings,
      totalSettings,
      lastChanged: latestChanged,
    };
  });

  const checkResult: HouseMoveCheckResult = {
    checkedAt: services.clock().toISOString(),
    nativeAnswering,
    devices: deviceChecks,
  };

  const checked = ok(
    await services.pipeline.commit(
      houseMoveCheck,
      { moveId: move.id, checkResult },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
  return { move: projectMoveRecordForProtocol(checked.move, protocolMinor) };
}

export async function confirmHouseMove(
  services: Services,
  access: BurrowAccess,
  moveId: string,
  protocolMinor?: number,
): Promise<{ move: HouseMoveRecord }> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  if (!protocolKnowsHouseProtect(protocolMinor)) {
    const house = await loadHouseId(services, access.burrow.id);
    const [existing] = await services.db
      .select({ nativeIntegration: houseMoves.nativeIntegration })
      .from(houseMoves)
      .where(and(eq(houseMoves.id, moveId), eq(houseMoves.houseId, house.id)));
    if (existing?.nativeIntegration === 'unifi_protect') {
      throw new ApiError('not_found', 'Move record not found.', {
        details: { code: 'move_not_found' },
      });
    }
  }

  const confirmed = ok(
    await services.pipeline.commit(
      houseMoveConfirm,
      { moveId },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
  await importMovedDevicesHistory(services, confirmed.move);
  return { move: projectMoveRecordForProtocol(confirmed.move, protocolMinor) };
}

export async function rollbackHouseMove(
  services: Services,
  access: BurrowAccess,
  moveId: string,
  protocolMinor?: number,
): Promise<{ move: HouseMoveRecord }> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  // A take-over move goes back only once Home Assistant answers for its devices again: read it now.
  // For NibeGW, also refuse Move back while the read-only relay is still on or Whombat is still receiving gateway frames.
  const house = await loadHouseId(services, access.burrow.id);
  const [move] = await services.db
    .select()
    .from(houseMoves)
    .where(and(eq(houseMoves.id, moveId), eq(houseMoves.houseId, house.id)));
  if (move?.nativeIntegration === 'unifi_protect' && !protocolKnowsHouseProtect(protocolMinor)) {
    throw new ApiError('not_found', 'Move record not found.', {
      details: { code: 'move_not_found' },
    });
  }
  let nibeGatewayStillOnWhombat = false;
  if (
    move &&
    move.nativeIntegration === 'nibe' &&
    move.sharing === 'takeover' &&
    (move.state === 'switched' || move.state === 'checked')
  ) {
    const [nativeSource] = await services.db
      .select()
      .from(houseSources)
      .where(eq(houseSources.id, move.nativeSourceId));
    const svc = houseServiceFor(services);
    const nativeStatus =
      nativeSource?.nativeInstanceId && svc.native.connected
        ? await svc.native.status().catch(() => null)
        : null;
    const instInfo = nativeStatus?.instances.find((i) => i.id === nativeSource?.nativeInstanceId);
    const isNibeGw = move.plan.some((p) => p.handover?.kind === 'nibegw') || instInfo?.protocol === 'nibegw';
    if (isNibeGw) {
      const relayOn = Boolean(instInfo?.relay);
      const healthAnswering = svc.native.health(move.nativeSourceId)?.answering === true;
      const statusAnswering = instInfo?.answering === true;
      if (relayOn || healthAnswering || statusAnswering) {
        nibeGatewayStillOnWhombat = true;
      }
    }
  }
  const haAnsweringDeviceIds =
    move && !nibeGatewayStillOnWhombat ? await haAnsweringDeviceIdsFor(services, move) : null;
  const rolledBack = ok(
    await services.pipeline.commit(
      houseMoveRollback,
      {
        moveId,
        ...(haAnsweringDeviceIds ? { haAnsweringDeviceIds } : {}),
        ...(nibeGatewayStillOnWhombat ? { nibeGatewayStillOnWhombat: true } : {}),
      },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
  return { move: projectMoveRecordForProtocol(rolledBack.move, protocolMinor) };
}

// ---------------------------------------------------------------------------------------------------------------
// Home Assistant automation replacement hook & owner-confirmed turn-off
// ---------------------------------------------------------------------------------------------------------------

/**
 * Moves follow brought-over automations: one turned on or off moves the handoff of every move that holds Home
 * Assistant's original, so the original is offered for switching off only while its replacement runs. Returns the
 * unsubscribe.
 */
export function followHaAutomationReplacements(services: Services): () => void {
  return registerHouseHaReplacementListener(services, async (e) => {
    const input = {
      burrowId: e.burrowId,
      haAutomationEntityId: e.haEntityId,
      replacementAutomationId: e.whombatId,
    };
    if (e.on) await notifyHaAutomationReplacementOn(services, input);
    else await notifyHaAutomationReplacementOff(services, input);
  });
}

/**
 * Hook for the Home Assistant automation replacement builder: call when a Whombat automation
 * replacing Home Assistant automation `haAutomationEntityId` is switched on, so Whombat offers
 * switching off the Home Assistant automation to the owner.
 */
export async function notifyHaAutomationReplacementOn(
  services: Services,
  input: {
    burrowId: string;
    haAutomationEntityId: string;
    replacementAutomationId: string;
  },
): Promise<{ updated: number }> {
  const actorId = await smartHomePrincipal.ensure(services, input.burrowId);
  return ok(
    await services.pipeline.commit(
      houseMoveHaAutomationHandoffSet,
      {
        haAutomationEntityId: input.haAutomationEntityId,
        replacementAutomationId: input.replacementAutomationId,
        replacementOn: true,
      },
      { burrowId: input.burrowId, actorId },
    ),
  );
}

/**
 * Inverse hook: call if the Whombat replacement automation is turned off or deleted before the
 * owner switches off the Home Assistant automation, returning the handoff to `waiting_replacement`.
 */
export async function notifyHaAutomationReplacementOff(
  services: Services,
  input: {
    burrowId: string;
    haAutomationEntityId: string;
    replacementAutomationId?: string | null;
  },
): Promise<{ updated: number }> {
  const actorId = await smartHomePrincipal.ensure(services, input.burrowId);
  return ok(
    await services.pipeline.commit(
      houseMoveHaAutomationHandoffSet,
      {
        haAutomationEntityId: input.haAutomationEntityId,
        replacementAutomationId: input.replacementAutomationId ?? null,
        replacementOn: false,
      },
      { burrowId: input.burrowId, actorId },
    ),
  );
}

/** What switching a Home Assistant automation off did to a move's handoff, and how Home Assistant answered. */
export interface HaAutomationSwitchOffForMove {
  move: HouseMoveRecord;
  handoff: HouseHaAutomationHandoff;
  outcome: 'turned_off' | 'manual_required';
  haOutcome: Exclude<SwitchOffHaInHaOutcome, 'ha_unreachable'>;
}

/**
 * How Whombat switches a Home Assistant automation off while a move holds it, commit-then-act: the intent is committed
 * first (it checks, under the move's lock, that the Whombat replacement is on), then Home Assistant is called the way
 * every switch-off calls it (`switchOffHaAutomationInHa`), then what happened is committed. A call that fails before
 * Home Assistant answers leaves the intent, and the owner's next try calls again (switching off twice is the same).
 * The owner's yes is the caller's to have asked: `house.haAutomations.switchOffHa` is the one op that does.
 */
export async function switchOffHaAutomationForMove(
  services: Services,
  input: {
    burrowId: string;
    actorId: string;
    houseId: string;
    move: typeof houseMoves.$inferSelect;
    entityId: string;
  },
): Promise<HaAutomationSwitchOffForMove> {
  const { move, entityId } = input;
  const as = { burrowId: input.burrowId, actorId: input.actorId };
  const record = async (status: 'turning_off' | 'turned_off' | 'manual_required') =>
    ok(
      await services.pipeline.commit(
        houseMoveHaAutomationTurnOffRecord,
        {
          moveId: move.id,
          haAutomationEntityId: entityId,
          status,
          haContextId: null,
          turnedOffAt: status === 'turned_off' ? services.clock().toISOString() : null,
        },
        as,
      ),
    );
  const settled = async (
    haOutcome: HaAutomationSwitchOffForMove['haOutcome'],
  ): Promise<HaAutomationSwitchOffForMove> => {
    const outcome = haOutcome === 'switched_off' ? 'turned_off' : 'manual_required';
    const saved = await record(outcome);
    return { move: saved.move, handoff: saved.handoff, outcome, haOutcome };
  };

  await record('turning_off');

  const [haSrc] = await services.db.select().from(houseSources).where(eq(houseSources.id, move.haSourceId));
  const [connRow] = haSrc?.connectionId
    ? await services.db.select().from(catalogConnections).where(eq(catalogConnections.id, haSrc.connectionId))
    : [];
  if (connRow?.catalogId !== 'homeassistant' || connRow.status !== 'active') {
    throw new ApiError('bad_request', 'Home Assistant connection is unavailable.', {
      details: { code: 'source_unavailable' },
    });
  }
  const heldTok = await resolveHeldTokenForSource(services, input.burrowId, input.houseId, move.haSourceId);
  const haOutcome = await switchOffHaAutomationInHa(services, connRow, {
    adminToken: heldTok.active ? heldTok.token : null,
    haEntityId: entityId,
  });
  if (haOutcome === 'ha_unreachable') {
    throw new ApiError('bad_request', 'Home Assistant could not switch off the automation.', {
      details: { code: 'source_unavailable' },
    });
  }
  return settled(haOutcome);
}
