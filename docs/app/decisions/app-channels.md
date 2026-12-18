# The Android app has a Production and a Beta channel (AP-10240…AP-10245)

John, 2026-12-17: another person uses the Android app with a Whombat on Production and was annoyed by an update
almost every day, while the builds are made for Beta. “I would like … a production and a beta release channel, and by
default we only update the beta release.” Asked how the phone picks and when Production gets an app, John chose:
automatically from the phone's Whombats, and Production with every promote.

Until now control had one Android app (`android/latest.json`), replaced at every published build, and every phone took
it.

| ID | Decision | Why |
|---|---|---|
| AP-10240 | *Superseded in part by PAPP-01…PAPP-05 for separate phone apps.* **Two channels on control**: `downloads.android` takes `?channel=beta`; none (or an unknown one) is Production. Production is `android/latest.json` as before, Beta `android/beta.json` beside it; Beta answers whichever of the two is newer. The APK route serves the file either one names. | Apps from before the channels ask without one and land on Production, so the person on Production gets no more Beta builds without installing anything. A Beta phone never misses a build that reached Production first. |
| AP-10241 | *Superseded in part by PAPP-01…PAPP-05 for separate phone apps.* **A published build goes to Beta; Production gets the app of each release that is promoted** (whombat-ops `app-publish` and `promote`, the latter through `app-production`): the app version at the promoted release's commit, the same signed APK that was in Beta, or the newest one before it. Nothing when Production has that version or a newer one. | Production phones update when their Whombat does, at most once per Production release, with the app that was tried in Beta beside that release. |
| AP-10242 | *Superseded in part by PAPP-01…PAPP-05 for separate phone apps.* **The phone follows Beta when one of its Whombats does** (`appChannel.ts`): each Whombat's channel as the phone last read it (`updates.channel.get` when its session opens, and at once when the owner switches it in Settings), kept per registry (the account's, the community Whombats') beside the registry; a Whombat no longer listed stops counting. No Whombat read yet, an older box, a member's session: Production. | A newer app works with an older Whombat (the apps already allow for older boxes), but an older app can meet what only a newer app reads on a Beta Whombat. Nobody has to set anything. |
| AP-10243 | **The update check and the background check ask for the phone's channel**: the check in the app (`updateCheckFor`) asks again at once when the phone moves to the other channel; the background check gets its new address (`watchUpdates`). Moving to Production finds nothing newer, so nothing is offered. | One update check for the whole app, as before (update-check.md AP-2970). |
| AP-10244 | **Android only.** The iPhone app has its channels in TestFlight already: the internal group gets every build, the public group a build Apple has reviewed. | Nothing to choose on the iPhone. |
| AP-10245 | **The first build with channels goes to both channels once** (`app-production --version`), so phones from before learn to follow their Whombats; from then on Production gets one with each promote. | An app from before asks without a channel, so a Beta phone would otherwise not see a new build until the next promote. |
