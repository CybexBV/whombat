import { fingerprintOf } from '@whombat/client/managed';

export interface NamedWhombat {
  device: string;
  name: string | null;
  /** Only a pin kept on this phone, never a peer supplied by a directory row. */
  peerId?: string | undefined;
}

export interface WhombatName extends NamedWhombat {
  name: string;
  label: string;
}

function groups(box: NamedWhombat): string[] {
  try {
    if (box.peerId) return fingerprintOf(box.peerId).split(' ');
  } catch {
    // An unreadable old pin can still be listed in the switcher.
  }
  return [box.device.slice(-6)];
}

const keyOf = (box: NamedWhombat) => box.peerId ?? box.device;
const labelled = (code: string, name: string) => `${code} · ${name}`;

/**
 * Put one group from the pin first so even a short, single-line tag tells matching names apart.
 * Two ways in to the same Whombat count once. Keep the name itself for the initial on its mark.
 */
export function whombatNames(boxes: readonly NamedWhombat[]): ReadonlyMap<string, WhombatName> {
  const byName = new Map<string, WhombatName[]>();
  const names = new Map<string, WhombatName>();
  for (const { device, peerId, name: raw } of boxes) {
    const name = raw?.trim();
    if (!name) continue;
    const box = { device, peerId, name, label: name };
    names.set(device, box);
    const key = name.toLowerCase();
    const matches = byName.get(key) ?? [];
    matches.push(box);
    byName.set(key, matches);
  }
  for (const [name, matches] of byName) {
    if (matches.length < 2) continue;
    const peers = new Map(matches.map((box) => [keyOf(box), box]));
    if (peers.size < 2) continue;
    // If the first group matches too, use the next distinct group for everyone, in any list order.
    const options = Array.from(peers.values(), (box) => ({ box, parts: groups(box) }));
    let index = 0;
    while (options.some(({ parts }) => index < parts.length)) {
      const codes = options.map(({ box, parts }) => (parts[index] ?? box.device).toLowerCase());
      if (new Set(codes).size === peers.size && codes.every((code) => !byName.has(labelled(code, name))))
        break;
      index++;
    }
    const labels = new Map(options.map(({ box, parts }) => [keyOf(box), parts[index] ?? box.device]));
    for (const box of matches) box.label = labelled(labels.get(keyOf(box)) ?? box.device, box.name);
  }
  return names;
}
