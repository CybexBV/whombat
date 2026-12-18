import { homeBoxOfPushFrom } from '@whombat/client/home-box-app';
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

/**
 * An upgraded Whombat install may still receive a home's alerts. Only that install's saved sender code can
 * identify one. Serialise the lookup with unmarked taps too, so a slow token read can't reorder them.
 */
export function createTapRouter(input: {
  senders: Promise<readonly HomeSender[]>;
  address(): Promise<string | null>;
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
    for (const [id, until] of recent) if (until <= now) recent.delete(id);
    if (recent.has(key)) return queue;
    recent.set(key, Infinity);
    queue = queue
      .then(async () => {
        const senders = tap.from ? await saved : [];
        const box = senders.length
          ? homeBoxOfPushFrom(await tapAddress(input.address), tap.from, senders)
          : null;
        if (box) input.home(box);
        else input.whombat(tap);
      })
      .catch(() => {})
      .finally(() => {
        recent.set(key, Date.now() + 2000);
      });
    return queue;
  };
}
