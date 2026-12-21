# Privacy answers for the stores

The answers for Apple's App Privacy section (App Store Connect) and Google Play's Data safety form, one set per app.
They follow [the privacy and security model](../privacy-and-security.md), which says what each app sends where and
why. When that document changes, check these answers in the same branch. A maintainer checks them against the store's
current questions before each submission: the stores word their questions in their own way, and their guidance changes.

## What counts

The stores ask what the app's developer, Cybex BV, or its partners can read after the app sends it. So:

- **Not collected:** what goes only to the person's own Whombat or Home box, end-to-end encrypted (messages, files,
  photos, voice recordings for voice typing, a home's readings and controls, Home or Away, the phone's battery). We
  can't read it; the box is the customer's. Also what stays on the phone, such as the phone's location for Who's home.
- **Not collected:** what Whombat's cloud only passes on and doesn't keep: a notification's preview on its way to
  Apple or Google. And what it keeps sealed with a key it doesn't have: a shared link's copy of a thread, the sealed
  backup details, Link Backup's encrypted copy.
- **Collected:** what Whombat's cloud (control) keeps when the person uses an account, Whombat Link or notifications:
  the email address, the account id and push tokens (section 4.1 of the privacy model).
- **Neither app** has an analytics, advertising, crash-reporting or tracking SDK. The Firebase Cloud Messaging library
  on Android registers the push token with Google.

## Apple: App Privacy

Both apps: **Data used to track you: none.** **Data not linked to you: none.**

### Whombat (`com.whombat.mobile`)

| Data type | Collected | Linked to the person | Purpose | Why |
|---|---|---|---|---|
| Contact info · Email address | Yes | Yes | App functionality | Account sign-in and Whombat Link. |
| Identifiers · User ID | Yes | Yes | App functionality | The account id control keeps for the account's sessions and Link. |
| Identifiers · Device ID | Yes | Yes | App functionality | The push token control keeps to deliver notifications. |
| User content · Customer support | Yes | Yes | App functionality | A report the person chooses to send the Whombat Team, which the team reads. |
| Location, Contacts, Health, Financial info, Browsing or Search history, Diagnostics, Usage data, Sensitive info, Purchases | No | — | — | The app has no location permission, sells nothing and sends no diagnostics or usage. |
| Messages, Photos or videos, Audio, Other user content | No | — | — | They go only to the person's own Whombat, end-to-end encrypted. |

### Whombat Home (`com.whombat.home`)

| Data type | Collected | Linked to the person | Purpose | Why |
|---|---|---|---|---|
| Contact info · Email address | Yes | Yes | App functionality | Only when the person signs in to an account in the app (Whombat Link, passkey sign-in through the account). |
| Identifiers · User ID | Yes | Yes | App functionality | The same, for that account. |
| Identifiers · Device ID | Yes | Yes | App functionality | The push token control keeps to deliver the home's alerts while its own Link is on. |
| Location · Precise or Coarse | No | — | — | The phone decides Home or Away itself. Optionally it sends the place the person left and the minutes until they’re home. Optional live pins go encrypted to the person’s own Home box. Live location starts private and can be shared with named residents. Show map loads map images from OpenStreetMap, disclosing the area in view and the device IP. Opening an external map hands the point to the map provider at the viewer’s request. |
| Contacts, Health, Financial info, Browsing or Search history, Diagnostics, Usage data, Sensitive info, Purchases, User content | No | — | — | The app sells nothing and sends no diagnostics or usage. A home's readings, controls and the phone's battery go only to the person's own Home box, end-to-end encrypted. |

The answers above leave out crash reports that Apple collects itself from people who chose to share them with
developers. They come from iOS, not from code in the apps.

## Google Play: Data safety

Neither app is on Google Play; these are the answers for a listing that takes the form.

| Question | Whombat | Whombat Home |
|---|---|---|
| Does the app collect or share any of the required user data types? | Yes | Yes |
| Is all collected data encrypted in transit? | Yes | Yes |
| Can people ask for their data to be deleted? | Yes: Delete account in the app and on app.whombat.com | Yes: Delete account in the app and on app.whombat.com |
| Personal info · Email address | Collected, not shared. Account management, app functionality. Optional: only with an account. | The same |
| Device or other IDs | Collected, not shared. App functionality (push token, through Firebase Cloud Messaging). Optional: only with notifications on. | The same |
| Location | Not collected | Not collected by Cybex. Optional live locations go encrypted to the person’s own Home box. Show map requests images of the area in view from OpenStreetMap. |
| Messages, Photos and videos, Audio, Files and docs | Not collected: end-to-end encrypted to the person's own Whombat | Not collected |
| App activity, App info and performance, Financial info, Health, Contacts, Calendar, Web browsing | Not collected | Not collected |

“Shared” in Play's sense doesn't include service providers that act for us: Apple and Google delivering
notifications, the email provider sending sign-in links (section 7 of the privacy model).

## Deleting the account in the app

Both apps let a signed-in person delete their Whombat account without leaving the app, as the stores require of an app
where an account can be made. It is one account for both apps, so deleting it in either deletes it for both:

- **Whombat:** Your Whombats → Delete account.
- **Whombat Home:** Account → Delete account. The Account page opens from the app's first screen, also on a phone with
  no home yet, and from a home's Settings → You → Account.

The screen says what is deleted and what stays, and nothing is sent until the person types the account's email and
presses Delete my account. Control deletes the account, its sign-in sessions in both apps on every device, its passkeys,
its push handles and its organization (its billing record), and refuses while a Whombat or a home is still on its
Whombat Link or its subscription still runs; the app then says what to do first. Nothing on a box is touched. Afterwards
Whombat forgets the account's list of Whombats on the phone and signs out; Whombat Home signs out as Sign out does and
keeps opening the phone's homes with the phone's own key, and their alerts stay. What control keeps for a while
afterwards is in section 4.1 of [the privacy model](../privacy-and-security.md).

## Permissions and the reasons the stores show

Each app asks only for what it uses, with its own words ([apps/mobile/locales](../../../apps/mobile/locales/)):

| Permission | Whombat | Whombat Home |
|---|---|---|
| Notifications | Yes | Yes |
| Camera | Photos for messages, QR codes | Profile photo, QR codes |
| Microphone | Voice typing | Never |
| Photo library (read, add) | Attaching a photo, Save Image | System picker for one profile photo. No library write access |
| Local network | Finding the person's Whombat | Finding the Home box, also offline |
| Location (when in use, always) | Never | When adding a pin, or in the background after enabling Home or Away detection or choosing Turn on live location. Android shows an ongoing notification during live updates. |
| Motion | Never | Never read; iOS needs the text because the location library could |

The Whombat app's merged Android manifest leaves out every location permission and Wi-Fi multicast; Whombat Home's
leaves out the microphone, external storage and promoted notifications (`apps/mobile/app.config.cjs`).
