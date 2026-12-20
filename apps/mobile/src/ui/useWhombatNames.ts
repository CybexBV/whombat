import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import { createContext, useContext, useMemo } from 'react';
import { useBurrowName } from '../data/BurrowProvider';
import { useManaged } from '../managed/context';
import { usePreviewRecords } from '../push/previewSenders';
import { type NamedWhombat, type WhombatName, whombatNames } from './whombatNames';

export const WhombatNames = createContext<ReadonlyMap<string, WhombatName>>(new Map());

/** Match the switcher's directory name, or the live burrow name on a phone joined without a directory.
 * Include the other enrolled senders even while All Whombats is off, e.g. on a notification visit. */
export function usePhoneWhombatNames(pool: readonly WhombatPoolSnapshot[]) {
  const managed = useManaged();
  const own = useBurrowName()?.trim();
  const records = usePreviewRecords() ?? managed?.knownWhombats?.() ?? [];
  const boxes = new Map<string, NamedWhombat>();
  for (const record of records) if (record.enrolled) boxes.set(record.device, record);
  for (const box of pool) {
    const saved = boxes.get(box.device);
    const pin = box.appliance ?? managed?.whombats?.known(box.device);
    const listed = (!pin || saved?.peerId === pin.peerId ? saved?.name : null) ?? pin?.name;
    boxes.set(box.device, {
      device: box.device,
      peerId: pin?.peerId ?? saved?.peerId,
      name: managed?.community ? box.name : listed?.trim() || box.name,
    });
  }
  if (managed) {
    const { applianceId: device, appliancePeerId: peerId } = managed;
    const saved = records.find(
      (r) => r.device === device && r.peerId === peerId && r.orgId === managed.orgId,
    );
    const listed = saved?.name?.trim() || managed.applianceName?.trim();
    const name = (managed.community ? own || listed : listed || own) || device;
    boxes.set(device, { device, peerId, name });
  }
  // An unread count or a new message shouldn't recompute fingerprints and redraw every mark.
  const key = JSON.stringify(
    Array.from(boxes.values(), ({ device, peerId, name }) => [device, peerId, name]),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: key covers every field used for display.
  return useMemo(() => whombatNames([...boxes.values()]), [key]);
}

export function useDisplayBoxes(boxes: readonly WhombatPoolSnapshot[]) {
  const names = useContext(WhombatNames);
  return useMemo(
    () =>
      boxes.map((box) => {
        const name = names.get(box.device)?.label;
        return name && name !== box.name ? { ...box, name } : box;
      }),
    [boxes, names],
  );
}
