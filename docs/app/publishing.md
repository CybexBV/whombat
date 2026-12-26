# Publishing the app

The apps are built from this repository wherever they are published; nothing vendors a build of them any more
(`docs/decisions/one-repo.md` OR-08). The web app and the Whombat phone app share one version, `apps/web/package.json`'s
`version`, and `app-vX.Y.Z` tags the commit it was published from. Whombat Home's phone app has its own,
`apps/mobile/home-version.json`, tagged `home-app-vX.Y.Z` ([product-apps.md](../decisions/product-apps.md)). Each phone
app is published on its own, and a web-only change deploys without either.

| What | Built by | From |
|---|---|---|
| The box's own page (the page browsers open on its local-network address or Tailscale name; Whombat hermes-engine.md HE-50, direct-connection.md DC-08; hermes-engine-app.md AP-5327) | the appliance's Nix runtime package, `pnpm --filter @whombat/web build:prod` (`VITE_WHOMBAT_TARGET=box`, no fixtures) | the Whombat commit the appliance pins |
| The hosted app (app.whombat.com): `pnpm build:web:hosted` | control's deploy (`infra/hetzner/deploy.sh`) | the newest `app-vX.Y.Z` tag, or a ref you name |
| The Feedback widget's embed tree: `pnpm build:embed --control-url …` | control's deploy | the same |
| The Android APKs: `pnpm --filter @whombat/mobile publish:apk --dir <output>` for Whombat, the same with `EXPO_PUBLIC_WHOMBAT_PRODUCT=home` and an output of its own for Whombat Home; each on Beta, and in Production with the release it goes with (`docs/app/decisions/app-channels.md`) | by hand on the build machine (one release key for both, a Firebase config with a client for each package) | a checkout of the published commit |
| A small update of an Android app, for phones that have its native part: `publish:small --dir <the same output>`, before the APK; it ends with 3 when no published app has that part (`docs/app/decisions/small-updates.md`) | by hand on the build machine (the key small updates are signed with) | the same checkout |
| The iOS apps: `publish:ios`, with `EXPO_PUBLIC_WHOMBAT_PRODUCT=home` for Whombat Home (its own App Store Connect record and TestFlight groups) | a Mac (`apps/mobile/README.md` “iOS”) | a copy of a checkout |

## Releasing a version

1. Set `version` in `apps/web/package.json`, commit, and tag the commit `git tag -a app-vX.Y.Z -m "app X.Y.Z"`. For
   Whombat Home, set `version` in `apps/mobile/home-version.json` and tag `home-app-vX.Y.Z`. A phone installs only a
   higher `versionCode`, so publish an APK only from a higher version of that app.
2. Publish what the version is for: an app's APK and iPhone build, the hosted app through control's deploy. Check the
   phone builds against the release evidence below first.
3. A record of the box's page as one file, when wanted: `pnpm app:release` (from a clean tree; `--allow-dirty` for
   local trials, `--skip-build` to package the current `apps/web/dist`)
   writes `dist-release/app/<version>/`:

   | file | contents |
   |---|---|
   | `whombat-app-dist-X.Y.Z.tar.gz` | `web/` (the box's page: `index.html`, `assets/…` with `.br`/`.gz` siblings, icons, `sw.js`) |
   | `SHA256SUMS` | sha256 of the archive (`sha256sum -c` format) |
   | `RELEASE.json` | version, commit, contracts version, `target: box`, archive hash, size and entry count |

   The archive is deterministic: a minimal ustar with directories and files sorted by path, every mtime set to the
   commit time, uid/gid 0 (`root`), modes 0755/0644, gzip level 9 with no name, mtime 0 and OS byte 255. The same
   commit and toolchain produce the same bytes. It refuses an existing `dist-release/app/X.Y.Z/` (immutable).

The operator panel is not built here: it lives in control's repository (`admin/`), which builds and deploys it with control
(`docs/decisions/public-copy.md` PUB-13).

## The hosted build and the widget

The hosted app at app.whombat.com is a different build (`VITE_WHOMBAT_TARGET=hosted`, `pnpm build:web:hosted`) served
from the app origin with its own CSP; the Feedback widget is built on its own (`pnpm build:widget`).

### Build number and `version.json` (AP-259)

The web's build number (what `hello.client.buildNumber` carries and a box's client security floor compares, CT-53) and
Android's `versionCode` both come from the app's version in `apps/web/package.json` (Whombat Home's `versionCode` and
iPhone build number from `apps/mobile/home-version.json`, the same way):
`major × 1 000 000 + minor × 1 000 + patch` (0.12.0 → 12000). Building a tag always gives the same number, with or
without git history; the deploy sets nothing (`VITE_WHOMBAT_BUILD_NUMBER` overrides it, digits only, for a local
trial). `VITE_WHOMBAT_BUILD` defaults to `<version>+<short commit>`, and to the version alone without git (the
appliance's build, so its output doesn't change with the commit).

Every web build writes `version.json` at its root, fixed at build time:

```json
{ "version": "1.0.0", "build": "1.0.0+1a2b3c4", "buildNumber": 1000000, "protocol": 2, "contracts": "1.0.0" }
```

`protocol` is the session protocol major the build speaks (`SESSION_PROTOCOL.major` of `@whombat/protocol`): a box on
another major refuses it and the page says who must update (HE-52, CT-1260). `contracts` is the version of the
workspace's `@whombat/protocol`. There is no API level or window any more.

## Store text, help and privacy answers

Each phone app's listing text, in English and Dutch, and the answers for the stores' privacy forms are in
[store/](store/README.md); the help pages people read are in [help/](help/). A version that changes what an app asks
for, collects or sends updates them, and [privacy-and-security.md](privacy-and-security.md), in the same branch.

## Release evidence for a phone app

One record per signed candidate, before it goes to Beta. For each check note the device and OS, the app and box
versions, the starting state, what was expected and what happened, and how it was put right. Use test homes and
made-up names; record a failure without personal data (no invite links, passkeys, readings or message text).

| Check | Evidence |
|---|---|
| Android downloads | Open `/mobile?app=home` with only Home Beta available. The link says Beta and downloads Home. As soon as Home has a Production APK, the page offers that file. Whombat’s page always offers only Whombat on Production. |
| Installation | Android and iPhone: a fresh install and an update in place of each app; each app alone and both, in either order; one removed and installed again. Each app updates on its own channel and never installs the other's package. |
| Identity | Owner, admin and member: signing in to Whombat Home with an existing passkey keeps the same person, role, dashboards and favourites; an invite for an existing person does too; the letters let in only someone new. An expired invite, a way in removed midway and a full list of ways in say what to do. The old Whombat app's way in stays on the home until its person removes it. |
| Routing | Email sign-in, the phone sign-in QR code, an invite, a claim, a dashboard and a wall screen link, a push, the widget, a copied link and Back each open the right app, or the browser when it isn't installed. A link for the other app, an old link and a used one fail safely. |
| Permissions | Keep location, motion and Home discovery out of Whombat, and broad photo library access and sharing extensions out of Home. Check microphone prompts separately for Whombat dictation and Home speech. Home must offer typing when access is denied. Saying no to any optional permission leaves a home's controls working. |
| Safety | No action on the wrong home or as the wrong person, no command repeated after an interruption, nothing done from a link alone, no Home or Away sent twice. |
| Alerts | A fresh install: a home's alerts reach Whombat Home only, once on each phone that has them on; Whombat shows none and its badge counts none. An upgraded install: the Whombat app's old entry still gets the home's alerts, so they can come twice, until its person removes it; Phone messages names that entry's app and device (an older Home box only its device), and removing it once an alert reached Whombat Home stops only its alerts and leaves every way in. Refusing notifications, a new push token and the home's Link going off and on again behave as the person expects. |
| On its own | Whombat Home works at home without the internet and without Whombat; Whombat works without a home. An older and a newer box, an ended Link and a poor network each still work. |
| Where they meet | Home issues in Whombat's Inbox stay off until turned on, take the owner's passkey and give counts only; an older home offers the web overview. Ask my Whombat continues on the web, reviews the exact text, rejects a stale or changed reply and changes nothing without Home's confirmation. A Home Assistant move resumes at the same step. |
| Web and design | Both installable web apps and their shortcuts, phone and desktop browsers, light and dark, English and Dutch, the wall screen, and nothing of the person's left in the browser after signing out. |
| Release | One app updated without the other, a wrong app's update refused, and a corrected build with a higher version. Prices and box counts on the account unchanged. |
