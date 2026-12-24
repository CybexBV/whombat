import type { ApplianceSummary } from './control';
import { knownForLink, openDecision } from './pin';
import type { KnownAppliance } from './registry';
import { isRetired } from './retired';

/** Where a link that names a Whombat goes on this device (`linkOpening`). `device` is the id its pages use here. */
export type LinkOpening =
  | { kind: 'open'; known: KnownAppliance }
  | { kind: 'missing' }
  | { kind: 'retired'; device: string; name: string | null }
  | { kind: 'setup'; device: string }
  | { kind: 'changed'; device: string };

/**
 * A link that names a Whombat (`id`), checked against this device's pins (`records`) and the organization's directory (`null`: it
 * couldn't be read; a pinned Whombat still opens, its session checks the pin). A Whombat this device was let in to
 * without an organization isn't in that directory: its pin is all there is to check. The directory only says which
 * Whombat to set up when nothing is pinned here; it never supplies the pin.
 */
export function linkOpening(
  records: readonly KnownAppliance[],
  id: string,
  directory: readonly ApplianceSummary[] | null,
): LinkOpening {
  const named = knownForLink(records, id);
  if (named?.enrolled && !named.orgId) return { kind: 'open', known: named };
  if (!directory) return named ? { kind: 'open', known: named } : { kind: 'missing' };
  const entry = named
    ? directory.find((a) => a.device === named.device)
    : (directory.find((a) => a.device === id) ?? directory.find((a) => a.contentPeerId === id));
  if (!entry) return { kind: 'missing' };
  const { device } = entry;
  // Named by the directory's id, kept here under its identity: this device's own pin, so it opens with that.
  const known = named ?? records.find((k) => k.peerId === entry.contentPeerId) ?? null;
  if (isRetired(entry)) return { kind: 'retired', device, name: entry.name ?? known?.name ?? null };
  const decision = openDecision(known, entry.contentPeerId);
  if (decision.kind === 'unpinned') return { kind: 'setup', device };
  if (decision.kind === 'changed') return { kind: 'changed', device };
  return { kind: 'open', known: decision.known };
}
