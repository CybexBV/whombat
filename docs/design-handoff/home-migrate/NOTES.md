# Whombat Home · migrate from Home Assistant · design mocks

`index.html` is the visual and copy reference for moving a home from Home Assistant to Whombat Home in one guided flow
(`docs/decisions/home.md` HOM-122): pick the Home Assistant one of your Whombats reaches, Bring in, check rooms and
guesses, choose Shadow or Take over, then follow Shadow's daily match score or Take over's steps, each with Hand back.
It ties together what Home and Whombat have today: Bring in (`import.preview`, `import.commit`), the matching values for
Compare (`compare.mapping`, `compare.map`), the shadow week (`shadow.week`), control's pause (`pause.set`) and the
switch-over one automation at a time (`rules.switch` with `takesOver`, HOM-99). It is one standalone file in the form
of the automations' mock (`../home-automations/`): Whombat's tokens inlined as light and dark variables, a mock bar
(screen, theme, width 1440, 390 or the iPhone app, English or Dutch, Shadow on day 7 or after seven good days, Take
over room by room or done, an owner, an admin or a member looking) and numbered notes under the frame. Open it in a
browser; an address such as `index.html?screen=shadow&theme=dark&width=native&lang=nl&day=ready` opens one state
directly (`&shot=1` hides the mock's own chrome).

The frame is the Home box's own (`../home-box/`). Everything that isn't about the move (the frame, the Home header, the
tiles, the rooms' cards, the other Settings rows) is as built today. The world is the Home box mock's: Linden Lane,
owned by Mara Okafor, whose Whombats are Burrow HQ (which carries Linden Lane) and Riverside; Ines Rahman, an admin
from her phone only; Teo Lindqvist, a member. The flow runs on Saturday 5 December 2026 from 10:12; Shadow is drawn on
Saturday 12 December at 14:32 (six good days, the seventh running) and on Sunday 13 December (seven good days); Take
over on Wednesday 16 December (control since Monday 14 December, 09:12) and done on Friday 18 December, 20:15. Names,
addresses, entity ids and figures are stand-ins. The mock translates the rooms and devices in its Dutch view, as a
Dutch home would name them; they are the person's data and never translated by the app. Home Assistant's automation
names stay as Home Assistant has them.

## Pictures

In `pictures/`, taken with Playwright's Chromium from `index.html?…&shot=1` at 1440 × 900 (390 × 844 for the phone),
a longer screen taken whole. Retake them with `node render.mjs` (`PLAYWRIGHT=<path to playwright's index.mjs>` when it
isn't installed here; a Whombat checkout with its packages has one).

- Desktop, both themes (`<screen>-desktop-<theme>.png`): `pick` (step 1), `bringin` (step 2), `rooms` (step 3),
  `choose` (step 4), `shadow` (day 7 running), `shadow-ready` (seven good days), `takeover` (control taken, rooms on
  their way), `takeover-done`, `handback` (Hand back everything), `home` (Rooms while Home listens), `home-member`,
  `settings` (the two new rows), `states` (each row, day, step and card in each state: a sheet for building, not a
  page of the app).
- The iPhone app, both themes (`<screen>-app-<theme>.png`): `pick`, `bringin`, `rooms`, `choose`, `shadow`,
  `takeover`, `handback`, `home`, `settings`.
- Dutch, light: every desktop screen (`<screen>-desktop-nl.png`, `shadow-ready-desktop-nl.png`) and the app's `pick`,
  `choose`, `shadow` and `takeover` (`<screen>-app-nl.png`).
- The web app at phone width (the Places bar; the steps' Back and Later under the step's button): `pick`, `bringin`,
  `rooms`, `choose` and `takeover` (`<screen>-phone-light.png`), and `shadow-phone-dark.png`.

## Decisions taken in this mock

| # | Decision |
| --- | --- |
| 1 | **Where.** The wizard is a page of the Home box's own pages (`/homebox/<key>/migrate` on the web, a pushed page in the phone app), inside its frame (`../home-box/`): Home stays the current place in the sidebar, as it is a Home matter. Each step page has a small Home Assistant kicker (“Migrate from Home Assistant”, with Home Assistant's own mark, MK-04), its title, one lead sentence and the four steps (a stepper on the desktop; “Step 2 of 4 · Bring in” and four bars on a phone). Its foot has Back, Later and the step's one primary button. On a phone the foot stays at the bottom with the step's button full width: in the phone app Back (to the previous step, by name) and Later are in the app's bar at the top; on the web at phone width, which has only the Places bar, they sit in a row under the step's button (Back at the left, Later at the right). The progress pages (Shadow, Take over) have no stepper: the four steps are done. |
| 2 | **When it starts.** Right after a Home box joins, when one of the owner's Whombats linked to it has a Home Assistant connection that passes its test: Add a box's last screen (“You’re the owner of Linden Lane.”) says “Burrow HQ reaches a Home Assistant. Open Linden Lane to bring your home in from it.”, and Open goes straight into step 1. Later from Settings → Migrate from Home Assistant, and from the card on Home (“Not started”, `states`), which owners and admins see while a Whombat of theirs reaches a Home Assistant. Leaving keeps your place: the card and the row say where you stopped (“Go on”). A Home box that no Whombat of the owner's carries (HOM-117) offers no move: its Home Assistant row says none yet. |
| 3 | **Who.** Owners and admins run the whole wizard, Shadow's pause and taking control over included: setting the home up is what admins do (“Sets the home up”). The Control switch in Settings stays the owner's alone (HOM-32), as built. Members see the card on Home without Open, the Shadow note under Rooms, and no new Settings rows. |
| 4 | **Step 1: one Home Assistant, tested live.** The list has each Home Assistant that a Home Assistant connection on any of the owner's Whombats linked to this Home box reaches, once per Home Assistant (by its address and its own id): “Through Burrow HQ, and Riverside too” when two reach it. Each is tested as the page opens (“Testing…”), from the Whombat that reaches it: it answers, the connection is a Home Assistant administrator's (Bring in reads the setup, which needs one), and its KNX integration is set up (Home starts from the KNX setup). A row that passes says “Works” and what it found; one that doesn't is greyed with why and what to do (`states`: not an administrator, doesn't answer, token turned away, no KNX). The one that works is picked by itself when it is the only one. “Not in the list?” points to Connections, with Test again. One Home Assistant per Home box. |
| 5 | **The token.** Continue makes the chosen Whombat mint a new long-lived token in that Home Assistant over its connection, named “Whombat Home · Linden Lane”, as Whombat's provisioner already mints its own (`auth/long_lived_access_token`), and hands it to the person's app, which gives it to the Home box with `homeAssistant.set` in the person's sealed session (HOM-67). The Whombat's own token is never copied, so removing the Whombat's connection doesn't cut the Home box off, and the person can remove the Home box's token in Home Assistant by its name. That token is all the wizard adds in Home Assistant until Take over; the page says so (“What Continue does”). |
| 6 | **Step 2: Bring in, with automations and scenes counted.** The page is Bring in's preview as built (makers, Needs a look, Left out, “Bring this in before {time}, or read it again.”), with a section for automations and scenes: how many Home Assistant has, how many Home wrote its own version of (they stay off), how many scenes became buttons, and how many automations and scenes stay in Home Assistant because Home doesn't do what they do (messages, music, Hue, weather). The button names what comes in (“Bring in 145 devices”). |
| 7 | **Step 3: rooms and guesses.** The rooms by floor with their device counts, a “1 guessed” chip on a room holding a guess, and the guesses to check, one row each with Home's reason in a sentence: by room number, by name, a sensor's kind (KNX datapoint type), a room's floor, and two Home Assistant rooms made one (Keep as one / Keep apart). Right and Change; a checked guess says who checked it and when. Guesses nobody checks stay as they are, and Continue never waits for them. Below, the values Compare will match: matched by Bring in, by a guess (Use it, or Use 12 suggestions), not compared. |
| 8 | **Step 4: Shadow or Take over, both open.** Two cards side by side (one above the other on a phone). Shadow is marked “Start here” and has the primary button: Home Assistant keeps running the house, control is paused so Home sends nothing, Home Assistant's automations keep running, a score every day, and Home offers to take over after seven good days. Take over lists its three steps and says plainly that without Shadow nobody has checked yet that Home reads each device as Home Assistant does; its button is the outline one. The foot says nothing in Home Assistant is ever deleted. |
| 9 | **Shadow is a pause with a reason.** Start Shadow pauses control with the reason Shadow (`pause.set`, a new `reason`), so the Home box refuses every command from any app, screen or rule (as paused control does today), Home's own automations stay off, and the shadow week runs (it is `superseded` only while control is on, HOM-32). Turning control on, from Settings or Take over, ends Shadow: it is Take over's first step. |
| 10 | **Shadow's page.** Four tiles: Matched today (the day's score so far, with “1 to explain”), Good days in a row (“6 of 7”), Sent to your devices (“Nothing”, since Shadow began: the proof that Shadow is listen-only), Home Assistant (its automations on, untouched). Then the shadow week, one cell a day with its score, a bar from 95 % to 100 % and its state (Good, Good · 1 explained, to explain, too little read, a gap too long, today so far); a day opens its Compare report. Then what to explain today, each with Home is right and Open (Compare's own), the tries the pause refused this week, and Home Assistant's own line. Take over now stays at the top, outlined: beside the title on the desktop, full width under the line below the title on a phone. |
| 11 | **The daily match score and a good day.** The score is the share of the day's compared readings that matched Home Assistant's, or differed where the person said Home is right. A good day is the shadow week's clean day as today (every difference explained, at least 95 % of the day read, no gap over 10 minutes; `SHADOW_WEEK`), so seven good days in a row is the shadow week passed. The score has one decimal (99.4 %) and is never rounded up to 100 % while a reading differed. |
| 12 | **After seven good days Home offers, never acts.** The Shadow page gets a green banner (“Seven good days in a row”) with Take over and Keep listening; the card on Home and the Settings row say “ready to take over”; the owner and admins get one notice through their Whombat's `notify` job. Keep listening hides the banner; Shadow carries on. Nothing moves without a person's Take over. |
| 13 | **Take over in three steps, strictly in order.** 1 Control: control goes on (the pause ends). 2 Automations and scenes, room by room: a “Whole home” row first, then each room with Home Assistant automations Home has its own version of; Bedroom 2 and Bedroom 3 share a row when one automation runs both. 3 The energy manager: waiting (“Opens once every room is taken over”), then Take over switches Home Assistant's energy manager off and Home's on. A step opens once the one before is done. Rooms where Home Assistant runs nothing are named in one line under the list, with the automations that stay in Home Assistant. |
| 14 | **A room's Take over and Hand back act at once.** Taking a room over is `rules.switch` on each of that room's rules: Home Assistant's counterpart off and Home's on at the same moment, as the switch-over page does (HOM-99), so it doesn't ask. A room shows its pairs when open (Home Assistant's name and entity, “goes off in Home Assistant”, and Home's sentence) and what stays in Home Assistant. States: ready, switching, taken (Home runs n automations and m scenes · since …), handing back, needs a look (Home Assistant didn't switch one off: Try again, Hand back), handed back but not taken yet (Home keeps trying), nothing to take over. |
| 15 | **Hand back at every step; only Hand back everything asks.** Each done step and each taken room has Hand back. Hand back everything asks once, listing what goes back, and then hands back the rooms, then the energy manager, then pauses control with the reason Shadow: Home goes back to listening, and the shadow week starts again. Handing back control alone (step 1's Hand back) is Hand back everything, as a room can't stay taken over while Home sends nothing. |
| 16 | **Nothing in Home Assistant is ever deleted.** Home only switches off the Home Assistant automations it took over, and switches them on again on Hand back. Done says Home runs the house since …, that Home Assistant still runs the automations Home can't do and stays as a fallback until the person removes it themselves. The Settings row stays after Done and reopens the steps with their Hand back. |
| 17 | **On Home: one card while the move runs.** Above the tiles on Rooms: Not started (owners and admins), Left at a step, Shadow (with seven small bars, one a good day), Ready to take over, Taking over. Members see Shadow's and Taking over's card in their own words, without Open. While Shadow runs, the controls rest as paused control does today, and the note under Rooms says Home only watches. |
| 18 | **Settings: two new rows.** After Control, for owners and admins: Home Assistant (its name and address, through which Whombat, that Home reads it with a token of its own, “Answers · checked {time}”, Change) and Migrate from Home Assistant (where the move stands, Open; Start before it starts). Control, paused for Shadow, is amber and says that turning it on is Take over's first step. Change on the Home Assistant row reopens step 1 while nothing is taken over; during Take over it waits until everything is handed back. |
| 19 | **The words.** The doer is Home (“Home is listening”, Dutch *Thuis*), as Home's words are today; the house is its name (Linden Lane). Shadow is the mode's name (Dutch *Meekijken*, as What it reads already says “Alleen meekijken”), Take over and Hand back the switch-over page's (*Overnemen*, *Teruggeven*); the flow is “Migrate from Home Assistant” (*Overzetten van Home Assistant*). No “migration”, “entity” or “integration” in a sentence a person reads, except Home Assistant's own words (its KNX integration, an administrator). |

## The words

Every line the mock draws is in `index.html`'s word table (`W`), English and Dutch side by side, following
`docs/decisions/i18n.md` (informal “je”); the mock's Words switch shows either. They go into the client's catalogs
(`packages/client/src/i18n/messages/`) with the frontend's change. The words a person meets most:

| English | Dutch |
| --- | --- |
| Migrate from Home Assistant | Overzetten van Home Assistant |
| Home Assistant · Bring in · Rooms and devices · Shadow or Take over | Home Assistant · Binnenhalen · Ruimtes en apparaten · Meekijken of overnemen |
| Step {n} of 4 · Later · Back · Continue | Stap {n} van 4 · Later · Terug · Verder |
| Which Home Assistant runs {home}? | Welke Home Assistant regelt {home} nu? |
| Works · Can’t use it · Testing… · Test again | Werkt · Niet te gebruiken · Testen… · Opnieuw testen |
| Through {whombat} · Through {whombat}, and {other} too | Via {whombat} · Via {whombat}, en ook via {other} |
| What Continue does | Wat Verder doet |
| Bring in your home · Bring in {n} devices | Haal je huis binnen · {n} apparaten binnenhalen |
| Automations and scenes · {n} automations and {m} scenes stay in Home Assistant | Automatiseringen en scènes · {n} automatiseringen en {m} scènes blijven in Home Assistant |
| Check rooms and devices · Guesses to check · Right · Change · Checked · Keep as one · Keep apart | Kijk ruimtes en apparaten na · Gokken om na te kijken · Klopt · Wijzigen · Nagekeken · Eén ruimte houden · Apart houden |
| Shadow first, or take over? · Start here | Eerst meekijken, of overnemen? · Begin hier |
| Shadow · Start Shadow · Take over | Meekijken · Begin met meekijken · Overnemen |
| Home is listening · Matched today · Good days in a row · {n} of 7 · Sent to your devices · Nothing | Thuis kijkt mee · Vandaag gelijk · Goede dagen op rij · {n} van 7 · Naar je apparaten gestuurd · Niets |
| The shadow week · Good · 1 explained · Today, so far · To explain today · Home is right | De schaduwweek · Goed · 1 verklaard · Vandaag, tot nu toe · Vandaag te verklaren · Thuis heeft gelijk |
| Seven good days in a row · Keep listening | Zeven goede dagen op rij · Blijf meekijken |
| Taking over from Home Assistant · Step {n} · Done · Waiting | Overnemen van Home Assistant · Stap {n} · Klaar · Wacht |
| Control · Automations and scenes, room by room · The energy manager | Bediening · Automatiseringen en scènes, ruimte voor ruimte · De energiemanager |
| {n} of 11 taken over · Hand back · Try again · Hand back everything | {n} van 11 overgenomen · Teruggeven · Opnieuw proberen · Alles teruggeven |
| Hand everything back to Home Assistant? · Paused again | Alles teruggeven aan Home Assistant? · Weer gepauzeerd |
| Home runs {home} | Thuis regelt {home} |
| Shadow: Home is listening · Home is ready to take over | Meekijken: Thuis kijkt mee · Thuis is klaar om over te nemen |
| Paused for Shadow · Answers · checked {time} | Gepauzeerd voor meekijken · Antwoordt · gecontroleerd om {time} |

Lines that change:

| Where | Old | New |
| --- | --- | --- |
| Add a box's last screen, as the owner | You’re the owner of {home}. You find it in the name menu, under Your homes. | … with one line more when a Whombat of the owner's reaches a working Home Assistant: “{whombat} reaches a Home Assistant. Open {home} to bring your home in from it.” and Open {home} going into step 1. |
| Settings → Control, paused for Shadow | {who} paused it at {time}. … | Paused for Shadow since {day}, {time}, by {who}. Home sends nothing while it listens. Turning this on takes control over from Home Assistant: the first step of Take over. |

What’s new, for the frontend's branch: “Whombat Home: move your home over from Home Assistant in one guided flow. Bring
it in, let Home listen for a week with a score every day, then take over one step at a time and hand any step back.”

## What the frontend needs beyond Home API 2.3

- **Whombat (session protocol, a new minor):** list the Home Assistant connections on this Whombat with their live test
  (answers, administrator, KNX found, rooms and devices, Home Assistant's own id and version), and mint a token named
  for the Home box in one of them, returned once to the person's app only. Changes to the Home box's own provisioner
  stay additive (`apps/server/src/connections/provision/homeassistant.ts` mints Whombat's own today).
- **Home API 2.4, additive:** `migration` and `migration.set` (where the move stands: step, mode Shadow or Take over,
  Keep listening, when each step was done, its Home Assistant); Take over's steps (`migration.takeOver`,
  `migration.handBack` for control, a room, the energy manager or everything, each idempotent and in order); a pause
  `reason` (`shadow`); `ShadowDay` gets `matched` and `readings` for the score; `PauseState` gets the refused tries
  since Shadow began and by whom; `import.preview` counts automations and scenes (brought in, made off, staying in Home
  Assistant) and `import.commit` saves Home's versions off with their `takesOver`; the guesses as review items with an
  answer call (`import.review`, right or changed); `rules` grouped by room for Take over. An asker at 2.3 hears a pause
  with no reason and none of the rest (`for-minor.ts`).
- **The Home box:** the shadow week runs while the pause's reason is Shadow; a room's Take over and Hand back go
  through the rules' switch path (HOM-99), the energy manager's through its own; Hand back everything in the order of 15.
- **Notices:** “Home is ready to take over” once, through the link's `notify` job, to owners and admins.

## For the person to look at in particular

- Admins may run the whole move, Shadow's pause and taking control over included, though the Control switch in
  Settings stays the owner's (3).
- Shadow is control paused with a reason, so in Shadow nobody can use the controls on Home, the screens or the phones,
  members included; the card on Home says why (9, 17).
- A new token in Home Assistant named for the Home box is the one thing the wizard adds there, minted by the Whombat
  that reaches it (5).
- A room's Take over and Hand back act at once; only Hand back everything asks, and it puts Home back in Shadow (14,
  15).
- Both Shadow and Take over are offered at step 4, with Shadow marked “Start here” and Take over warning that nothing
  has been checked yet (8).
