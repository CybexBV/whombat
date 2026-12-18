# Store text for the two phone apps

The words for each phone app's listing, in English and Dutch, and the answers for the stores' privacy forms. Whombat
(`com.whombat.mobile`) and Whombat Home (`com.whombat.home`) are separate apps with their own listings
([product-apps.md](../../decisions/product-apps.md)). The people-facing help these listings link to is in
[`../help/`](../help/).

| File | What |
|---|---|
| [whombat.en.md](whombat.en.md), [whombat.nl.md](whombat.nl.md) | Whombat: name, subtitle, short description, promotional text, description, keywords, TestFlight description, notes for App Review |
| [home.en.md](home.en.md), [home.nl.md](home.nl.md) | The same for Whombat Home |
| [privacy-answers.md](privacy-answers.md) | Apple's App Privacy and Google Play's Data safety answers for both apps, with the facts behind each answer |

## Where the words go

- **iPhone.** App Store Connect has one app record per app. Each listing takes the English text under English (U.K.)
  and English (U.S.), and the Dutch text under Dutch. TestFlight's public link uses the TestFlight description and the
  feedback address. Whombat Home needs its own app record and TestFlight groups before its first upload
  ([apps/mobile/README.md](../../../apps/mobile/README.md), “iOS”).
- **Android.** Both apps are signed APKs from `app.whombat.com/mobile` (Home: `/mobile?app=home`), not from a store.
  The download page uses the name and the short description. The full description also fits a store listing that
  takes Google Play's fields.
- **Links in a listing.** Privacy policy: `https://app.whombat.com/legal/privacy`. Support page: a public page with
  the help for that app and its language ([../help/](../help/)) and the contact address `info@whombat.com`.

## Field limits

Every listing file keeps each field in its own `text` block, copied as it is. Stay within the store's limits:

| Field | Limit | Store |
|---|---|---|
| Name | 30 characters | both |
| Subtitle | 30 characters | App Store |
| Short description | 80 characters | Google Play, the download page |
| Promotional text | 170 characters | App Store (can change without a new version) |
| Description | 4,000 characters | both |
| Keywords | 100 bytes, comma-separated, no spaces after commas | App Store |
| TestFlight description | 4,000 characters | TestFlight |

## Rules for the words

- Say only what the version being submitted does. No “coming soon”, no store or launch claims, no feature of the
  other app.
- An iPhone listing names no price, no sign-up and no way to buy, and it doesn't send people elsewhere to pay. Whombat
  Link may be named as what reaches a box from away; never as something to buy.
- The product names stay as they are in every language: Whombat, Whombat Home, Whombat Link. Dutch uses informal
  “je”, as the apps do ([i18n.md](../../decisions/i18n.md)).
- Button names match the app's own words in that language, with the same quotes (’ “ ”) and middle dot (·).
- Screenshots come from the app the listing is for, in light and dark, in English for the English listing and in
  Dutch for the Dutch one. Use the demo world's made-up names and addresses, never a real home or network.
- A change to what an app asks for, collects or sends changes [privacy-answers.md](privacy-answers.md) and
  [the privacy and security model](../privacy-and-security.md) in the same branch, before the next submission.

## Before submitting a build

1. The build is the signed candidate that passed the release evidence in [publishing.md](../publishing.md).
2. The privacy answers in App Store Connect match [privacy-answers.md](privacy-answers.md).
3. App Review can try the app: Whombat with “Look around without a Whombat” on its first screen; Whombat Home with a
   test home made for review (an invite in the notes, a made-up name) and the background location note from
   [home.en.md](home.en.md).
4. The release notes come from What's new for that app (`docs/changelog.md`).
