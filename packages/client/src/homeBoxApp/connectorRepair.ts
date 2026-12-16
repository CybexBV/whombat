/**
 * Repairing a connector built on this Home box, and putting a version back (Home API 2.21). Only what the Home box said
 * reaches the screen: its versions, the fix's readings and the actions each version has. No code, file or credential
 * crosses the session, so none can be shown.
 */
import {
  type ActionPermission,
  type ConnectorActionRow,
  type DiscoveredDevice,
  HaComponentName,
  HOME_CONNECTOR_REPAIR_MINOR,
  type HomeApiVersion,
} from '@whombat/home-api/v2';
import type { HomeAppApi } from './api';

/** Whether this Home box repairs and rolls back connectors built on it. */
export function homeHasConnectorRepair(api: HomeApiVersion | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_CONNECTOR_REPAIR_MINOR;
}

/** What applying a fix does to each action: kept with its setting, new or widened and Off, or gone. */
export interface ActionChanges {
  kept: { label: string; permission: ActionPermission }[];
  added: { label: string }[];
  dropped: { label: string; permission: ActionPermission }[];
}

/**
 * The actions the fix brings compared with the ones running now, as the Home box applies them: an action both have
 * keeps its setting unless widened. New or widened actions start Off, and missing actions go away.
 */
export function actionChanges(
  now: readonly Pick<ConnectorActionRow, 'action' | 'label' | 'permission'>[],
  fix: readonly { action: string; label: string; widened?: boolean | undefined }[],
): ActionChanges {
  const running = new Map(now.map((a) => [a.action, a]));
  const next = new Set(fix.map((a) => a.action));
  const kept: ActionChanges['kept'] = [];
  const added: ActionChanges['added'] = [];
  for (const a of fix) {
    const before = running.get(a.action);
    if (before && !a.widened) kept.push({ label: a.label, permission: before.permission });
    else added.push({ label: a.label });
  }
  const dropped = now
    .filter((a) => !next.has(a.action))
    .map((a) => ({ label: a.label, permission: a.permission }));
  return { kept, added, dropped };
}

/**
 * The name of a Home Assistant integration as the owner typed it, or null for none. Undefined when it isn't a name:
 * only a name crosses, never a version, an address or code.
 */
export function referenceName(typed: string | undefined): string | null | undefined {
  const name = (typed ?? '').trim().toLowerCase();
  if (!name) return null;
  return HaComponentName.safeParse(name).success ? name : undefined;
}

/** Pages read at most while looking for a connector's found device, so a big home can't keep the button busy. */
const PAGES = 5;

/**
 * The found device a connector reads, which a repair reads again: a device of the connector, and the item on the
 * home network Home matched to it. Null when Home can't see it on the network now.
 */
export async function findConnectorDevice(
  api: HomeAppApi,
  connector: string,
): Promise<DiscoveredDevice | null> {
  const devices = new Set<string>();
  let after: string | undefined;
  for (let page = 0; page < PAGES; page++) {
    const list = await api.call('devices', { maker: 'connector', limit: 200, ...(after ? { after } : {}) });
    for (const row of list.rows) if (row.connector?.id === connector) devices.add(row.id);
    if (!list.next) break;
    after = list.next;
  }
  if (devices.size === 0) return null;
  let next: string | undefined;
  for (let page = 0; page < PAGES; page++) {
    const found = await api.call('discovery', { includeIgnored: true, ...(next ? { after: next } : {}) });
    const item = found.items.find((i) => i.existingDevice !== null && devices.has(i.existingDevice));
    if (item) return item;
    if (!found.next) break;
    next = found.next;
  }
  return null;
}
