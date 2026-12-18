/**
 * Signing out reaches every tab and window of this browser. The hosted app is two products on one origin, Whombat and
 * Whombat Home, so one sign-out is one browser's: the tab that signs out leaves a new random mark in local storage and
 * says so on a broadcast channel, and every other open page of the hosted app that started before that mark starts
 * again at its own address, signed out. Its sessions with control and the boxes close, what it read and decrypted is
 * gone from its memory, and it shows what someone signed out sees. A page the browser kept for Back and Forward, or
 * froze in the background, looks at the mark when it shows again.
 *
 * Only the random mark crosses tabs: no account, token, box or address. What this browser keeps apart from the account
 * stays as it is (Home's own homes and key, this browser's key, the language), and the page starts again where it was,
 * so a link of either product still opens its own page. A page holding a sign-in that is still going on (an emailed
 * link or a phone code, taken out of the address into the page) only takes note: that sign-in comes after the sign-out.
 * Starting again never signs out again, so tabs never set each other off.
 *
 * Part of the page's first chunk, so it stays this small and imports nothing.
 */

/** Where the newest sign-out's mark is kept (a random id, nothing else). */
export const SIGNED_OUT_KEY = 'whombat:signed-out';

/** The channel that tells the open pages at once. */
export const SIGNED_OUT_CHANNEL = 'whombat:signed-out';

/**
 * Both products' sign-in callbacks: their one-time secret has left the address bar for the page's memory, and starting
 * again would lose it. The same paths as `APP_SIGN_IN_PATHS` in `@whombat/protocol` (a test compares them).
 */
export const SIGN_IN_PAGES: readonly string[] = [
  '/auth/verify',
  '/auth/phone',
  '/home/auth/verify',
  '/home/auth/phone',
];

const MARK = /^[A-Za-z0-9-]{8,64}$/;

/** The newest sign-out this page knows of: the one in storage when it started, or its own. */
let known: string | null = null;

function local(win?: Window): Storage | null {
  try {
    return (win ?? window).localStorage ?? null;
  } catch {
    return null;
  }
}

function markOf(value: unknown): string | null {
  return typeof value === 'string' && MARK.test(value) ? value : null;
}

function storedMark(win?: Window): string | null {
  try {
    return markOf(local(win)?.getItem(SIGNED_OUT_KEY));
  } catch {
    return null;
  }
}

function newMark(): string {
  const crypto = globalThis.crypto;
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto?.getRandomValues?.(bytes);
  const random = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${Date.now().toString(36)}-${random || Math.random().toString(36).slice(2)}`;
}

/**
 * This page signed out: the browser's other pages of either product start again signed out. Call it once the
 * account's token and the browser's list of boxes are gone, so a page starting again finds itself signed out.
 */
export function announceSignOut(win?: Window): void {
  const mark = newMark();
  known = mark;
  try {
    local(win)?.setItem(SIGNED_OUT_KEY, mark);
  } catch {
    // Storage blocked: the channel still tells the pages open now.
  }
  try {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(SIGNED_OUT_CHANNEL);
    channel.postMessage({ type: 'signed-out', mark });
    channel.close();
  } catch {
    // No channel here: the other pages see the mark in storage.
  }
}

export interface WatchSignOutOptions {
  /** How the page starts again: a reload at its own address. */
  restart?: () => void;
}

/**
 * From now on, a sign-out on another page of this browser starts this page again signed out (once per sign-out).
 * Returns the undo (tests).
 */
export function watchSignOutElsewhere(win: Window = window, options: WatchSignOutOptions = {}): () => void {
  const restart = options.restart ?? (() => win.location.reload());
  known = storedMark(win);
  let restarting = false;
  const consider = (value: unknown) => {
    const mark = markOf(value);
    if (!mark || mark === known || restarting) return;
    known = mark;
    const path = win.location.pathname.replace(/(.)\/+$/, '$1');
    if (SIGN_IN_PAGES.includes(path)) return;
    restarting = true;
    try {
      restart();
    } catch {
      restarting = false;
    }
  };
  const look = () => consider(storedMark(win));
  const onStorage = (event: StorageEvent) => {
    if (event.key === SIGNED_OUT_KEY) consider(event.newValue);
  };
  // Back and Forward bring a kept page back as it was, and a frozen tab wakes up: neither heard what happened.
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) look();
  };
  const onVisible = () => {
    if (win.document.visibilityState === 'visible') look();
  };
  win.addEventListener('storage', onStorage);
  win.addEventListener('pageshow', onPageShow);
  win.document.addEventListener('visibilitychange', onVisible);
  win.document.addEventListener('resume', look);
  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(SIGNED_OUT_CHANNEL);
      channel.onmessage = (event: MessageEvent) => {
        const data = event.data as { type?: unknown; mark?: unknown } | null;
        if (data?.type === 'signed-out') consider(data.mark);
      };
    }
  } catch {
    channel = null;
  }
  return () => {
    win.removeEventListener('storage', onStorage);
    win.removeEventListener('pageshow', onPageShow);
    win.document.removeEventListener('visibilitychange', onVisible);
    win.document.removeEventListener('resume', look);
    channel?.close();
  };
}
