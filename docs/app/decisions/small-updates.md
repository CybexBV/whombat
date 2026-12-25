# Small updates of the Android apps (SMU-01…SMU-15)

John, 2026-12-24: most app versions change only the app's own code, yet each was a whole new app: a build, a 66 MB
download and Android's installer. He chose small updates, Android and Beta first, and a new promise on the privacy page:
“The app's code changes only when you tap Update, and the app refuses any update Whombat didn't sign.”

A small update holds the app's JavaScript and pictures (11 MB). The native rest (libraries, permissions, icons) stays.

| ID | Decision | Why |
|---|---|---|
| SMU-01 | **`expo-updates` in both Android apps, with our own server.** It keeps the versions on the phone, checks signatures and hashes, and goes back to the version before when one doesn't start. The iPhone apps don't have it (`package.json`, `expo.autolinking.ios`). | Writing that ourselves is the risky part. Apple's agreement (3.3.1 C) wants new features to come through TestFlight or the App Store, so the iPhone waits. |
| SMU-02 | **Nothing happens without “Update”.** The app asks our server only while somebody uses it, with the check it had (`checkAutomatically: NEVER`), and fetches only on the button. After a crash it fetches nothing either. | The promise. |
| SMU-03 | **Signed on the publisher's machine.** The list of files, each with its hash and address, is signed with a key that only The Dragon has (`publish:small`); the certificate is in the app (`certs/small-updates.pem`). Control hands out the text byte for byte and holds no key. An app refuses a list that isn't signed or was changed, and a file that isn't what the list says. | Whoever gets into our server can't change the app. |
| SMU-04 | **The signed list's `metadata` stays empty.** The server may send filters over it, unsigned, that make the updater take an older update again. | Otherwise an old, still signed version could be brought back. The updater takes only a newer one. |
| SMU-05 | **One name for the native part** (`scripts/android-runtime.mjs`): a hash over everything native, with the engine's version and the certificate. The whole app carries it, a small update is made for exactly one, and server and app both compare it. | An update that calls native code the phone doesn't have would crash. Expo's own fingerprint skips the contents of packages in a pnpm workspace and counts the version, so ours reads them itself. |
| SMU-06 | **The whole app follows every small update**, as before: for phones with another native part, new installs, Production and a phone where the small one won't come in. A check offers the small one when it brings the newest version, else the whole app. | Nobody depends on small updates, and nothing else changes. |
| SMU-07 | **The same code both ways.** `publish:small` bundles and compiles as Gradle does for the whole app, so one source map reads the errors of both. | A version means one thing. |
| SMU-08 | **A version that doesn't start here isn't offered again**, as a whole app neither, until a newer one is out. The phone is back on the version before by itself. | The whole app has the same code and nothing to go back to: it would leave a phone with an app that doesn't open. |
| SMU-15 | **The app says once that it went back** (“The new version didn’t start”), and Settings says so in place of “Up to date”. | The person tapped Update, saw the app start twice and would find nothing changed. |
| SMU-09 | **It fails twice: the whole app is offered** in its place while the app runs. | A fault in the small way must not keep somebody from an update. |
| SMU-10 | **The app starts again by itself when the update is in**, unless somebody types or is in another app: then the button says “Restart”. It is also in at the next start. | They just tapped Update, but a restart in the middle of a sentence is rude. |
| SMU-11 | **On Production too** (John, 2026-12-25; first Beta only). A promoted release brings its whole app as before (app-channels.md) and, for phones with the same native part, the very small update Beta had: the same signed bytes, nothing made again. | Production phones get what was tried on Beta. When a native part changed since their version, they take the whole app. |
| SMU-12 | **The background check still asks for whole apps only.** At each start the app tells it which version runs. | After a small update it would announce, as a whole app, the version that runs already. |
| SMU-13 | **A small update starts in a new process** (`patches/expo-updates@57.0.29.patch`). | The updater restarts React inside the running app. Tried in the emulator with an update that throws at its start: it didn't go back, and the next start did but left an empty screen. In a new process every start is a first one, and going back works. The patch also drops a log line per picture (616 of them) at every start. |
| SMU-14 | **The phone's cache never keeps a file of an update** (control answers `no-store`). | A damaged download came back from the cache at every new try, so that update could never come in. |

A crash after the first screen isn't taken back by itself, the same as with a whole app: the next version fixes it.

Seen in the emulator (Android 16, 24 December 2026): a good update, tap to running again in 2 to 3 seconds beside the
download, 8 of 8 times; one changed bit in a file, a changed list, an unsigned list
and an older signed version (with the filters of SMU-04 too), all refused; an update that
throws at its start, back on the version before by itself 2.5 seconds later and offered in no form after that; the next
good one after it; leaving the app halfway; Whombat Home. The updater adds about 70 ms to a cold start of 1.3 to 1.6 seconds.

## Trying one in the emulator

`publish:apk --env local --arch x86_64 --dir <dir>` builds an app that asks this computer (`http://10.0.2.2:8790`). Raise
the version, then `publish:small --env local --dir <dir>`. Serve `<dir>` with control's `downloadRoutes`. A phone with no
Whombat on Beta asks for Production's: `small/production.json`, a copy of `small/update.json`.
