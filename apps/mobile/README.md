# @whombat/mobile

One Expo project builds Whombat and Whombat Home for Android and iPhone (Expo SDK 57, React Native 0.86, Hermes).
Set `EXPO_PUBLIC_WHOMBAT_PRODUCT=home` when building Home and starting its Metro server. Without it, you get Whombat.

| App | Android package and iOS bundle | Scheme | Version | Release tag |
|---|---|---|---|---|
| Whombat | `com.whombat.mobile` | `whombat://` | `apps/web/package.json` | `app-vX.Y.Z` |
| Whombat Home | `com.whombat.home` | `whombat-home://` | `apps/mobile/home-version.json` | `home-app-vX.Y.Z` |

A Whombat is one person's, with one agent (Whombat one-person.md OP-01, one-agent.md
OA-01): the tabs are **Chat** (your Chat and Feedback room with the agent, software work included), **Inbox**,
**Overview**, **Automations** and **Settings**,
which groups pages under **You**, **the assistant’s name** and **This Whombat**. Search finds pages inside
those pages too, including Skills and prompts in Personalization and Screens in Device and network.
Push notifications and live activities (a run in
progress, an approval that needs you) come from `modules/whombat-live`.

## Layout

```
index.ts                 polyfills (crypto.getRandomValues) → registerRootComponent(App)
app.config.cjs, eas.json Expo config for the selected app, EAS profiles
metro.config.cjs         pnpm workspace: watch the repo, package exports, singleton React / Query / svg, inline
                         requires for the app's own modules, zod with English only (docs/decisions/android-slim.md)
scripts/                 build-android.mjs (local Gradle build), publish-apk.mjs (a release APK where control hands
                         it out), publish-ios.mjs (the iPhone app to TestFlight, built on a Mac), push.mjs (dev push),
                         device-harness/ (the secure session on a device against a stand-in relay); icons come from
                         packages/brand
plugins/                 Android config plugins: the dark window background, plain sockets to the Whombat's direct
                         routes (network security config), English and Dutch resources, no contrast film over the
                         navigation bar
modules/whombat-live/    live activities and home-screen status widget: Android Live Update notifications + FCM + RemoteViews widget, iOS ActivityKit + WidgetKit
modules/whombat-crypto/  ChaCha20-Poly1305 and SHA-256 from the phone (javax.crypto, CryptoKit) for the session, sealed files, downloads
modules/whombat-updater/ Android only: the app downloads, checks and installs its own updates
modules/whombat-passkeys/ passkeys through Credential Manager (Android) and AuthenticationServices (iOS)
modules/whombat-voice/   16 kHz WAV in memory for Whombat dictation and Home’s local speech (AudioRecord, AVAudioEngine)
modules/whombat-fold/    folding phones: the system's vertical bar, the fold, the clock and the hinge (iOS 27.1, WindowManager)
modules/whombat-menu/    iOS only: a message's long-press menu as iOS's own context menu (UIContextMenuInteraction)
modules/whombat-sheet/   iOS only: the app's sheets as iOS's own form sheets, with the system's grabber
modules/whombat-system-bars/ Android only: the area under the tab bar drawn for the app's theme
modules/whombat-diagnostics/ how the app ended, for its error notes: iOS's crash and hang reports and exit counts
                         (MetricKit); Android 11+'s exit reasons (crash, native crash, ANR, memory while on screen)
modules/whombat-transfer/ big files to and from the phone: Android's “Save as”, and the screen kept on while one moves
modules/whombat-battery/  the battery's level and whether it charges, read once when asked, for a person who shares it
                         with their Home box (Android's battery broadcast, iOS's battery monitoring)
src/
  App.tsx                safe area → theme → fonts → the managed app (or, in a demo build, the demo world)
  managed/               cloud sign-in, the Whombats, claim and pairing, a Whombat over its end-to-end session
  demo/                  the demo world on an in-memory box (`createFakeSession` over the fixture world)
  fixtures/              the in-app fixture world (createFixtureFetch + inbox + mobile moment + fake realtime)
  data/                  pure view models (inbox, approval, chat, lists), BurrowProvider (bootstrap, clock, zone)
  theme/                 @whombat/tokens nativeThemes, light/dark preference, Bricolage Grotesque + DM Mono
  avatars/               Dusty's still pictures from @whombat/avatars (bundled WebP, expo-image), HumanAvatar
  ui/                    primitives (buttons, chips, grouped lists), chat pieces, headers, icons (Lucide)
  navigation/            native stack + bottom tabs, deep links (whombat://approvals/12, …), tapped pushes, the
                         saved place restored after a killed process (persist.ts); the stack as one page or two
                         and the tabs down the side on a wide or folding screen (SplitStack.tsx, splitRouter.ts)
  push/                  iOS taps (expo-notifications), notifications on by themselves (autoOn.ts) and the one
                         question where the phone must ask (prompt.ts, PushAskSheet.tsx), read notifications
                         leaving the shade (shade.ts); the push handle itself is `managed/push.ts`'s
  live/                  in-app live activities from run.updated / approval.updated, reconciled on pushes; home-screen status widget sync (`StatusWidgetBridge`)
  screens/               Chat, Thread, Approval, Run, a branch room (Conversation), the assistant's page and the
                         parts it and Advanced share (agent/), Connections and things
  settings/              the Settings tab: one list of pages under four headings, as on the web (pages.ts):
                         You, the assistant by its name, Connected and This Whombat, with search, what needs you
                         and sign out; each page's screen (SettingsPages, AssistantPages, WhombatPages)
```

## Develop

Prerequisites: `pnpm install`, Android SDK at `~/Android/Sdk` (emulator, platform-tools, Java 21).

```sh
export ANDROID_HOME=$HOME/Android/Sdk

# 1. A debug APK whose JavaScript comes from Metro on port 8195 (any free port)
pnpm --filter @whombat/mobile android:apk --metro-port 8195
#    → apps/mobile/build/whombat-debug.apk   (android/ is generated by `expo prebuild` and gitignored)

# 2. Metro on that port: the app (see “A Whombat” below for its control), or the demo world
pnpm --filter @whombat/mobile start --port 8195
EXPO_PUBLIC_WHOMBAT_MODE=fixtures pnpm --filter @whombat/mobile start --port 8195   # the demo world, no Whombat

# 3. Install and launch on an emulator (serial emulator-5610 below)
$ANDROID_HOME/platform-tools/adb -s emulator-5610 install -r apps/mobile/build/whombat-debug.apk
$ANDROID_HOME/platform-tools/adb -s emulator-5610 shell am start -n com.whombat.mobile/.MainActivity
```

For Home, run both commands with the same selector. Run one Android build at a time in each checkout.
The build script regenerates the native project when the product or its version changes.

```sh
EXPO_PUBLIC_WHOMBAT_PRODUCT=home pnpm --filter @whombat/mobile android:apk --metro-port 8196
# → apps/mobile/build/whombat-home-debug.apk
EXPO_PUBLIC_WHOMBAT_PRODUCT=home pnpm --filter @whombat/mobile start --port 8196 --clear
```

The debug app loads its bundle from the emulator's host (`10.0.2.2:<metro port>`), with Fast Refresh.
Without Metro it falls back to nothing, so use a release build for a standalone APK:

```sh
pnpm --filter @whombat/mobile android:apk --variant release    # JS bundled, signed with the debug key
pnpm --filter @whombat/mobile android:apk --arch arm64-v8a      # phones
pnpm --filter @whombat/mobile android:apk --arch all            # x86_64 + arm64-v8a: an emulator and phones
pnpm --filter @whombat/mobile android:apk --clean               # regenerate android/ from app.config.cjs
```

Release builds only allow plain HTTP when built with `EXPO_PUBLIC_ALLOW_INSECURE_HTTP=1`; debug builds do.

### Emulator

A 368 × 822 dp screen at 3× matches the mock's phone screen (the 390 × 844 frame minus its 11 px bezel),
so screenshots compare 1:1 after a 3× downscale:

```sh
avdmanager create avd -n whombat-mobile -k "system-images;android-36;google_apis;x86_64" -d pixel_7
# ~/.android/avd/whombat-mobile.avd/config.ini: hw.lcd.width=1104, hw.lcd.height=2466, hw.lcd.density=480,
#   hw.keyboard=yes, hw.ramSize=4096
emulator -avd whombat-mobile -port 5610 -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect &
adb -s emulator-5610 wait-for-device
adb -s emulator-5610 shell cmd uimode night yes|no      # system dark / light
adb -s emulator-5610 emu kill                           # shut it down
```

### The demo world

A Whombat demo build (`EXPO_PUBLIC_WHOMBAT_MODE=fixtures`) runs the mock world in the app, on an in-memory box: a real
secure session (`createFakeSession`) whose operations `@whombat/fixtures`' `createFixtureFetch()` answers, plus the
mobile inbox, the mobile mock's approval moment (Approve → APPROVED · DEPLOYING with Undo), and the agent's replies
(Neo, in this world) that "think" for 1.6 s and arrive as realtime events. Nothing leaves the phone, and there is
nothing to sign out of.

Whombat Home has a demo build too: set both `EXPO_PUBLIC_WHOMBAT_PRODUCT=home` and `EXPO_PUBLIC_WHOMBAT_MODE=fixtures`
when starting Metro (`src/demo/HomeDemoRoot.tsx`). It works offline, on made-up homes kept in memory, and opens
**Linden Lane** with its rooms, devices, routines and dashboards. It opens none of the phone's own homes, key or
account, starts no Control session, notification reader, widget or who's-home task, and has nothing to sign in to.
Back stops at the dashboard. Open **Settings → Switch home** to see the demo homes. **Add a Whombat Home** there finds
only the made-up home and shows its letters.

For a first-use rehearsal, also set `EXPO_PUBLIC_WHOMBAT_HOME=new`. Choose **Settings → Switch home**
and open **Birch Row**. The demo phone claims this empty home with rooms and can find a lamp, a door sensor and a plug
there. Restarting the app resets the rehearsal. **Linden Lane** stays in the same list and on Home's first screen.

To see connecting devices, set `EXPO_PUBLIC_WHOMBAT_HOME` to `full` (many makers around Linden Lane, and connectors the
box fetches itself), `older` (the same on a box from before 2.62) or `empty` (nothing connected yet). They are under
**Settings → Connectors**. The addresses that answer are `FAKE_ADDRESSES` in `packages/client/src/homeBoxApp/fakeConnectorAddress.ts`
for connectors the box fetches; any other home address, such as `192.168.4.2`, answers for those with a login.

## A Whombat (cloud sign-in, end-to-end sessions)

The app (AP-27…AP-32): sign-in by magic link (the link opens the app), the appliance list, claim (scan or type the card), the recovery kit,
pairing, and the regular screens over the session. Against your own control, relay and appliance environment
(the ports below are examples):

```sh
export EXPO_PUBLIC_WHOMBAT_CONTROL_URL=http://127.0.0.1:4800 \
  EXPO_PUBLIC_WHOMBAT_UI_URL=http://localhost:4830 EXPO_PUBLIC_ALLOW_INSECURE_HTTP=1 EXPO_PUBLIC_WHOMBAT_PUSH_RELAY=1
pnpm --filter @whombat/mobile android:apk --variant release --clean
adb reverse tcp:4800 tcp:4800 && adb reverse tcp:4810 tcp:4810     # control and relay at 127.0.0.1 on the phone
adb install -r apps/mobile/build/whombat-release.apk
# the magic link from Mailpit opens the app:
adb shell am start -a android.intent.action.VIEW -d '"http://localhost:4830/auth/verify#token=…"'
```

Push end to end without Firebase: run control with `PUSH_MODE=live`, `FCM_ENDPOINT=http://127.0.0.1:4807` and the
service account from `node scripts/push.mjs service-account --port 4807`, and the stand-in
`node scripts/push.mjs fcm --port 4807 --serial <emulator> --log messages.jsonl`. A tapped notification is resolved
through the session; `adb shell am start -n com.whombat.mobile/.MainActivity --es google.message_id 0:1 --es kind
message --es ref <22 chars>` imitates a tap on a notification FCM itself showed.

## Screenshots and visual checks

`pnpm ref:shot` renders the design references in `docs/design-handoff/`.

```sh
adb -s emulator-5610 exec-out screencap -p > .visual/mobile/inbox.png                  # 1104 × 2466
ffmpeg -i .visual/mobile/inbox.png -vf scale=368:822:flags=area .visual/mobile/inbox@1x.png
pnpm ref:shot --file mobile --theme light --out .visual/ref/inbox-light.png            # 390 × 844 frame
pnpm ref:shot --file mobile --theme dark --click "Details" --out .visual/ref/approval-dark.png
pnpm ref:shot --file mobile --theme light --click "Details" --click "Approve" --out .visual/ref/approved.png
pnpm ref:shot --file mobile --theme light --click "Direct" --out .visual/ref/dm-light.png
ffmpeg -i .visual/ref/inbox-light.png -vf crop=368:822:11:11 .visual/ref/inbox-light@screen.png
pnpm visual:diff .visual/ref/inbox-light@screen.png .visual/mobile/inbox@1x.png --out .visual/diff/inbox.png
```

Deep links jump straight to a screen: `adb shell am start -a android.intent.action.VIEW -d
whombat://approvals/12 com.whombat.mobile` (also `whombat://runs/1907`, `whombat://chat`, `whombat://feedback`,
`whombat://threads/msg_chat-heat`, `whombat://pr/482`, `whombat://settings/agent?part=keys`,
`whombat://settings/screens/box/layout` (a screen's layout editor); in the demo world
`whombat://settings/hardware?voice=downloading` starts voice typing over as another world, and
`whombat://settings/screen?desk=older` makes the box a runtime before screens of widgets).

## Push and live activities

On a Whombat, the app registers its push handle with control (content-free, MA-18) once notifications are allowed, and
turns them on by itself wherever the phone lets it (MN-16, docs/app/decisions/mobile-reach.md): allowed already, it
registers without a word; an iPhone never asked gets quiet (provisional) notifications with no question; Android 13 and
later, never asked, gets one sheet with the reason, “Turn on” and “Not now” at the first open after sign-in. The viewer's live activities — a run they asked for (or that an agent
asked for in one of their conversations), an approval they can decide — show as ongoing notifications:

- while the app runs, straight from `run.updated` / `approval.updated` on the socket (`src/live/`);
- otherwise, on Android, from data pushes, rendered natively by the module's FCM service with the app in the
  background or killed. On iOS ActivityKit hands the app an activity's push token and a push-to-start token, but the
  app doesn't send them anywhere yet, so an iPhone's activity updates only while the app runs.

Settings → Notifications says on Android what Android holds back although notifications are allowed (a channel turned
off, the app's battery use restricted, Live Updates off), with a button to the page that turns it back on
(`deliveryStatus` in `modules/whombat-live`, read when the row shows and when the app comes back to the foreground).

An ongoing notification goes 10 minutes after its last update; the app reconciles on every push and on coming to the
foreground (MN-02). Inbox pushes open their screen — with the tabs beneath it (MN-01) — (needs-you rows open the
approval) and mark the row read; a row read in the app or on another device takes its notification out of the shade
(MN-03, MN-04). An approval's Review action
opens the approval (after unlocking), where the person approves. Android 16 shows `ProgressStyle` notifications and asks for Live
Update promotion (promotion needs Android 16 QPR1+; the API 36 emulator image has the style, not the
promotion).

### Testing push on an emulator without Firebase

One payload (a `PushPayload` JSON, e.g. a needs-you row) can be delivered directly:
`node apps/mobile/scripts/push.mjs inject payload.json --serial emulator-5610`. It goes through the debug build's
`DebugPushReceiver`, which calls the same handler as the FCM service; end to end through control, see “A Whombat”
above.

### Publishing for production

Both publishers use `--env prod` by default (`api.whombat.com` and `app.whombat.com`). Build Android and
iPhone from the same commit for each app. Bump that app's version before publishing. Release tooling keeps
separate tags, publication records and promotions. A web deployment can run on its own.

Give each Android app its own output directory. The publisher writes `android/latest.json` and
`android/whombat-<version>.apk` or `android/whombat-home-<version>.apk` there. It refuses to overwrite a record
for the other app. Release tooling sends that pair to the selected app's Beta channel. Production takes the
tested APK on promotion. Each app follows Beta when one of its own boxes does.

```sh
pnpm --filter @whombat/mobile publish:apk --dir "$WHOMBAT_OUTPUT"
pnpm --filter @whombat/mobile publish:ios
EXPO_PUBLIC_WHOMBAT_PRODUCT=home pnpm --filter @whombat/mobile publish:apk --dir "$HOME_OUTPUT"
EXPO_PUBLIC_WHOMBAT_PRODUCT=home pnpm --filter @whombat/mobile publish:ios
```

Both apps use the same Android release key. The Firebase file (`GOOGLE_SERVICES_JSON`, default
`~/.config/whombat/firebase/google-services.json`) needs a client for the selected package. The publisher checks
the APK's package and version with `aapt` and its signature with `apksigner` against the website's
`assetlinks.json`. These checks also apply to `--skip-build`, which reads `build/whombat-release.apk` or
`build/whombat-home-release.apk`.

The published APK is for `arm64-v8a`, the phones' architecture, so nobody downloads the emulator's libraries;
`--arch all` adds x86_64 for an emulator.

Each published APK's bundle source map and R8 mapping stay beside it, in `<dir>/sourcemaps/<versionCode>-<rev>.map` and
`.mapping.txt` (the newest 30 builds; control serves only the APKs `latest.json` and `beta.json` name): they turn an error note's
frames back into the code's. Only a bundle map that run's build wrote is kept (`--skip-build` keeps none and says so);
R8's mapping whenever it is there.

### iOS (macOS)

Built on a Mac with Xcode 27.1 (docs/app/decisions/ios-build.md: Node 24, CocoaPods, the scene lifecycle that the
iOS 27 SDK requires). Every time the Android app is published (AP-5800), the iPhone app goes to TestFlight from the
same commit (AP-5802), from the Linux machine that publishes the Android app. Tell it which Mac builds it, as an ssh
target: `WHOMBAT_IOS_MAC=user@host`, or that line in `~/.config/whombat/ios/mac`; the script stops when neither is set.

```sh
pnpm --filter @whombat/mobile publish:ios                  # production; HEAD; --rev <commit> for another
```

Each app needs its own App Store Connect record and provisioning for its bundle and extensions.
The Mac keeps separate checkouts (`~/Code/Whombat-publish` and `~/whombat-home-ios-publish`).
It keeps archives, source maps and crash symbols in `testflight/`, `sourcemaps/` and `dsyms/` under
`~/whombat-ios-build` or `~/whombat-home-ios-build`. Match a support report by app, build number and revision.
Run one archive at a time because the signing keychain is shared.

The publisher copies the commit, prebuilds, archives, checks the signed app's bundle and version, uploads it and waits
until App Store Connect has processed the build: about 6 minutes, 25 when the Mac builds from scratch, so run it in the
background. Each app’s internal TestFlight group (“Whombat” or “Whombat Home”) gets every build. TestFlight
installs it on iPhones with Automatic Updates on. A production build also joins that app’s external group “Public”
and waits there until `--public` sends it to Apple’s review: `--notes <file>` holds what testers read, per language.
A version uploads once. Its build number is the APK's
`versionCode`. Use `--upload-only` to stop after the upload, then `--finish` with the same `--rev` and
`EXPO_PUBLIC_WHOMBAT_PRODUCT` to wait for processing and add the build to “Public”. This runs from a separate
copy of the script so the next build can start. An App Store Connect API key (Admin)
is in its `~/.config/whombat/ios/` (`asc.json` and `AuthKey_<keyId>.p8`), and the script signs from a keychain of its own with an
Apple Development certificate it makes and renews through that key (`--setup` does only that, the group and its
testers).

To develop on the Mac, its checkout `~/Code/Whombat` is a copy of a Whombat checkout on the Linux machine, so the Mac
needs no GitHub credentials; from the repository root there (the excludes keep the Mac's generated `ios/` and
`node_modules`):

```sh
rsync -az --delete --filter=':- .gitignore' --exclude node_modules --exclude /apps/mobile/ios/ \
  --exclude /apps/mobile/android/ --exclude /tmp/ --exclude /dist-release/ ./ "$WHOMBAT_IOS_MAC":Code/Whombat/
```

Then, on the Mac, run `pnpm install` at `~/Code/Whombat`. The following example is for Whombat.
For Home, export `EXPO_PUBLIC_WHOMBAT_PRODUCT=home` before prebuild and use the generated workspace and scheme.

```sh
cd apps/mobile
npx expo prebuild --platform ios --clean      # adds the WhombatLiveWidget extension target (app.plugin.cjs)
cd ios && pod install && open Whombat.xcworkspace

# or a Release build for a simulator, against production, without Xcode's window (signed: unsigned, the Keychain refuses
# the device key and the app stops at “Sign in again”):
EXPO_PUBLIC_WHOMBAT_CONTROL_URL=https://api.whombat.com EXPO_PUBLIC_WHOMBAT_UI_URL=https://app.whombat.com \
  xcodebuild -workspace Whombat.xcworkspace -scheme Whombat -configuration Release \
  -destination 'id=<simulator udid>' -derivedDataPath build/dd DEVELOPMENT_TEAM=4R8P9MTF9T build
xcrun simctl install <simulator udid> build/dd/Build/Products/Release-iphonesimulator/Whombat.app
```

1. Signing & Capabilities: pick the team for **Whombat** and **WhombatLiveWidget**; the app target needs
   Push Notifications (its entitlement is generated) — the widget extension needs no capability until
   `IOS_APP_GROUP_ENABLED` in `app.config.cjs` is turned on. Whenever you flip `IOS_APP_GROUP_ENABLED` (on or off),
   run `npx expo prebuild --platform ios --clean` so the `WhombatLiveWidget` target, App Group entitlements and
   Share Extension are regenerated cleanly (an incremental prebuild refuses when the existing target's wiring does not
   match the flag).
2. Build and run on an iPhone (iOS 16.4+; push-to-start needs 17.2+). Live Activities must be allowed in
   Settings → Whombat.
3. Server: set `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`, `APNS_BUNDLE_ID=com.whombat.mobile`.
   Live-activity pushes use the `com.whombat.mobile.push-type.liveactivity` topic and
   the `WhombatLiveAttributes` attributes type. The app doesn't send its live-activity tokens to the server yet, so
   none of these pushes reaches the phone.
4. Check: sign in, play the storyline; the run and the approval appear on the Lock Screen and in the Dynamic
   Island, and keep updating while the app runs.

## Tests

`pnpm --filter @whombat/mobile test` (Vitest, Node — no React Native imports in tested modules) and
`pnpm --filter @whombat/mobile typecheck`; both run in the root `pnpm check`. Covered: which of Dusty's pictures shows
for a state and size, inbox grouping and approval rows, the approval screen state
machine (pending / approved / declined / undo), chat items and receipts, the managed app's sign-in, claim and
pairing, the fixture world over the session fake (inbox, approval moment, the agent's live replies), routes, config,
the run screen model, notification URLs, and live-activity content
(audiences, pushes, reconcile, native colors against the tokens).
