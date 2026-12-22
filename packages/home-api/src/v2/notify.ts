/**
 * Per-person phone and browser notifications on a Home box (2.8; docs/decisions/home.md).
 *
 * Mirrors Whombat's Link push-through-the-box flow (`@whombat/protocol` `NativePushToken`, `push.token.set` /
 * `push.token.clear`, control-contracts `push.register` / `push.unregister` / `push.send`, docs/decisions/whombat-link.md):
 * a person on a Home box may have no Whombat cloud account, so their phone (APNs/FCM) or browser (Web Push subscribed
 * with control's VAPID key) hands its own push token directly to the Home box inside their sealed app session
 * (`notify.register`). The Home box ties the token to that session's way in (`WayInId`) and, while the box's own Link
 * is on, registers it at control via `push.register` to receive an opaque `PushHandle` bound to this Home box. Pushes
 * go through control's `push.send` with those handles, keyed-hash `ref` and `collapseKey`, a short preview, and
 * `urgent: true` when allowed.
 *
 * While the Home box's own Link is off, nothing talks to control and no pushes are sent: `notify.register` keeps the
 * token locally and answers `{registered: false, link: false}`, registering it once the owner turns Link on. Every
 * `notify.*` read and write reports `link` so the app tells the person when Link is off. Removing a device
 * (`notify.unregister`, `me.ways.remove`, `people.ways.remove`, `people.remove`) forgets the token and calls control's
 * `push.unregister` while control knows the box. Raw push tokens and control handles are secrets and are never
 * returned over the Home API.
 *
 * From 2.30 each person keeps their own quiet hours (`quiet`): a daily window in their own time zone during which an
 * ordinary incident alert waits until it ends (`incident-alerts.ts`). Only they set it; nobody reads anyone else's.
 */
import { z } from 'zod';
import { Name, Timestamp } from '../common.js';
import { TimeZone } from './discovery.js';
import { HOME_PASSKEY_DEVICES_MAX, HOME_WAYS_MAX, WayInId } from './people.js';
import { ClockTime } from './rules.js';

/** The minor of major 2 that brings per-person push registration and notification settings to the Home box. */
export const HOME_NOTIFY_MINOR = 8;
/** The box identifies each known notification app without sharing its token or package id. */
export const HOME_NOTIFY_APP_MINOR = 44;
/** The person may suppress preview text separately for each registered way in. */
export const HOME_NOTIFY_PREVIEWS_MINOR = 47;

/** Push transports a Home box registers with control (`@whombat/protocol` `NativePushToken`). */
export const HOME_PUSH_PLATFORMS = ['apns', 'fcm', 'webpush'] as const;
export const HomePushPlatform = z.enum(HOME_PUSH_PLATFORMS);
export type HomePushPlatform = z.infer<typeof HomePushPlatform>;

/**
 * A browser's Web Push keys (RFC 8291, `PushSubscription.toJSON()`), carried inside `HomePushToken.webPush` when
 * `platform === 'webpush'`. Matches `@whombat/protocol` `WebPushKeys` so the Home box passes it straight to control's
 * `push.register`.
 */
export const HomeWebPushKeys = z.strictObject({
  p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
  auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  expirationTime: z.number().int().min(0).max(4_102_444_800_000).nullable(),
});
export type HomeWebPushKeys = z.infer<typeof HomeWebPushKeys>;

const WEB_PUSH_ENDPOINT_RE = /^https:[/][/][\x21-\x7e]+$/;

const HomePushTokenShape = z.strictObject({
  platform: HomePushPlatform,
  token: z
    .string()
    .min(16)
    .max(4_096)
    .regex(/^[\x21-\x7e]+$/),
  appId: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9._:-]+$/),
  webPush: HomeWebPushKeys.optional(),
});

/** Whether `token` carries the fields its platform requires (`webPush` and an HTTPS endpoint iff `webpush`). */
export function homePushTokenComplete(token: z.infer<typeof HomePushTokenShape>): boolean {
  if (token.platform === 'webpush') {
    return (
      token.webPush !== undefined && token.token.length <= 2_048 && WEB_PUSH_ENDPOINT_RE.test(token.token)
    );
  }
  return token.webPush === undefined;
}

/**
 * A phone's APNs/FCM token or a browser's Web Push endpoint and keys (`platform: 'webpush'`, `appId: 'webpush'`),
 * handed to the Home box in `notify.register`. Exact mirror of `@whombat/protocol` `NativePushToken`.
 */
export const HomePushToken = HomePushTokenShape.refine(
  homePushTokenComplete,
  'webPush keys and an https endpoint are required iff platform is webpush',
);
export type HomePushToken = z.infer<typeof HomePushToken>;

/* How a phone tells the alarm's and the detectors' messages (2.59) ------------------------------------------------- */

/**
 * The push kind of what the home's alarm and its smoke, gas and water detectors send (`PushKind`). The Home box sends
 * those as `security` and `urgent`; a routine's message is `run`, urgent or not; its other `security` pushes (someone
 * wants to join, support visits) are never urgent. Both words already reach every phone, so nothing in between changes.
 *
 * So a phone sounds its alarm only for a push that is both. A tap on any `security` push first asks
 * `notify.alert.open` with its ref: `alert` says what it is `about`; `unknown` is one of the others.
 */
export const HOME_GUARD_PUSH_KIND = 'security';
export function homeGuardPush(push: { readonly kind: string; readonly urgent: boolean }): boolean {
  return push.kind === HOME_GUARD_PUSH_KIND && push.urgent;
}

/* Calls ---------------------------------------------------------------------------------------------------------- */

export const HomeNotifyNothing = z.strictObject({});

/** One of this person's phones or browsers registered for notifications on this Home box. */
export const NotifyDeviceRow = z.object({
  way: WayInId,
  name: Name,
  platform: HomePushPlatform,
  /** Absent on older boxes and for unrecognised registrations. This is a label, never proof of a shared phone. */
  app: z.enum(['home', 'whombat', 'browser']).optional(),
  /** Optional on 2.47. Even when allowed here, a shared phone may still get a generic alert. */
  previews: z.boolean().optional(),
  /** True for the phone or browser making this call. */
  thisOne: z.boolean(),
  /** True when control holds a live handle for this device; false while waiting for the box's own Link. */
  registered: z.boolean(),
  since: Timestamp,
});
export type NotifyDeviceRow = z.infer<typeof NotifyDeviceRow>;

/** This person's notification devices on this Home box, plus whether the box's own Link is on. */
export const NotifyDevicesOutput = z.object({
  devices: z.array(NotifyDeviceRow).max(HOME_WAYS_MAX + HOME_PASSKEY_DEVICES_MAX),
  /** Whether the Home box's own Link is on now; when false, no pushes go out. */
  link: z.boolean(),
});
export type NotifyDevicesOutput = z.infer<typeof NotifyDevicesOutput>;

/** Register the current session's phone or browser for pushes from this Home box. */
export const NotifyRegisterInput = z.strictObject({
  token: HomePushToken,
});
export type NotifyRegisterInput = z.infer<typeof NotifyRegisterInput>;

export const NotifyRegisterOutput = z.object({
  way: WayInId,
  /** True when registered at control now; false when kept locally until the box's own Link is on. */
  registered: z.boolean(),
  /** Whether the Home box's own Link is on now. */
  link: z.boolean(),
  /** The Home box's control device id when known, so browsers can match Web Push `from` codes. */
  device: z.string().min(1).max(64).optional(),
});
export type NotifyRegisterOutput = z.infer<typeof NotifyRegisterOutput>;

/** Remove a phone or browser from this Home box's pushes; omitted `way` unregisters the current session's device. */
export const NotifyUnregisterInput = z.strictObject({
  way: WayInId.optional(),
});
export type NotifyUnregisterInput = z.infer<typeof NotifyUnregisterInput>;

export const NotifyUnregisterOutput = z.object({
  removed: z.boolean(),
});
export type NotifyUnregisterOutput = z.infer<typeof NotifyUnregisterOutput>;

/**
 * A person's quiet hours (2.30): from `from` until `to` each day, local time in `timeZone` (`to` before `from` runs
 * through midnight; never equal). Daylight saving moves the window with the wall clock. The Home box answers
 * `invalid_input` at `quiet.timeZone` for a zone it doesn't know.
 */
export const NotifyQuietHours = z
  .strictObject({ from: ClockTime, to: ClockTime, timeZone: TimeZone })
  .refine((q) => q.from !== q.to, 'a window has a length');
export type NotifyQuietHours = z.infer<typeof NotifyQuietHours>;

/** A person's own notification settings on this Home box. */
export const NotifySettings = z.object({
  /** Phone messages sent by rules (`do: 'notify'`). */
  rules: z.boolean(),
  /** Device problems (unreachable, low battery, sensor fault). */
  deviceProblems: z.boolean(),
  /** Home box problems (backup failed, storage, update error). */
  boxProblems: z.boolean(),
  /** From 2.55: a gate, garage door or lock that stays open, or didn't close. Absent below 2.55. */
  doors: z.boolean().optional(),
  /** Whether urgent messages may be sent time-sensitive (iOS) / high-priority (Android). */
  urgent: z.boolean(),
  /** Whether the Home box's own Link is on now; when false, no pushes go out. */
  link: z.boolean(),
  /** From 2.30: their quiet hours, or null for none. Absent from an older Home box, and below 2.30. */
  quiet: NotifyQuietHours.nullable().optional(),
  /**
   * From 2.59: alerts from the home's alarm, and warnings from its safety sensors. Both on unless the person turns them
   * off, both through quiet hours, and always sent as urgent, whatever `urgent` says.
   */
  alarm: z.boolean().optional(),
  safety: z.boolean().optional(),
});
export type NotifySettings = z.infer<typeof NotifySettings>;

export const NotifySettingsSetInput = z
  .strictObject({
    /** Change one of your own devices, separately from the account-wide preferences. */
    devicePreview: z.strictObject({ way: WayInId, enabled: z.boolean() }).optional(),
    rules: z.boolean().optional(),
    deviceProblems: z.boolean().optional(),
    boxProblems: z.boolean().optional(),
    doors: z.boolean().optional(),
    urgent: z.boolean().optional(),
    /** From 2.30: set (or with null clear) their quiet hours. Refused below 2.30 (`readCall`). */
    quiet: NotifyQuietHours.nullable().optional(),
    /** From 2.59. Refused below it (`readCall`). */
    alarm: z.boolean().optional(),
    safety: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.devicePreview !== undefined
        ? Object.keys(v).length === 1
        : v.rules !== undefined ||
          v.deviceProblems !== undefined ||
          v.boxProblems !== undefined ||
          v.doors !== undefined ||
          v.urgent !== undefined ||
          v.quiet !== undefined ||
          v.alarm !== undefined ||
          v.safety !== undefined,
    'set one device preview or one or more personal settings',
  );
export type NotifySettingsSetInput = z.infer<typeof NotifySettingsSetInput>;

/* `notify.test` (2.59) ------------------------------------------------------------------------------------------------ */

/** The minor that brings `notify.test`. */
export const HOME_NOTIFY_TEST_MINOR = 59;

/**
 * Test this phone: one message to the phone or browser that asks and no other, sent exactly as the alarm's and the
 * detectors' are (`homeGuardPush`), marked as a test, whatever its owner's own choices and quiet hours are. Anyone may, a
 * few times in ten minutes.
 */
export const NotifyTestInput = z.strictObject({});
export type NotifyTestInput = z.infer<typeof NotifyTestInput>;
/**
 * `not_registered`: this phone gets no messages from this home yet (`notify.register`). `link_off`: nothing leaves the
 * home now. `too_soon`: tested a few times just now. `unreachable`: the message service didn't answer.
 */
export const NOTIFY_TEST_REFUSALS = ['not_registered', 'link_off', 'too_soon', 'unreachable'] as const;
export const NotifyTestOutput = z.discriminatedUnion('status', [
  /**
   * The message service took it: no more is known. It arrived once this phone gets a push with this `ref`, or the
   * person says so.
   */
  z.strictObject({ status: z.literal('sent'), ref: z.string().regex(/^[A-Za-z0-9_-]{22}$/) }),
  z.strictObject({ status: z.literal('refused'), why: z.enum(NOTIFY_TEST_REFUSALS) }),
]);
export type NotifyTestOutput = z.infer<typeof NotifyTestOutput>;
