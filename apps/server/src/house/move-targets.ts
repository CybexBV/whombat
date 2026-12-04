/**
 * Loading House move targets: the house record, held Home Assistant admin token, and live or cached device lists
 * from native house integrations and UniFi Protect.
 */
import type { HouseMoveIntegrationId, HouseServiceNativeDevice } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { smartHomePrincipal } from '../automations/home-triggers';
import { houseInventories, type houseSources, houses } from '../db/schema/index';
import { notFound } from '../lib/errors';
import type { Services } from '../services';
import { houseInventoryPruneTokens } from './commands-inventory';
import { openInventoryAdminToken } from './ha-inventory';
import { houseServiceFor } from './service';

export async function loadHouseId(
  services: Services,
  burrowId: string,
): Promise<{
  id: string;
  climateLimits: (typeof houses.$inferSelect)['climateLimits'];
  temperatureUnit: (typeof houses.$inferSelect)['temperatureUnit'];
}> {
  const [house] = await services.db
    .select({
      id: houses.id,
      climateLimits: houses.climateLimits,
      temperatureUnit: houses.temperatureUnit,
    })
    .from(houses)
    .where(eq(houses.burrowId, burrowId));
  if (!house) throw notFound('House');
  return house;
}

export async function resolveHeldTokenForSource(
  services: Services,
  burrowId: string,
  houseId: string,
  haSourceId: string,
): Promise<{ active: boolean; token: string | null }> {
  const [invRow] = await services.db
    .select()
    .from(houseInventories)
    .where(and(eq(houseInventories.houseId, houseId), eq(houseInventories.sourceId, haSourceId)));
  if (!invRow?.adminTokenEnc) return { active: false, token: null };
  const now = services.clock();
  if (!invRow.adminTokenExpiresAt || invRow.adminTokenExpiresAt.getTime() <= now.getTime()) {
    if (services.schemaAccess !== 'read-only') {
      const actorId = await smartHomePrincipal.ensure(services, burrowId);
      await services.pipeline
        .commit(
          houseInventoryPruneTokens,
          { before: now.toISOString(), sourceId: haSourceId },
          { burrowId, actorId },
        )
        .catch(() => undefined);
    }
    return { active: false, token: null };
  }
  const unsealed = openInventoryAdminToken(services.custody, houseId, haSourceId, invRow.adminTokenEnc);
  return unsealed ? { active: true, token: unsealed } : { active: false, token: null };
}

export function moveIntegrationOfSource(
  src: Pick<typeof houseSources.$inferSelect, 'engine' | 'nativeIntegration' | 'connectionId'>,
): HouseMoveIntegrationId | null {
  if (src.engine === 'native') return src.nativeIntegration ?? null;
  if (src.engine === 'protect' && src.connectionId) return 'unifi_protect';
  return null;
}

export async function loadNativeDevicesForSources(
  services: Services,
  nativeSources: readonly (typeof houseSources.$inferSelect)[],
  refreshLive: boolean,
): Promise<Map<string, HouseServiceNativeDevice[]>> {
  const svc = houseServiceFor(services);
  const bySource = new Map<string, HouseServiceNativeDevice[]>();

  for (const src of nativeSources) {
    if (src.engine === 'protect') {
      if (!src.connectionId) {
        bySource.set(src.id, []);
        continue;
      }
      if (refreshLive) {
        const fresh = await svc.protect.fetchMoveDevices(src.id, src.connectionId);
        if (fresh) {
          bySource.set(src.id, fresh);
          continue;
        }
      }
      const cached = svc.protect.getCachedMoveDevices(src.id);
      if (cached.length > 0) {
        bySource.set(src.id, cached);
        continue;
      }
      const fresh = await svc.protect.fetchMoveDevices(src.id, src.connectionId);
      bySource.set(src.id, fresh ?? []);
      continue;
    }
    if (!src.nativeInstanceId) {
      bySource.set(src.id, []);
      continue;
    }
    if (refreshLive && svc.native.connected) {
      const fresh = await svc.native.fetchInstanceDevices(src.nativeInstanceId);
      if (fresh) {
        bySource.set(src.id, fresh.devices);
        continue;
      }
    }
    const cached = svc.native.getCachedDevices(src.nativeInstanceId);
    if (cached.length > 0) {
      bySource.set(src.id, cached);
      continue;
    }
    if (svc.native.connected) {
      const fresh = await svc.native.fetchInstanceDevices(src.nativeInstanceId);
      if (fresh) {
        bySource.set(src.id, fresh.devices);
        continue;
      }
    }
    bySource.set(src.id, []);
  }
  return bySource;
}
