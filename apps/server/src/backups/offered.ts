/**
 * What this Whombat can put in a backup file of a burrow: every category, with `servers` only where it watches
 * servers and `house` only where a house exists (and the caller's app knows it).
 */
import { BACKUP_CATEGORY_IDS, type BackupCategoryId } from '@whombat/core';
import { protocolKnowsHouseMembers } from '../house/index';
import type { Services } from '../services';
import { houseOffered } from './collect/house';
import { serversOffered } from './collect/servers';

export async function offeredCategories(
  services: Services,
  burrowId: string,
  protocolMinor?: number,
): Promise<BackupCategoryId[]> {
  const [servers, house] = await Promise.all([
    serversOffered(services, burrowId),
    protocolKnowsHouseMembers(protocolMinor) ? houseOffered(services, burrowId) : Promise.resolve(false),
  ]);
  return BACKUP_CATEGORY_IDS.filter((id) => {
    if (id === 'servers') return servers;
    if (id === 'house') return house;
    return true;
  });
}
