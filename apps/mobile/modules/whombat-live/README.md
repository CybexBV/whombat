# whombat-live

Live activities for Whombat mobile (DECISIONS D-08, A-12): a run in progress and an approval that needs a
person stay visible outside the app.

Every path renders `@whombat/core`'s `LiveActivityDisplay` as is — the server's data pushes carry it
(`LiveActivityPush.display`), and the app builds the same one from realtime events with
`runLiveActivity` / `approvalLiveActivity`. Native code builds no copy.

## Two apps

One Expo project builds Whombat and Whombat Home, and both have this module (their notifications go through it). The
config plugin is told which (`product: 'whombat' | 'home'`; without it `EXPO_PUBLIC_WHOMBAT_PRODUCT=home` is Home and
anything else Whombat) and each app registers only its own:

| | Whombat (`com.whombat.mobile`) | Whombat Home (`com.whombat.home`) |
|---|---|---|
| Links it opens | `whombat://…` | `whombat-home://…` |
| Live activities (runs, approvals) | yes: Android Live Updates, iOS Live Activities | no |
| Home-screen widget | the status widget | the Home widget |
| Pushes it draws (Android) | a Whombat's live activities and inbox, any managed push | a home's managed pushes only |
| Android channels | Needs you, Mentions and agent updates, Runs in progress | Needs a look, From your home |
| iOS widget extension | `WhombatLiveWidget` (live activities; status widget with the App Group) | `WhombatHomeWidgets`, only with its App Group |
| App Group | `group.com.whombat.mobile` | `group.com.whombat.home` |

The native side reads the product from what the plugin wrote (`com.whombat.live.product` in the Android manifest,
`WhombatLiveProduct` in the Info.plists) and `WhombatLive.product()` reports it. A call for the other app's part does
nothing there (a clear still clears), so shared JavaScript can call any function in either app. The plugin refuses to
make an app with the other's scheme, package or bundle id, or App Group.

## Layout

```
expo-module.config.json   autolinking: com.whombat.live.WhombatLiveModule (Android), WhombatLiveModule (iOS)
index.ts                  WhombatLive: show / end / endAll / active / recent / shade / cancel / configure /
                          pushToStartToken / launchPushTap / lastGenericPushAt, events
src/content.ts            pure: who sees which activity, reconcile, token colors (tested)
app.plugin.cjs            config plugin: the product, each app's own widget receiver and permissions (Android), Live
                          Activities and its own widget extension target (iOS); src/plugin.test.ts
android/
  LiveProduct.kt          which app this is (Whombat or Whombat Home) and its scheme, from the manifest
  WhombatLiveModule.kt    the Expo module (upsert, end, endAll, setStatusWidget, clearStatusWidget, active,
                          recent, shade, cancel, configure, launchPushTap, lastGenericPushAt)
  LiveDisplay.kt          `LiveActivityDisplay` read from its JSON, and the screen it opens
  LiveColors.kt           tone colors from the tokens, kept for pushes while the app is closed
  LiveNotifications.kt    rendering: Android 16 ProgressStyle / NotificationCompat, channels, actions
  StatusWidgetStore.kt    Whombat's saved calm status for the status widget (SharedPreferences, day rollover)
  WhombatStatusWidgetProvider.kt  RemoteViews status widget, Whombat's (opens the app on tap)
  HomeWidgetStore.kt      the Home widget's snapshot, Whombat Home's (favourites, All lights off; app-private)
  WhombatHomeWidgetProvider.kt  RemoteViews Home widget: 4 or 8 tiles, each opens its tile's link
  WhombatPush.kt          a Whombat data push → live activity or inbox notification
  WhombatMessagingService FCM data messages (app open, backgrounded or killed)
  WhombatLivePackage.kt   keeps a deep link that arrives while the activity is recreated
  src/debug/…             DebugPushReceiver: inject a payload with adb (debug builds only)
ios/
  WhombatLiveShared.swift      the product, its scheme and App Group, the widgets' language; app + both widgets
  WhombatLiveAttributes.swift  ActivityKit attributes (ContentState = the display); app + Whombat's widget
  WhombatLiveModule.swift      the Expo module; activity / push-to-start token events; App Group widget sync
  widget/                      Whombat's extension (`WhombatLiveWidget.swift`: the Live Activity UI and, with the App
                               Group, the status widget `WhombatStatusWidget.swift`); Whombat Home's
                               (`WhombatHomeWidgetBundle.swift`: the Home widget `WhombatHomeWidget.swift`); what both
                               draw with (`WidgetDesign.swift`), `PrivacyInfo.xcprivacy` and Info.plist
```

## Android

- One notification per activity, tagged `whombat.live:<key>` (`run:<id>`, `approval:<id>`), so a push and
  a realtime update replace the same one.
- Android 16: `Notification.ProgressStyle` (one segment for a run, one per condition for an approval), a
  tracker icon, the status-bar chip text (`62%`, `2/3`) and `android.requestPromotedOngoing` for Live
  Updates. Older versions: an ongoing `NotificationCompat` with a progress bar.
- Actions: `Open run`; `Review` (the `approve` action: opens the approval, needs unlocking; the person approves
  there) and `Details`.
- An ongoing one goes 10 minutes after its last update (each update starts the 10 minutes again), so one that
  nothing updates any more doesn't stay (MN-02); `recent()` lists what was shown in the last 24 hours, so the app
  refreshes what is on screen and shows what is new without bringing back one that timed out or was swiped away.
- An ended display stays as a dismissible last state for 30 minutes.
- Inbox pushes (needs you, mentions, agent updates) become normal notifications that open
  `whombat://open?path=…&burrow=…&notification=…`. Live activities and inbox pushes are Whombat's: Whombat Home ignores a
  Whombat's `payload` push.
- A managed Whombat's push (control's data-only FCM message: `kind`, `ref`, `title`, `body`, `tag`, `clear`) shows
  its preview, else “Whombat” and the kind's line, one notification per `tag` (`whombat.push:<tag>`, updated without
  sounding again); `clear` removes it. The lock screen's public version says only the kind (AP-807). In Whombat Home
  every such push is a home's: “Whombat Home” (or the home's name) and a home's line, on its own channels, and a tap
  opens `whombat-home://push?…`.
- `shade()` lists the inbox and managed notifications showing (tag, kind, and an inbox push's burrow, row and path or a
  managed push's ref) and `cancel(tags)` removes them: the app cancels what was read in the app (MN-04,
  `src/push/ShadeBridge.tsx`).
- Opened again from Recents after the process was killed, the activity's replayed launch intent loses its link and
  push data (`LatestIntentListener`), so the app restores where the person was instead of the old link (MN-01).

## iOS

- `Activity<WhombatLiveAttributes>` started or updated by `upsert`, ended by `end`; updated by APNs
  `liveactivity` pushes to its push token, or started by a push-to-start push (iOS 17.2+).
- Tokens arrive as events (`onActivityPushToken`, `onPushToStartToken`), but the app doesn't send them anywhere yet:
  an activity updates from `upsert` while the app runs.
- Built on macOS: `apps/mobile/README.md` "iOS".

## Home widget (Whombat Home)

- The app writes a snapshot (`setHomeWidget`, built by `apps/mobile/src/live/homeWidget.ts`) while a Whombat Home box
  at Home API 2.8 or later is open: its name, the first eight favourites with their states and every word to show.
  The widget draws it as it is: four tiles, or eight when it is tall (Android) or large (iPhone), and All lights off.
  Whombat has no Home widget: there `setHomeWidget` saves nothing and `homeWidget()` is null.
- A tap opens `whombat-home://homebox/<box>?widget=<tile>&key=<key>`: the snapshot's links must be in the app's own
  scheme, or the widget drops them (a `whombat://` link would open Whombat). The key is the snapshot's own secret
  (`homeWidget()` reads it back); the app checks it and does what the saved tile says in the person's sealed session
  (`src/live/homeWidgetSync.ts`), so no other app's link can act. The widget never talks to the Home box.
- iPhone: medium and large only (a small widget has one tap area), in Whombat Home's own extension, which comes with its
  App Group (`group.com.whombat.home`) behind the same switch as Whombat's status widget.

