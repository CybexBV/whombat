/**
 * Test this phone (Home API 2.59, `notify.test`): one marked message to the phone or browser that asks, sent the way the
 * alarm's and the detectors' are. Home only knows that the message service took it, so the app says “Sent” and asks
 * whether it rang. It says that the message arrived only once a push with the same `ref` came in here or was tapped.
 */
import { HOME_NOTIFY_TEST_MINOR, type HomeApiVersion, type NotifyTestOutput } from '@whombat/home-api/v2';
import type { HomeAppApi } from './api';
import type { HomeNotifyWords } from './words';

export type HomeNotifyTest =
  | { status: 'idle' }
  | { status: 'sending' }
  | { status: 'sent'; ref: string }
  | { status: 'refused'; why: Extract<NotifyTestOutput, { status: 'refused' }>['why'] }
  /** No answer came: unknown whether it was sent. */
  | { status: 'lost' };

export function homeNotifyTestSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_NOTIFY_TEST_MINOR;
}

const IDLE: HomeNotifyTest = { status: 'idle' };
/** A test of an hour ago says nothing about this phone now. */
const KEEP_MS = 10 * 60_000;
/** Enough to know a test's own push again; the rest is of no use here. */
const SEEN_MAX = 32;

const tests = new Map<string, { test: HomeNotifyTest; at: number }>();
const seen: string[] = [];
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
  version++;
  for (const l of listeners) l();
};

/** A push reached this phone or browser, or was tapped: its ref, whoever sent it. */
export function homePushArrived(ref: string | null | undefined): void {
  if (!ref || seen.includes(ref)) return;
  seen.push(ref);
  if (seen.length > SEEN_MAX) seen.shift();
  changed();
}

/** For React: called when a test or an arrival changes; and what changed last, as a number. */
export const homeNotifyTests = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  version: () => version,
};

/** The last test of this phone on this Home box, also after its message was tapped and other pages came between. */
export function homeNotifyTestOf(box: string, now = Date.now()): HomeNotifyTest & { arrived: boolean } {
  const kept = tests.get(box);
  const test = kept && now - kept.at < KEEP_MS ? kept.test : IDLE;
  return { ...test, arrived: test.status === 'sent' && seen.includes(test.ref) };
}

/** Sends one test, never by itself and never twice at once. */
export async function sendHomeNotifyTest(app: HomeAppApi, box: string, now = Date.now): Promise<void> {
  if (tests.get(box)?.test.status === 'sending') return;
  const keep = (test: HomeNotifyTest) => {
    tests.set(box, { test, at: now() });
    changed();
  };
  keep({ status: 'sending' });
  try {
    const out = await app.call('notify.test', {});
    keep(out.status === 'sent' ? { status: 'sent', ref: out.ref } : { status: 'refused', why: out.why });
  } catch {
    keep({ status: 'lost' });
  }
}

/** What the page says about the last test, and whether to offer turning messages on. */
export function homeNotifyTestLine(
  test: ReturnType<typeof homeNotifyTestOf>,
  device: 'phone' | 'browser',
  w: HomeNotifyWords,
): { text: string; bad: boolean; turnOn: boolean } | null {
  const plain = (text: string, bad = false) => ({ text, bad, turnOn: false });
  switch (test.status) {
    case 'idle':
      return null;
    case 'sending':
      return plain(w.test.sending);
    case 'sent':
      if (test.arrived) return plain(w.test.arrived[device]);
      return plain(`${w.test.sent} ${w.test.silent[device]}`);
    case 'refused':
      return {
        text: test.why === 'not_registered' ? w.test.notRegistered[device] : w.test.refused[test.why],
        bad: true,
        turnOn: test.why === 'not_registered',
      };
    case 'lost':
      return plain(w.test.lost, true);
  }
}
