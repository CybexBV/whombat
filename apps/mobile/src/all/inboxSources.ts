import { type BurrowAccent, burrowAccentOf } from '@whombat/core';
import { useMemo } from 'react';
import { useManaged } from '../managed/context';
import { useWhombatName } from '../ui/whombatButton';
import type { AllData, InboxList } from './dataContext';
import { readableOthers } from './model';

export interface WhombatSource {
  device: string;
  name: string;
  accent: BurrowAccent | null;
}

/** Inbox and Automations use the same readers. A null scope belongs only to the mounted Whombat. */
export function useInboxSources(data: AllData | null) {
  const managed = useManaged();
  const ownName = useWhombatName();
  return useMemo(() => {
    const sources = new Map<string, { list: InboxList; tag: WhombatSource }>();
    if (!data) return sources;
    const others = readableOthers(data.boxes, data.mounted);
    for (const device of data.devices) {
      const list = data.inboxes.get(device);
      if (!list || list.device !== device) continue;
      const own = device === data.mounted;
      if (own ? list.scope !== null : list.scope?.device !== device) continue;
      const box = (own ? data.boxes : others).find((b) => b.device === device);
      if (box) {
        sources.set(device, { list, tag: { device, name: box.name, accent: box.accent } });
      } else if (own && ownName && managed?.applianceId === device) {
        // The open Whombat can answer before the pool has a snapshot for it.
        const known = managed.whombats.known(device);
        const accent = known?.purpose || known?.accent ? burrowAccentOf(known) : null;
        sources.set(device, { list, tag: { device, name: ownName, accent } });
      }
    }
    return sources;
  }, [data, managed, ownName]);
}
