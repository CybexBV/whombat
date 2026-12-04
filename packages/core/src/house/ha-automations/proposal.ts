/**
 * Pure proposal projection, summary counting, filtering, detail building, and 48 KiB byte-budgeted
 * paging for `house.haAutomations.read` and `house.haAutomations.detail`.
 */
import type {
  HouseHaDependencyRef,
  HouseHaImportRecord,
  HouseHaItemKind,
  HouseHaKindFilter,
  HouseHaMigrationSnapshot,
  HouseHaProposalCounts,
  HouseHaProposalItemDetail,
  HouseHaProposalItemSummary,
  HouseHaProposalStatus,
  HouseHaProposalSummaryCounts,
  HouseHaStatusFilter,
} from '../../domain/house-ha-automations.js';
import { utf8ByteLength } from '../../text/utf8.js';
import { translateHaMigrationSnapshot } from './translator.js';
import type {
  HouseHaTranslationContext,
  TranslatedHaAutomation,
  TranslatedHaBundle,
  TranslatedHaHelper,
  TranslatedHaScene,
  TranslatedHaScript,
} from './types.js';

export const HOUSE_HA_PROPOSAL_PAGE_DEFAULT = 20;
export const HOUSE_HA_PROPOSAL_PAGE_MAX = 50;
/** Safe UTF-8 JSON byte budget for one `house.haAutomations.read` reply, well below the 64 KiB session limit. */
export const HOUSE_HA_PROPOSAL_MAX_BYTES = 48 * 1024;

export interface ProjectHaProposalQuery {
  kind?: HouseHaKindFilter;
  status?: HouseHaStatusFilter;
  q?: string | null;
  cursor?: string | null;
  limit?: number;
  envelopeBytes?: number;
}

export function encodeHaProposalCursor(offset: number): string {
  return String(offset);
}

export function decodeHaProposalCursor(cursor: string): number | null {
  if (!/^\d+$/.test(cursor)) return null;
  const n = Number.parseInt(cursor, 10);
  if (!Number.isSafeInteger(n) || n < 0) return null;
  return n;
}

function emptyCounts(): HouseHaProposalCounts {
  return {
    canMove: 0,
    canMoveWithChanges: 0,
    staysInHa: 0,
    imported: 0,
    enabled: 0,
    bothOn: 0,
    total: 0,
  };
}

function addCount(
  counts: HouseHaProposalCounts,
  status: HouseHaProposalStatus,
  imported: HouseHaImportRecord | null,
): void {
  counts.total += 1;
  if (status === 'can_move') counts.canMove += 1;
  else if (status === 'can_move_with_changes') counts.canMoveWithChanges += 1;
  else counts.staysInHa += 1;
  if (imported) {
    counts.imported += 1;
    if (imported.enabled) counts.enabled += 1;
    if (imported.bothOn) counts.bothOn += 1;
  }
}

function sumCounts(list: readonly HouseHaProposalCounts[]): HouseHaProposalCounts {
  const out = emptyCounts();
  for (const c of list) {
    out.canMove += c.canMove;
    out.canMoveWithChanges += c.canMoveWithChanges;
    out.staysInHa += c.staysInHa;
    out.imported += c.imported;
    out.enabled += c.enabled;
    out.bothOn += c.bothOn;
    out.total += c.total;
  }
  return out;
}

function importKey(kind: HouseHaItemKind, haEntityId: string): string {
  return `${kind}:${haEntityId.toLowerCase()}`;
}

function resolveDependencies(
  deps: readonly { kind: HouseHaItemKind; haEntityId: string }[],
  bundle: TranslatedHaBundle,
  importsByKey: ReadonlyMap<string, HouseHaImportRecord>,
): HouseHaDependencyRef[] {
  const out: HouseHaDependencyRef[] = [];
  const seen = new Set<string>();
  for (const dep of deps) {
    const key = importKey(dep.kind, dep.haEntityId);
    if (seen.has(key)) continue;
    seen.add(key);
    let name = dep.haEntityId;
    let status: HouseHaProposalStatus = 'stays_in_ha';
    if (dep.kind === 'helper') {
      const h = bundle.helperByEntityId.get(dep.haEntityId);
      if (h) {
        name = h.name;
        status = h.status;
      }
    } else if (dep.kind === 'script') {
      const s = bundle.scriptByEntityId.get(dep.haEntityId);
      if (s) {
        name = s.name;
        status = s.status;
      }
    } else if (dep.kind === 'scene') {
      const sc = bundle.sceneByEntityId.get(dep.haEntityId);
      if (sc) {
        name = sc.name;
        status = sc.status;
      }
    }
    out.push({
      kind: dep.kind,
      haEntityId: dep.haEntityId,
      name,
      status,
      imported: importsByKey.has(key),
    });
  }
  return out;
}

function toDetail(
  item: TranslatedHaAutomation | TranslatedHaScript | TranslatedHaScene | TranslatedHaHelper,
  bundle: TranslatedHaBundle,
  importsByKey: ReadonlyMap<string, HouseHaImportRecord>,
  runtimeSupportsScenes: boolean,
): HouseHaProposalItemDetail {
  const imp = importsByKey.get(importKey(item.kind, item.haEntityId)) ?? null;
  const topReason = item.reasons[0] ?? null;
  const dependencies =
    item.kind === 'automation' || item.kind === 'script'
      ? resolveDependencies(item.dependencies, bundle, importsByKey)
      : [];

  return {
    kind: item.kind,
    haEntityId: item.haEntityId,
    haSourceId: item.haSourceId,
    name: item.name,
    haEnabled: item.kind === 'automation' ? item.haEnabled : null,
    status: item.status,
    changeCount: item.changes.length,
    reasonCount: item.reasons.length,
    topReasonCode: topReason?.code ?? null,
    topAllowlistCode: topReason?.allowlistCode ?? null,
    summary: item.summary,
    dependencies,
    imported: imp,
    configReadable: item.kind === 'helper' ? true : item.configReadable,
    sourceMode: item.kind === 'automation' || item.kind === 'script' ? item.sourceMode : null,
    changes: item.changes,
    reasons: item.reasons,
    program: item.kind === 'automation' ? item.program : null,
    sequence: item.kind === 'script' ? item.sequence : null,
    helper:
      item.kind === 'helper' && item.definition && item.initialState
        ? {
            definition: item.definition,
            initialState: item.initialState,
            selectOptionMap: item.selectOptionMap,
          }
        : null,
    scene: item.kind === 'scene' ? item.scene : null,
    ...(item.kind === 'scene' && !runtimeSupportsScenes ? { scenePendingRuntimeWiring: true } : {}),
  };
}

function toSummary(detail: HouseHaProposalItemDetail): HouseHaProposalItemSummary {
  return {
    kind: detail.kind,
    haEntityId: detail.haEntityId,
    haSourceId: detail.haSourceId,
    name: detail.name,
    haEnabled: detail.haEnabled,
    status: detail.status,
    changeCount: detail.changeCount,
    reasonCount: detail.reasonCount,
    topReasonCode: detail.topReasonCode,
    topAllowlistCode: detail.topAllowlistCode,
    summary: {
      ...detail.summary,
      triggers: detail.summary.triggers.slice(0, 4),
      conditions: detail.summary.conditions.slice(0, 4),
      steps: detail.summary.steps.slice(0, 6),
    },
    dependencies: detail.dependencies.slice(0, 8),
    imported: detail.imported,
  };
}

function statusSortRank(status: HouseHaProposalStatus, imported: HouseHaImportRecord | null): number {
  if (imported?.bothOn) return 0;
  if (status === 'can_move') return 1;
  if (status === 'can_move_with_changes') return 2;
  return 3;
}

function kindSortRank(kind: HouseHaItemKind): number {
  if (kind === 'automation') return 0;
  if (kind === 'script') return 1;
  if (kind === 'scene') return 2;
  return 3;
}

/** Projects a full proposal list (counts + filtered, byte-budgeted page) from a stored snapshot. */
export function projectHouseHaProposal(
  snapshot: HouseHaMigrationSnapshot | null,
  ctx: HouseHaTranslationContext,
  imports: readonly HouseHaImportRecord[],
  query: ProjectHaProposalQuery = {},
): {
  bundle: TranslatedHaBundle | null;
  counts: HouseHaProposalSummaryCounts | null;
  items: HouseHaProposalItemSummary[];
  nextCursor: string | null;
  total: number;
} {
  if (!snapshot) {
    return { bundle: null, counts: null, items: [], nextCursor: null, total: 0 };
  }

  const bundle = translateHaMigrationSnapshot(snapshot, { ...ctx, existingImports: imports });
  const importsByKey = new Map<string, HouseHaImportRecord>();
  for (const imp of imports) importsByKey.set(importKey(imp.itemKind, imp.haEntityId), imp);
  const runtimeSupportsScenes = ctx.runtimeSupportsScenes ?? false;

  const autoCounts = emptyCounts();
  const scriptCounts = emptyCounts();
  const sceneCounts = emptyCounts();
  const helperCounts = emptyCounts();

  const allDetails: HouseHaProposalItemDetail[] = [];

  for (const a of bundle.automations) {
    const d = toDetail(a, bundle, importsByKey, runtimeSupportsScenes);
    addCount(autoCounts, d.status, d.imported);
    allDetails.push(d);
  }
  for (const s of bundle.scripts) {
    const d = toDetail(s, bundle, importsByKey, runtimeSupportsScenes);
    addCount(scriptCounts, d.status, d.imported);
    allDetails.push(d);
  }
  for (const sc of bundle.scenes) {
    const d = toDetail(sc, bundle, importsByKey, runtimeSupportsScenes);
    addCount(sceneCounts, d.status, d.imported);
    allDetails.push(d);
  }
  for (const h of bundle.helpers) {
    const d = toDetail(h, bundle, importsByKey, runtimeSupportsScenes);
    addCount(helperCounts, d.status, d.imported);
    allDetails.push(d);
  }

  const counts: HouseHaProposalSummaryCounts = {
    overall: sumCounts([autoCounts, scriptCounts, sceneCounts, helperCounts]),
    automations: autoCounts,
    scripts: scriptCounts,
    scenes: sceneCounts,
    helpers: helperCounts,
  };

  const kindFilter = query.kind ?? 'all';
  const statusFilter = query.status ?? 'all';
  const qLower = query.q?.trim().toLowerCase() ?? '';

  const filtered = allDetails
    .filter((d) => {
      if (kindFilter !== 'all' && d.kind !== kindFilter) return false;
      if (statusFilter === 'imported' && !d.imported) return false;
      if (statusFilter === 'both_on' && !d.imported?.bothOn) return false;
      if (
        (statusFilter === 'can_move' ||
          statusFilter === 'can_move_with_changes' ||
          statusFilter === 'stays_in_ha') &&
        d.status !== statusFilter
      ) {
        return false;
      }
      if (qLower) {
        const hay = `${d.name} ${d.haEntityId} ${d.haSourceId ?? ''}`.toLowerCase();
        if (!hay.includes(qLower)) return false;
      }
      return true;
    })
    .sort(
      (a, b) =>
        kindSortRank(a.kind) - kindSortRank(b.kind) ||
        statusSortRank(a.status, a.imported) - statusSortRank(b.status, b.imported) ||
        a.name.localeCompare(b.name) ||
        a.haEntityId.localeCompare(b.haEntityId),
    );

  const offset = query.cursor ? (decodeHaProposalCursor(query.cursor) ?? 0) : 0;
  const limit = Math.max(
    1,
    Math.min(HOUSE_HA_PROPOSAL_PAGE_MAX, query.limit ?? HOUSE_HA_PROPOSAL_PAGE_DEFAULT),
  );
  const countsBytes = utf8ByteLength(JSON.stringify(counts));
  const budget = Math.max(4096, HOUSE_HA_PROPOSAL_MAX_BYTES - (query.envelopeBytes ?? 1024) - countsBytes);

  const page: HouseHaProposalItemSummary[] = [];
  let used = 2;
  for (let i = offset; i < filtered.length && page.length < limit; i++) {
    const item = toSummary(filtered[i] as HouseHaProposalItemDetail);
    const size = utf8ByteLength(JSON.stringify(item)) + (page.length > 0 ? 1 : 0);
    if (used + size > budget && page.length > 0) break;
    page.push(item);
    used += size;
  }

  const nextOffset = offset + page.length;
  const nextCursor = nextOffset < filtered.length ? encodeHaProposalCursor(nextOffset) : null;

  return {
    bundle,
    counts,
    items: page,
    nextCursor,
    total: filtered.length,
  };
}

/** Projects the full per-item detail view for one Home Assistant automation, script, scene, or helper. */
export function projectHouseHaProposalDetail(
  snapshot: HouseHaMigrationSnapshot,
  ctx: HouseHaTranslationContext,
  imports: readonly HouseHaImportRecord[],
  kind: HouseHaItemKind,
  haEntityId: string,
): HouseHaProposalItemDetail | null {
  const bundle = translateHaMigrationSnapshot(snapshot, { ...ctx, existingImports: imports });
  const importsByKey = new Map<string, HouseHaImportRecord>();
  for (const imp of imports) importsByKey.set(importKey(imp.itemKind, imp.haEntityId), imp);
  const eid = haEntityId.trim().toLowerCase();
  const runtimeSupportsScenes = ctx.runtimeSupportsScenes ?? false;

  const found =
    kind === 'automation'
      ? bundle.automationByEntityId.get(eid)
      : kind === 'script'
        ? bundle.scriptByEntityId.get(eid)
        : kind === 'scene'
          ? bundle.sceneByEntityId.get(eid)
          : bundle.helperByEntityId.get(eid);

  if (!found) return null;
  return toDetail(found, bundle, importsByKey, runtimeSupportsScenes);
}
