/**
 * `whombat-live` — live activities for runs in progress and approvals that need a person (DECISIONS
 * D-08, A-12): Android shows an ongoing Live Update notification (`android/`), iOS an ActivityKit
 * activity (`ios/`, built on macOS). Both render `@whombat/core`'s `LiveActivityDisplay` as is, whether it
 * came from the app's realtime updates (`show`) or, on Android, from a data push handled natively. iOS's activity tokens
 * aren't sent anywhere yet, so there an activity updates only while the app runs.
 *
 * Both apps have the module; what it does is its build's product (`product()`, set by `app.plugin.cjs`): Whombat shows
 * live activities and keeps the status widget, Whombat Home keeps the Home widget, and each draws its own notifications. A
 * call for the other app's part does nothing there, so shared code may call it in either app.
 *
 * Without the native module (tests, web, an old build) every call is a no-op and `supported()` is false.
 */
import type { WhombatIcon } from '@whombat/client/unified';
import type { LiveActivityAttributes, LiveActivityDisplay, PushPayload } from '@whombat/core';
import { requireOptionalNativeModule } from 'expo';
import type {
  ActiveActivity,
  DeliveryPage,
  DeliveryStatus,
  LiveColors,
  ShadeNotification,
} from './src/content';
import {
  type ClearStatusWidgetFilter,
  createStatusWidgetQueue,
  type StatusWidgetClearListener,
  type StatusWidgetPayload,
  type StatusWidgetSource,
} from './src/statusWidget';

export * from './src/content';
export type {
  ClearStatusWidgetFilter,
  StatusWidgetClearListener,
  StatusWidgetPayload,
} from './src/statusWidget';

/** Only a local glyph or an initial, and the same two token colours as the switcher. */
export interface PushMark {
  icon: WhombatIcon;
  letter: string;
  ink: string;
  fill: string;
}

/** The native module's surface (`WhombatLiveModule` on Android and iOS). */
interface NativeWhombatLive {
  isSupported(): boolean;
  /** The app this build is: `whombat` or `home` (absent in a build before the split). */
  product?(): string;
  configure(colorsJson: string): void;
  setLocale?(locale: string): void;
  /** Start or update; resolves with the activity's push token when there is one (iOS). */
  upsert(displayJson: string, burrow: string, attributesJson: string | null): Promise<string | null>;
  /** End; with a last display the activity keeps showing it (dismissible), without it it goes. */
  end(key: string, lastJson: string | null, burrow: string): Promise<void>;
  endAll(): Promise<void>;
  /** Save the latest calm status for the home-screen widget and refresh it. */
  setStatusWidget?(snapshotJson: string): Promise<void>;
  /** Clear the home-screen widget back to its signed-out state (optionally only for `applianceId` and/or `source`). */
  clearStatusWidget?(applianceId: string | null, source?: StatusWidgetSource | null): Promise<void>;
  /** Save the Whombat Home widget's snapshot (favourites, All lights off) and redraw it. */
  setHomeWidget?(snapshotJson: string): Promise<void>;
  /** Forget the Whombat Home widget's snapshot (only when it is `box`'s, when given). */
  clearHomeWidget?(box: string | null): Promise<void>;
  /** The Whombat Home widget's saved snapshot, to check a tap's key against. */
  homeWidget?(): string | null;
  active(): Promise<ActiveActivity[]>;
  /** Android: keys of the activities shown in the last 24 hours, on screen or not (MN-02). */
  recent?(): Promise<string[]>;
  /** Android: the inbox and managed notifications in the shade (MN-04). */
  shade?(): Promise<ShadeNotification[]>;
  /** Android: cancel shade notifications by the tags `shade` gave (MN-04). */
  cancel?(tags: string[]): Promise<void>;
  /** iOS 17.2+: the push-to-start token (`Device.liveActivityToken`). */
  pushToStartToken?(): Promise<string | null>;
  /** Android: the tap of a notification FCM showed while the app was in the background (once). */
  launchPushTap?(): string | null;
  /** Android: epoch ms of the last managed push received. */
  lastGenericPushAt?(): number | null;
  /** Android: which box sent a push, by its code, for the box's name before the title (`{ code: name }` as JSON). */
  setPushNames?(namesJson: string): void;
  setPushPreviews?(namesJson: string, marksJson: string): void;
  /** Android: which codes are the person's homes' (a JSON array), so a home's push without a preview says a home's words. */
  setPushHomes?(codesJson: string): void;
  /** Android: what holds notifications back beyond the app-wide permission. */
  deliveryStatus?(): Partial<DeliveryStatus>;
  /** Android: a settings page for one of those; false when none opened. */
  openDeliverySettings?(page: DeliveryPage['page'], channel: string | null): boolean;
  addListener(event: string, listener: (event: Record<string, string>) => void): { remove(): void };
}

const native = requireOptionalNativeModule<NativeWhombatLive>('WhombatLive');

const statusWidget = createStatusWidgetQueue(() => native);

// The Home widget's writes and clears go in order, so a write can never land after the clear that came after it.
let homeWidgetQueue: Promise<void> = Promise.resolve();
function inHomeWidgetQueue(work: () => Promise<void>): Promise<void> {
  const next = homeWidgetQueue.then(work, work);
  homeWidgetQueue = next.catch(() => {});
  return next;
}

function on(event: string, listener: (e: Record<string, string>) => void): () => void {
  if (!native) return () => {};
  const sub = native.addListener(event, listener);
  return () => sub.remove();
}

/** Which app the native module was built for. */
export type LiveProduct = 'whombat' | 'home';

export const WhombatLive = {
  /**
   * False until the native module is built into the app. On iPhone also false where live activities are off, which is
   * always in Whombat Home.
   */
  supported: (): boolean => native?.isSupported() ?? false,

  /**
   * The product this build's native side was made for, or null without the module. A build before the split is
   * Whombat.
   */
  product(): LiveProduct | null {
    if (!native) return null;
    try {
      return native.product?.() === 'home' ? 'home' : 'whombat';
    } catch {
      return 'whombat';
    }
  },

  /** Tone colors from the tokens, kept natively for pushes that arrive while the app is closed. */
  setLocale(locale: string): void {
    native?.setLocale?.(locale);
  },

  configure(colors: LiveColors): void {
    native?.configure(JSON.stringify(colors));
  },

  /**
   * Show or refresh an activity; an ended display (`ongoing: false`) becomes its last state. Resolves with
   * the activity's push token on iOS, which the app doesn't send anywhere yet.
   */
  async show(
    display: LiveActivityDisplay,
    context: { burrow: string; attributes: LiveActivityAttributes; locale?: string },
  ): Promise<string | null> {
    if (!native?.isSupported()) return null;
    const payload = JSON.stringify({ ...display, locale: context.locale });
    if (!display.ongoing) {
      await native.end(display.key, payload, context.burrow);
      return null;
    }
    return native.upsert(payload, context.burrow, JSON.stringify(context.attributes));
  },

  /** Dismiss an activity (its run or approval is gone). */
  async end(key: string, burrow = ''): Promise<void> {
    await native?.end(key, null, burrow);
  },

  /** Dismiss every Whombat activity and notification (sign-out). */
  async endAll(): Promise<void> {
    await native?.endAll();
  },

  /** Save the latest calm status for Whombat's status widget (never gated on Live Activities permission; not in Home). */
  setStatusWidget(payload: StatusWidgetPayload): Promise<void> {
    return statusWidget.setStatusWidget(payload);
  },

  /** Forget the saved home-screen widget status (on switch, sign-out, revocation or box removal). */
  clearStatusWidget(filter?: string | ClearStatusWidgetFilter): Promise<void> {
    return statusWidget.clearStatusWidget(filter);
  },

  /** Notified synchronously whenever `clearStatusWidget` is called so upstream write queues drop stale entries. */
  onClearStatusWidget(listener: StatusWidgetClearListener): () => void {
    return statusWidget.onClearStatusWidget(listener);
  },

  /** Save the Home widget's snapshot (`src/live/homeWidget.ts` in the app) and redraw it (Whombat Home only). */
  setHomeWidget(snapshotJson: string): Promise<void> {
    return inHomeWidgetQueue(async () => {
      await native?.setHomeWidget?.(snapshotJson);
    });
  },

  /** Forget the Whombat Home widget's snapshot: only `box`'s when given (forgotten, turned away, too old). */
  clearHomeWidget(box?: string | null): Promise<void> {
    return inHomeWidgetQueue(async () => {
      await native?.clearHomeWidget?.(box ?? null);
    });
  },

  /**
   * Replaces the Whombat Home widget's snapshot with what `change` makes of the saved one (null leaves it), in turn with
   * every other write, so a newer snapshot written meanwhile is never overwritten with an older one.
   */
  updateHomeWidget(change: (saved: string | null) => string | null): Promise<void> {
    return inHomeWidgetQueue(async () => {
      const saved = WhombatLive.savedHomeWidget();
      const next = change(saved);
      if (next !== null && next !== saved) await native?.setHomeWidget?.(next);
    });
  },

  /** The Home widget's saved snapshot, or null (none, Whombat, or a build without the widget). */
  savedHomeWidget(): string | null {
    try {
      return native?.homeWidget?.() ?? null;
    } catch {
      return null;
    }
  },

  /** Ongoing activities on screen. */
  async active(): Promise<ActiveActivity[]> {
    return (await native?.active()) ?? [];
  },

  /**
   * Android: the activities shown in the last 24 hours, on screen or not. An ongoing one goes 10 minutes after its last
   * update (MN-02); one that went (or was swiped away) is in here but not in `active()`.
   */
  async recent(): Promise<string[]> {
    return (await native?.recent?.()) ?? [];
  },

  /** Android: the inbox and managed notifications in the shade, to cancel the ones read in the app (MN-04). */
  async shade(): Promise<ShadeNotification[]> {
    return (await native?.shade?.()) ?? [];
  },

  /** Android: cancel shade notifications by their tags (from `shade()`); other tags are ignored. */
  async cancel(tags: readonly string[]): Promise<void> {
    if (tags.length) await native?.cancel?.([...tags]);
  },

  /** iOS 17.2+: the token a server would start an activity with; the app doesn't send it anywhere yet. */
  async pushToStartToken(): Promise<string | null> {
    return (await native?.pushToStartToken?.()) ?? null;
  },

  /** A push was handled natively while the app runs (refresh what it shows). */
  onPush(listener: (payload: PushPayload) => void): () => void {
    return on('onPush', (e) => {
      try {
        listener(JSON.parse(e.payload ?? '') as PushPayload);
      } catch {
        // not JSON: ignore
      }
    });
  },

  /** Android: a managed Whombat's content-free push arrived (it is shown natively); `from` names its Whombat. */
  onGenericPush(listener: (push: { kind: string; ref: string; from?: string }) => void): () => void {
    return on(
      'onGenericPush',
      (e) => e.kind && e.ref && listener({ kind: e.kind, ref: e.ref, ...(e.from ? { from: e.from } : {}) }),
    );
  },

  /** Android: a notification FCM showed was tapped while the app ran in the background. */
  onPushTap(listener: (url: string) => void): () => void {
    return on('onPushTap', (e) => e.url && listener(e.url));
  },

  /** Android: the tap that launched the app, if it was a notification FCM showed (consumed). */
  launchPushTap(): string | null {
    return native?.launchPushTap?.() ?? null;
  },

  /** Android: when the last managed push arrived (epoch ms), whether or not the app ran. */
  lastGenericPushAt(): number | null {
    return native?.lastGenericPushAt?.() ?? null;
  },

  /**
   * Android: the person's boxes by the code their pushes carry, so a notification with a preview starts with its box's
   * name when there is more than one (`{}` when there is one). Kept on the phone for pushes that come while the app is
   * closed; never sent anywhere.
   */
  setPushNames(names: Record<string, string>, marks: Record<string, PushMark> = {}): void {
    try {
      if (native?.setPushPreviews) native.setPushPreviews(JSON.stringify(names), JSON.stringify(marks));
      else native?.setPushNames?.(JSON.stringify(names));
    } catch {
      // An older build without it: the titles stay as they come.
    }
  },

  /**
   * Android: which of those codes are the person's homes', with one box too, so a home's push without a preview (its own
   * backups, updates and box problems) says a home's words, not a Whombat's. Codes only; never sent anywhere.
   */
  setPushHomes(codes: readonly string[]): void {
    try {
      native?.setPushHomes?.(JSON.stringify(codes));
    } catch {
      // An older build without it: such a push reads as a Whombat's.
    }
  },

  /**
   * Android: what holds Whombat's notifications back beyond the app-wide permission (a channel turned off, background
   * restriction, battery optimisation, Live Updates); null elsewhere and in a build without it.
   */
  deliveryStatus(): DeliveryStatus | null {
    try {
      const s = native?.deliveryStatus?.();
      if (!s) return null;
      return {
        enabled: s.enabled ?? null,
        channels: Array.isArray(s.channels) ? s.channels : [],
        backgroundRestricted: s.backgroundRestricted ?? null,
        batteryOptimized: s.batteryOptimized ?? null,
        liveUpdatesAllowed: s.liveUpdatesAllowed ?? null,
      };
    } catch {
      return null;
    }
  },

  /** Android: opens the settings page that turns one of those back on; false when none opened. */
  openDeliverySettings(target: DeliveryPage): boolean {
    try {
      return (
        native?.openDeliverySettings?.(target.page, target.page === 'channel' ? target.channel : null) ??
        false
      );
    } catch {
      return false;
    }
  },

  /** Android: FCM rotated the device token. */
  onPushToken(listener: (token: string) => void): () => void {
    return on('onPushToken', (e) => e.token && listener(e.token));
  },

  /** iOS: an activity's push token (new or rotated). */
  onActivityPushToken(listener: (e: { key: string; token: string }) => void): () => void {
    return on('onActivityPushToken', (e) => e.key && e.token && listener({ key: e.key, token: e.token }));
  },

  /** iOS 17.2+: the push-to-start token changed. */
  onPushToStartToken(listener: (token: string) => void): () => void {
    return on('onPushToStartToken', (e) => e.token && listener(e.token));
  },
};
