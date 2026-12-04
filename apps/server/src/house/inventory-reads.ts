/**
 * Request orchestrators for the five Whombat House inventory endpoints (owner only, minor 47):
 * - `house.inventory.read` (paged, under 48 KiB UTF-8, with top summary counts and last-read metadata)
 * - `house.inventory.refresh` (reads Home Assistant over a short-lived 32 MiB socket, with or without admin token)
 * - `house.inventory.token` (validates & seals the owner's admin token for 24 hours, or drops it immediately)
 * - `house.inventory.decide` (stores or clears the owner's decision through the commit pipeline)
 * - `house.inventory.related` (reads `search/related` on demand for one device/entity, plus Whombat & Apple Home dependants)
 */
import {
  type AutomationDefinition,
  appleHomeBridgesForEntities,
  computeInventorySummary,
  decodeInventoryCursor,
  findIndirectTargetsInSnapshot,
  type HouseInventoryDecideBody,
  type HouseInventoryDecideResponse,
  type HouseInventoryDecisionRecord,
  type HouseInventoryMovedContext,
  type HouseInventoryReadResponse,
  type HouseInventoryRefreshBody,
  type HouseInventoryRefreshResponse,
  type HouseInventoryRelatedRef,
  type HouseInventoryRelatedResponse,
  type HouseInventorySection,
  type HouseInventorySourceInfo,
  type HouseInventoryStatusFilter,
  type HouseInventoryStoredSnapshot,
  type HouseInventoryTakeoverFilter,
  type HouseInventoryTokenBody,
  type HouseInventoryTokenResponse,
  type HouseInventoryWhombatAutomationRef,
  projectHouseInventory,
  resolveInventoryItemStatus,
  utf8ByteLength,
} from '@whombat/core';
import { and, eq, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import { smartHomePrincipal } from '../automations/home-triggers';
import {
  automations,
  automationVersions,
  catalogConnections,
  deviceSkills,
  houseCapabilities,
  houseDevices,
  houseHaAutomationImports,
  houseInventories,
  houseInventoryDecisions,
  houseSources,
  houses,
} from '../db/schema/index';
import { ApiError, notFound } from '../lib/errors';
import { ok } from '../routes/define';
import type { Services } from '../services';
import { protocolKnowsHouseInventory, protocolKnowsHouseMoving, requireHouseOwner } from './access';
import {
  houseInventoryDecide,
  houseInventoryPruneTokens,
  houseInventorySaveSnapshot,
  houseInventorySetToken,
} from './commands-inventory';
import { adoptedImportIds } from './ha-automations-adopt';
import {
  HOUSE_INVENTORY_TOKEN_TTL_MS,
  openInventoryAdminToken,
  readHaInventory,
  readHaRelated,
  sealInventoryAdminToken,
  verifyHaAdminToken,
} from './ha-inventory';
import { haEntitiesLeftBehind, partlyMovedKeys } from './ha-left-behind';
import { computeMoveOffersForHouse } from './moving';

const MAX_RELATED_PER_KIND = 100;

/** One in-flight refresh per `(houseId, sourceId)` so concurrent refreshes join rather than pile onto HA. */
const inFlightRefreshes = new WeakMap<Services, Map<string, Promise<HouseInventoryRefreshResponse>>>();
const refreshJoinListeners = new WeakMap<Services, (flightKey: string) => void>();

/** Tests only: notifies when a concurrent `house.inventory.refresh` joins an in-flight refresh. */
export function setInventoryRefreshJoinListenerForTest(
  services: Services,
  listener: ((flightKey: string) => void) | null,
): void {
  if (listener === null) refreshJoinListeners.delete(services);
  else refreshJoinListeners.set(services, listener);
}

function refreshMapFor(services: Services): Map<string, Promise<HouseInventoryRefreshResponse>> {
  let map = inFlightRefreshes.get(services);
  if (!map) {
    map = new Map();
    inFlightRefreshes.set(services, map);
  }
  return map;
}

interface HouseWithHaSources {
  houseId: string;
  haSources: (typeof houseSources.$inferSelect)[];
}

export async function loadHouseAndHaSources(
  services: Services,
  burrowId: string,
): Promise<HouseWithHaSources> {
  const [house] = await services.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, burrowId));
  if (!house) throw notFound('House');
  const allSources = await services.db.select().from(houseSources).where(eq(houseSources.houseId, house.id));
  // A paused Home Assistant stays listed (its saved read and decisions still count); a kept one (removed) doesn't.
  const haSources = allSources
    .filter((s) => s.engine === 'homeassistant' && s.retiredAt === null && (s.enabled || s.pausedAt !== null))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  return { houseId: house.id, haSources };
}

export function pickHaSource(
  haSources: readonly (typeof houseSources.$inferSelect)[],
  requestedSourceId?: string,
): typeof houseSources.$inferSelect {
  if (requestedSourceId) {
    const match = haSources.find((s) => s.id === requestedSourceId);
    if (!match) throw notFound('Home Assistant source');
    return match;
  }
  const first = haSources[0];
  if (!first) {
    throw new ApiError('bad_request', 'This house has no Home Assistant source.', {
      details: { code: 'no_ha_source' },
    });
  }
  return first;
}

/** Asking Home Assistant anything waits while the owner has it paused. */
export function assertHaSourceNotPaused(source: typeof houseSources.$inferSelect): void {
  if (source.pausedAt !== null) {
    throw new ApiError('conflict', 'Home Assistant is paused. Resume it to read it again.', {
      details: { code: 'source_paused' },
    });
  }
}

export async function loadActiveConnection(
  services: Services,
  connectionId: string | null,
): Promise<typeof catalogConnections.$inferSelect> {
  if (!connectionId) {
    throw new ApiError('bad_request', 'Home Assistant connection is unavailable.', {
      details: { code: 'source_unavailable' },
    });
  }
  const [row] = await services.db
    .select()
    .from(catalogConnections)
    .where(eq(catalogConnections.id, connectionId));
  if (row?.catalogId !== 'homeassistant' || row.status !== 'active') {
    throw new ApiError('bad_request', 'Home Assistant connection is unavailable.', {
      details: { code: 'source_unavailable' },
    });
  }
  return row;
}

/**
 * Checks whether `invRow`'s held admin token is active; if it has expired (`<= now`), drops it
 * through the commit pipeline immediately and returns `{ active: false, token: null, expiresAt: null }`.
 */
export async function resolveHeldAdminToken(
  services: Services,
  burrowId: string,
  invRow: typeof houseInventories.$inferSelect | undefined,
): Promise<{ active: boolean; token: string | null; expiresAt: Date | null }> {
  if (!invRow?.adminTokenEnc) {
    return { active: false, token: null, expiresAt: null };
  }
  const now = services.clock();
  if (!invRow.adminTokenExpiresAt || invRow.adminTokenExpiresAt.getTime() <= now.getTime()) {
    if (services.schemaAccess !== 'read-only') {
      const actorId = await smartHomePrincipal.ensure(services, burrowId);
      await services.pipeline
        .commit(
          houseInventoryPruneTokens,
          { before: now.toISOString(), sourceId: invRow.sourceId },
          { burrowId, actorId },
        )
        .catch(() => undefined);
    }
    return { active: false, token: null, expiresAt: null };
  }
  const unsealed = openInventoryAdminToken(
    services.custody,
    invRow.houseId,
    invRow.sourceId,
    invRow.adminTokenEnc,
  );
  if (!unsealed) {
    return { active: false, token: null, expiresAt: null };
  }
  return { active: true, token: unsealed, expiresAt: invRow.adminTokenExpiresAt };
}

async function loadMovedContext(
  services: Services,
  burrowId: string,
  houseId: string,
  sourceId?: string,
): Promise<{ moved: HouseInventoryMovedContext; deviceDescriptionNames: string[] }> {
  const activeSkills = await services.db
    .select({ name: deviceSkills.name, host: deviceSkills.host })
    .from(deviceSkills)
    .where(and(eq(deviceSkills.burrowId, burrowId), eq(deviceSkills.status, 'on')));
  const deviceDescriptionNames: string[] = [];
  for (const sk of activeSkills) {
    if (sk.name) deviceDescriptionNames.push(sk.name);
    if (sk.host) deviceDescriptionNames.push(sk.host);
  }

  const [devRows, capRows, importRows] = await Promise.all([
    services.db
      .select({
        id: houseDevices.id,
        engine: houseDevices.engine,
        deviceExternalId: houseDevices.deviceExternalId,
        entityId: houseDevices.entityId,
        originHaDeviceId: houseDevices.originHaDeviceId,
        originHaEntityIds: houseDevices.originHaEntityIds,
      })
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, houseId), isNull(houseDevices.goneAt))),
    services.db
      .select({
        deviceId: houseCapabilities.deviceId,
        entityId: houseCapabilities.entityId,
        originHaEntityId: houseCapabilities.originHaEntityId,
      })
      .from(houseCapabilities)
      .where(eq(houseCapabilities.houseId, houseId)),
    services.db
      .select({
        id: houseHaAutomationImports.id,
        itemKind: houseHaAutomationImports.itemKind,
        haEntityId: houseHaAutomationImports.haEntityId,
        enabled: houseHaAutomationImports.enabled,
        haEnabledLastSeen: houseHaAutomationImports.haEnabledLastSeen,
        haSwitchedOffAt: houseHaAutomationImports.haSwitchedOffAt,
      })
      .from(houseHaAutomationImports)
      .where(eq(houseHaAutomationImports.houseId, houseId)),
  ]);

  const engineByDeviceId = new Map<string, string>();
  const movedHaDeviceIds = new Set<string>();
  const movedEntityIds = new Set<string>();
  const whombatDeviceByHaDeviceId = new Map<string, string>();
  const whombatDeviceByEntityId = new Map<string, string>();

  for (const d of devRows) {
    engineByDeviceId.set(d.id, d.engine);
    const nonHa = d.engine !== 'homeassistant';
    for (const haDevId of [d.deviceExternalId, d.originHaDeviceId]) {
      if (!haDevId) continue;
      if (nonHa || !whombatDeviceByHaDeviceId.has(haDevId)) {
        whombatDeviceByHaDeviceId.set(haDevId, d.id);
      }
      if (nonHa) movedHaDeviceIds.add(haDevId);
    }
    // A moved device names every entity it had in Home Assistant, including ones the move left behind there: they
    // point at it, but only its capabilities (below) say which entities moved.
    const devEntityIds = [...(d.entityId ? [d.entityId] : []), ...(d.originHaEntityIds ?? [])];
    for (const eid of devEntityIds) {
      if (!eid) continue;
      if (nonHa || !whombatDeviceByEntityId.has(eid)) {
        whombatDeviceByEntityId.set(eid, d.id);
      }
    }
  }
  for (const c of capRows) {
    const eng = engineByDeviceId.get(c.deviceId);
    if (!eng) continue;
    const nonHa = eng !== 'homeassistant';
    for (const eid of [c.entityId, c.originHaEntityId]) {
      if (!eid) continue;
      if (nonHa || !whombatDeviceByEntityId.has(eid)) {
        whombatDeviceByEntityId.set(eid, c.deviceId);
      }
      if (nonHa) {
        movedEntityIds.add(eid);
      }
    }
  }

  const movedAutomationEntityIds = new Set<string>();
  const movedScriptEntityIds = new Set<string>();
  const movedSceneEntityIds = new Set<string>();
  const movedHelperEntityIds = new Set<string>();

  // Brought over counts as moved only once it became Whombat's own (and, for an automation, runs here instead).
  const adopted = await adoptedImportIds(
    services.db,
    importRows.map((r) => r.id),
  );
  for (const imp of importRows) {
    const eid = imp.haEntityId.toLowerCase();
    if (!adopted.has(imp.id)) continue;
    if (imp.itemKind === 'automation') {
      const haOff = !imp.haEnabledLastSeen || imp.haSwitchedOffAt !== null;
      if (imp.enabled && haOff) movedAutomationEntityIds.add(eid);
    } else if (imp.itemKind === 'script') {
      movedScriptEntityIds.add(eid);
    } else if (imp.itemKind === 'scene') {
      movedSceneEntityIds.add(eid);
    } else if (imp.itemKind === 'helper') {
      movedHelperEntityIds.add(eid);
    }
  }

  const partly = sourceId
    ? partlyMovedKeys(
        await haEntitiesLeftBehind(services.db, houseId, sourceId),
        await loadDecisions(services, houseId, sourceId),
      )
    : undefined;

  return {
    moved: {
      movedHaDeviceIds,
      movedEntityIds,
      whombatDeviceByHaDeviceId,
      whombatDeviceByEntityId,
      movedAutomationEntityIds,
      movedScriptEntityIds,
      movedSceneEntityIds,
      movedHelperEntityIds,
      ...(partly ? { partlyMovedKeys: partly } : {}),
    },
    deviceDescriptionNames,
  };
}

async function loadDecisions(
  services: Services,
  houseId: string,
  sourceId: string,
): Promise<HouseInventoryDecisionRecord[]> {
  const rows = await services.db
    .select()
    .from(houseInventoryDecisions)
    .where(and(eq(houseInventoryDecisions.houseId, houseId), eq(houseInventoryDecisions.sourceId, sourceId)));
  return rows.map((r) => ({
    itemKind: r.itemKind,
    itemKey: r.itemKey,
    decision: r.decision,
    note: r.note,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

/** Finds Whombat automations in `burrowId` whose trigger or `run_action` steps name any entity in `entityIds`. */
async function findDependentWhombatAutomations(
  services: Services,
  burrowId: string,
  connectionId: string | null,
  entityIds: ReadonlySet<string>,
): Promise<HouseInventoryWhombatAutomationRef[]> {
  if (entityIds.size === 0) return [];
  const autoRows = await services.db
    .select({
      id: automations.id,
      name: automations.name,
      status: automations.status,
      currentVersion: automations.currentVersion,
    })
    .from(automations)
    .where(and(eq(automations.burrowId, burrowId), isNull(automations.deletedAt)));

  if (autoRows.length === 0) return [];
  const autoIds = autoRows.map((a) => a.id);
  const verRows = await services.db
    .select({
      automationId: automationVersions.automationId,
      n: automationVersions.n,
      definition: automationVersions.definition,
    })
    .from(automationVersions)
    .where(inArray(automationVersions.automationId, autoIds));

  const defByAutoId = new Map<string, AutomationDefinition>();
  for (const a of autoRows) {
    if (a.currentVersion === null) continue;
    const match = verRows.find((v) => v.automationId === a.id && v.n === a.currentVersion);
    if (match) defByAutoId.set(a.id, match.definition);
  }

  const expectedThing = connectionId ? `connection:${connectionId}` : null;
  const out: HouseInventoryWhombatAutomationRef[] = [];

  for (const a of autoRows) {
    const def = defByAutoId.get(a.id);
    if (!def) continue;
    let references = false;

    for (const trig of def.triggers ?? []) {
      if (trig.kind === 'home_state') {
        const sameConn = !connectionId || trig.connectionId === connectionId;
        if (sameConn && entityIds.has(trig.entity.toLowerCase())) {
          references = true;
          break;
        }
      }
    }

    if (!references && Array.isArray(def.steps)) {
      for (const step of def.steps) {
        if (step.kind === 'run_action' && step.target) {
          const sameThing = !expectedThing || step.thing === expectedThing;
          if (sameThing && entityIds.has(step.target.toLowerCase())) {
            references = true;
            break;
          }
        }
      }
    }

    if (references) {
      out.push({
        automationId: a.id,
        name: a.name,
        enabled: a.status === 'published',
      });
    }
  }

  return out.sort((a, b) => a.name.localeCompare(b.name) || a.automationId.localeCompare(b.automationId));
}

// ---------------------------------------------------------------------------------------------------------------
// Endpoint handlers
// ---------------------------------------------------------------------------------------------------------------

export async function readHouseInventory(
  services: Services,
  access: BurrowAccess,
  query: {
    sourceId?: string;
    section?: HouseInventorySection;
    integrationKey?: string;
    takeover?: HouseInventoryTakeoverFilter;
    status?: HouseInventoryStatusFilter;
    q?: string;
    cursor?: string;
    limit?: number;
  },
  protocolMinor?: number,
): Promise<HouseInventoryReadResponse> {
  if (!protocolKnowsHouseInventory(protocolMinor)) throw notFound('House inventory');
  await requireHouseOwner(services.db, access);

  if (query.cursor !== undefined && decodeInventoryCursor(query.cursor) === null) {
    throw new ApiError('bad_request', 'Invalid inventory page cursor.', {
      details: { code: 'invalid_cursor' },
    });
  }

  const { houseId, haSources } = await loadHouseAndHaSources(services, access.burrow.id);
  const invRows = await services.db
    .select()
    .from(houseInventories)
    .where(eq(houseInventories.houseId, houseId));
  const invBySourceId = new Map(invRows.map((r) => [r.sourceId, r]));

  const sourcesInfo: HouseInventorySourceInfo[] = [];
  const tokenStateBySource = new Map<string, { active: boolean; expiresAt: Date | null }>();
  for (const src of haSources) {
    const inv = invBySourceId.get(src.id);
    const tok = await resolveHeldAdminToken(services, access.burrow.id, inv);
    tokenStateBySource.set(src.id, { active: tok.active, expiresAt: tok.expiresAt });
    sourcesInfo.push({
      sourceId: src.id,
      name: src.name,
      connectionId: src.connectionId,
      readAt: inv?.readAt ? inv.readAt.toISOString() : null,
      hasAdminToken: tok.active,
      adminTokenExpiresAt: tok.expiresAt ? tok.expiresAt.toISOString() : null,
    });
  }

  const section: HouseInventorySection = query.section ?? 'integrations';

  if (haSources.length === 0) {
    const { page } = projectHouseInventory(
      null,
      [],
      {
        movedHaDeviceIds: new Set(),
        movedEntityIds: new Set(),
        whombatDeviceByHaDeviceId: new Map(),
        whombatDeviceByEntityId: new Map(),
      },
      { section, integrationKey: query.integrationKey ?? null },
    );
    return {
      houseId,
      sources: [],
      sourceId: null,
      hasRead: false,
      readAt: null,
      haVersion: null,
      readWithAdminToken: false,
      hasAdminToken: false,
      adminTokenExpiresAt: null,
      missingParts: [],
      summary: null,
      page,
    };
  }

  const selected = query.sourceId ? haSources.find((s) => s.id === query.sourceId) : haSources[0];
  if (!selected) throw notFound('Home Assistant source');

  const inv = invBySourceId.get(selected.id);
  const tokState = tokenStateBySource.get(selected.id) ?? { active: false, expiresAt: null };
  const snapshot: HouseInventoryStoredSnapshot | null = inv?.snapshot ?? null;

  const [{ moved }, decisions] = await Promise.all([
    loadMovedContext(services, access.burrow.id, houseId, selected.id),
    loadDecisions(services, houseId, selected.id),
  ]);

  const envelopeBytes = utf8ByteLength(
    JSON.stringify({
      houseId,
      sources: sourcesInfo,
      sourceId: selected.id,
      hasRead: snapshot !== null,
      readAt: inv?.readAt ? inv.readAt.toISOString() : null,
      haVersion: snapshot?.haVersion ?? null,
      readWithAdminToken: snapshot?.readWithAdminToken ?? false,
      hasAdminToken: tokState.active,
      adminTokenExpiresAt: tokState.expiresAt ? tokState.expiresAt.toISOString() : null,
      missingParts: snapshot?.missingParts ?? [],
    }),
  );

  const { summary, page } = projectHouseInventory(snapshot, decisions, moved, {
    section,
    integrationKey: query.integrationKey ?? null,
    takeover: query.takeover ?? 'all',
    status: query.status ?? 'all',
    q: query.q ?? null,
    cursor: query.cursor ?? null,
    limit: query.limit,
    envelopeBytes,
  });

  if (
    protocolKnowsHouseMoving(protocolMinor) &&
    (page.section === 'devices' || page.section === 'integrations')
  ) {
    const offers = await computeMoveOffersForHouse(services, houseId);
    const attachOffer = (d: {
      moved: boolean;
      whombatDeviceId: string | null;
      haDeviceId: string | null;
      moveOffer?: import('@whombat/core').HouseDeviceMoveOffer | null;
    }) => {
      if (d.moved) return;
      const offer =
        (d.whombatDeviceId ? offers.byDeviceId.get(d.whombatDeviceId) : undefined) ??
        (d.haDeviceId ? offers.byHaDeviceId.get(d.haDeviceId) : undefined) ??
        null;
      if (offer) d.moveOffer = offer;
    };
    if (page.section === 'devices') {
      for (const d of page.devices) attachOffer(d);
    } else if (page.section === 'integrations') {
      for (const integ of page.integrations) {
        for (const d of integ.devices) attachOffer(d);
      }
    }
  }

  return {
    houseId,
    sources: sourcesInfo,
    sourceId: selected.id,
    hasRead: snapshot !== null,
    readAt: inv?.readAt ? inv.readAt.toISOString() : null,
    haVersion: snapshot?.haVersion ?? null,
    readWithAdminToken: snapshot?.readWithAdminToken ?? false,
    hasAdminToken: tokState.active,
    adminTokenExpiresAt: tokState.expiresAt ? tokState.expiresAt.toISOString() : null,
    missingParts: snapshot?.missingParts ?? [],
    summary,
    page,
  };
}

async function runHouseInventoryRefresh(
  services: Services,
  access: BurrowAccess,
  houseId: string,
  selected: typeof houseSources.$inferSelect,
): Promise<HouseInventoryRefreshResponse> {
  assertHaSourceNotPaused(selected);
  const connRow = await loadActiveConnection(services, selected.connectionId);

  const [invRow] = await services.db
    .select()
    .from(houseInventories)
    .where(and(eq(houseInventories.houseId, houseId), eq(houseInventories.sourceId, selected.id)));

  const tok = await resolveHeldAdminToken(services, access.burrow.id, invRow);
  const { moved, deviceDescriptionNames } = await loadMovedContext(
    services,
    access.burrow.id,
    houseId,
    selected.id,
  );

  // Read Home Assistant outside the burrow write lock on a short-lived 32 MiB socket.
  const outcome = await readHaInventory(services, connRow, {
    adminToken: tok.token,
    deviceDescriptionNames,
    previousSnapshot: invRow?.snapshot ?? null,
  });

  if (!outcome.ok) {
    if (outcome.reason === 'admin_token_rejected') {
      // Drop the rejected token immediately so subsequent reads fall back cleanly.
      const actorId = await smartHomePrincipal.ensure(services, access.burrow.id);
      await services.pipeline
        .commit(houseInventoryPruneTokens, { sourceId: selected.id }, { burrowId: access.burrow.id, actorId })
        .catch(() => undefined);
      throw new ApiError('bad_request', 'Home Assistant refused the admin token.', {
        details: { code: 'admin_token_rejected' },
      });
    }
    throw new ApiError('bad_request', 'Home Assistant could not be reached.', {
      details: { code: 'source_unavailable' },
    });
  }

  const saved = ok(
    await services.pipeline.commit(
      houseInventorySaveSnapshot,
      { sourceId: selected.id, snapshot: outcome.snapshot },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );

  const decisions = await loadDecisions(services, houseId, selected.id);
  const summary = computeInventorySummary(outcome.snapshot, decisions, moved);

  return {
    sourceId: selected.id,
    readAt: saved.readAt,
    haVersion: outcome.snapshot.haVersion,
    readWithAdminToken: outcome.snapshot.readWithAdminToken,
    hasAdminToken: tok.active,
    adminTokenExpiresAt: tok.expiresAt ? tok.expiresAt.toISOString() : null,
    missingParts: outcome.snapshot.missingParts,
    summary,
  };
}

export async function refreshHouseInventory(
  services: Services,
  access: BurrowAccess,
  body: HouseInventoryRefreshBody,
  protocolMinor?: number,
): Promise<HouseInventoryRefreshResponse> {
  if (!protocolKnowsHouseInventory(protocolMinor)) throw notFound('House inventory');
  await requireHouseOwner(services.db, access);

  const { houseId, haSources } = await loadHouseAndHaSources(services, access.burrow.id);
  const selected = pickHaSource(haSources, body.sourceId);

  const inFlight = refreshMapFor(services);
  const flightKey = `${houseId}:${selected.id}`;
  const existing = inFlight.get(flightKey);
  if (existing) {
    refreshJoinListeners.get(services)?.(flightKey);
    return existing;
  }

  const run = runHouseInventoryRefresh(services, access, houseId, selected).finally(() => {
    if (inFlight.get(flightKey) === run) {
      inFlight.delete(flightKey);
    }
  });
  inFlight.set(flightKey, run);
  return run;
}

export async function setHouseInventoryToken(
  services: Services,
  access: BurrowAccess,
  body: HouseInventoryTokenBody,
  protocolMinor?: number,
): Promise<HouseInventoryTokenResponse> {
  if (!protocolKnowsHouseInventory(protocolMinor)) throw notFound('House inventory');
  await requireHouseOwner(services.db, access);

  const { houseId, haSources } = await loadHouseAndHaSources(services, access.burrow.id);
  const selected = pickHaSource(haSources, body.sourceId);

  if (body.token === null) {
    return ok(
      await services.pipeline.commit(
        houseInventorySetToken,
        { sourceId: selected.id, adminTokenEnc: null, adminTokenExpiresAt: null },
        { burrowId: access.burrow.id, actorId: access.principal.id },
      ),
    );
  }

  assertHaSourceNotPaused(selected);
  const connRow = await loadActiveConnection(services, selected.connectionId);
  const check = await verifyHaAdminToken(services, connRow, body.token);
  if (check.status === 'rejected') {
    throw new ApiError('bad_request', 'Home Assistant refused that token.', {
      details: { code: 'admin_token_rejected' },
    });
  }
  if (check.status === 'not_admin') {
    throw new ApiError('bad_request', 'That Home Assistant user is not an administrator.', {
      details: { code: 'admin_token_not_admin' },
    });
  }
  if (check.status === 'unreachable') {
    throw new ApiError('bad_request', 'Home Assistant could not be reached.', {
      details: { code: 'source_unavailable' },
    });
  }

  const sealed = sealInventoryAdminToken(services.custody, houseId, selected.id, body.token);
  const expiresAt = new Date(services.clock().getTime() + HOUSE_INVENTORY_TOKEN_TTL_MS);

  return ok(
    await services.pipeline.commit(
      houseInventorySetToken,
      {
        sourceId: selected.id,
        adminTokenEnc: sealed,
        adminTokenExpiresAt: expiresAt.toISOString(),
      },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
}

export async function decideHouseInventory(
  services: Services,
  access: BurrowAccess,
  body: HouseInventoryDecideBody,
  protocolMinor?: number,
): Promise<HouseInventoryDecideResponse> {
  if (!protocolKnowsHouseInventory(protocolMinor)) throw notFound('House inventory');
  await requireHouseOwner(services.db, access);

  const { houseId, haSources } = await loadHouseAndHaSources(services, access.burrow.id);
  const selected = pickHaSource(haSources, body.sourceId);

  const saved = ok(
    await services.pipeline.commit(
      houseInventoryDecide,
      {
        sourceId: selected.id,
        itemKind: body.itemKind,
        itemKey: body.itemKey,
        decision: body.decision,
        note: body.note,
      },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );

  const [[invRow], decisions, { moved }] = await Promise.all([
    services.db
      .select({ snapshot: houseInventories.snapshot })
      .from(houseInventories)
      .where(and(eq(houseInventories.houseId, houseId), eq(houseInventories.sourceId, selected.id))),
    loadDecisions(services, houseId, selected.id),
    loadMovedContext(services, access.burrow.id, houseId, selected.id),
  ]);

  const snapshot = invRow?.snapshot ?? null;
  const status = resolveInventoryItemStatus(snapshot, decisions, moved, saved.itemKind, saved.itemKey);
  const summary = snapshot ? computeInventorySummary(snapshot, decisions, moved) : null;

  return {
    sourceId: saved.sourceId,
    itemKind: saved.itemKind,
    itemKey: saved.itemKey,
    decision: saved.decision,
    note: saved.note,
    status,
    summary,
  };
}

export async function readHouseInventoryRelated(
  services: Services,
  access: BurrowAccess,
  query: {
    sourceId?: string;
    haDeviceId?: string;
    entityId?: string;
  },
  protocolMinor?: number,
): Promise<HouseInventoryRelatedResponse> {
  if (!protocolKnowsHouseInventory(protocolMinor)) throw notFound('House inventory');
  await requireHouseOwner(services.db, access);

  const haDeviceId = query.haDeviceId?.trim() || undefined;
  const entityId = query.entityId?.trim() || undefined;
  if (!haDeviceId && !entityId) {
    throw new ApiError('bad_request', 'Specify a device or entity to inspect.', {
      details: { code: 'invalid_target' },
    });
  }

  const { houseId, haSources } = await loadHouseAndHaSources(services, access.burrow.id);
  const selected = pickHaSource(haSources, query.sourceId);
  assertHaSourceNotPaused(selected);
  const connRow = await loadActiveConnection(services, selected.connectionId);

  const [invRow] = await services.db
    .select()
    .from(houseInventories)
    .where(and(eq(houseInventories.houseId, houseId), eq(houseInventories.sourceId, selected.id)));

  const tok = await resolveHeldAdminToken(services, access.burrow.id, invRow);
  const targetKind: 'device' | 'entity' = haDeviceId ? 'device' : 'entity';
  const targetId = haDeviceId ?? entityId ?? '';

  const outcome = await readHaRelated(services, connRow, {
    adminToken: tok.token,
    itemType: targetKind,
    itemId: targetId,
  });

  if (!outcome.ok) {
    if (outcome.reason === 'admin_token_rejected') {
      const actorId = await smartHomePrincipal.ensure(services, access.burrow.id);
      await services.pipeline
        .commit(houseInventoryPruneTokens, { sourceId: selected.id }, { burrowId: access.burrow.id, actorId })
        .catch(() => undefined);
      throw new ApiError('bad_request', 'Home Assistant refused the admin token.', {
        details: { code: 'admin_token_rejected' },
      });
    }
    throw new ApiError('bad_request', 'Home Assistant could not be reached.', {
      details: { code: 'source_unavailable' },
    });
  }

  const snapshot = invRow?.snapshot ?? null;

  // Resolve target name and its entity ids from the stored snapshot for Whombat + Apple Home cross-checks.
  let targetName = targetId;
  const deviceEntityIds = new Set<string>();
  if (entityId) deviceEntityIds.add(entityId.toLowerCase());

  const autoNames = new Map<string, string>();
  const scriptNames = new Map<string, string>();
  const sceneNames = new Map<string, string>();
  const entryNames = new Map<string, string>();
  const entityNames = new Map<string, string>(Object.entries(snapshot?.entityNames ?? {}));
  const areaNames = new Map<string, string>(Object.entries(snapshot?.areaNames ?? {}));

  if (snapshot) {
    for (const a of snapshot.automations) autoNames.set(a.entityId, a.alias);
    for (const s of snapshot.scripts) scriptNames.set(s.entityId, s.alias);
    for (const sc of snapshot.scenes) sceneNames.set(sc.entityId, sc.name);
    for (const integ of snapshot.integrations) {
      if (integ.entryId) entryNames.set(integ.entryId, integ.title);
      for (const dev of integ.devices) {
        if (haDeviceId && dev.haDeviceId === haDeviceId) {
          targetName = dev.name;
          for (const eid of dev.entityIds) deviceEntityIds.add(eid.toLowerCase());
        } else if (!haDeviceId && entityId && dev.primaryEntityId === entityId) {
          targetName = dev.name;
        }
      }
    }
    for (const br of snapshot.appleHomeBridges) entryNames.set(br.entryId, br.title);
    if (!haDeviceId && entityId && targetName === targetId) {
      targetName = entityNames.get(entityId) ?? entityId;
    }
  }
  // Also absorb entities returned by `search/related` itself for the device.
  for (const eid of outcome.related.entity ?? []) {
    deviceEntityIds.add(eid.toLowerCase());
  }

  const mapRefs = (
    ids: readonly string[] | undefined,
    lookup: ReadonlyMap<string, string>,
  ): HouseInventoryRelatedRef[] => {
    const out: HouseInventoryRelatedRef[] = [];
    const seen = new Set<string>();
    for (const id of ids ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name: (lookup.get(id) ?? entityNames.get(id) ?? id).slice(0, 160) });
      if (out.length >= MAX_RELATED_PER_KIND) break;
    }
    return out.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  };

  const whombatAutomations = await findDependentWhombatAutomations(
    services,
    access.burrow.id,
    selected.connectionId,
    deviceEntityIds,
  );
  const appleHomeBridges = snapshot ? appleHomeBridgesForEntities(snapshot, [...deviceEntityIds]) : [];
  const indirect = snapshot
    ? findIndirectTargetsInSnapshot(snapshot, {
        haDeviceId,
        entityIds: [...deviceEntityIds],
        relatedAreaIds: outcome.related.area,
      })
    : { automations: [], scripts: [], scenes: [] };

  return {
    sourceId: selected.id,
    targetKind,
    targetId,
    targetName: targetName.slice(0, 160),
    haAccessDenied: outcome.accessDenied,
    automations: mapRefs([...(outcome.related.automation ?? []), ...indirect.automations], autoNames),
    scripts: mapRefs([...(outcome.related.script ?? []), ...indirect.scripts], scriptNames),
    scenes: mapRefs([...(outcome.related.scene ?? []), ...indirect.scenes], sceneNames),
    groups: mapRefs(outcome.related.group, entityNames),
    areas: mapRefs(outcome.related.area, areaNames),
    configEntries: mapRefs(outcome.related.config_entry, entryNames),
    whombatAutomations,
    appleHomeBridges,
  };
}

/** Housekeeping sweep: drops every expired inventory admin token across all burrows through the commit pipeline. */
export async function pruneExpiredInventoryTokens(
  services: Services,
  before: Date = services.clock(),
): Promise<number> {
  if (services.schemaAccess === 'read-only') return 0;
  const expired = await services.db
    .selectDistinct({ burrowId: houseInventories.burrowId })
    .from(houseInventories)
    .where(and(isNotNull(houseInventories.adminTokenEnc), lte(houseInventories.adminTokenExpiresAt, before)));
  let total = 0;
  for (const row of expired) {
    const actorId = await smartHomePrincipal.ensure(services, row.burrowId);
    const res = await services.pipeline.commit(
      houseInventoryPruneTokens,
      { before: before.toISOString() },
      { burrowId: row.burrowId, actorId },
    );
    if (res.status === 'ok') total += res.result.cleared;
  }
  return total;
}

/** At most this many of Home Assistant's HomeKit Bridges are offered as a start for Whombat's Apple Home. */
const APPLE_HOME_HA_BRIDGES_MAX = 20;

/**
 * Home Assistant's own HomeKit Bridges for a burrow, from the stored inventory reads, each with the entity ids it shows
 * in Apple Home: the entities the read named and the house's own capabilities of that source, matched against the
 * bridge's filter (or its sample when the filter couldn't be read). Null when no inventory read is stored.
 */
export async function readHaAppleHomeBridges(
  services: Services,
  burrowId: string,
): Promise<{ id: string; name: string; entityIds: string[] }[] | null> {
  const [house] = await services.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, burrowId));
  if (!house) return null;
  const rows = await services.db
    .select({ sourceId: houseInventories.sourceId, snapshot: houseInventories.snapshot })
    .from(houseInventories)
    .innerJoin(houseSources, eq(houseSources.id, houseInventories.sourceId))
    .where(
      and(
        eq(houseInventories.houseId, house.id),
        eq(houseSources.engine, 'homeassistant'),
        eq(houseSources.enabled, true),
        isNotNull(houseInventories.snapshot),
      ),
    );
  const read = rows.filter(
    (r): r is { sourceId: string; snapshot: HouseInventoryStoredSnapshot } => !!r.snapshot,
  );
  if (read.length === 0) return null;

  const capRows = await services.db
    .select({ sourceId: houseDevices.sourceId, entityId: houseCapabilities.entityId })
    .from(houseCapabilities)
    .innerJoin(houseDevices, eq(houseDevices.id, houseCapabilities.deviceId))
    .where(
      and(
        eq(houseCapabilities.houseId, house.id),
        inArray(
          houseDevices.sourceId,
          read.map((r) => r.sourceId),
        ),
        isNotNull(houseCapabilities.entityId),
      ),
    );

  const out: { id: string; name: string; entityIds: string[] }[] = [];
  for (const { sourceId, snapshot } of read) {
    const known = new Set<string>(Object.keys(snapshot.entityNames));
    for (const bridge of snapshot.appleHomeBridges) for (const eid of bridge.sampleEntities) known.add(eid);
    for (const c of capRows) if (c.sourceId === sourceId && c.entityId) known.add(c.entityId);

    const byBridge = new Map<string, { id: string; name: string; entityIds: string[] }>();
    for (const eid of known) {
      for (const ref of appleHomeBridgesForEntities(snapshot, [eid])) {
        let entry = byBridge.get(ref.id);
        if (!entry) {
          entry = { id: ref.id, name: ref.name, entityIds: [] };
          byBridge.set(ref.id, entry);
        }
        entry.entityIds.push(eid);
      }
    }
    for (const entry of byBridge.values()) {
      if (out.length >= APPLE_HOME_HA_BRIDGES_MAX) break;
      out.push(entry);
    }
  }
  return out;
}
