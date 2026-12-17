# Whombat Home · migrate from Home Assistant · design mocks

`index.html` is the visual and copy reference for moving a home from Home Assistant to Whombat Home in three steps:
**Connect**, **Bring in**, **Take over**. Connect chooses the Home Assistant by itself when exactly one works; Bring in
is one page, before and after; Take over is one button that runs control, each room and the energy manager in order.
Afterwards each room has Hand back, and a page says what still needs Home Assistant. This mock replaces the earlier
flow drawn here (four steps with a rooms step, Shadow or Take over, the shadow week and its daily score):
`docs/decisions/home.md` HOM-286 points here.

It is one standalone file in the form of the other Home mocks: Whombat's tokens inlined as light and dark variables, a
mock bar (screen, theme, width 1440, 390 or the iPhone app, English or Dutch) and short notes under the frame. Open it
in a browser; an address such as `index.html?screen=takeover&theme=dark&width=native&lang=nl` opens one screen directly
(`&shot=1` hides the mock's own chrome). Who looks depends on the screen: `takeover-admin` is Ines Rahman, an admin;
`home-member` is Teo Lindqvist, a member; every other screen is Mara Okafor, the owner.

The frame is the Home box's own (`../home-box/`). Everything that isn't about the move (the frame, the Home header, the
tiles, the rooms' cards, the other Settings rows) is as built today. The world is the Home box mock's: Linden Lane,
owned by Mara Okafor, whose Whombats are Burrow HQ (which carries Linden Lane) and Riverside. The move runs on Saturday
5 December 2026 from 10:12 (read at 10:13, brought in at 10:16); Take over runs on Monday 14 December from 09:12 and is
done at 09:31. Names, addresses, automation ids and figures are stand-ins. The mock translates the rooms and devices in
its Dutch view, as a Dutch home would name them; they are the person's data and never translated by the app. Home
Assistant's automation names stay as Home Assistant has them.

## Pictures

In `pictures/`, taken with Playwright's Chromium from `index.html?…&shot=1` at 1440 × 900 (390 × 844 for the phone and
the app), a longer screen taken whole. Retake them with `node render.mjs` (`PLAYWRIGHT=<path to playwright's
index.mjs>` when it isn't installed here; a Whombat checkout with its packages has one).

- Desktop, both themes (`<screen>-desktop-<theme>.png`): `connect` (one works, chosen by itself), `connect-manual`
  (address and token), `bringin` (before), `bringin-done` (after, guesses in place), `takeover` (the owner),
  `takeover-admin` (an admin: one line instead of the button), `takeover-running` (7 of 13, one row needs a look),
  `takeover-done` (Home runs it, Hand back on each row), `handback` (Hand back everything asks), `status` (what still
  needs Home Assistant), `status-ai` (with the AI's suggestions), `startover` (Start over asks), `home` (Rooms with the
  card), `home-member`, `settings` (the one row), `old-box` (the box updates first), `states` (each row, step and card
  in each state: a sheet for building, not a page of the app).
- The iPhone app, both themes (`<screen>-app-<theme>.png`): `connect`, `bringin`, `bringin-done`, `takeover`,
  `takeover-done`, `status`.
- The web app at phone width, light (the Places bar; the step's Back and Later under its button): `connect`,
  `bringin`, `takeover` (`<screen>-phone-light.png`).
- Dutch, desktop, light: `connect`, `bringin`, `takeover`, `status` (`<screen>-desktop-nl.png`).

## Decisions taken in this mock

| # | Decision |
| --- | --- |
| 1 | **Where.** The steps are a page of the Home box's own pages (`/homebox/<key>/migrate` on the web, a pushed page in the phone app), inside its frame: Home stays the current place in the sidebar. Each step page has a small kicker (“Migrate from Home Assistant”, with Home Assistant's own mark), its title, one lead sentence and the three steps (a stepper on the desktop; “Step 2 of 3 · Bring in” and three bars on a phone). Its foot has Back, Later and the step's one primary button. On a phone the step's button is full width at the bottom: in the app Back (named after the step before) and Later sit in the app's bar at the top; on the web at phone width they sit in a row under the button. Home runs it and What still needs Home Assistant have no stepper: the steps are done. |
| 2 | **When it starts.** Right after a Home box joins, when a Whombat of the owner's reaches a working Home Assistant: Add a box's last screen says “Burrow HQ reaches a Home Assistant. Open Linden Lane to bring your home in from it.” and Open goes straight into Connect. Later from the card on Rooms (“Not started”) and from Settings → Migrate from Home Assistant. Leaving keeps your place: the card and the row say where you stopped, with Go on. |
| 3 | **Who.** Owners and admins run Connect and Bring in, change Home's guesses and use the AI's suggestions. Take over and Start over are the owner's alone, as control is (HOM-32): an admin sees the Take over page with one line instead of the button (“Only Mara Okafor can take over: control is the owner's.”) and no Start over row. A room's Hand back is an admin's too (`migration.set` asks the owner only for control). The AI's safety suggestions are the owner's alone. Members see the card on Rooms and the note under it in their own words, without Open; a member who follows a link to a move page reads one line (“Only an owner or admin moves Linden Lane over from Home Assistant.”). |
| 4 | **Connect chooses by itself.** The page tests each Home Assistant the person's Whombats reach as it opens (`ha.candidates`). When exactly one works it is chosen, with no radio, and the lead says so (“Home found one Home Assistant that works, and chose it.”). With several, each has a radio and the lead asks to pick; one that can't be used is greyed with why and what to do (not an administrator's connection, doesn't answer, token turned away). With none, the lead says none and the address and token form is one tap away. “Not in the list?” points to Connections, with Test again. |
| 5 | **The configuration folder is read by itself.** When the chosen Whombat also reaches Home Assistant's configuration folder, one line says so (“Burrow HQ also reaches its configuration folder, so Home reads that too.”) and Bring in reads both: no chooser, no upload. When no Whombat reaches it, there is no line, and Bring in says it read Home Assistant only. |
| 6 | **The token.** Continue has the chosen Whombat make a token of Home's own in Home Assistant, named “Whombat Home · Linden Lane” (`ha.handOver`), which the person's app gives to the Home box. The page says what Continue does: Home gets a token of its own and changes nothing else in Home Assistant. |
| 7 | **The address and token form is the fallback.** “Enter an address and token instead” opens a form with the address and a long-lived access token from an administrator, with where to make one; Continue checks both on the Home box (`homeAssistant.set`) and keeps the token there only. Its errors sit under the field they belong to: not an address, doesn't answer, token turned away, not an administrator. “Pick one your Whombats reach” goes back to the list. |
| 8 | **Bring in is one page, before.** As the step opens Home reads (“Reading your Home Assistant…”, no button yet), then shows what comes in and what stays: rooms by floor with their device counts, devices by maker, what needs a look (Home sorts it out by itself, and you can change it after), the routines (how many automations become Home routines, switched off until Take over, how many scenes become buttons, how many automations and scenes stay in Home Assistant, and why) and what is left out (Zigbee, cloud services, dashboards, history and add-ons). The sub line says when it was read, and what the folder added. The button names what comes in (“Bring in 145 devices”). A read too old when pressed is read again and shown; nothing is brought in unseen. |
| 9 | **Bring in, after: guesses in place.** “Brought in” shows the same rooms with each of Home's guesses under the room it concerns, in a sentence with its reason and Change: a device's room (by room number or name), a sensor's kind, a room's floor, two rooms made one (Change offers Keep apart). A guess counts as right unless you change it; nobody has to check them, and Continue never waits. A changed guess says who changed it and when. |
| 10 | **Favourites, one line.** After Bring in a line says where the person's favourites came from: “Your favourites come from your Home Assistant start page: 9 lights and 3 scenes.”, or “You had favourites already, so they stay as they are.” No line when the start page had no lights or scenes. Dashboards are not copied. |
| 11 | **Home only reads until Take over.** Bring in sets the move to only reading by itself (`migration.set` `shadow`): control is paused, Home's routines are saved off and Home Assistant keeps running the house. After Bring in Home reads nothing more from Home Assistant (HOM-279). The card on Rooms (“Home only reads for now”), the note under Rooms and Settings' Control row (“Paused until you take over”) say so. |
| 12 | **Take over is one button, owner only.** The page lists, in order: Control, each room group (a “Whole home” row first; Bedroom 2 and Bedroom 3 share a row when one automation runs both), then the energy manager. A room's row opens to show its pairs: Home Assistant's automation or scene, its id, “goes off in Home Assistant”, and Home's routine or button. Below, what stays in Home Assistant. One button runs it all (`migration.set` `take_over` with control, each room, then energy). |
| 13 | **Rows while it runs.** Each row says how it went: Waiting, Switching…, Done, or Needs a look with its reason (Home Assistant didn't answer, turned Home away, or no longer has the automation) and Try again for that row. The others go on. The button reads “Taking over… 7 of 13”; there is no Back or Later while it runs, and one line asks to keep the page open (leaving stops after the row it is on). If control can't switch on, nothing else runs (`control_first`). The energy manager waits until every room is Home's (`rooms_first`). |
| 14 | **A failure turns the button into “Take over the rest”.** After the run, with a row that needs a look, the foot says “1 needs a look. What went over stays Home's.” and the button reads Take over the rest. The same when the page opens again part way. |
| 15 | **After: Home runs it, with Hand back.** “Home runs Linden Lane · since Monday 14 December, 09:31 · Home Assistant stays as a fallback”. Each room and the energy manager has Hand back, which acts at once (`migration.set` `hand_back`): Home Assistant's automations there go back on and Home's go off. Control has no Hand back of its own. A row handing back says Handing back…; a handed-back row says Home Assistant runs it again and can be taken over again from Take over; when Home Assistant didn't answer, the row says so and Home keeps trying. |
| 16 | **Hand back everything asks once.** It lists what goes back (the rooms, the energy manager, control) and then Home only reads again, as after Bring in. Nothing in Home Assistant is ever deleted. |
| 17 | **What still needs Home Assistant.** One page, from Home runs it, the card and the Settings row: what still runs in Home Assistant (each automation or scene with its room and why: music, a Zigbee device, a template, the weather), and what only Home Assistant reaches (Zigbee devices with Add a connector, cloud services). It says it is as Bring in saw it (`migration.status`), as Home reads Home Assistant no more. At its foot Bring in again (it reads again and adds what is new) and, for the owner, Start over. |
| 18 | **Home's AI, only when set up.** When the box's AI is set up and allowed, the page offers “Let Home's AI look at these” with who signed it in, what it reads and never reads, and about how long. Otherwise nothing about it shows. It runs on its own (`move.ai.start`, parts `answers` and `automations` only); you can leave the page. Each suggestion sits under its automation or guess with how sure it is (Sure, Fairly sure, Not sure, Safety), Accept and Decline. “Accept all safe ones” takes Sure and Fairly sure; Not sure and Safety are decided one by one, and Safety is the owner's alone. An accepted routine is saved off: Take over switches it on and Home Assistant's off. |
| 19 | **Start over.** For the owner, Start over replaces Restart onboarding and Clear import. It asks once, with the counts of what goes (devices, rooms, floors, routines, scenes, and copied dashboards when an earlier move made some), what else goes (changes, reading history, the AI's suggestions), what stays (Home's token, everything added to Home by hand), and a check box that unlocks the button (`migration.clearImport`, preview then confirm with its `confirm`). When Home runs part of the home, it hands everything back first, and says so in the dialog. Its states: the numbers changed since you looked (read again), busy, in use by things added by hand, nothing brought in (no row then), done (a note, then Connect). |
| 20 | **On Rooms: one card while the move runs.** Above the tiles: Not started (owners and admins, while a Whombat of theirs reaches a working Home Assistant), Left at a step (Go on), Home only reads for now (Go on; members without it), Taking over · 7 of 13 (one small bar a step), Taken over but 1 needs a look, and Home runs Linden Lane (until closed on this device). The Compare tab is hidden: after Bring in there is nothing to compare with (HOM-279). |
| 21 | **Settings: one row.** “Migrate from Home Assistant”, for owners and admins, says where the move stands (Bring your home in… with Start; You stopped at …; Brought in · take over next; Taking over · 7 of 13; Done on 14 December: Home runs your home), with Open. It stays after Done. There is no separate Home Assistant row: Connect is where it is changed. Control, paused until you take over, is amber and says that turning it on is the first step of Take over. |
| 22 | **Old boxes.** A box below Home API 2.23 shows no card on Rooms, and its Settings row says “Linden Lane updates itself first.” A move page opened on it says the same, with the update that is ready and “You don't need to do anything. Come back here after the update.” |
| 23 | **The words.** The doer is Home (Dutch *Thuis*); the house is its name. The only special words are Migrate from Home Assistant (*Overzetten van Home Assistant*), Bring in (*Binnenhalen*), Take over (*Overnemen*) and Hand back (*Teruggeven*). Home Assistant has automations; Home has routines. Never in a sentence a person reads: Shadow, listening as a mode, move-in, onboarding, start screens, compatibility, switch-over, Sort it out, import, entity. |
| 24 | **What is gone.** The rooms-and-guesses step (its guesses now sit in place after Bring in), the choice between Shadow and Take over, the shadow week with its daily score and seven good days, the Compare matching values, the separate Home Assistant row in Settings, Restart onboarding and Clear import (now Start over), and the folder chooser and upload. |

## The words

Dutch is informal (*je*), as everywhere in Whombat. The table has the main words; `index.html`'s `W` has every line.

| English | Dutch |
| --- | --- |
| Migrate from Home Assistant | Overzetten van Home Assistant |
| Connect · Bring in · Take over · Step {n} of 3 | Verbinden · Binnenhalen · Overnemen · Stap {n} van 3 |
| Later · Back · Continue · Change · Try again · Go on | Later · Terug · Verder · Wijzigen · Opnieuw proberen · Verdergaan |
| Which Home Assistant runs {home}? | Welke Home Assistant regelt {home} nu? |
| Home found one Home Assistant that works, and chose it. | Thuis vond één Home Assistant die werkt, en koos hem. |
| Works · Can’t use it · Testing… · Test again | Werkt · Niet te gebruiken · Testen… · Opnieuw testen |
| Through {whombat} · {whombat} also reaches its configuration folder, so Home reads that too. | Via {whombat} · {whombat} bereikt ook de configuratiemap, dus Thuis leest die ook. |
| Enter an address and token instead · Long-lived access token | Zelf een adres en token invullen · Langlevend toegangstoken |
| What Continue does | Wat Verder doet |
| Bring in your home · Bring in {n} devices · Brought in | Haal je huis binnen · {n} apparaten binnenhalen · Binnengehaald |
| Needs a look · Left out for now | Even naar kijken · Voorlopig weggelaten |
| {n} automations become Home routines, switched off until you take over | {n} automatiseringen worden routines van Thuis, die uit staan tot je overneemt |
| {n} automations and {m} scenes stay in Home Assistant | {n} automatiseringen en {m} scènes blijven in Home Assistant |
| Rooms and Home’s guesses · a guess counts as right unless you change it | Ruimtes en de gokken van Thuis · een gok telt als goed tot je hem wijzigt |
| Your favourites come from your Home Assistant start page | Je favorieten komen van je startpagina in Home Assistant |
| Let Home run {home} · What Home takes over | Laat Thuis {home} regelen · Wat Thuis overneemt |
| Control · Whole home · The energy manager | Bediening · Hele huis · De energiemanager |
| Waiting · Switching… · Done · Needs a look | Wacht · Omzetten… · Klaar · Even naar kijken |
| Taking over… {n} of {m} · Take over the rest | Overnemen… {n} van {m} · De rest overnemen |
| Only {owner} can take over: control is the owner’s. | Alleen {owner} kan overnemen: de bediening is van de eigenaar. |
| Home runs {home} · Home Assistant stays as a fallback | Thuis regelt {home} · Home Assistant blijft als vangnet |
| Hand back · Handing back… · Hand back everything | Teruggeven · Teruggeven… · Alles teruggeven |
| Hand everything back to Home Assistant? | Alles teruggeven aan Home Assistant? |
| What still needs Home Assistant | Wat nog Home Assistant nodig heeft |
| Still runs in Home Assistant · Only Home Assistant reaches | Draait nog in Home Assistant · Alleen Home Assistant bereikt |
| Let Home’s AI look at these · Accept all safe ones ({n}) | Laat de AI van Thuis hiernaar kijken · Alle veilige accepteren ({n}) |
| Sure · Fairly sure · Not sure · Safety · Accept · Decline | Zeker · Vrij zeker · Niet zeker · Veiligheid · Accepteren · Afwijzen |
| Bring in again · Start over · Start over? | Opnieuw binnenhalen · Opnieuw beginnen · Opnieuw beginnen? |
| Home only reads for now | Thuis leest voorlopig alleen |
| Paused until you take over | Gepauzeerd tot je overneemt |
| {home} updates itself first. | {home} werkt zich eerst bij. |

The built Dutch “Wat Home Assistant nog nodig heeft” says what Home Assistant still needs; the page means what still
needs Home Assistant, so it is “Wat nog Home Assistant nodig heeft”.

Lines that change:

| Where | Old | New |
| --- | --- | --- |
| Add a box's last screen, as the owner | You’re the owner of {home}. You find it in the name menu, under Your homes. | … with one line more when a Whombat of the owner's reaches a working Home Assistant: “{whombat} reaches a Home Assistant. Open {home} to bring your home in from it.” and Open {home} going into Connect. |
| Settings → Control, while Home only reads | {who} paused it at {time}. … | Paused until you take over since {day}, {time}, when your home was brought in. Home only reads your devices. Turning this on is the first step of Take over. |
| Settings → What it reads | KNX (listening only) · Shadow mode: it sends nothing to them. | KNX, 22 Shellys, the Victron GX, the car charger and the ventilation · Until you take over, it only reads them. |
| Rooms, the note under the rooms | (Shadow's note) | Home only reads for now: it sends nothing to your devices. Home Assistant runs your home until you take over. |

## What the frontend needs

Nothing new from the Home API. The flow uses Home API 2.23 and the Whombat session as they are:

- **Connect:** `ha.candidates` and `ha.handOver` in `homeBox.call` through the person's Whombat session (the list with
  each test, and the token made for the Home box); `homeAssistant.set` for the address and token form.
- **The folder:** `homeBox.haFiles` (the Whombat reads the configuration folder and sends a zip), then
  `import.preview` with `{ kind: 'zip', combineLive: true }`; without the folder, `import.preview` of the live Home
  Assistant alone.
- **Bring in:** `import.preview` and `import.commit`; afterwards `import.review`, `import.review.check` and
  `devices.place` for the guesses in place and their Change; `favourites` for the favourites line.
- **The move:** `migration` and `migration.set`. `shadow` is sent by the app itself right after `import.commit`
  succeeds, with no button and no word for it; `take_over` with `control`, then `room` for each group, then `energy`; `hand_back` with `room`, `energy` or `everything`. The problems the frontend shows in words:
  `control_first`, `rooms_first`, `hand_back_first`, `not_in_shadow`, `not_brought_in`.
- **What still needs Home Assistant:** `migration.status`.
- **The AI:** `move.ai`, `move.ai.start` and `move.ai.decide`, with the parts `answers` and `automations` only (not
  `dashboards`). Offered only when `move.ai` says the box's AI is set up and allowed.
- **Start over:** `migration.clearImport` (preview, then confirm with the preview's `confirm`; its states `preview`,
  `cleared`, `hand_back`, `busy`, `in_use`, `empty`). When it answers `hand_back`, the frontend first sends
  `migration.set` `hand_back` `everything`, then previews again.
- **Old boxes:** a box that answers below 2.23 gets no card on Rooms and the “updates itself first” row and page.

What’s new, for the frontend's branch: “Whombat Home: move your home over from Home Assistant in three steps. Connect
picks your Home Assistant by itself, Bring in shows everything on one page, and Take over is one button. Hand back any
room whenever you like.”

## For the person to look at in particular

- Start over hands everything back to Home Assistant first when Home runs part of the home, without a second
  question: the dialog says so, and its one check box covers both (19).
- Admins can run Connect and Bring in and hand a room back, but Take over and Start over are the owner's alone; an
  admin sees one line instead of the button (3).
- A control step that fails stops everything else, and the energy manager waits for every room; one row that needs a
  look doesn't stop the other rooms (13).
- After Take over, the move's card on Rooms can be closed on each device; the Settings row stays (20, 21).
- The Compare tab is hidden, and the Settings row for Home Assistant is gone: Connect is where it is changed (20, 21).
- The AI's safety suggestions are the owner's alone, and never in Accept all (18).
- An older box shows no card on Rooms; its Settings row says it updates itself first (22).
