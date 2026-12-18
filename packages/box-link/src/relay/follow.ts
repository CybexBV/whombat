/**
 * The relay carries a box's sessions and its own address's door while Whombat Link runs, and only then. When Link
 * stops, the relay closes a moment later rather than at once: the owner who turned Link off from a device that came in
 * through the relay gets the answer before that route goes.
 */

/** Long enough for the answer to an owner's own change to go out; short enough that off is off. */
export const RELAY_CLOSE_DELAY_MS = 3_000;

export interface RelayFollower {
  /** Opens the relay while Link runs, closes it a moment after Link stopped. */
  follow(): void;
  /** Stops waiting to close (the box stops). */
  stop(): void;
}

export function followLinkWithRelay(options: {
  active: () => boolean;
  start: () => void;
  close: () => void;
  delayMs?: number;
}): RelayFollower {
  const delayMs = options.delayMs ?? RELAY_CLOSE_DELAY_MS;
  let closing: ReturnType<typeof setTimeout> | null = null;
  let opened = false;
  const cancel = () => {
    if (closing) clearTimeout(closing);
    closing = null;
  };
  return {
    follow() {
      if (options.active()) {
        cancel();
        opened = true;
        options.start();
        return;
      }
      // Never opened (a box starting without Link): nothing to wait for.
      if (!opened) {
        options.close();
        return;
      }
      if (closing) return;
      closing = setTimeout(() => {
        closing = null;
        if (options.active()) return;
        opened = false;
        options.close();
      }, delayMs);
      closing.unref?.();
    },
    stop: cancel,
  };
}

/** Something that ends a moment after it stops being wanted (`endAfterGrace`). */
export interface GraceEnd {
  /** It stopped being wanted: end it `delayMs` from now, unless it is wanted again by then. A wait already set stays. */
  soon(): void;
  /** It is wanted again, or its owner stops: no end is waiting any more. */
  cancel(): void;
}

/**
 * Ends something `delayMs` after it stopped being wanted, asking `wanted()` once more first: a change that is undone
 * within the wait ends nothing. How a box lets the answer to an owner's own change go out on the route that change
 * takes away, as the relay does when Link stops.
 */
export function endAfterGrace(options: {
  wanted: () => boolean;
  end: () => void;
  delayMs: number;
}): GraceEnd {
  let waiting: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (waiting) clearTimeout(waiting);
    waiting = null;
  };
  return {
    soon() {
      if (waiting) return;
      waiting = setTimeout(() => {
        waiting = null;
        if (!options.wanted()) options.end();
      }, options.delayMs);
      waiting.unref?.();
    },
    cancel,
  };
}
