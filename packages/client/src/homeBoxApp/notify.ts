/**
 * Phone messages from a Home box (Home API 2.8; docs/decisions/home.md): the person's phone or browser hands its own
 * push token to the Home box in their sealed session (`notify.register`), and the Home box sends through control while
 * its own Link is on. Pure and shared by the web and the phone: whether the box speaks it, a browser subscription in
 * the Home box's shape, registering and removing, which Home box a tapped message came from, and where it opens.
 *
 * A Home box's push carries only a kind and an opaque ref, and Home API 2.8 has no call that maps the ref back, so a
 * tap opens by its kind: an automation's message the automation that ran last, a device problem the device when it is
 * the only one that needs a look, a problem with the box its Settings. From 2.30 an automation's tap is first opened
 * as an incident alert by its ref (`incidentAlerts.ts`), and from 2.59 so is the alarm's and a detector's.
 */
import {
  HOME_GUARD_PUSH_KIND,
  HOME_NOTIFY_MINOR,
  type HomeApiVersion,
  type HomePushToken,
  type NotifyRegisterOutput,
  type NotifySettings,
} from '@whombat/home-api/v2';
import { pushFromCode } from '../managed/push';
import type { HomeAppApi } from './api';
import { fillWords, type HomeNotifyWords } from './words';

export * from './notifyTest';

/** Whether a Home box has phone messages: Home API 2 from the minor that brought them. */
export function homeNotifySpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_NOTIFY_MINOR;
}

/** A browser's Web Push subscription, as `PushSubscription.toJSON()` gives it. */
export interface WebPushSubscriptionLike {
  endpoint?: string | null;
  expirationTime?: number | null;
  keys?: { p256dh?: string; auth?: string } | Record<string, string>;
}

/** A browser's subscription as the Home box takes it; null when it lacks its keys. */
export function homeWebPushToken(sub: WebPushSubscriptionLike): HomePushToken | null {
  const p256dh = sub.keys?.p256dh;
  const auth = sub.keys?.auth;
  if (!sub.endpoint || !p256dh || !auth) return null;
  return {
    platform: 'webpush',
    token: sub.endpoint,
    appId: 'webpush',
    webPush: { p256dh, auth, expirationTime: sub.expirationTime ?? null },
  };
}

/** Hands this phone's or browser's token to the Home box; it says whether control has it yet (`link`). */
export function registerHomeNotify(app: HomeAppApi, token: HomePushToken): Promise<NotifyRegisterOutput> {
  return app.call('notify.register', { token });
}

/**
 * Takes this phone or browser (or, with `way`, another of the person's) off the Home box's messages, letting transport
 * or box failures reject so the caller can show an error or keep a pending retry.
 */
export async function removeHomeNotify(app: HomeAppApi, way?: string): Promise<boolean> {
  const out = await app.call('notify.unregister', way ? { way } : {});
  return out.removed;
}

/**
 * Takes this phone or browser (or, with `way`, another of the person's) off the Home box's messages. A box that can't be
 * reached now is no failure here: leaving or signing out goes on, and the box forgets the way with the person.
 */
export async function unregisterHomeNotify(app: HomeAppApi, way?: string): Promise<boolean> {
  try {
    return await removeHomeNotify(app, way);
  } catch {
    return false;
  }
}

/** The push kinds a Home box sends, by what the message is about. */
export const HOME_PUSH_KINDS = {
  /** A message an automation sends (`do: 'notify'`). */
  rule: 'run',
  /** A device stops answering, or its battery runs low. */
  device: 'generic',
  /** The alarm and the detectors, urgent (2.59); without a hurry, someone who wants to join or a support visit. */
  guard: HOME_GUARD_PUSH_KIND,
  /** The Home box itself: a backup, an update, storage or its safety. */
  box: ['backup', 'update', HOME_GUARD_PUSH_KIND],
} as const;

/** Where a tapped message from a Home box opens. */
export type HomePushPlace =
  /** An incident alert for this person on this device, by its push's ref (2.30, `incidentAlerts.ts`). */
  | { to: 'alert'; ref: string }
  /** The alarm's or the detectors' own message (2.59): their card on Home. */
  | { to: 'alarm' }
  | { to: 'safety' }
  | { to: 'rule'; rule: string }
  | { to: 'automations' }
  | { to: 'device'; device: string }
  | { to: 'devices' }
  | { to: 'settings' }
  | { to: 'home' };

/** What a push of this kind is about. */
export function homePushAbout(kind: string): 'rule' | 'device' | 'box' | null {
  if (kind === HOME_PUSH_KINDS.rule || kind === 'message') return 'rule';
  if (kind === HOME_PUSH_KINDS.device) return 'device';
  if ((HOME_PUSH_KINDS.box as readonly string[]).includes(kind)) return 'box';
  return null;
}

/** An automation that ran longer ago than this didn't send the message just tapped. */
const RAN_LATELY_MS = 24 * 60 * 60 * 1000;

/**
 * Where a tapped message opens, asking the Home box what it can: the automation that ran last (within a day), the
 * device when it is the only one that needs a look, or the page that lists them. Anything the box can't say opens Home.
 */
export async function resolveHomePush(
  app: HomeAppApi,
  kind: string,
  now: () => number = Date.now,
): Promise<HomePushPlace> {
  const about = homePushAbout(kind);
  if (about === 'box') return { to: 'settings' };
  if (about === 'device') {
    try {
      const health = await app.call('health', { limit: 2 });
      const only = health.rows.length === 1 ? health.rows[0] : undefined;
      return only ? { to: 'device', device: only.device } : { to: 'devices' };
    } catch {
      return { to: 'devices' };
    }
  }
  if (about === 'rule') {
    try {
      const { rules } = await app.call('rules', { limit: 100 });
      let latest: { rule: string; at: number } | null = null;
      for (const row of rules) {
        const at = row.lastRun ? Date.parse(row.lastRun.at) : Number.NaN;
        if (Number.isFinite(at) && (!latest || at > latest.at)) latest = { rule: row.rule, at };
      }
      return latest && now() - latest.at <= RAN_LATELY_MS
        ? { to: 'rule', rule: latest.rule }
        : { to: 'automations' };
    } catch {
      return { to: 'automations' };
    }
  }
  return { to: 'home' };
}

/** The place as the rest of a Home box's web address (`homeBoxPath(box, rest)`). */
export function homePushRest(place: HomePushPlace): string {
  switch (place.to) {
    case 'alert':
      return `/alerts/${encodeURIComponent(place.ref)}`;
    case 'rule':
      return `/automations/${encodeURIComponent(place.rule)}`;
    case 'automations':
      return '/automations';
    case 'device':
      return `/devices/${encodeURIComponent(place.device)}`;
    case 'devices':
      return '/devices';
    case 'settings':
      return '/settings';
    // The card is on Home itself; the page brings it into view.
    case 'alarm':
    case 'safety':
    case 'home':
      return '';
  }
}

/** A Home box and the id control knows it by (`notify.register`'s `device`). */
export interface HomePushSender {
  box: string;
  device: string;
}

/**
 * The Home box a tapped message came from: control marks each push with `from`, this phone's or browser's code for the
 * box that sent it (`pushFromCode` of its push address and the box's control id). Null when none of them sent it.
 */
export function homeBoxOfPushFrom(
  address: string | null | undefined,
  from: string | null | undefined,
  senders: readonly HomePushSender[],
): string | null {
  if (!address || !from) return null;
  return senders.find((s) => pushFromCode(address, s.device) === from)?.box ?? null;
}

/** Where this phone or browser stands with the Home box's messages. */
export type HomeNotifyHere =
  | { status: 'off' }
  | { status: 'registering' }
  /** Given to the Home box; `registered: false` while it waits for its own Link. */
  | { status: 'on'; registered: boolean }
  /** The phone or browser blocks notifications. */
  | { status: 'denied' }
  /** No push service here. */
  | { status: 'unavailable' }
  | { status: 'failed' };

/** This phone's or browser's row: whether its switch is on, its line, and whether the system's settings would help. */
export interface HomeNotifyHereView {
  label: string;
  on: boolean;
  line: string;
  openSettings: boolean;
}

export function homeNotifyHereView(
  here: HomeNotifyHere,
  input: { device: 'phone' | 'browser'; home: string },
  words: HomeNotifyWords,
): HomeNotifyHereView {
  const phone = input.device === 'phone';
  const line = (text: string) => fillWords(text, { home: input.home });
  const label = phone ? words.thisPhone : words.thisBrowser;
  switch (here.status) {
    case 'on':
      return {
        label,
        on: true,
        line: line(here.registered ? words.line.on : words.line.waiting),
        openSettings: false,
      };
    case 'registering':
      return { label, on: true, line: words.line.registering, openSettings: false };
    case 'denied':
      return {
        label,
        on: false,
        line: phone ? words.line.deniedPhone : words.line.deniedBrowser,
        openSettings: phone,
      };
    case 'unavailable':
      return {
        label,
        on: false,
        line: phone ? words.line.unavailablePhone : words.line.unavailableBrowser,
        openSettings: false,
      };
    case 'failed':
      return { label, on: false, line: words.line.failed, openSettings: false };
    case 'off':
      return { label, on: false, line: line(words.line.off), openSettings: false };
  }
}

/** The line under the section while the Home box's own Link is off; null while it is on. */
export function homeNotifyLinkLine(
  link: boolean,
  input: { home: string; owner: boolean },
  words: HomeNotifyWords,
): string | null {
  if (link) return null;
  const lead = fillWords(words.linkOff, { home: input.home });
  return `${lead} ${input.owner ? words.linkOffOwner : words.linkOffOther}`;
}

/** The person's switches, in the order the section shows them, with their words. */
export function homeNotifyKinds(
  home: string,
  words: HomeNotifyWords,
  /** What the Home box answered: from 2.55 a switch for gates, garage doors and locks, from 2.59 alarm and detectors. */
  settings: Pick<NotifySettings, 'doors' | 'alarm' | 'safety'> = {},
): {
  key: 'rules' | 'deviceProblems' | 'boxProblems' | 'doors' | 'urgent' | 'alarm' | 'safety';
  title: string;
  line: string;
}[] {
  const k = words.kinds;
  return [
    ...(settings.safety === undefined
      ? []
      : [{ key: 'safety' as const, title: k.safety, line: k.safetyLine }]),
    ...(settings.alarm === undefined ? [] : [{ key: 'alarm' as const, title: k.alarm, line: k.alarmLine }]),
    { key: 'rules', title: k.rules, line: k.rulesLine },
    { key: 'deviceProblems', title: k.deviceProblems, line: k.deviceProblemsLine },
    { key: 'boxProblems', title: fillWords(k.boxProblems, { home }), line: k.boxProblemsLine },
    ...(settings.doors === undefined ? [] : [{ key: 'doors' as const, title: k.doors, line: k.doorsLine }]),
    { key: 'urgent', title: k.urgent, line: k.urgentLine },
  ];
}

/** What turning a switch off asks first: smoke and water at night are worth a second look. Null: it just changes. */
export function homeNotifyOffAsk(
  key: ReturnType<typeof homeNotifyKinds>[number]['key'],
  on: boolean,
  words: HomeNotifyWords,
): { title: string; line: string; go: string; cancel: string } | null {
  if (key !== 'safety' || on) return null;
  const { title, line, go, cancel } = words.safetyOff;
  return { title, line, go, cancel };
}
