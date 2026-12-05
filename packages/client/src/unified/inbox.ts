import { burrowAccentOf, burrowIsolationRisk, type NeedsYouItem, needsYouGroupOf } from '@whombat/core';
import { unifiedWords } from './purpose';
import type {
  OfflineWhombatNotice,
  UnifiedFilterChip,
  UnifiedInboxRow,
  WhombatBadge,
  WhombatPoolSnapshot,
} from './types';

const SEVERITY_RANK: Record<NeedsYouItem['severity'], number> = {
  bad: 0,
  warn: 1,
  info: 2,
};

function isActionable(item: NeedsYouItem): boolean {
  const group = item.group ?? needsYouGroupOf(item);
  if (group === 'you') return true;
  return (
    item.kind === 'approval' || item.kind === 'question' || item.actions.some((a) => a.kind === 'approve')
  );
}

function itemTimestamp(item: NeedsYouItem): number {
  const parsed = Date.parse(item.at);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function badgeOfSnapshot(box: WhombatPoolSnapshot): WhombatBadge {
  return {
    device: box.device,
    name: box.name,
    burrowSlug: box.burrowSlug,
    purpose: box.purpose,
    accent: burrowAccentOf({ purpose: box.purpose, accent: box.accent }),
    isolationRisk: burrowIsolationRisk({ purpose: box.purpose }),
    host: box.host,
  };
}

export interface UnifiedInboxModel {
  rows: UnifiedInboxRow[];
  totalCount: number;
  chips: UnifiedFilterChip[];
  offlineBoxes: OfflineWhombatNotice[];
  offlineBannerText: string | null;
  emptyText: string;
}

/**
 * Merges `Needs you` items across every Whombat in the session pool into a single prioritized Unified Inbox.
 * Approvals and direct decisions appear before heads-ups; production Whombats (Helpdesk, Finance) carry an
 * explicit `productionCaution` flag so the UI highlights extra care before approving.
 */
export function buildUnifiedInbox(
  boxes: readonly WhombatPoolSnapshot[],
  options: { filterDeviceId?: string | null; locale?: string | null } = {},
): UnifiedInboxModel {
  const filter = options.filterDeviceId ?? null;
  const w = unifiedWords(options.locale);

  const allRows: UnifiedInboxRow[] = [];
  const countByDevice = new Map<string, number>();

  for (const box of boxes) {
    const badge = badgeOfSnapshot(box);
    const items = box.needsYou.filter((item) => {
      const group = item.group ?? needsYouGroupOf(item);
      return group !== 'quiet';
    });
    countByDevice.set(box.device, items.length);
    for (const item of items) {
      allRows.push({
        key: `${box.device}:${item.id}`,
        whombat: badge,
        item,
        actionable: isActionable(item),
        productionCaution: badge.isolationRisk === 'production',
      });
    }
  }

  allRows.sort((a, b) => {
    if (a.actionable !== b.actionable) return a.actionable ? -1 : 1;
    const sevDiff = SEVERITY_RANK[a.item.severity] - SEVERITY_RANK[b.item.severity];
    if (sevDiff !== 0) return sevDiff;
    if (a.productionCaution !== b.productionCaution) return a.productionCaution ? -1 : 1;
    return itemTimestamp(b.item) - itemTimestamp(a.item);
  });

  const rows = filter ? allRows.filter((r) => r.whombat.device === filter) : allRows;

  const chips: UnifiedFilterChip[] = [
    {
      device: null,
      label: w.inbox.filterAll,
      count: allRows.length,
      purpose: null,
      accent: null,
      status: null,
      selected: filter === null,
    },
    ...boxes.map((box) => ({
      device: box.device,
      label: box.name,
      count: countByDevice.get(box.device) ?? 0,
      purpose: box.purpose,
      accent: burrowAccentOf({ purpose: box.purpose, accent: box.accent }),
      status: box.status,
      selected: filter === box.device,
    })),
  ];

  const offlineBoxes: OfflineWhombatNotice[] = boxes
    .filter(
      (b): b is WhombatPoolSnapshot & { status: OfflineWhombatNotice['status'] } =>
        b.status === 'offline' || b.status === 'updating' || b.status === 'error',
    )
    .map((b) => ({ device: b.device, name: b.name, status: b.status }));

  const filteredBox = filter ? boxes.find((b) => b.device === filter) : null;
  const emptyText = filteredBox ? w.inbox.emptyFiltered(filteredBox.name) : w.inbox.emptyAll;

  return {
    rows,
    totalCount: allRows.length,
    chips,
    offlineBoxes,
    offlineBannerText: w.inbox.offlineBanner(offlineBoxes.map((b) => b.name)),
    emptyText,
  };
}
