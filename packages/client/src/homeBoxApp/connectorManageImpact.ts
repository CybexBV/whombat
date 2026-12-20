/** What removing one installed connector touches. Use the same ownership and whole-device impact that Home uses. */
import {
  type ConnectorRow,
  ConnectorsList,
  DeviceImpact,
  DevicesList,
  deviceOfValue,
  type HelperRow,
  HOME_RULES_HELPERS_MINOR,
  HOME_RULES_WORKSHOP_MINOR,
  HOME_TARGETS_MINOR,
  type HomeRoute,
  RULES_MAX,
  type RulesHelperRow,
  RulesHelpersOutput,
  RulesList,
  RulesWorkshopOutput,
  SCENES_MAX,
  ScenesList,
  WORKSHOP_HELPERS_MAX,
  workshopRouteAllowed,
} from '@whombat/home-api/v2';
import type { HomeAppApi } from './api';
import type { ConnectorRemovalImpact } from './connectorManage';

function complete(ok: boolean): asserts ok {
  if (!ok) throw new Error('incomplete');
}

export async function installedConnector(home: HomeAppApi, id: string): Promise<ConnectorRow | null> {
  const list = ConnectorsList.parse(await home.call('connectors', {}));
  const matches = list.connectors.filter((c) => c.id === id);
  const row = matches[0];
  if (!row || matches.length !== 1 || row.origin === 'built_in' || row.runtime === 'built_in') return null;
  complete(new Set(row.actions.map((action) => action.action)).size === row.actions.length);
  return row;
}

/** Health may change between calls. A replacement, an action change or a new device needs another look. */
export function sameConnector(a: ConnectorRow, b: ConnectorRow) {
  return (
    a.id === b.id &&
    a.version === b.version &&
    a.since === b.since &&
    a.origin === b.origin &&
    a.runtime === b.runtime &&
    a.title === b.title &&
    a.brand === b.brand &&
    a.devices === b.devices &&
    a.actions.length === b.actions.length &&
    a.actions.every(
      (action, i) => action.action === b.actions[i]?.action && action.label === b.actions[i]?.label,
    )
  );
}

export function sameInstallation(a: ConnectorRow, b: ConnectorRow | null) {
  return !!b && sameConnector(a, b) && JSON.stringify(a.actions) === JSON.stringify(b.actions);
}

export function removalBlock(minor: number, route: HomeRoute) {
  if (minor < HOME_TARGETS_MINOR) return 'older';
  if (minor >= HOME_RULES_WORKSHOP_MINOR && !workshopRouteAllowed(route)) return 'route';
  return null;
}

/** Page sizes are bounded by bytes as well as row counts. Never treat a shortened list as the whole home. */
async function allRows<T>(
  read: (cursor: { after?: string }) => Promise<{ rows: T[]; next: string | null; total?: number }>,
  id: (item: T) => string,
  maximum: number,
) {
  const rows = new Map<string, T>();
  const seen = new Set<string>();
  let total: number | undefined;
  let cursor = {};
  for (;;) {
    const page = await read(cursor);
    if (!seen.size) total = page.total;
    complete(page.total === total && (total === undefined || total <= maximum));
    for (const row of page.rows) {
      const key = id(row);
      complete(!rows.has(key));
      rows.set(key, row);
    }
    complete(rows.size <= (total ?? maximum));
    if (page.next === null) {
      complete(total === undefined || rows.size === total);
      return rows;
    }
    complete(!!page.rows.length && !seen.has(page.next) && rows.size < (total ?? maximum));
    seen.add(page.next);
    cursor = { after: page.next };
  }
}

/** A rule reading a derived helper need not name its underlying device. Follow chains in either list order. */
async function affectedHelpers(home: HomeAppApi, minor: number, devices: Set<string>) {
  if (!devices.size || minor < HOME_RULES_WORKSHOP_MINOR) return [];
  const all = await allRows<HelperRow | RulesHelperRow>(
    async (cursor) => {
      const request = { action: 'helpers', ...cursor } as const;
      const page =
        minor >= HOME_RULES_HELPERS_MINOR
          ? RulesHelpersOutput.parse(await home.call('rules.helpers', request))
          : RulesWorkshopOutput.parse(await home.call('rules.workshop', request));
      complete(page.status === 'helpers');
      return { rows: page.helpers, next: page.next };
    },
    (h) => h.value,
    WORKSHOP_HELPERS_MAX,
  );
  const affected = new Set<string>();
  let before: number;
  do {
    before = affected.size;
    for (const h of all.values()) {
      if (h.spec.kind !== 'derived') continue;
      const of = h.spec.of;
      const inputs = of.op === 'threshold' ? [of.input] : of.inputs;
      if (inputs.some((value) => devices.has(deviceOfValue(value)) || affected.has(value))) {
        complete(h.usedByMore === 0);
        affected.add(h.value);
      }
    }
  } while (affected.size > before);
  return [...all.values()].filter((h) => affected.has(h.value));
}

export interface RemovalReview {
  impact: ConnectorRemovalImpact;
  /** Compared in memory only. Never includes a reading, a helper's text or a person's favourites. */
  snapshot: string;
}

export async function readRemovalImpact(
  home: HomeAppApi,
  connector: ConnectorRow,
  minor: number,
  route: HomeRoute,
): Promise<RemovalReview> {
  complete(!removalBlock(minor, route));
  const all = await allRows(
    async (cursor) => {
      const page = DevicesList.parse(
        await home.call('devices', { maker: 'connector', limit: 200, ...cursor }),
      );
      const makers = page.counts.makers.filter((m) => m.maker === 'connector');
      complete(page.counts.all >= page.total && makers.length <= 1 && (makers[0]?.count ?? 0) === page.total);
      return page;
    },
    (d) => d.id,
    4096,
  );
  const devices = [...all.values()].filter((d) => {
    complete(d.maker === 'connector' && !!d.connector);
    return d.connector.id === connector.id;
  });
  complete(devices.length === connector.devices);
  const ids = new Set(devices.map((d) => d.id));
  const references = [];
  const routines = new Set<string>();
  const scenes = new Set<string>();

  for (const d of devices) {
    const impact = DeviceImpact.parse(await home.call('devices.impact', { device: d.id }));
    complete(impact.device === d.id && d.connector?.version === connector.version);
    complete([d.main, ...d.more].every((v) => !v || impact.channels.includes(v.id)));
    complete(impact.sharedWith.every((id) => ids.has(id)));
    for (const id of impact.rules) routines.add(id);
    for (const id of impact.scenes) scenes.add(id);
    references.push({
      id: d.id,
      room: d.room,
      channels: impact.channels,
      rules: impact.rules,
      scenes: impact.scenes,
    });
  }

  const helpers = await affectedHelpers(home, minor, ids);
  for (const h of helpers) for (const id of h.usedBy) routines.add(id);

  const impact: ConnectorRemovalImpact = {
    devices: devices.map(({ id, name, roomName }) => ({ id, name, roomName })),
    helpers: helpers.map(({ value, name }) => ({ id: value, name })),
    routines: [],
    scenes: [],
  };
  const revisions = [];
  if (ids.size) {
    const sceneList = await allRows(
      async (cursor) => {
        const page = ScenesList.parse(await home.call('scenes', { ...cursor, limit: 100 }));
        return { ...page, rows: page.scenes };
      },
      (s) => s.scene,
      SCENES_MAX,
    );
    for (const s of sceneList.values()) {
      // An omitted direct dependency means the box gave us conflicting information.
      if (s.sets.some((set) => ids.has(set.device))) complete(scenes.has(s.scene));
      if (!scenes.has(s.scene)) continue;
      impact.scenes.push({ id: s.scene, name: s.name });
      for (const id of s.usedBy) routines.add(id);
      revisions.push([s.scene, s.sets, s.usedBy]);
    }
    complete(impact.scenes.length === scenes.size);

    const rules = await allRows(
      async (cursor) => {
        const page = RulesList.parse(await home.call('rules', { ...cursor, limit: 100 }));
        return { ...page, rows: page.rules };
      },
      (r) => r.rule,
      RULES_MAX,
    );
    for (const r of rules.values()) {
      if (r.sets.some((v) => ids.has(deviceOfValue(v)))) complete(routines.has(r.rule));
      if (!routines.has(r.rule)) continue;
      impact.routines.push({ id: r.rule, name: r.name, on: r.on });
      revisions.push([r.rule, r.changed.at, r.sets]);
    }
    complete(impact.routines.length === routines.size);
  }
  for (const h of helpers) revisions.push([h.value, h.revision, h.usedBy]);
  return { impact, snapshot: JSON.stringify([impact, references, revisions]) };
}
