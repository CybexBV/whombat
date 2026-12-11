/**
 * Where the apps open (docs/decisions/multi-box.md): the box the person used last, a Whombat or a home, kept on the
 * device, and the one rule both apps start by. With two or more Whombats the web opens All Whombats; otherwise the box
 * used last opens, home or Whombat, and someone with only homes lands in their home. Pure: each app keeps the record
 * in its own storage and turns the answer into its own route.
 */

/** The box used last on this device. A Whombat is named by its device id, a home by its key. */
export type LastBox = { kind: 'whombat'; device: string } | { kind: 'home'; box: string };

/** Where to start: All Whombats, one Whombat, one home, or the list of boxes when there is nothing to open. */
export type StartAt =
  | { kind: 'all' }
  | { kind: 'whombat'; device: string }
  | { kind: 'home'; box: string }
  | { kind: 'list' };

/** A stored record read back, or null when it isn't one (an older app's, another app's, or broken). */
export function readLastBox(raw: unknown): LastBox | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.kind === 'whombat' && typeof r.device === 'string' && r.device)
    return { kind: 'whombat', device: r.device };
  if (r.kind === 'home' && typeof r.box === 'string' && r.box) return { kind: 'home', box: r.box };
  return null;
}

/** The record as it is stored (JSON). */
export function writeLastBox(last: LastBox): string {
  return JSON.stringify(
    last.kind === 'home' ? { kind: 'home', box: last.box } : { kind: 'whombat', device: last.device },
  );
}

export function sameLastBox(a: LastBox | null, b: LastBox | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind === 'home') return b.kind === 'home' && a.box === b.box;
  return b.kind === 'whombat' && a.device === b.device;
}

/**
 * Where the app starts. `whombats` are the Whombats this device is let in to, `homes` the homes it keeps; `last` the
 * box used last here, and `lastWhombat` the Whombat used last (the registry's, which a phone or browser kept before it
 * knew homes). `allWithSeveral`: two or more Whombats open All Whombats (the web); the phone always opens the box used
 * last, as it has no All Whombats screen of its own to start on.
 */
export function whereToStart(input: {
  whombats: readonly string[];
  homes: readonly string[];
  last: LastBox | null;
  lastWhombat?: string | null;
  allWithSeveral: boolean;
}): StartAt {
  const { whombats, homes, last } = input;
  if (input.allWithSeveral && whombats.length >= 2) return { kind: 'all' };
  if (last?.kind === 'home' && homes.includes(last.box)) return { kind: 'home', box: last.box };
  if (last?.kind === 'whombat' && whombats.includes(last.device))
    return { kind: 'whombat', device: last.device };
  const lastWhombat = input.lastWhombat ?? null;
  if (lastWhombat && whombats.includes(lastWhombat)) return { kind: 'whombat', device: lastWhombat };
  const first = whombats[0];
  if (first) return { kind: 'whombat', device: first };
  const home = homes[0];
  if (home) return { kind: 'home', box: home };
  return { kind: 'list' };
}
