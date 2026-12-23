import { useQuery } from '@tanstack/react-query';
import { type DeviceRow, dashboardRefs, deviceOfValue } from '@whombat/home-api/v2';
import { useMemo, useState } from 'react';
import type { HomeAppApi } from './api';
import type { ConnectorDirectoryAction, ConnectorDirectoryFamily } from './connectorDirectory';
import {
  type ConnectorDirectory,
  type ConnectorDirectoryHome,
  directoryScope,
} from './connectorDirectoryReact';
import { connectorDirectoryWords } from './connectorDirectorySearch';
import { connectorMove } from './connectorDirectoryView';
import {
  type ConnectorGrouping,
  connectorGroups,
  deviceIssue,
  filterConnectorDevices,
} from './connectorInventory';
import { homeAppQueryKey } from './reactBase';

type Home = ConnectorDirectoryHome & { app: HomeAppApi };
function scopeOf(here: Home) {
  const scope = directoryScope(here.box, here.connection, here.role, here.connection.state());
  return {
    key: scope?.key,
    check() {
      if (!scope?.current()) throw Error('Home session ended');
    },
  };
}

/** Which brand and device are open, for an app that keeps that in its own address. */
export interface ConnectorInventoryAt {
  group: string | null;
  device: string | null;
}

export function useConnectorInventory(
  here: Home,
  d: ConnectorDirectory,
  locale?: string | null,
  startInCatalogue = false,
  at: ConnectorInventoryAt | null = null,
) {
  const [catalogue, setCatalogue] = useState(startInCatalogue);
  const [opened, setSelected] = useState<string | null>(null);
  const [inspectedId, setDevice] = useState<string | null>(null);
  const selected = at ? at.group : opened;
  const device = at ? at.device : inspectedId;
  const [search, setSearch] = useState('');
  const [by, setBy] = useState<ConnectorGrouping>('allDevices');
  const [expanded, setExpanded] = useState(false);
  const scope = scopeOf(here);
  const loaded = useQuery({
    queryKey: homeAppQueryKey('devices', { inventory: scope.key, role: here.role }),
    enabled:
      !d.legacy &&
      !!scope.key &&
      d.families.some((f) => f.connections.some((c) => c.devices > 0) || !!f.legacyDevices),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    queryFn: async ({ signal }) => {
      const rows: DeviceRow[] = [];
      const seen = new Set<string>();
      let after: string | undefined;
      do {
        scope.check();
        if (signal.aborted) throw Error('Read cancelled');
        const page = await here.app.call('devices', { limit: 200, ...(after ? { after } : {}) });
        scope.check();
        for (const row of page.rows) {
          if (seen.has(row.id)) throw Error('Duplicate device');
          seen.add(row.id);
          rows.push(row);
        }
        if (!page.next) break;
        if (!page.rows.length || rows.length >= page.total) throw Error('Invalid device page');
        after = page.next;
      } while (after);
      return { rows };
    },
  });
  const groups = useMemo(
    () => connectorGroups(d.families, loaded.isError ? [] : (loaded.data?.rows ?? [])),
    [loaded.data, loaded.isError, d.families],
  );
  const group = groups.find((g) => g.key === selected);
  const family = group?.families.length === 1 ? group.families[0] : null;
  // Don't skip the choice between discovered devices or an unfinished pairing.
  const setup =
    family && !family.found.length && !family.pending.length
      ? family.actions.find((a) => !['sources', 'manage', 'link'].includes(a.kind))
      : null;
  // Two ways to add one: the family's page shows both.
  const choice = setup?.kind === 'found' && !!family?.actions.some((a) => a.kind === 'address');
  const issues = groups.flatMap((g) => g.devices.filter(deviceIssue));
  const connections = groups.flatMap((g) =>
    g.families.flatMap((f) =>
      f.connections
        .filter(
          (c) =>
            c.attention &&
            (c.readiness !== 'ready' || !!c.problem || !issues.some((row) => c.deviceIds.includes(row.id))),
        )
        .map((c) => ({ f, c })),
    ),
  );
  const rows = filterConnectorDevices(group?.devices ?? [], search, by, locale);
  const canBrowse = !d.legacy && groups.length > 0;
  const adding = canBrowse && (catalogue || !!d.query || d.category !== 'all');
  const active = canBrowse && !adding;
  const inspected = groups.flatMap((g) => g.devices).find((row) => row.id === device);
  function back() {
    if (inspected) setDevice(null);
    else if (adding) {
      setCatalogue(false);
      d.setQuery('');
      d.setCategory('all');
    } else setSelected(null);
  }
  return {
    groups,
    group,
    issues,
    connections,
    attentionCount: issues.length + connections.length,
    rows,
    search,
    setSearch,
    by,
    setBy,
    expanded,
    setExpanded,
    active,
    adding,
    open: (key: string) => {
      setSelected(key);
      setSearch('');
      setBy('allDevices');
    },
    add: () => setCatalogue(true),
    startSetup: (
      show: (f: ConnectorDirectoryFamily) => void,
      choose: (action: ConnectorDirectoryAction, f: ConnectorDirectoryFamily) => void,
    ) => {
      if (!family) setCatalogue(true);
      else if (setup && !choice) choose(setup, family);
      else show(family);
    },
    back,
    inspect: setDevice,
    inspected,
    /** The open device's "Change address", where the box can move it. */
    move: inspected ? connectorMove(d.families, inspected, locale) : null,
    loading: loaded.isLoading,
    failed:
      loaded.isError || (!loaded.isFetching && group !== undefined && group.devices.length < group.count),
    refresh: () => {
      d.refresh();
      void loaded.refetch();
    },
    page: adding ? 'catalogue' : (inspected?.id ?? group?.key ?? 'connectors'),
  };
}
export type ConnectorInventory = ReturnType<typeof useConnectorInventory>;

/** Only resolve links visible to this person, when the disclosure opens. */
export function useConnectorUsage(here: Home, device: string, locale?: string | null) {
  const scope = scopeOf(here);
  const w = connectorDirectoryWords(locale).inventory;
  // Only inspect dashboards this person can open. Cache their references across device visits.
  const boards = useQuery({
    queryKey: homeAppQueryKey('dashboards', { inventory: scope.key }),
    staleTime: 30000,
    retry: false,
    queryFn: async ({ signal }) => {
      const check = () => {
        scope.check();
        if (signal.aborted) throw Error('Read cancelled');
      };
      check();
      const { dashboards } = await here.app.call('dashboards', {});
      check();
      const rows = [];
      for (const { id } of dashboards) {
        const { dashboard } = await here.app.call('dashboard', { id });
        check();
        if (dashboard.id !== id) throw Error('Invalid dashboard');
        const refs = dashboardRefs(dashboard.pages);
        rows.push({
          id,
          name: dashboard.name,
          devices: [...new Set(refs.values.map((v) => deviceOfValue(v)))],
          scenes: refs.scenes,
        });
      }
      return rows;
    },
  });
  const usage = useQuery({
    queryKey: homeAppQueryKey('devices.impact', { inventory: scope.key, device, locale }),
    gcTime: 0,
    staleTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const check = () => {
        scope.check();
        if (signal.aborted) throw Error('Read cancelled');
      };
      check();
      const impact = await here.app.call('devices.impact', { device });
      check();
      if (impact.device !== device) throw Error('Invalid device impact');
      const links: { key: string; type: string; name: string }[] = [];
      for (const kind of ['rules', 'scenes'] as const) {
        const missing = new Set<string>(impact[kind]);
        const cursors = new Set<string>();
        let after: string | undefined;
        while (missing.size) {
          const result = await here.app.call(kind, { limit: 100, ...(after ? { after } : {}) });
          check();
          if ('rules' in result) {
            for (const row of result.rules)
              if (missing.delete(row.rule)) links.push({ key: row.rule, type: w.routine, name: row.name });
          } else
            for (const row of result.scenes)
              if (missing.delete(row.scene)) links.push({ key: row.scene, type: w.scene, name: row.name });
          if (!missing.size) break;
          if (!result.next || cursors.has(result.next)) throw Error('Incomplete links');
          after = result.next;
          cursors.add(after);
        }
      }
      if (impact.favourites.length)
        links.push({ key: 'favourites', name: w.favourites, type: String(impact.favourites.length) });
      return { links, scenes: impact.scenes };
    },
  });

  const data = usage.data ? [...usage.data.links] : [];
  if (!boards.isError)
    for (const board of boards.data ?? []) {
      if (board.devices.includes(device) || board.scenes.some((id) => usage.data?.scenes.includes(id)))
        data.push({ key: board.id, type: w.dashboard, name: board.name });
    }
  return { data, loading: usage.isLoading || boards.isLoading, isError: usage.isError || boards.isError };
}
