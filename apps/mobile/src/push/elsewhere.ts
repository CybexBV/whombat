/**
 * What waits on this phone’s other Whombats (docs/app/decisions/whombat-switcher.md): the notifications in the shade that another
 * Whombat sent. Control marks each push with `from`, this phone's code for the Whombat that sent it (`pushFromCode`:
 * the Whombat's id keyed with the phone's push address), so the app knows the open Whombat's code and, for the
 * switcher's rows, each other's. A notification without a code (an older control, a self-hosted push) or read before
 * the phone knows its address counts as the open Whombat's, as every notification did before. Pure.
 */
import type { ShadeNotification } from '../../modules/whombat-live';

/** What waits on one other Whombat: how many notifications, and whether one asks for an approval. */
export interface Waiting {
  count: number;
  approval: boolean;
}

/** Whether a notification belongs to the open Whombat (`here`: its code, null while the phone's address is unknown). */
export function sentHere(n: Pick<ShadeNotification, 'from'>, here: string | null): boolean {
  return !n.from || here === null || n.from === here;
}

/** The other Whombats' notifications, by their code. */
export function waitingElsewhere(
  shade: readonly ShadeNotification[],
  here: string | null,
): ReadonlyMap<string, Waiting> {
  const out = new Map<string, Waiting>();
  for (const n of shade) {
    if (!n.from || sentHere(n, here)) continue;
    const seen = out.get(n.from) ?? { count: 0, approval: false };
    out.set(n.from, { count: seen.count + 1, approval: seen.approval || n.kind === 'approval' });
  }
  return out;
}

/** Everything that waits elsewhere, for the button's badge. */
export function totalWaiting(waiting: ReadonlyMap<string, Waiting>): number {
  let total = 0;
  for (const w of waiting.values()) total += w.count;
  return total;
}
