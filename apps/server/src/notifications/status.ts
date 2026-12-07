/**
 * `notifications_status`, shaped (pure): the person's notification setup as the assistant reads it, from what the box
 * knows (docs/decisions/notifications.md): their devices and how a push reaches each, what holds pushes back now (Do
 * not disturb, quiet hours, a chat open on one of their devices, an older app used in the last minute), previews,
 * the chats set to other than usual and email. No token, key or handle leaves here, only whether there is one.
 */
import {
  inQuietHours,
  isDndActive,
  type NotificationChatChoice,
  type NotificationDevice,
  type NotificationPreferences,
  type NotificationsStatusOutput,
} from '@whombat/core';
import { localIso } from '../weather/forecast';

/** One of the person's enrolled devices (a browser profile or an app install), as far as push goes. */
export interface EndpointFacts {
  label: string;
  platform: 'web' | 'android' | 'ios' | 'desktop' | 'cli';
  createdAt: Date;
  lastSeenAt: Date | null;
  /** It registered for pushes through its Whombat account (control's handle). */
  accountPush: boolean;
  /** It gave this box its own push token (push through the box, Whombat Link)… */
  boxToken: boolean;
  /** …and Whombat Link took it. */
  boxPush: boolean;
}

/** A device registered with this box's own push transports (Firebase, Apple, web push). */
export interface DeviceFacts {
  name: string | null;
  platform: 'android' | 'ios' | 'web';
  provider: 'fcm' | 'apns' | 'webpush';
  createdAt: Date;
  lastSeenAt: Date | null;
}

export interface NotificationFacts {
  now: Date;
  /** The person's zone, else the Whombat's. */
  timeZone: string;
  prefs: NotificationPreferences;
  endpoints: readonly EndpointFacts[];
  devices: readonly DeviceFacts[];
  chats: readonly NotificationChatChoice[];
  /** What the person's devices show now, named. */
  onScreen: readonly { where: string; thread: boolean }[];
  /** An older app that doesn't say what it shows was used in the last minute. */
  olderAppOpen: boolean;
  /** Whombat Link is on and known to Whombat: the apps' pushes go through it, none go while it is off. */
  linkOn: boolean;
  email: { available: boolean; link: { offline: boolean; notifications: boolean } | null };
}

/** Devices in one answer: those that get pushes first, then the latest seen. */
export const NOTIFICATION_DEVICES_MAX = 20;
/** Chats and channels in one answer. */
export const NOTIFICATION_CHATS_MAX = 50;

const PLATFORM_WORDS: Record<EndpointFacts['platform'], string> = {
  web: 'web browser',
  android: 'Android app',
  ios: 'iPhone or iPad app',
  desktop: 'desktop app',
  cli: 'command line',
};

const PROVIDER_WORDS: Record<DeviceFacts['provider'], string> = {
  fcm: 'Google’s push service (Firebase)',
  apns: 'Apple’s push service',
  webpush: 'web push in the browser',
};

/** What the agent hears (English, to the agent only). */
export const NOTIFICATIONS_STATUS_TEXT = {
  notHere: 'Only in the person’s own chat.',
  via: {
    link: 'Whombat Link',
    account: 'Whombat’s push service',
    waiting: 'Signed up for pushes, but Whombat Link hasn’t taken it yet',
    off: 'Notifications aren’t turned on in that app or browser',
    linkOff: 'Signed up for pushes, but none go while Whombat Link is off',
    never: 'Never gets pushes',
  },
  how: 'Pushes wait while Do not disturb or quiet hours are on, and every push then waits in the Inbox. A message’s push also waits while one of their devices shows that chat or thread. A chat at none notifies only for what needs them. Answer in a sentence or two; change a setting only when they ask (settings_find).',
  noDevice:
    'No device of theirs can get pushes: they turn on notifications in the Whombat app on their phone, or allow them in the browser.',
} as const;

function endpointDevice(e: EndpointFacts, timeZone: string, linkOn: boolean): NotificationDevice {
  const words = NOTIFICATIONS_STATUS_TEXT.via;
  // An app's pushes go through Whombat Link, its own token's and its account's alike: none while Link is off.
  const [pushes, via] =
    e.platform === 'cli'
      ? [false, words.never]
      : !linkOn && (e.boxPush || e.accountPush || e.boxToken)
        ? [false, words.linkOff]
        : e.boxPush
          ? [true, words.link]
          : e.accountPush
            ? [true, words.account]
            : e.boxToken
              ? [false, words.waiting]
              : [false, words.off];
  return {
    name: e.label,
    platform: PLATFORM_WORDS[e.platform],
    pushes,
    via,
    added: localIso(e.createdAt.getTime(), timeZone),
    ...(e.lastSeenAt ? { lastSeen: localIso(e.lastSeenAt.getTime(), timeZone) } : {}),
  };
}

function ownDevice(d: DeviceFacts, timeZone: string): NotificationDevice {
  return {
    name: d.name?.trim() || PLATFORM_WORDS[d.platform],
    platform: PLATFORM_WORDS[d.platform],
    pushes: true,
    via: PROVIDER_WORDS[d.provider],
    added: localIso(d.createdAt.getTime(), timeZone),
    ...(d.lastSeenAt ? { lastSeen: localIso(d.lastSeenAt.getTime(), timeZone) } : {}),
  };
}

const seenMs = (d: { lastSeenAt: Date | null; createdAt: Date }) => (d.lastSeenAt ?? d.createdAt).getTime();

/** The answer (pure). */
export function notificationsAnswer(
  f: NotificationFacts,
): Extract<NotificationsStatusOutput, { status: 'ok' }> {
  const rows = [
    ...f.endpoints.map((e) => ({ seen: seenMs(e), device: endpointDevice(e, f.timeZone, f.linkOn) })),
    ...f.devices.map((d) => ({ seen: seenMs(d), device: ownDevice(d, f.timeZone) })),
  ];
  rows.sort((a, b) => Number(b.device.pushes) - Number(a.device.pushes) || b.seen - a.seen);
  const devices = rows.slice(0, NOTIFICATION_DEVICES_MAX).map((r) => r.device);
  const { prefs } = f;
  const dnd = isDndActive(prefs, f.now) && prefs.dndUntil;
  const schedule = prefs.schedule;
  const note = devices.some((d) => d.pushes)
    ? NOTIFICATIONS_STATUS_TEXT.how
    : `${NOTIFICATIONS_STATUS_TEXT.noDevice} ${NOTIFICATIONS_STATUS_TEXT.how}`;
  return {
    status: 'ok',
    devices,
    heldNow: {
      ...(dnd ? { doNotDisturbUntil: localIso(new Date(dnd).getTime(), f.timeZone) } : {}),
      quietHours: inQuietHours(schedule, f.now, f.timeZone),
      ...(schedule.enabled
        ? { quietHoursSet: { from: schedule.start, to: schedule.end, days: [...schedule.days] } }
        : {}),
      onScreen: f.onScreen.slice(0, NOTIFICATION_CHATS_MAX),
      olderAppOpen: f.olderAppOpen,
    },
    previews: prefs.previews !== false,
    threadReplies: prefs.threadReplies !== false,
    chats: f.chats.slice(0, NOTIFICATION_CHATS_MAX),
    email: {
      available: f.email.available,
      digest: prefs.email,
      ...(f.email.link
        ? { link: { offlineWarning: f.email.link.offline, notifications: f.email.link.notifications } }
        : {}),
    },
    note,
  };
}
