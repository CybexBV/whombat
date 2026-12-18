/**
 * Home API 2.44: the Home box's issues, read once for Whombat's Inbox (docs/contracts/home-inbox.md).
 *
 * A person who owns both a Whombat and a Home box may see the Home box's issues that need them in Whombat's Inbox. That
 * read is authorized on its own: it opens no app session, adds no way in and grants nothing else. On the app session's
 * sealed channel (`HOME_APP_PROLOGUE`, pinned to the Home box's key), after the Home box's `app_ready` says 2.44 or
 * later, the app sends `app_inbox_start` instead of `app_hello`, with its version only, and then asks the person for a
 * touch. A touch can take far longer than the first frame of a session may, so `app_inbox_start` is what lets the Home
 * box wait for it: once, for this read only, for at most `HOME_INBOX_WAIT_SECONDS`, and for at most
 * `HOME_INBOX_WAITING_MAX` reads at a time, outside the room it keeps for app sessions. The app then sends `app_inbox`
 * with a passkey assertion over `homeInboxChallenge`. The Home box checks the touch is its owner's, answers
 * `app_inbox_summary` (the home's name and a few counts, nothing a camera, sensor or control would tell) or
 * `app_refused`, and closes. The app makes its key for the one read and throws it away; the Home box keeps neither that
 * key nor the touch, and lets nobody in with them.
 *
 * The frames are strict and stay out of `AppFrame`: an ordinary session never carries them, and this read never
 * carries an ordinary frame.
 */
import { z } from 'zod';
import { Count, Name } from '../common.js';
import { PeerIdString } from '../pairing.js';
import { HomeApiVersion, WhoMustUpdate } from '../version.js';
import { AppNonce, PasskeyAssertion } from './app-session.js';
import { HOME_JOINS_WAITING_MAX } from './people.js';

/** The minor of major 2 that reads the Home box's issues for Whombat's Inbox. */
export const HOME_INBOX_MINOR = 44;

/** Whether a Home box (or an app) speaking `api` reads `app_inbox_start` and `app_inbox`. */
export function homeInboxSpoken(api: HomeApiVersion | null | undefined): boolean {
  return Boolean(api && api.major === 2 && api.minor >= HOME_INBOX_MINOR);
}

/** The longest an app asks the person for their touch, counted from sending `app_inbox_start`. */
export const HOME_INBOX_TOUCH_SECONDS = 120;

/**
 * How long a Home box waits for `app_inbox` after `app_inbox_start`: the touch's time and a little more for the frame's
 * way back over a slow route. One wait per read, never longer and never again; then the Home box closes unanswered.
 */
export const HOME_INBOX_WAIT_SECONDS = HOME_INBOX_TOUCH_SECONDS + 10;

/**
 * The most reads one Home box lets wait for a touch at once. They wait outside the room kept for app sessions and their
 * handshakes, so waiting reads never keep a phone out; one more `app_inbox_start` is closed unanswered.
 */
export const HOME_INBOX_WAITING_MAX = 4;

export const HOME_INBOX_CHALLENGE_TAG = 'whombat-home-inbox/2';

const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

/**
 * The passkey's challenge for one read: `lv_cat("whombat-home-inbox/2", homeBoxPeerId, appPeerId, nonce)`, laid out
 * as `homePasskeyChallenge` with its own tag. It binds the touch to this Home box, this read's key and this channel's
 * nonce, and its tag keeps it apart from a sign-in: a touch made for the Inbox never lets a phone or browser in, and a
 * sign-in's touch never reads the Inbox.
 */
export function homeInboxChallenge(read: {
  homeBoxPeerId: string;
  appPeerId: string;
  nonce: string;
}): Uint8Array {
  const out: number[] = [];
  for (const part of [
    HOME_INBOX_CHALLENGE_TAG,
    PeerIdString.parse(read.homeBoxPeerId),
    PeerIdString.parse(read.appPeerId),
    AppNonce.parse(read.nonce),
  ]) {
    // Every part is ASCII and shorter than 128 bytes, so its LEB128 length is one byte.
    out.push(part.length, ...ascii(part));
  }
  return Uint8Array.from(out);
}

/** The version as these frames carry it: the two numbers and nothing else. */
const InboxApi = z.strictObject(HomeApiVersion.shape);

/**
 * App → Home box, the app's first frame instead of `app_hello`: its version and nothing else. Sent right after
 * `app_ready`, before the person is asked, so the Home box knows to wait for a touch.
 */
export const AppInboxStart = z.strictObject({
  t: z.literal('app_inbox_start'),
  api: InboxApi,
});
export type AppInboxStart = z.infer<typeof AppInboxStart>;

/** App → Home box, the app's second and last frame: the owner's touch and nothing else. */
export const AppInbox = z.strictObject({
  t: z.literal('app_inbox'),
  passkey: PasskeyAssertion,
});
export type AppInbox = z.infer<typeof AppInbox>;

/**
 * Home box → app: what needs the owner now, and nothing more. `joins`: people waiting for the owner's yes (`joins`).
 * `backupLate`: the home's backup is later than its schedule allows. `devices`: devices that need a look (`health`'s
 * not responding and battery low). `paused`: the owner paused control (`pause`).
 */
export const AppInboxSummary = z.strictObject({
  t: z.literal('app_inbox_summary'),
  home: Name,
  joins: z.number().int().min(0).max(HOME_JOINS_WAITING_MAX),
  backupLate: z.boolean(),
  devices: Count,
  paused: z.boolean(),
});
export type AppInboxSummary = z.infer<typeof AppInboxSummary>;

/** The summary as the app keeps it for the Inbox: the frame without its tag. */
export type HomeInboxSummary = Omit<AppInboxSummary, 't'>;

/**
 * The Home box's refusal of a read, and then it closes. `unsupported_version`: the app's `api` isn't 2.44 or later of
 * the Home box's major (the answer to `app_inbox_start`). `passkey`: the touch isn't the owner's (another challenge, a
 * passkey the Home box doesn't know, a bad signature, or someone else's), and it doesn't say which, so a touch that
 * isn't the owner's learns nothing of the home.
 */
export const AppInboxRefused = z.discriminatedUnion('reason', [
  z.strictObject({
    t: z.literal('app_refused'),
    reason: z.literal('unsupported_version'),
    api: InboxApi,
    whoMustUpdate: WhoMustUpdate,
  }),
  z.strictObject({ t: z.literal('app_refused'), reason: z.literal('passkey') }),
]);
export type AppInboxRefused = z.infer<typeof AppInboxRefused>;

/** Home box → app: the one answer to `app_inbox`, or a refusal of `app_inbox_start`. */
export const AppInboxReply = z.discriminatedUnion('t', [AppInboxSummary, AppInboxRefused]);
export type AppInboxReply = z.infer<typeof AppInboxReply>;

/**
 * What a Home box does with an app's first frame when its `t` is `app_inbox_start`: `ok` when both speak 2.44 or later
 * of the same major, with the minor they then share, and it waits for `app_inbox` (`HOME_INBOX_WAIT_SECONDS`, once);
 * otherwise it sends `refused` and closes. `refused: null`: the frame isn't a well-formed `app_inbox_start`, and the
 * Home box closes without an answer.
 */
export function readAppInboxStart(
  frame: unknown,
  own: HomeApiVersion,
):
  | { ok: true; minor: number }
  | { ok: false; refused: Extract<AppInboxRefused, { reason: 'unsupported_version' }> | null } {
  const parsed = AppInboxStart.safeParse(frame);
  if (!parsed.success) return { ok: false, refused: null };
  const { api } = parsed.data;
  if (homeInboxSpoken(api) && homeInboxSpoken(own) && api.major === own.major) {
    return { ok: true, minor: Math.min(api.minor, own.minor) };
  }
  const whoMustUpdate =
    api.major !== own.major
      ? api.major < own.major
        ? 'whombat'
        : 'home_box'
      : api.minor < HOME_INBOX_MINOR
        ? 'whombat'
        : 'home_box';
  return {
    ok: false,
    refused: {
      t: 'app_refused',
      reason: 'unsupported_version',
      api: { major: own.major, minor: own.minor },
      whoMustUpdate,
    },
  };
}

/**
 * What a Home box does with the frame that follows an accepted `app_inbox_start`: the touch, or `null` for anything
 * else (another `app_inbox_start`, an ordinary frame, a frame with more or less in it), and then it closes unanswered.
 */
export function readAppInbox(frame: unknown): PasskeyAssertion | null {
  const parsed = AppInbox.safeParse(frame);
  return parsed.success ? parsed.data.passkey : null;
}
