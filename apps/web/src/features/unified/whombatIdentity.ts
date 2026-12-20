import {
  createWhombatIdentityStore,
  type NamedWhombat,
  type WhombatName,
  whombatNames,
} from '@whombat/client/unified';
import { createContext, useMemo } from 'react';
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
