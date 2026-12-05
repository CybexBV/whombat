/**
 * Request orchestrators for bringing Home Assistant's automations, scripts, scenes and helpers into Whombat (owner
 * only, session minor 56). Reads translate the stored config snapshot against the house as it is now, so
 * the proposal follows devices moved, rooms renamed and people mapped since the last read. Home Assistant is only
 * talked to by `refresh` (one bounded read) and `switchOffHa` (one `automation.turn_off`), always outside the write
 * lock; every write goes through the commit pipeline.
 */
import {
  decodeHaProposalCursor,
  type HouseActionCommand,
  type HouseHaAlarmPanelBody,
  type HouseHaAlarmPanelResponse,
  type HouseHaAutomationDetailResponse,
  type HouseHaAutomationRemoveBody,
  type HouseHaAutomationRemoveResponse,
  type HouseHaAutomationSetEnabledBody,
  type HouseHaAutomationSetEnabledResponse,
  type HouseHaAutomationSwitchOffHaBody,
  type HouseHaAutomationSwitchOffHaResponse,
  type HouseHaAutomationsImportBody,
  type HouseHaAutomationsImportResponse,
  type HouseHaAutomationsReadResponse,
  type HouseHaAutomationsRefreshBody,
  type HouseHaAutomationsRefreshResponse,
  type HouseHaChangeCode,
  type HouseHaHelperCurrent,
  type HouseHaItemKind,
  type HouseHaKindFilter,
  type HouseHaPlainSummary,
  type HouseHaProposalItemDetail,
  type HouseHaProposalItemSummary,
  type HouseHaReasonCode,
  type HouseHaSourceInfo,
  type HouseHaStatusFilter,
  type HouseHaSummaryCondition,
  type HouseHaSummaryStep,
  type HouseHaSummaryTrigger,
  isImportLeftoversHelperKind,
  projectHouseHaProposal,
  projectHouseHaProposalDetail,
  usesExtendedHouseAutomationModel,
  usesImportLeftoversHouseAutomationModel,
  utf8ByteLength,
} from '@whombat/core';
import {
  HOUSE_AUTOMATIONS_EXTENDED_MINOR,
  HOUSE_IMPORT_LEFTOVERS_MINOR,
  HOUSE_WIRING_MINOR,
} from '@whombat/protocol/session';
import { and, eq, inArray, notInArray } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import { smartHomePrincipal } from '../automations/home-triggers';
import { liveDefinition } from '../automations/store';
import type { CatalogConnectionRow } from '../connections/types';
import {
  catalogConnections,
  houseHaAutomationHandoffs,
  houseHaAutomationImports,
  houseHaAutomationSnapshots,
  houseInventories,
  houseMoves,
  houseSources,
} from '../db/schema/index';
import { burrowLocale } from '../i18n/locale';
import { ApiError, notFound } from '../lib/errors';
import { ok } from '../routes/define';
import type { Services } from '../services';
import { protocolKnowsHouseAlarmMove, protocolKnowsHouseHaAutomations, requireHouseOwner } from './access';
import { knowsAlarmAutomations, refuseDisarmingForOlderApp } from './alarm-older-apps';
import {
  houseHaAutomationsImport,
  houseHaAutomationsRemove,
  houseHaAutomationsSaveSnapshot,
  houseHaAutomationsSetEnabled,
  houseHaAutomationsSwitchedOff,
} from './commands-ha-automations';
import { houseInventoryPruneTokens } from './commands-inventory';
import { houseMoveHaAutomationTurnOffRecord } from './commands-moving';
import { haAlarmPanelsOf, houseHaAlarmPanelSet } from './ha-alarm-panels';
import { adoptedAutomation } from './ha-automations-adopt';
import { importRecordOf, loadHaTranslationContext, loadImportRecords } from './ha-automations-context';
import {
  readHaAutomationConfigs,
  type SwitchOffHaInHaOutcome,
  switchOffHaAutomationInHa,
} from './ha-automations-reader';
import { haPausedError } from './ha-paused';
import {
  assertHaSourceNotPaused,
  loadActiveConnection,
  loadHouseAndHaSources,
  pickHaSource,
  resolveHeldAdminToken,
} from './inventory-reads';
import { switchOffHaAutomationForMove } from './moving';

type HaSourceRow = Awaited<ReturnType<typeof loadHouseAndHaSources>>['haSources'][number];

const NOT_KNOWN = 'Home Assistant automations';

/** One in-flight refresh per `(houseId, sourceId)`: a second press joins the first instead of reading again. */
const inFlightRefreshes = new WeakMap<Services, Map<string, Promise<HouseHaAutomationsRefreshResponse>>>();

function refreshMapFor(services: Services): Map<string, Promise<HouseHaAutomationsRefreshResponse>> {
  let map = inFlightRefreshes.get(services);
  if (!map) {
    map = new Map();
    inFlightRefreshes.set(services, map);
  }
  return map;
}

/** Whether Whombat may change things in this Home Assistant (an active connection set to Manage). */
function connectionWritable(row: CatalogConnectionRow | undefined): boolean {
  return row?.catalogId === 'homeassistant' && row.status === 'active' && row.access !== 'read';
}

async function connectionRow(
  services: Services,
  connectionId: string | null,
): Promise<CatalogConnectionRow | undefined> {
  if (!connectionId) return undefined;
  const [row] = await services.db
    .select()
    .from(catalogConnections)
    .where(eq(catalogConnections.id, connectionId));
  return row;
}

async function heldToken(services: Services, burrowId: string, houseId: string, sourceId: string) {
  const [invRow] = await services.db
    .select()
    .from(houseInventories)
    .where(and(eq(houseInventories.houseId, houseId), eq(houseInventories.sourceId, sourceId)));
  return resolveHeldAdminToken(services, burrowId, invRow);
}

async function loadSnapshotRow(services: Services, houseId: string, sourceId: string) {
  const [row] = await services.db
    .select()
    .from(houseHaAutomationSnapshots)
    .where(
      and(eq(houseHaAutomationSnapshots.houseId, houseId), eq(houseHaAutomationSnapshots.sourceId, sourceId)),
    );
  return row;
}

function downgradeReasonCode(code: HouseHaReasonCode, protocolMinor: number | undefined): HouseHaReasonCode {
  if (
    protocolMinor !== undefined &&
    protocolMinor < HOUSE_WIRING_MINOR &&
    code === 'scene_locks_not_allowed'
  ) {
    return 'scene_model_unsupported';
  }
  if (protocolMinor !== undefined && protocolMinor < HOUSE_AUTOMATIONS_EXTENDED_MINOR) {
    if (code === 'media_play_media_not_brought_over') return 'unsupported_service';
    if (code === 'unsupported_media_source') return 'unsupported_service_option';
  }
  return code;
}

function downgradeChangeCode(code: HouseHaChangeCode, protocolMinor: number | undefined): HouseHaChangeCode {
  if (protocolMinor !== undefined && protocolMinor < HOUSE_WIRING_MINOR && code === 'scene_locks_to_steps') {
    return 'scene_attribute_omitted';
  }
  if (
    protocolMinor !== undefined &&
    protocolMinor < HOUSE_IMPORT_LEFTOVERS_MINOR &&
    code === 'helper_min_length_lowered'
  ) {
    return 'helper_current_value_clamped';
  }
  return code;
}

function downgradeLeftoversTrigger(t: HouseHaSummaryTrigger): HouseHaSummaryTrigger {
  if (t.kind !== 'helper') return t;
  const idField = t.triggerId !== undefined ? { triggerId: t.triggerId } : {};
  if (
    t.change === 'select' ||
    t.change === 'text' ||
    t.change === 'datetime' ||
    t.change === 'datetime_at' ||
    t.change === 'schedule'
  ) {
    return { kind: 'event', ...idField, targetName: t.helperName };
  }
  if (t.change === 'mode') {
    const { forSeconds: _f, ...rest } = t;
    return rest;
  }
  if (t.change === 'numeric') {
    const { equals: _e, forSeconds: _f, ...rest } = t;
    return rest;
  }
  return t;
}

function downgradeLeftoversCondition(c: HouseHaSummaryCondition): HouseHaSummaryCondition {
  if (c.kind === 'logic' && c.checks !== undefined) {
    return { kind: 'logic', operator: c.operator, count: c.count };
  }
  if (c.kind === 'time' && (c.afterHelperName !== undefined || c.beforeHelperName !== undefined)) {
    return { kind: 'logic', operator: c.negated ? 'not' : 'all', count: 1 };
  }
  if (
    c.kind === 'helper' &&
    (c.check === 'select' || c.check === 'text' || c.check === 'datetime' || c.check === 'schedule')
  ) {
    return { kind: 'logic', operator: c.negated ? 'not' : 'all', count: 1 };
  }
  return c;
}

function downgradeLeftoversStep(step: HouseHaSummaryStep): HouseHaSummaryStep | null {
  switch (step.kind) {
    case 'helper': {
      const op = step.operation.op;
      if (
        op === 'number_reset' ||
        op === 'select_option' ||
        op === 'select_next' ||
        op === 'select_previous' ||
        op === 'select_first' ||
        op === 'select_last' ||
        op === 'text_set' ||
        op === 'datetime_set'
      ) {
        return null;
      }
      return step;
    }
    case 'notify':
      if (step.parts?.some((p) => p.kind === 'trigger_device')) return null;
      if (step.parts !== undefined) {
        const { parts: _p, ...rest } = step;
        return rest;
      }
      return step;
    case 'condition':
      return { ...step, conditions: step.conditions.map(downgradeLeftoversCondition) };
    case 'branch':
      return { ...step, conditions: step.conditions.map(downgradeLeftoversCondition) };
    case 'wait_for':
      return {
        ...step,
        triggers: step.triggers.map(downgradeLeftoversTrigger),
        ...(step.condition ? { condition: downgradeLeftoversCondition(step.condition) } : {}),
      };
    case 'repeat':
      return {
        ...step,
        ...(step.while ? { while: step.while.map(downgradeLeftoversCondition) } : {}),
        ...(step.until ? { until: step.until.map(downgradeLeftoversCondition) } : {}),
      };
    default:
      return step;
  }
}

function downgradeLeftoversHelperCurrent(
  hc: HouseHaHelperCurrent | null | undefined,
): HouseHaHelperCurrent | null | undefined {
  if (!hc) return hc;
  if (hc.kind === 'select') return { kind: 'state', state: hc.option.slice(0, 200) };
  if (hc.kind === 'text') return { kind: 'state', state: hc.value.slice(0, 200) };
  if (hc.kind === 'datetime') return { kind: 'state', state: (hc.value ?? '').slice(0, 200) };
  if (hc.kind === 'schedule') return { kind: 'state', state: hc.on ? 'on' : 'off' };
  return hc;
}

function downgradeLeftoversSummary(summary: HouseHaPlainSummary): HouseHaPlainSummary {
  const helperKind =
    summary.helperKind && isImportLeftoversHelperKind(summary.helperKind) ? null : summary.helperKind;
  return {
    ...summary,
    triggers: summary.triggers.map(downgradeLeftoversTrigger),
    conditions: summary.conditions.map(downgradeLeftoversCondition),
    steps: summary.steps.flatMap((step) => {
      const downgraded = downgradeLeftoversStep(step);
      return downgraded ? [downgraded] : [];
    }),
    ...(summary.helperKind !== undefined ? { helperKind } : {}),
    ...(summary.helperCurrent !== undefined
      ? { helperCurrent: downgradeLeftoversHelperCurrent(summary.helperCurrent) }
      : {}),
  };
}

function downgradeSummaryTrigger(t: HouseHaSummaryTrigger): HouseHaSummaryTrigger {
  if (t.triggerId === undefined) return t;
  const { triggerId: _id, ...rest } = t;
  return rest;
}

function downgradeSummaryCondition(c: HouseHaSummaryCondition): HouseHaSummaryCondition {
  if (c.kind === 'trigger') {
    return { kind: 'logic', operator: c.negated ? 'not' : 'all', count: 1 };
  }
  if (c.kind === 'time' && (c.months !== undefined || c.negated !== undefined)) {
    // Never drop `months` or `negated` silently: a partial time check would say the opposite or omit the season.
    return { kind: 'logic', operator: c.negated ? 'not' : 'all', count: 1 };
  }
  return c;
}

function downgradeSummaryCommand(cmd: HouseActionCommand): HouseActionCommand {
  if ((cmd.kind === 'turn_on' || cmd.kind === 'set_color') && cmd.white !== undefined) {
    const { white: _w, ...rest } = cmd;
    return rest;
  }
  if (cmd.kind === 'set_media' && cmd.source !== undefined) {
    return { kind: 'set_value', value: cmd.source };
  }
  return cmd;
}

function downgradeSummaryStep(step: HouseHaSummaryStep): HouseHaSummaryStep {
  switch (step.kind) {
    case 'capability':
      return { ...step, command: downgradeSummaryCommand(step.command) };
    case 'condition':
      return { ...step, conditions: step.conditions.map(downgradeSummaryCondition) };
    case 'branch':
      return { ...step, conditions: step.conditions.map(downgradeSummaryCondition) };
    case 'wait_for':
      return {
        ...step,
        triggers: step.triggers.map(downgradeSummaryTrigger),
        ...(step.condition ? { condition: downgradeSummaryCondition(step.condition) } : {}),
      };
    case 'repeat':
      return {
        ...step,
        ...(step.while ? { while: step.while.map(downgradeSummaryCondition) } : {}),
        ...(step.until ? { until: step.until.map(downgradeSummaryCondition) } : {}),
      };
    default:
      return step;
  }
}

function downgradeSummary(summary: HouseHaPlainSummary): HouseHaPlainSummary {
  return {
    ...summary,
    triggers: summary.triggers.map(downgradeSummaryTrigger),
    conditions: summary.conditions.map(downgradeSummaryCondition),
    steps: summary.steps.map(downgradeSummaryStep),
  };
}

/** Shapes one HA proposal list row so older apps decode it cleanly. */
export function downgradeHaProposalItemForMinor(
  item: HouseHaProposalItemSummary,
  protocolMinor: number | undefined,
): HouseHaProposalItemSummary {
  if (protocolMinor === undefined || protocolMinor >= HOUSE_IMPORT_LEFTOVERS_MINOR) return item;
  let out: HouseHaProposalItemSummary = {
    ...item,
    summary: downgradeLeftoversSummary(item.summary),
  };
  if (protocolMinor < HOUSE_WIRING_MINOR) {
    out = {
      ...out,
      topReasonCode: out.topReasonCode ? downgradeReasonCode(out.topReasonCode, protocolMinor) : null,
    };
  }
  if (protocolMinor < HOUSE_AUTOMATIONS_EXTENDED_MINOR) {
    out = { ...out, summary: downgradeSummary(out.summary) };
  }
  return out;
}

/** Shapes one HA proposal detail so older apps decode it cleanly. */
export function downgradeHaProposalDetailForMinor(
  item: HouseHaProposalItemDetail,
  protocolMinor: number | undefined,
): HouseHaProposalItemDetail {
  if (protocolMinor === undefined || protocolMinor >= HOUSE_IMPORT_LEFTOVERS_MINOR) return item;
  const belowExtended = protocolMinor < HOUSE_AUTOMATIONS_EXTENDED_MINOR;
  const program =
    item.program &&
    (belowExtended
      ? usesExtendedHouseAutomationModel(item.program)
      : usesImportLeftoversHouseAutomationModel(item.program))
      ? null
      : item.program;
  const sequence =
    item.sequence &&
    (belowExtended
      ? usesExtendedHouseAutomationModel({
          revision: 1,
          triggers: [],
          conditions: [],
          steps: item.sequence.steps,
          mode: 'ignore',
          maxRunsPerHour: 1,
        })
      : usesImportLeftoversHouseAutomationModel({
          revision: 1,
          triggers: [],
          conditions: [],
          steps: item.sequence.steps,
          mode: 'ignore',
          maxRunsPerHour: 1,
        }))
      ? null
      : item.sequence;
  const helper = item.helper && isImportLeftoversHelperKind(item.helper.definition.kind) ? null : item.helper;
  const scene =
    belowExtended && item.scene
      ? {
          ...item.scene,
          actions: item.scene.actions.map((a) => {
            const cmd = a.command;
            if ((cmd.kind === 'turn_on' || cmd.kind === 'set_color') && cmd.white !== undefined) {
              const { white: _w, ...rest } = cmd;
              return { ...a, command: rest };
            }
            return a;
          }),
        }
      : item.scene;
  return {
    ...downgradeHaProposalItemForMinor(item, protocolMinor),
    configReadable: item.configReadable,
    sourceMode: item.sourceMode,
    changes: item.changes.map((c) => ({ ...c, code: downgradeChangeCode(c.code, protocolMinor) })),
    reasons: item.reasons.map((r) => ({ ...r, code: downgradeReasonCode(r.code, protocolMinor) })),
    program,
    sequence,
    helper,
    scene,
    ...(item.scenePendingRuntimeWiring !== undefined
      ? { scenePendingRuntimeWiring: item.scenePendingRuntimeWiring }
      : {}),
  };
}

async function gate(services: Services, access: BurrowAccess, protocolMinor?: number): Promise<void> {
  if (!protocolKnowsHouseHaAutomations(protocolMinor)) throw notFound(NOT_KNOWN);
  await requireHouseOwner(services.db, access);
}

/** The proposal: every Home Assistant automation, script, scene and helper with what happens to it, paged. */
export async function readHouseHaAutomations(
  services: Services,
  access: BurrowAccess,
  query: {
    sourceId?: string;
    kind?: HouseHaKindFilter;
    status?: HouseHaStatusFilter;
    q?: string;
    cursor?: string;
    limit?: number;
  },
  protocolMinor?: number,
): Promise<HouseHaAutomationsReadResponse> {
  await gate(services, access, protocolMinor);
  if (query.cursor !== undefined && decodeHaProposalCursor(query.cursor) === null) {
    throw new ApiError('bad_request', 'Invalid page cursor.', { details: { code: 'invalid_cursor' } });
  }

  const { houseId, haSources } = await loadHouseAndHaSources(services, access.burrow.id);
  const sources: HouseHaSourceInfo[] = [];
  const tokenBySource = new Map<string, { active: boolean; expiresAt: Date | null }>();
  const snapshotBySource = new Map<string, Awaited<ReturnType<typeof loadSnapshotRow>>>();
  for (const src of haSources) {
    const [tok, conn, snap] = await Promise.all([
      heldToken(services, access.burrow.id, houseId, src.id),
      connectionRow(services, src.connectionId),
      loadSnapshotRow(services, houseId, src.id),
    ]);
    tokenBySource.set(src.id, tok);
    snapshotBySource.set(src.id, snap);
    sources.push({
      sourceId: src.id,
      name: src.name,
      connectionId: src.connectionId,
      haWritable: connectionWritable(conn),
      readAt: snap?.readAt ? snap.readAt.toISOString() : null,
      hasAdminToken: tok.active,
      adminTokenExpiresAt: tok.expiresAt ? tok.expiresAt.toISOString() : null,
    });
  }

  const empty: HouseHaAutomationsReadResponse = {
    houseId,
    sources,
    sourceId: null,
    hasRead: false,
    readAt: null,
    haVersion: null,
    readWithAdminToken: false,
    hasAdminToken: false,
    adminTokenExpiresAt: null,
    missingParts: [],
    counts: null,
    items: [],
    nextCursor: null,
    total: 0,
  };
  if (haSources.length === 0) return empty;

  const selected = query.sourceId ? haSources.find((s) => s.id === query.sourceId) : haSources[0];
  if (!selected) throw notFound('Home Assistant source');
  const snapRow = snapshotBySource.get(selected.id);
  const snapshot = snapRow?.snapshot ?? null;
  const tok = tokenBySource.get(selected.id) ?? { active: false, expiresAt: null };

  const head = {
    houseId,
    sources,
    sourceId: selected.id,
    hasRead: snapshot !== null,
    readAt: snapRow?.readAt ? snapRow.readAt.toISOString() : null,
    haVersion: snapshot?.haVersion ?? null,
    readWithAdminToken: snapshot?.readWithAdminToken ?? false,
    hasAdminToken: tok.active,
    adminTokenExpiresAt: tok.expiresAt ? tok.expiresAt.toISOString() : null,
    missingParts: snapshot?.missingParts ?? [],
    // The source's alarm panels and which of them is Whombat's alarm, for apps that can map one.
    ...(protocolKnowsHouseAlarmMove(protocolMinor)
      ? await haAlarmPanelsOf(services.db, houseId, selected.id)
      : {}),
  };
  if (!snapshot) return { ...empty, ...head };

  const [{ ctx }, imports] = await Promise.all([
    loadHaTranslationContext(services.db, access.burrow.id, services.clock().getTime()),
    loadImportRecords(services.db, houseId, selected.id),
  ]);
  const projected = projectHouseHaProposal(snapshot, ctx, imports, {
    kind: query.kind ?? 'all',
    status: query.status ?? 'all',
    q: query.q ?? null,
    cursor: query.cursor ?? null,
    limit: query.limit,
    envelopeBytes: utf8ByteLength(JSON.stringify(head)),
  });
  return {
    ...head,
    counts: projected.counts,
    items: projected.items.map((item) => downgradeHaProposalItemForMinor(item, protocolMinor)),
    nextCursor: projected.nextCursor,
    total: projected.total,
  };
}

/** One item in full: its translation, every change and every reason it stays, and whether it was brought over. */
export async function readHouseHaAutomationDetail(
  services: Services,
  access: BurrowAccess,
  query: { sourceId?: string; kind: HouseHaItemKind; haEntityId: string },
  protocolMinor?: number,
): Promise<HouseHaAutomationDetailResponse> {
  await gate(services, access, protocolMinor);
  const { houseId, haSources } = await loadHouseAndHaSources(services, access.burrow.id);
  const selected = pickHaSource(haSources, query.sourceId);
  const snapRow = await loadSnapshotRow(services, houseId, selected.id);
  const snapshot = snapRow?.snapshot ?? null;
  if (!snapRow || !snapshot) {
    throw new ApiError('bad_request', 'Read Home Assistant’s automations first.', {
      details: { code: 'not_read' },
    });
  }
  const [{ ctx }, imports, tok, conn] = await Promise.all([
    loadHaTranslationContext(services.db, access.burrow.id, services.clock().getTime()),
    loadImportRecords(services.db, houseId, selected.id),
    heldToken(services, access.burrow.id, houseId, selected.id),
    connectionRow(services, selected.connectionId),
  ]);
  const item = projectHouseHaProposalDetail(snapshot, ctx, imports, query.kind, query.haEntityId);
  if (!item) throw notFound('Home Assistant item');
  return {
    houseId,
    sourceId: selected.id,
    haWritable: connectionWritable(conn),
    readAt: snapRow.readAt ? snapRow.readAt.toISOString() : null,
    readWithAdminToken: snapshot.readWithAdminToken,
    hasAdminToken: tok.active,
    item: downgradeHaProposalDetailForMinor(item, protocolMinor),
  };
}

async function runRefresh(
  services: Services,
  access: BurrowAccess,
  houseId: string,
  selected: HaSourceRow,
): Promise<HouseHaAutomationsRefreshResponse> {
  const connRow = await loadActiveConnection(services, selected.connectionId);
  const tok = await heldToken(services, access.burrow.id, houseId, selected.id);

  // Home Assistant is read outside the burrow write lock; only the result is committed.
  const outcome = await readHaAutomationConfigs(services, connRow, { adminToken: tok.token });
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

  const saved = ok(
    await services.pipeline.commit(
      houseHaAutomationsSaveSnapshot,
      { sourceId: selected.id, snapshot: outcome.snapshot },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );

  const [{ ctx }, imports] = await Promise.all([
    loadHaTranslationContext(services.db, access.burrow.id, services.clock().getTime()),
    loadImportRecords(services.db, houseId, selected.id),
  ]);
  const { counts } = projectHouseHaProposal(outcome.snapshot, ctx, imports, { limit: 1 });
  if (!counts) throw new Error('proposal counts missing for a fresh read');

  return {
    sourceId: selected.id,
    readAt: saved.readAt,
    haVersion: outcome.snapshot.haVersion,
    readWithAdminToken: outcome.snapshot.readWithAdminToken,
    hasAdminToken: tok.active,
    adminTokenExpiresAt: tok.expiresAt ? tok.expiresAt.toISOString() : null,
    haWritable: connectionWritable(connRow),
    missingParts: outcome.snapshot.missingParts,
    counts,
  };
}

/** Reads Home Assistant's automation, script, scene and helper configs again. */
export async function refreshHouseHaAutomations(
  services: Services,
  access: BurrowAccess,
  body: HouseHaAutomationsRefreshBody,
  protocolMinor?: number,
): Promise<HouseHaAutomationsRefreshResponse> {
  await gate(services, access, protocolMinor);
  const { houseId, haSources } = await loadHouseAndHaSources(services, access.burrow.id);
  const selected = pickHaSource(haSources, body.sourceId);
  assertHaSourceNotPaused(selected);

  const inFlight = refreshMapFor(services);
  const flightKey = `${houseId}:${selected.id}`;
  const existing = inFlight.get(flightKey);
  if (existing) return existing;
  const run = runRefresh(services, access, houseId, selected).finally(() => {
    if (inFlight.get(flightKey) === run) inFlight.delete(flightKey);
  });
  inFlight.set(flightKey, run);
  return run;
}

/** Brings the owner's picks over, every automation off. */
export async function importHouseHaAutomations(
  services: Services,
  access: BurrowAccess,
  body: HouseHaAutomationsImportBody,
  protocolMinor?: number,
): Promise<HouseHaAutomationsImportResponse> {
  await gate(services, access, protocolMinor);
  const { haSources } = await loadHouseAndHaSources(services, access.burrow.id);
  const selected = pickHaSource(haSources, body.sourceId);
  return ok(
    await services.pipeline.commit(
      houseHaAutomationsImport,
      { sourceId: selected.id, items: body.items, includeDependencies: body.includeDependencies },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
}

/**
 * Says whether one of Home Assistant's alarm panels is Whombat's alarm. Brought-over automations that use the panel are
 * read again against Whombat's alarm, and the ones already running move onto it.
 */
export async function setHouseHaAlarmPanel(
  services: Services,
  access: BurrowAccess,
  body: HouseHaAlarmPanelBody,
  protocolMinor?: number,
): Promise<HouseHaAlarmPanelResponse> {
  await gate(services, access, protocolMinor);
  if (!protocolKnowsHouseAlarmMove(protocolMinor)) throw notFound(NOT_KNOWN);
  const { houseId, haSources } = await loadHouseAndHaSources(services, access.burrow.id);
  const selected = pickHaSource(haSources, body.sourceId);
  const { updated } = ok(
    await services.pipeline.commit(
      houseHaAlarmPanelSet,
      { sourceId: selected.id, entityId: body.entityId, usesWhombatAlarm: body.usesWhombatAlarm },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
  const { alarmPanels } = await haAlarmPanelsOf(services.db, houseId, selected.id);
  return { sourceId: selected.id, alarmPanels, updated };
}

async function haWritableForImport(services: Services, whombatId: string): Promise<boolean> {
  const [row] = await services.db
    .select({ sourceId: houseHaAutomationImports.sourceId })
    .from(houseHaAutomationImports)
    .where(eq(houseHaAutomationImports.id, whombatId));
  if (!row) return false;
  const [src] = await services.db
    .select({ connectionId: houseSources.connectionId })
    .from(houseSources)
    .where(eq(houseSources.id, row.sourceId));
  return connectionWritable(await connectionRow(services, src?.connectionId ?? null));
}

/** Turns a brought-over automation on or off; on says whether to offer switching Home Assistant's one off. */
export async function setHouseHaAutomationEnabled(
  services: Services,
  access: BurrowAccess,
  body: HouseHaAutomationSetEnabledBody,
  protocolMinor?: number,
): Promise<HouseHaAutomationSetEnabledResponse> {
  await gate(services, access, protocolMinor);
  if (body.enabled && !knowsAlarmAutomations(protocolMinor)) {
    // What it runs once on: the owner's version when it was adopted, else what was brought over.
    const [row] = await services.db
      .select()
      .from(houseHaAutomationImports)
      .where(
        and(
          eq(houseHaAutomationImports.id, body.whombatId),
          eq(houseHaAutomationImports.burrowId, access.burrow.id),
        ),
      );
    const adopted = row ? await adoptedAutomation(services.db, access.burrow.id, row.id) : null;
    const live = adopted ? await liveDefinition(services.db, adopted) : null;
    await refuseDisarmingForOlderApp(
      services.db,
      access.burrow.id,
      live?.house ?? row?.program ?? null,
      protocolMinor,
    );
  }
  const result = ok(
    await services.pipeline.commit(houseHaAutomationsSetEnabled, body, {
      burrowId: access.burrow.id,
      actorId: access.principal.id,
    }),
  );
  const haWritable = await haWritableForImport(services, body.whombatId);
  return {
    record: result.record,
    bothOn: result.record.bothOn,
    offerSwitchOffHa: result.record.enabled && result.record.haStillEnabled,
    haWritable,
    replacementEventEmitted: result.changed,
    nothingRunsIt:
      result.record.itemKind === 'automation' && !result.record.enabled && !result.record.haStillEnabled,
  };
}

/** The moves whose handoff for this Home Assistant automation isn't settled yet (not off, not done by hand). */
async function movesHoldingHaAutomation(services: Services, houseId: string, haEntityId: string) {
  const handoffs = await services.db
    .select({ moveId: houseHaAutomationHandoffs.moveId })
    .from(houseHaAutomationHandoffs)
    .where(
      and(
        eq(houseHaAutomationHandoffs.houseId, houseId),
        eq(houseHaAutomationHandoffs.haAutomationEntityId, haEntityId.toLowerCase()),
        notInArray(houseHaAutomationHandoffs.status, ['turned_off', 'manual_done']),
      ),
    );
  if (handoffs.length === 0) return [];
  return services.db
    .select()
    .from(houseMoves)
    .where(
      and(
        eq(houseMoves.houseId, houseId),
        inArray(
          houseMoves.id,
          handoffs.map((h) => h.moveId),
        ),
      ),
    )
    .orderBy(houseMoves.createdAt);
}

/** Refuses asking a Home Assistant paused in House, with the plain reason in the owner's language. */
async function refuseHaPaused(services: Services, burrowId: string): Promise<never> {
  throw haPausedError(await burrowLocale(services, burrowId));
}

/**
 * Asks Home Assistant to switch one original off (one `automation.turn_off`, never resent): the call behind “Switch off
 * in Home Assistant”, which Whombat also makes itself when Home Assistant turns an original back on while Whombat's
 * copy runs (`ha-automations-originals-watch.ts`).
 */
export async function switchOffOriginalInHa(
  services: Services,
  burrowId: string,
  houseId: string,
  row: { sourceId: string; haEntityId: string },
): Promise<SwitchOffHaInHaOutcome> {
  const [source] = await services.db
    .select({ connectionId: houseSources.connectionId, pausedAt: houseSources.pausedAt })
    .from(houseSources)
    .where(and(eq(houseSources.id, row.sourceId), eq(houseSources.houseId, houseId)));
  if (source?.pausedAt) await refuseHaPaused(services, burrowId);
  const conn = await connectionRow(services, source?.connectionId ?? null);
  if (conn?.catalogId !== 'homeassistant' || conn.status !== 'active') return 'ha_unreachable';
  const tok = await heldToken(services, burrowId, houseId, row.sourceId);
  return switchOffHaAutomationInHa(services, conn, { adminToken: tok.token, haEntityId: row.haEntityId });
}

/**
 * Whether Whombat's copy of a brought-over automation is still on, read again just before Home Assistant is asked to
 * switch its original off: turned off since, Home Assistant's is the one that runs.
 */
export async function replacementStillOn(
  services: Services,
  houseId: string,
  whombatId: string,
): Promise<boolean> {
  const [row] = await services.db
    .select({ enabled: houseHaAutomationImports.enabled })
    .from(houseHaAutomationImports)
    .where(and(eq(houseHaAutomationImports.id, whombatId), eq(houseHaAutomationImports.houseId, houseId)));
  return row?.enabled === true;
}

/**
 * Switches Home Assistant's original off, or records that the owner did it there. Refused while the Whombat
 * replacement is off: nothing would run the automation then.
 */
export async function switchOffHouseHaAutomationInHa(
  services: Services,
  access: BurrowAccess,
  body: HouseHaAutomationSwitchOffHaBody,
  protocolMinor?: number,
): Promise<HouseHaAutomationSwitchOffHaResponse> {
  await gate(services, access, protocolMinor);
  const { houseId, haSources } = await loadHouseAndHaSources(services, access.burrow.id);
  const [row] = await services.db
    .select()
    .from(houseHaAutomationImports)
    .where(
      and(eq(houseHaAutomationImports.id, body.whombatId), eq(houseHaAutomationImports.houseId, houseId)),
    );
  if (!row) {
    throw new ApiError('not_found', 'That brought-over item is gone.', {
      details: { code: 'import_not_found' },
    });
  }
  if (row.itemKind !== 'automation') {
    throw new ApiError('bad_request', 'Only automations are switched off in Home Assistant.', {
      details: { code: 'invalid_target' },
    });
  }
  const record = importRecordOf(row);
  const nothingRunsIt = !record.enabled && !record.haStillEnabled;
  if (!record.haStillEnabled) return { record, outcome: 'already_off', bothOn: false, nothingRunsIt };
  // Refused before Home Assistant is asked; the write below decides again, since the Whombat one can be turned off
  // while Home Assistant answers.
  if (!row.enabled) {
    throw new ApiError('conflict', 'Turn the Whombat one on first.', {
      details: { code: 'replacement_off' },
    });
  }

  const commitOff = async (how: 'switched_off' | 'manual_confirmed') =>
    ok(
      await services.pipeline.commit(
        houseHaAutomationsSwitchedOff,
        { whombatId: row.id, how },
        { burrowId: access.burrow.id, actorId: access.principal.id },
      ),
    );

  const as = { burrowId: access.burrow.id, actorId: access.principal.id };
  // A move that holds this automation keeps its own record of switching it off: the switch-off goes through the move,
  // so both say the same.
  const holds = await movesHoldingHaAutomation(services, houseId, row.haEntityId);

  if (body.confirmManual) {
    for (const move of holds) {
      await services.pipeline.commit(
        houseMoveHaAutomationTurnOffRecord,
        {
          moveId: move.id,
          haAutomationEntityId: row.haEntityId,
          status: 'manual_done',
          haContextId: null,
          turnedOffAt: services.clock().toISOString(),
        },
        as,
      );
    }
    const done = await commitOff('manual_confirmed');
    return {
      record: done.record,
      outcome: 'manual_confirmed',
      bothOn: done.record.bothOn,
      nothingRunsIt: done.nothingRunsIt,
    };
  }

  // Paused in House: Home Assistant isn't asked (the owner can still say they did it there themselves, above).
  if (haSources.some((src) => src.id === row.sourceId && src.pausedAt !== null)) {
    await refuseHaPaused(services, access.burrow.id);
  }

  // Asked again just before Home Assistant is: the Whombat one may have been turned off while this was getting ready.
  // One turned off while Home Assistant answers is caught by the write, which then says nothing runs it.
  if (!(await replacementStillOn(services, houseId, row.id))) {
    throw new ApiError('conflict', 'Turn the Whombat one on first.', {
      details: { code: 'replacement_off' },
    });
  }

  if (holds.length > 0) {
    let haOutcome: SwitchOffHaInHaOutcome = 'switched_off';
    for (const move of holds) {
      try {
        const res = await switchOffHaAutomationForMove(services, {
          ...as,
          houseId,
          move,
          entityId: row.haEntityId.toLowerCase(),
        });
        haOutcome = res.haOutcome;
      } catch (err) {
        const code =
          err instanceof ApiError ? (err.extra.details as { code?: string } | undefined)?.code : undefined;
        if (code === 'source_unavailable') haOutcome = 'ha_unreachable';
        else throw err;
      }
      if (haOutcome !== 'switched_off') break;
    }
    if (haOutcome !== 'switched_off')
      return { record, outcome: haOutcome, bothOn: record.bothOn, nothingRunsIt: false };
    const done = await commitOff('switched_off');
    return {
      record: done.record,
      outcome: 'switched_off',
      bothOn: done.record.bothOn,
      nothingRunsIt: done.nothingRunsIt,
    };
  }

  const outcome = haSources.some((s) => s.id === row.sourceId)
    ? await switchOffOriginalInHa(services, access.burrow.id, houseId, row)
    : 'ha_unreachable';
  if (outcome !== 'switched_off') return { record, outcome, bothOn: record.bothOn, nothingRunsIt: false };
  const done = await commitOff('switched_off');
  return {
    record: done.record,
    outcome: 'switched_off',
    bothOn: done.record.bothOn,
    nothingRunsIt: done.nothingRunsIt,
  };
}

/** Removes a brought-over item. */
export async function removeHouseHaAutomation(
  services: Services,
  access: BurrowAccess,
  body: HouseHaAutomationRemoveBody,
  protocolMinor?: number,
): Promise<HouseHaAutomationRemoveResponse> {
  await gate(services, access, protocolMinor);
  return ok(
    await services.pipeline.commit(houseHaAutomationsRemove, body, {
      burrowId: access.burrow.id,
      actorId: access.principal.id,
    }),
  );
}
