import { pushFromCode } from '@whombat/client/managed';
import type { PushTap } from '../navigation/routes';
import type { HomeSender } from './elsewhere';

/** The native token can take indefinitely while offline. A missing address mustn't stall subsequent taps. */
export async function tapAddress(read: () => Promise<string | null>): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 3000);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function homeSendersForTap<T extends HomeSender & { code?: string }>(
  senders: readonly T[],
  from: string | undefined,
  address: string | null,
): T[] {
  return from ? senders.filter((s) => (address ? pushFromCode(address, s.device) : s.code) === from) : [];
}

/**
 * An upgraded Whombat install may still receive a home's alerts. Only that install's saved sender code can
 * identify one. Serialise the lookup with unmarked taps too, so a slow token read can't reorder them.
 */
export function createTapRouter(input: {
  senders: Promise<readonly HomeSender[]>;
  address(): Promise<string | null>;
  /** A sign-out, wiped key or newer link cancels work still waiting on native storage. */
  generation?(): number;
  allowed?(): Promise<boolean>;
  home(box: string): void;
  whombat(tap: PushTap): void;
}) {
  const saved = input.senders.catch(() => []);
  let queue = Promise.resolve();
  const recent = new Map<string, number>();
  return (tap: PushTap) => {
    // The launch URL and a native listener can report the same tap. Keep it through the lookup and briefly after.
    const key = `${tap.from ?? ''}:${tap.ref}`;
    const now = Date.now();
    const generation = input.generation?.();
    for (const [id, until] of recent) if (until <= now) recent.delete(id);
    if (recent.has(key)) return queue;
    recent.set(key, Infinity);
    queue = queue
      .then(async () => {
        if (input.allowed && !(await input.allowed())) return;
        const senders = await saved;
        // An older install that had both products cannot assign an unmarked tap to either of them.
        if (!tap.from && senders.length) return;
        const matches = senders.length
          ? homeSendersForTap(senders, tap.from, await tapAddress(input.address))
          : [];
        if (matches.length > 1 || generation !== input.generation?.()) return;
        if (matches[0]) input.home(matches[0].box);
        else input.whombat(tap);
      })
      .catch(() => {})
      .finally(() => {
        recent.set(key, Date.now() + 2000);
      });
    return queue;
  };
}
