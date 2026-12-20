import {
  createWhombatIdentityStore,
  type NamedWhombat,
  type WhombatName,
  whombatNames,
} from '@whombat/client/unified';
import { createContext, useMemo } from 'react';
import type { ManagedContext } from '../../app/services';
import { onIdentityForgotten } from '../../managed/identityStorage';

export const whombatIdentities = createWhombatIdentityStore(
  () => window.localStorage,
  (changed) => {
    const receive = (event: StorageEvent) => changed(event.key);
    window.addEventListener('storage', receive);
    const off = onIdentityForgotten(changed);
    return () => {
      off();
      window.removeEventListener('storage', receive);
    };
  },
);

/** A mark needs the original initial even when the row beside it shows a code first. */
export const WhombatNames = createContext<ReadonlyMap<string, WhombatName>>(new Map());

export function useWhombatNames(boxes: readonly NamedWhombat[]) {
  const key = JSON.stringify(boxes.map(({ device, name, peerId }) => [device, name, peerId]));
  // biome-ignore lint/correctness/useExhaustiveDependencies: unread counts and health changes shouldn't redraw every mark.
  return useMemo(() => whombatNames(boxes), [key]);
}

/** Outside All Whombats, keep the same names and codes even while the directory is loading.
 * The registry holds the names synced from the boxes this browser can open. */
export function useOrgWhombatNames(managed: ManagedContext | null, burrowName?: string) {
  const boxes: NamedWhombat[] = [];
  if (managed?.whombats && !managed.unified && !managed.page) {
    const { applianceId: device, appliancePeerId: peerId, whombats } = managed;
    let name = managed.applianceName?.trim() || burrowName?.trim() || device;
    for (const box of managed.agents?.list() ?? []) {
      const known = whombats.known(box.device);
      if (!known?.enrolled || (managed.orgId && known.orgId !== managed.orgId)) continue;
      if (box.device !== device) boxes.push(known);
      else if (known.peerId === peerId) name = known.name?.trim() || name;
    }
    if (boxes.length) boxes.push({ device, peerId, name });
  }
  return useWhombatNames(boxes);
}

/** Give only the views a label. The session, settings and action payloads keep the original name. */
export function distinguishWhombats<T extends { device: string; name: string }>(
  boxes: readonly T[],
  names: ReadonlyMap<string, WhombatName>,
): T[] {
  return boxes.map((box) => {
    const display = names.get(box.device);
    return display && display.label !== display.name ? { ...box, name: display.label } : box;
  });
}
