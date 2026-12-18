/**
 * Whether the move from Home Assistant may ask the person's own Whombats which Home Assistants they reach
 * (docs/decisions/product-apps.md). Home asks none of them until the person picks a Home Assistant their Whombats
 * reach, on Connect. Until then the move opens on the address and token, and Bring in reads the Home box's own
 * connection alone. The request lives only in this app's memory, per Home box: nothing stores it, and the Home box's
 * record of the move can't stand for it (a hand-typed address names the home there). Pure and shared by the web and
 * the phone.
 */

const asked = new Set<string>();
const listeners = new Set<() => void>();

/** Whether the person asked, in this app, to look through their Whombats for this Home box's move. */
export function homeMoveLookAsked(box: string): boolean {
  return asked.has(box);
}

/** The person asked, on this Home box's move, to look through their Whombats. */
export function askHomeMoveLook(box: string): void {
  if (asked.has(box)) return;
  asked.add(box);
  for (const l of [...listeners]) l();
}

/** Forget what the person asked (a test, or a Home box the app no longer holds). */
export function forgetHomeMoveLook(box?: string): void {
  if (box === undefined) asked.clear();
  else asked.delete(box);
  for (const l of [...listeners]) l();
}

/** Told when a request is made or forgotten. */
export function subscribeHomeMoveLook(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
