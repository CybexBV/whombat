/** Only passive reads here. A new session, even as the same person, gets a new directory and review. */
import { canonicalJson } from '@whombat/core';
import {
  CONNECTIONS_MAX,
  type ConnectionsSummary,
  type ConnectorConnection,
  type ConnectorFamily,
  type ConnectorsDirectoryOutput,
  type ConnectorsList,
  type DiscoveryList,
  HOME_CONNECTOR_DIRECTORY_MINOR,
  HOME_CONNECTORS_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  roleMay,
} from '@whombat/home-api/v2';
import type { HomeAppSession } from '../homeBox/v2/session';
import { type HomeAppApi, homeAppError } from './api';
import { sourcesSetupAccess } from './connectionsSetupChange';
import { homeDiscoverySpoken, readHomeDiscovery } from './discovery';

export type ConnectorDirectoryPending = ConnectorsDirectoryOutput['pending'][number];
export interface ConnectorDirectoryData {
  api: HomeApiVersion;
  role: HomeRole;
  route: HomeRoute;
  connectors: ConnectorsList | null;
  directory: Omit<ConnectorsDirectoryOutput, 'next'> | null;
  discovery: DiscoveryList | null;
  /** What the owner connects in the app (2.60); null for anyone else, by another route and on an older box. */
  connections?: ConnectionsSummary | null;
}

export function connectorDirectorySupported(
  version: HomeApiVersion | null | undefined,
  connectors: Pick<ConnectorsList, 'setup'> | null | undefined,
  role: HomeRole | null | undefined,
) {
  return (
    version?.major === 2 &&
    version.minor >= HOME_CONNECTOR_DIRECTORY_MINOR &&
    connectors?.setup?.directory === true &&
    !!role &&
    roleMay(role, 'admin')
  );
}

let nextSession = 0;
const sessions = new WeakMap<HomeAppSession, number>();

/** Local only. No draft, equipment or credentials in a query key. */
export function directorySession(session: HomeAppSession) {
  const existing = sessions.get(session);
  if (existing) return existing;
  sessions.set(session, ++nextSession);
  return nextSession;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Connector directory changed');
}

function unique<T>(items: Map<string, T>, key: string, value: T) {
  const prior = items.get(key);
  if (prior) check(canonicalJson(prior) === canonicalJson(value));
  else items.set(key, value);
}

async function pages(home: HomeAppApi) {
  const seen = new Set<string>();
  const families = new Map<string, ConnectorFamily>();
  const connections = new Map<string, ConnectorConnection>();
  let pending: ConnectorDirectoryPending[] | undefined;
  let after: string | null = null;
  do {
    const page: ConnectorsDirectoryOutput = await home.call('connectors.directory', after ? { after } : {});
    for (const f of page.families) unique(families, f.id, f);
    for (const c of page.connections) unique(connections, c.id, c);
    // Pending is repeated, not paged. Never splice together two different sets of reviews.
    const current = new Map<string, ConnectorDirectoryPending>();
    for (const p of page.pending) unique(current, p.setup, p);
    const sorted = [...current.values()].sort((a, b) => a.setup.localeCompare(b.setup));
    if (pending) check(canonicalJson(pending) === canonicalJson(sorted));
    pending = sorted;
    after = page.next;
    if (after) {
      check(!seen.has(after) && page.families.length + page.connections.length > 0);
      seen.add(after);
    }
  } while (after);
  for (const c of connections.values()) check(families.has(c.family));
  return { families: [...families.values()], connections: [...connections.values()], pending };
}

async function readConnections(home: HomeAppApi) {
  let summary: ConnectionsSummary | null = null;
  let after: string | undefined;
  do {
    const out = await home.call('connections.setup', { action: 'summary', ...(after && { after }) });
    check(out.status === 'summary');
    const connections: ConnectionsSummary['connections'] = [
      ...(summary?.connections ?? []),
      ...out.summary.connections,
    ];
    check(connections.length > (summary?.connections.length ?? -1) && connections.length <= CONNECTIONS_MAX);
    summary = { ...out.summary, connections };
    after = out.summary.next ?? undefined;
  } while (after);
  return summary;
}

/** A discovery failure must not make an offline catalogue unusable. A refusal must clear the view. */
export async function readConnectorDirectory(
  session: HomeAppSession,
  active: () => boolean = () => true,
): Promise<ConnectorDirectoryData> {
  const first = session.state();
  check(first.state === 'open' && first.api.major === 2 && roleMay(first.you.role, 'admin'));
  const {
    api,
    route,
    way,
    you: { role, person },
  } = first;
  const guard = () => {
    const now = session.state();
    check(
      active() &&
        now.state === 'open' &&
        now.you.person === person &&
        now.you.role === role &&
        now.way === way &&
        now.route === route &&
        now.api.major === 2 &&
        now.api.minor === api.minor,
    );
  };
  const discoveryPages = new Set<string>();
  const discoveries = new Map<string, Omit<DiscoveryList['items'][number], 'seenAt'>>();
  const home: HomeAppApi = {
    async call(name, input) {
      guard();
      const result = await session.call(name, input);
      guard();
      // The shared pager coalesces repeats. Reject conflicting identities before a Chat
      // review can mistake an incomplete list for a single unambiguous choice.
      if (name === 'discovery') {
        const { items, next } = result as DiscoveryList;
        if (next) {
          check(!discoveryPages.has(next) && items.length);
          discoveryPages.add(next);
        }
        for (const { seenAt: _seenAt, ...item } of items) unique(discoveries, item.id, item);
      }
      return result;
    },
  };
  const connectors = api.minor >= HOME_CONNECTORS_MINOR ? await home.call('connectors', {}) : null;
  const directory = connectorDirectorySupported(api, connectors, role) ? await pages(home) : null;
  let discovery: DiscoveryList | null = null;
  if (homeDiscoverySpoken(api)) {
    try {
      discovery = await readHomeDiscovery(home, false);
    } catch (error) {
      const code = homeAppError(error)?.code;
      if (code === 'not_allowed' || code === 'only_owner') throw error;
    }
  }
  let connections: ConnectionsSummary | null = null;
  const asker = { role, state: { phase: 'open', api, route } } as Parameters<typeof sourcesSetupAccess>[0];
  if (connectors?.setup?.connections && sourcesSetupAccess(asker) === 'ready') {
    try {
      connections = await readConnections(home);
    } catch (error) {
      const code = homeAppError(error)?.code;
      if (code === 'not_allowed' || code === 'only_owner') throw error;
    }
  }
  guard();
  return { api, role, route, connectors, directory, discovery, connections };
}
