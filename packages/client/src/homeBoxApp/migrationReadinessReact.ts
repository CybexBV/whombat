import { useQuery } from '@tanstack/react-query';
import {
  type LedgerSummary,
  MIGRATION_LEDGER_PAGE_MAX,
  type MigrationLedgerOutput,
  type MigrationStatus,
} from '@whombat/home-api/v2';
import { useMemo, useState } from 'react';
import type { HomeViewOptions } from '../homeBox/when';
import type { HomeAppApi } from './api';
import type { HomeLedgerAccess } from './migrationLedger';
import { useHomeLedgerGroups, useHomeLedgerOriginals, useHomeLedgerTasks } from './migrationLedgerReact';
import {
  type MigrationDependencies,
  type MigrationInventory,
  migrationReadiness,
  migrationReadinessWords,
} from './migrationReadiness';
import { homeAppQueryKey } from './reactBase';

const incomplete = () => new Error('Incomplete migration inventory');

/**
 * No revision is available for migration.status. Require the same import and house totals throughout, plus a
 * complete, distinct set of keys. The box can check each page at a different time.
 */
export async function readMigrationDependencies(
  app: HomeAppApi,
  signal?: AbortSignal,
): Promise<MigrationDependencies> {
  const keys = new Set<string>();
  const cursors = new Set<string>();
  const items: MigrationDependencies['items'] = [];
  let devices = 0;
  let cloud = 0;
  let connector = false;
  let after: string | null = null;
  let snapshot: string | undefined;
  const states = { native: 0, connected: 0, read_only: 0, attention: 0 };
  const outcomes = { keeps_working: 0, partly: 0, stops: 0 };
  do {
    if (signal?.aborted) throw incomplete();
    const page: MigrationStatus = await app.call('migration.status', after ? { after } : {});
    const { broughtIn, totals, readiness, next } = page;
    const identity = JSON.stringify([broughtIn, totals, readiness]);
    snapshot ??= identity;
    if (snapshot !== identity || (next && (cursors.has(next) || !page.rows.length))) throw incomplete();
    for (const row of page.rows) {
      if (keys.has(row.key) || keys.size >= totals.things) throw incomplete();
      keys.add(row.key);
      outcomes[row.withoutHomeAssistant]++;
      states[row.state]++;
      if (
        row.state === 'native' &&
        row.withoutHomeAssistant === 'keeps_working' &&
        !row.reasons.includes('review_open') &&
        !row.reasons.includes('differs')
      )
        continue;
      items.push({
        key: row.key,
        name: row.name,
        room: row.room?.name ?? null,
        reasons: row.reasons,
        usedBy: row.usedBy,
        withoutHomeAssistant: row.withoutHomeAssistant,
      });
      if (row.withoutHomeAssistant === 'keeps_working') continue;
      if (row.reasons.includes('cloud')) cloud++;
      else {
        devices++;
        if (row.reasons.includes('connector_possible') || row.reasons.includes('native_possible'))
          connector = true;
      }
    }
    if (!next) {
      const expected = totals.withoutHomeAssistant;
      if (
        keys.size !== totals.things ||
        (Object.keys(states) as (keyof typeof states)[]).some((key) => states[key] !== totals.byState[key]) ||
        outcomes.stops !== expected.stops ||
        outcomes.partly !== expected.partly ||
        outcomes.keeps_working !== expected.keepsWorking
      )
        throw incomplete();
      return { devices, cloud, connector, items, broughtIn, totals, readiness };
    }
    if (keys.size >= totals.things) throw incomplete();
    cursors.add(next);
    after = next;
  } while (after);
  throw incomplete();
}

type List = 'originals' | 'tasks' | 'groups';
type Page = Extract<MigrationLedgerOutput, { status: List }>;
type FirstPages = { [K in List]: Extract<Page, { status: K }> };

/** Start with the same unfiltered pages as the browsable lists. The ranking never changes their paging or filters. */
export async function readMigrationInventory(
  api: HomeAppApi,
  summary: LedgerSummary,
  first: FirstPages,
  signal?: AbortSignal,
): Promise<MigrationInventory> {
  const inventory: MigrationInventory = { originals: [], tasks: [], groups: [] };
  for (const list of ['originals', 'tasks', 'groups'] as const) {
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let page: MigrationLedgerOutput = first[list];
    while (true) {
      if (page.status !== list || page.revision !== summary.revision) throw incomplete();
      const items =
        page.status === 'originals' ? page.rows : page.status === 'groups' ? page.groups : page.tasks;
      for (const row of items) {
        if (seen.has(row.ref)) throw incomplete();
        seen.add(row.ref);
      }
      if (page.status === 'originals') inventory.originals.push(...page.rows);
      else if (page.status === 'groups') inventory.groups.push(...page.groups);
      else inventory.tasks.push(...page.tasks);
      if (!page.next) break;
      // Tasks include non-essential ones, for which there is no summary count.
      if (
        !items.length ||
        cursors.has(page.next) ||
        (list === 'tasks' && cursors.size >= 1000) ||
        (list === 'originals' && seen.size >= summary.originals.total) ||
        (list === 'groups' && seen.size >= summary.groups)
      )
        throw incomplete();
      cursors.add(page.next);
      if (signal?.aborted) throw incomplete();
      page = await api.call('migration.ledger', { action: list, after: page.next });
    }
  }
  const { originals, groups, tasks } = inventory;
  if (originals.length !== summary.originals.total || groups.length !== summary.groups) throw incomplete();
  const members = new Map(groups.map((g) => [g.ref, 0]));
  const stages = { identified: 0, drafted: 0, accepted: 0, verified: 0, independent: 0 };
  for (const row of originals) {
    stages[row.stage]++;
    if (row.group) members.set(row.group, (members.get(row.group) ?? 0) + 1);
  }
  const results = { failed: 0, untested: 0, stale: 0, passed: 0 };
  for (const t of tasks) if (t.essential) results[t.result]++;
  if (
    members.size !== groups.length ||
    originals.filter((r) => r.essential).length !== summary.originals.essential ||
    groups.some((g) => members.get(g.ref) !== g.originals) ||
    (Object.keys(stages) as (keyof typeof stages)[]).some((k) => stages[k] !== summary.originals.stages[k]) ||
    (Object.keys(results) as (keyof typeof results)[]).some((k) => results[k] !== summary.essentials[k])
  )
    throw incomplete();
  return inventory;
}

export function useMigrationReadiness(
  api: HomeAppApi | null,
  access: Extract<HomeLedgerAccess, { view: 'ledger' }>,
  o: HomeViewOptions,
) {
  const { summary, current } = access;
  const revision = summary.revision;
  const rows = useHomeLedgerOriginals(api, {}, revision, current);
  const groups = useHomeLedgerGroups(api, revision, current);
  const tasks = useHomeLedgerTasks(api, revision, current);
  const lists = [rows, groups, tasks];
  const ready = current && lists.every((l) => l.revision === revision && !l.error);
  const inventory = useQuery({
    queryKey: homeAppQueryKey('migration.ledger', { action: 'priorities', revision }),
    enabled: !!api && ready,
    retry: false,
    queryFn: ({ signal }) => {
      if (!api || !rows.firstPage || !tasks.firstPage || !groups.firstPage) throw incomplete();
      return readMigrationInventory(
        api,
        summary,
        { originals: rows.firstPage, tasks: tasks.firstPage, groups: groups.firstPage },
        signal,
      );
    },
  });
  const w = migrationReadinessWords(o.locale);
  const loading = lists.some((l) => l.loading) || (ready && inventory.isPending);
  const data = ready && inventory.isSuccess ? inventory.data : null;
  const plan = useMemo(() => migrationReadiness(summary, data, o), [summary, data, o]);
  const [all, setAll] = useState(false);
  const [selection, select] = useState<{ key: string; revision: number; shown: number } | null>(null);
  const focus =
    selection?.revision === revision ? plan.priorities.find((p) => p.key === selection.key) : undefined;
  return {
    ...plan,
    w,
    note: !current || data ? null : loading ? w.counting : w.incomplete,
    names: useMemo(() => new Map(data?.originals.map((r) => [r.ref, r.name])), [data]),
    focus:
      focus && selection
        ? {
            items: focus.rows.slice(0, selection.shown),
            hasMore: focus.rows.length > selection.shown,
            more: () => select({ ...selection, shown: selection.shown + MIGRATION_LEDGER_PAGE_MAX }),
            loading: false,
            readingMore: false,
            error: null,
            restarted: false,
            refetch: rows.refetch,
          }
        : undefined,
    checks: focus ? [focus] : all ? plan.priorities : plan.priorities.slice(0, 3),
    show: (key: string | null) => select(key ? { key, revision, shown: MIGRATION_LEDGER_PAGE_MAX } : null),
    expand:
      !focus && plan.priorities.length > 3
        ? { label: all ? w.less : w.more, toggle: () => setAll(!all), all }
        : null,
  };
}
