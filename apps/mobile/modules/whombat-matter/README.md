# whombat-matter

Sets a new Matter device up with the phone, for the Home box. Most new devices are first reached over Bluetooth, which
the Home box doesn't have. Whombat Home's builds only (`plugins/with-product-modules.cjs`).

| | Android | iPhone |
| --- | --- | --- |
| Who sets the device up | Google Play services (`play-services-home`) | iOS (`MatterSupport`, iOS 16.4) |
| Who gets the device next | `WhombatMatterService`, which Play services binds to | the extension `WhombatHomeMatter` (`ios/extension`) |
| What it gets | a one-time passcode and an address | a new pairing code |
| To the app | in the same process (`MatterAttempt`) | a note in a Keychain group of the two (`WhombatMatterMailbox`) |

`index.ts` turns that into a pairing code, hands it to the app (`src/homeBoxApp/phoneMatter.ts` calls
`matter.commission`) and tells the system how it ended, so its own screens show the truth.

- Android's passcode comes without the device's discriminator. The app reads it from what the device says on the network
  (`_matterc._udp`, with `whombat-lan`), and makes the `MT:` code itself (`pairing.ts`).
- React Native stops timers while Google's screens are in front. A headless task (`WhombatMatterAwake`) keeps them.
- The code is a secret while the device is open: it is in no log, error, toast or state. In the Keychain it stays on this
  phone, is readable only while the phone is unlocked and is removed as it is read.
- The app's own Keychain group must stay first in the entitlement: iOS saves new items in the first one, and the extension
  can read the shared one. `scripts/verify-ios-archive.mjs` checks it in every signed build.
- Changing `app.plugin.cjs` or `ios/extension` needs a clean prebuild.
