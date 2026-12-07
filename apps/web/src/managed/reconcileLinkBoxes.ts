import type { ApplianceRegistry, KnownAppliance } from '@whombat/client/managed';

export interface LinkAccountBoxSummary {
  device: string;
  host: string | null;
  leaving?: { host: string } | null;
}

export function normalizedHostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return (
      url
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '')
        .toLowerCase() || null
    );
  }
}

/**
 * Reconciles enrolled Link Whombats in `registry` against the account's live box list from Control:
 * 1. Migrates local direct-enrolled keys (where `device === peerId`) to Control's real device ID by matching
 *    either the current `host` or `leaving.host`, so a box renamed while away still resolves.
 * 2. Refreshes `ownAddress` to `https://<host>/` whenever Control reports a newer live host for an enrolled box.
 * Returns true if any registry entry changed.
 */
export function reconcileLinkBoxes(
  registry: ApplianceRegistry,
  enrolled: readonly KnownAppliance[],
  boxes: readonly LinkAccountBoxSummary[],
  moveBackupKey: (fromDevice: string, toDevice: string) => void,
): boolean {
  let changed = false;
  const lastUsed = registry.lastUsed();
  for (const box of enrolled) {
    const boxHost = normalizedHostOf(box.ownAddress);
    const hit =
      (box.device !== box.peerId ? boxes.find((b) => b.device === box.device) : undefined) ??
      (boxHost
        ? boxes.find(
            (b) => normalizedHostOf(b.host) === boxHost || normalizedHostOf(b.leaving?.host) === boxHost,
          )
        : undefined);
    if (!hit?.device) continue;
    const liveHost = normalizedHostOf(hit.host);
    const liveOwn = liveHost ? `https://${liveHost}/` : box.ownAddress;
    if (box.device === box.peerId && hit.device !== box.device) {
      const existing = registry.get(hit.device);
      if (existing && existing.peerId !== box.peerId) continue;
      try {
        registry.put({ ...box, device: hit.device, ...(liveOwn && { ownAddress: liveOwn }) });
        registry.remove(box.device);
        moveBackupKey(box.device, hit.device);
        if (lastUsed === box.device) registry.setLastUsed(hit.device);
        changed = true;
      } catch {
        // Pin conflict: keep existing key untouched.
      }
      continue;
    }
    if (liveOwn && liveOwn !== box.ownAddress) {
      const current = registry.get(box.device) ?? box;
      try {
        registry.put({ ...current, ownAddress: liveOwn });
        changed = true;
      } catch {
        // Pin conflict: keep existing key untouched.
      }
    }
  }
  return changed;
}
