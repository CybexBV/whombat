# Whombat Home · automations and scenes · design mocks

`index.html` is the visual and copy reference for Whombat Home's stage three in Whombat (Home API 2.1,
`docs/decisions/home.md` HOM-96…HOM-102): the Automations tab in the Home section on the web and the phone app, an
automation's own page, the switch-over from Home Assistant, the chat with Dusty that changes an automation, scene buttons
in rooms and on Rooms, and the Scenes widget on Whombat's screens. It is one standalone file in the form of the
controls' mock (`../home-controls/`): Whombat's tokens inlined as light and dark variables, a mock bar (screen, theme,
width 1440, 390 or the iPhone app, which automation, control on or paused, an owner or a member looking) and numbered
notes under the frame. Open it in a browser; an address such as
`index.html?screen=automations&theme=dark&width=native&paused=yes&who=member` opens one state directly (`&shot=1` hides
the mock's own chrome, `&rule=energy` shows the energy manager's page).

Everything that isn't about automations or scenes (the shell, the header, the tiles, the room's cards and their
controls) is the Home section as it is built today. The home is the reference's made-up Burrow HQ (Mara Okafor, an
owner; Theo Brandt, a member); “today” is Saturday 12 December 2026, 14:32. Its 17 automations, the Home Assistant
entity ids and the figures are stand-ins; the sentences are what the Home box writes (`says`), in the contract's
examples' style (`packages/home-api/src/v2/rules-examples.ts`).

## Pictures

In `pictures/`, taken with Playwright's Chromium from `index.html?…&shot=1` at 1440 × 900 (390 × 844 for the phone,
1280 × 752 for the wall screen), a longer screen taken whole. Retake them with `node render.mjs` (`PLAYWRIGHT=<path to
playwright's index.mjs>` when it isn't installed here; a Whombat checkout with its packages has one).

- Desktop, both themes (`<screen>-desktop-<theme>.png`): `automations` (an owner), `automations-member-paused` (a member
  while control is paused), `automation` (Afternoon sun), `automation-energy` (the energy manager, a program with its
  settings), `switchover`, `chat` (Edit with Dusty, the new version waiting for Save), `room` (the Kitchen: scenes and
  its automations), `rooms` (the whole home's scenes), `editor` (Screens: adding the Scenes widget), `states` (each row,
  button and card in each state: a sheet for building, not a page of the app).
- The iPhone app, both themes (`<screen>-app-<theme>.png`): `automations`, `automation`, `switchover`, `chat`, `room`.
- The kitchen wall screen, dark as screens always are: `wall.png` (Cooking just pressed, locked), `wall-paused.png`.

## Decisions taken in this mock

| # | Decision |
| --- | --- |
| 1 | **Where.** Automations is a Home tab after Energy and before Compare (`HOME_TABS`: rooms, devices, energy, automations, compare), shown once the Home box speaks 2.1; Dutch *Automatiseringen* (`docs/decisions/i18n.md`). Whombat's own Automations in the sidebar keep their place and word. On a phone the tab row scrolls sideways once its tabs don't fit (five with Compare): each tab as wide as its word, the chosen one kept in view, the edge faded where more tabs are. |
| 2 | **The tab.** From the top: the switch-over card while Home Assistant still runs anything Home brought in or one needs a look (it goes once neither is true); Find (name and sentence), All · On · Off with their counts, and New with Dusty for owners and admins; then the automations in groups: Whole home (`rooms` empty), Several rooms (two or more, the rooms named under the name), then each room in Rooms' order (floor, then room), by name inside a group. The tab reads every page of `rules` (100 a page, at most 400), so the groups and counts are whole; it follows `changed` with `rules` and `rule_ran` live. |
| 3 | **An automation is a sentence.** A row is its name (which opens its page), the Home box's sentence (`says`) as it comes, the run line, the Home Assistant line and, when something keeps it from working, a note. On the right Edit with Dusty and the switch; on a phone the switch sits beside the name and Edit with Dusty under the lines, 44 px tall. Members get neither: “On” or “Off” in a word, and the closing line says owners and admins switch and change them. No steps, conditions or YAML are shown anywhere: the sentence is what runs. |
| 4 | **Its last run and why, on the row.** One line from `lastRun`: what started it and what it read, or the first condition that didn't hold and what it read; the mark by how it went (a tick done, a dash didn't act, a triangle partly or didn't work, two bars paused, a clock hasn't run), never colour alone; only partly and didn't work take the amber words. Times say “at 13:05” today, “yesterday at”, the weekday within a week, else “on 2 December”. The words are in the table below. |
| 5 | **Where it stands with Home Assistant**, from `takesOver`: “Took over from Home Assistant on 9 December.” (on, its counterparts off), “Home Assistant still runs its own version.” (off, a counterpart on), “Off here and in Home Assistant.”, with several counterparts “Took over 2 automations from Home Assistant on 9 December.”, and “Can’t read Home Assistant now.” while a state is `unknown`. An automation that takes nothing over has no such line. |
| 6 | **The switch acts at once, both ways, without asking**, as the Control switch does, though switching on switches Home Assistant's version off: switching back hands it back, so nothing is lost. Owners and admins only. On: the switch waits (outlined, hollow knob) with “Switching Home Assistant’s version off…” until the answer; when Home Assistant refuses (`home_assistant`) the switch goes back off with the note “Home Assistant’s version couldn’t be switched off, so this stays off. Try again when Home Assistant answers.” Off: “Switching Home Assistant’s version back on…”, then the line of 5. The switch works while control is paused (it changes what runs and sends nothing to a device); the pause card says automations don't act meanwhile. |
| 7 | **When something keeps it from working** (`problem`), a note in amber under the row, with what to do: in the words table. A counterpart Home handed back and Home Assistant hasn't taken yet also counts as “needs a look” on the switch-over card. |
| 8 | **An automation's page.** Its name, Edit with Dusty and the switch with On or Off beside it; under it its room or rooms and who made it when (`made`). The sentence large, with one line saying the Home box writes it from the automation itself. What it did lately: the five newest runs (`RuleDetail.runs`) with what each sent and how that went (`rules.runs`), Show all runs (90 days). Takes over from Home Assistant: each counterpart's name, entity id, whether it is on there and when Home last switched it, for whom. What it sets: each value, opening its device. A program's Settings: each setting's name, its value and its range in words, read only (“To change these, tell Dusty.”). Delete, for owners and admins, is the one thing here that asks: “Delete “Afternoon sun”? Home Assistant’s “Living room blinds: afternoon sun” goes back on.” Delete · Cancel. |
| 9 | **The switch-over page** comes from the rules list alone, one row per Home Assistant counterpart: how many Home runs of how many it brought in, a bar and its key; then Needs a look, Home Assistant still runs these (Switch over: the automation's switch on), Home runs these (Hand back: its switch off) and Off in both (Switch on). Each row names Home Assistant's automation and entity id, where it stands, and Home's version by name (opening it) with its sentence. A button switches the whole automation, so one with two counterparts moves both. Members read it without buttons. Automations Home didn't bring in (for devices it doesn't control) are said in one closing line without a count, since Home API 2.1 carries none. While Home Assistant can't be read the sub line says “Can’t reach Home Assistant · as of 14:20” and the rows keep their last states. |
| 10 | **Edit with Dusty** opens a new chat with Dusty about that automation: the chat's title is its name, a chip at the top (“About the automation Afternoon sun · Living room”) opens its page, and the reply box is ready, as in any chat. New with Dusty opens one with the chip “About a new automation”; a room's Scenes card's Edit with Dusty one with “About the scenes in the Kitchen”. Dusty reads the automation, drafts (`rules.draft`, `scenes.draft`), answers in a sentence or two and posts its card. |
| 11 | **Dusty's card is where a change is saved.** It says Waiting for your yes, the name (“New automation” over it for a new one), the draft's sentence, Before for a change, one line (a change keeps its switch and works at once; a new one starts off, and switching it on switches named Home Assistant automations off), Save and Not now, and Details (what it sets, what it takes over, until when it waits). Save is `rules.save` (`scenes.save`) in the person's own session; then Saved, with Switch it on and Open for a new one. Not now leaves a dashed record and sends nothing (the draft lapses); after a day the card says it was dropped. Dusty can draft only for owners and admins, so only they see these cards. |
| 12 | **Scenes in a room** are a card under the room's tiles: Scenes, “Set a few things in one go”, a button per scene in the Home box's order (up to 12, two to a line on a phone), and Edit with Dusty for owners and admins. A room without scenes has no card, except for owners and admins: “No scenes here yet.” and New with Dusty. The whole home's scenes are the same card on Rooms, under the tiles, “For the whole home”. |
| 13 | **Pressing a scene** sends `scenes.apply` with a new request id (after a lost answer the same press goes again with the same id). The button shows a spinner until the answer; then the line under the buttons: “Dinner is set.” (5 seconds), “Dinner is set; the blinds are on their way.”, or in amber “Dinner is partly set: the cupboard lights didn’t report back.” (until the next press). The rows follow the devices live, as controls do. Everyone presses; while paused the buttons grey and a press that meets the pause says “Paused: nothing was sent.” |
| 14 | **A value an automation set** is told as control's notes tell any other: “The automation “Morning sun on the garden door” set 60 % closed at 09:40. Something else changed it since, such as Home Assistant or a switch on the wall.”; the Home box's own doing (`rule: null`) is “Home”. A device's Set it here: “Last set by the automation “Afternoon sun” at 13:05.” A scene a person or a screen applied is theirs, as before. |
| 15 | **Automations here** closes a room's page: that room's automations (`rules` with `room`), the same rows, and All automations. |
| 16 | **Screens' Scenes widget.** Add a widget → Home offers Scenes, “A room’s scenes as buttons”, from 2.1. It is the room's Room widget drawn as its scene buttons (ref `homebox:room:<room>`, the widget's own setting `part: scenes`), so the Home box's rule that a screen applies only the scenes of a room whose Room widget it shows holds as it is and no new Home widget is needed. Small (2 × 1) shows two buttons, Normal (3 × 2) four, Wide (6 × 2) and Tall (3 × 4) eight; more scenes than fit show the first that fit. Its buttons work on a locked screen, as lights and blinds do; a touch on a button applies its scene, on its title opens the room in Home. A pressed button shows a tick for 3 seconds; paused, the buttons grey and “Paused” stands where the room's name stood. A Room widget at Tall shows its first two scenes at its foot; smaller it has no room for them. The lock chip reads “Locked · lights, blinds and scenes work”. The whole home's scenes aren't a screen's. |
| 17 | **Accessibility.** The switch is a switch named after the automation and says it is busy while it waits; Edit with Dusty is a button; a scene is a button named after it and the line under the buttons is a polite live region; the switch-over bar has its figures as its label; every mark has its words beside it. |
| 18 | **A Home box at 2.0**: no Automations tab, no Scenes cards, no Scenes in Add a widget, and the words of 1.2 stay. |

## The words

New lines (English; the Dutch follows `docs/decisions/i18n.md`'s informal “je” in the frontend's change). Where the
mock draws a line its words there win; the others are for moments it doesn't draw (a Home Assistant that can't be
read, a room without scenes, two counterparts, a new automation's chat):

| Where | Words |
| --- | --- |
| The tab | Automations · Find an automation · All · On · Off · New with Dusty · Whole home · Several rooms · {n} automations (1 automation) |
| The closing line | Automations run on the Home box, so they keep working when Whombat or the internet is away. To change one, tell Dusty: nothing changes until you save it. (members: … Owners and admins switch them and change them with Dusty.) |
| The switch-over card | Switch-over from Home Assistant · Home runs {taken} of the {brought} automations it brought in. Home Assistant still runs {still}. · {n} needs a look. (1) / {n} need a look. · Open |
| A row | Edit with Dusty · On · Off |
| The run line | Ran at {time}: {why}. · Ran at {time}, at sunset. / {n} minutes after sunset. / {n} minutes before sunrise. · Ran at {time}, the time it’s set for. · Ran at {time}, as it does every {n} minutes. · Ran at {time}, when the Home box started. · Undid it at {time}: {why}. · Didn’t act at {time}: {what didn’t hold}. · Didn’t act at {time}: control was paused. · Partly done at {time}: {what didn’t arrive}. · Didn’t work at {time}: {device} didn’t answer. · Hasn’t run yet. |
| Why it ran (a value) | the sun came round to {°}° · the sun went round past {°}° · the sun rose above {°}° / sank below {°}° · {value} went above {n} ({reading}) / went below {n} ({reading}) · … for {n} minutes · someone moved in the {room} · nobody moved in the {room} for {n} minutes · {device} went on / off · {device} opened / closed · {value} became {state} |
| Why it ran (a program) | sun to spare, {sun} from the sun with the battery at {battery} · a cheap hour, {price} per kWh · the {rooms} asked for heat · (an unknown reason: no words after the time) |
| What didn’t hold | {value} was {reading}; it acts only below {n} / above {n} · {device} was open / closed / on / off · nobody was there / someone was there · it was outside {from}–{to} · it was {day} · the sun was up / down · none of its conditions held |
| The Home Assistant line | Took over from Home Assistant on {day}. · Took over {n} automations from Home Assistant on {day}. · Took over from Home Assistant just now. · Home Assistant still runs its own version. · Off here and in Home Assistant. · Can’t read Home Assistant now. · Switching Home Assistant’s version off… · Switching Home Assistant’s version back on… |
| Notes under a row | Home Assistant’s version couldn’t be switched off, so this stays off. Try again when Home Assistant answers. · Home Assistant’s “{name}” should be on again, but Home Assistant didn’t answer / isn’t connected / refused. Home keeps trying. · Home Assistant’s “{name}” is gone, so there’s nothing to switch back on. · Home doesn’t know where your home is yet, so it can’t tell where the sun is. Add your home’s place in Whombat Home’s settings. · A device it uses is gone, so it can’t do all it says. Ask Dusty to change it. · {value} can’t be set any more, so it can’t do all it says. Ask Dusty to change it. · A scene it uses is gone. Ask Dusty to change it. |
| An automation's page | Made by {name} on {day} · The Home box writes this sentence from the automation itself, so it always says what runs. · What it did lately · And why, each time · Show all runs · Runs are kept 90 days · Takes over from Home Assistant · Off there while this is on · Off in Home Assistant since {day}, switched for {name}. · Switch this off and Home Assistant’s comes back on. · What it sets · Always within each device’s range · Settings · The energy manager’s own · From {min} to {max}, in steps of {step} · To change these, tell Dusty. · Delete this automation · Home Assistant’s version goes back on. |
| Delete | Delete “{name}”? Home Assistant’s “{counterpart}” goes back on. (nothing taken over: Delete “{name}”? It stops at once.) · Delete · Cancel |
| The switch-over page | Switch-over from Home Assistant · One automation at a time · Home Assistant answers / Can’t reach Home Assistant · as of {time} · run by Home now · Home runs {n} · Needs a look {n} · Home Assistant still runs {n} · Off in both {n} · Switch Home’s version on and Home Assistant’s goes off at the same moment, so the two never both run. Switch it off again and Home Assistant’s comes back on. · Needs a look · Home handed it back, and Home Assistant hasn’t taken it yet · Home Assistant still runs these · Switch one over when you’re ready (members: Owners and admins switch them over) · Home runs these · Off in Home Assistant · Off in both · Neither runs it · On in Home Assistant · Off in Home Assistant too · Home’s version: {name}. {sentence} · Switch over · Hand back · Switch on · Automations for devices Home doesn’t control, such as Zigbee lights, weren’t brought in. Home Assistant keeps running them. |
| Chat with Dusty | About the automation {name} · {room} · About a new automation · About the scenes in the {room} |
| Dusty's card | Waiting for your yes · New automation · Before · It stays on: once you save it, it works this way at once. · It starts off. Switching it on turns Home Assistant’s “{name}” off at the same moment. · Save · Not now · Details · Sets · Takes over · Waits until · Saved · Saved by you at {time}. It’s on, and works this way from now. · Saved by you at {time}. It’s off until you switch it on, and then Home Assistant’s “{name}” goes off. · Switch it on · Open · Left as it was · You chose Not now, so nothing changed. · No longer waiting · This new version waited a day and was dropped, so nothing changed. Ask Dusty again if you still want it. |
| Scenes | Scenes · Set a few things in one go · For the whole home · No scenes here yet. · {scene} is set. · {scene} is set; the blinds are on their way. · {scene} is partly set: {devices} didn’t report back. · Paused: nothing was sent. |
| A room | Automations here · {n} automations · {on} on · All automations |
| Set by an automation | The automation “{name}” (as who set it, in control's notes and Last set by) · Home (the Home box's own doing) |
| Screens | Scenes · A room’s scenes as buttons · Kitchen scenes · Home · Scenes · Its buttons work without unlocking, as lights and blinds do. A scene sets only the {room}’s own devices. · A button sets its scene. Touching its title opens the {room} in Home, full screen. |

Lines that change, for a Home box at 2.1:

| Where | Old | New |
| --- | --- | --- |
| Rooms and a room (`control.switchNote`) | Home sends your changes straight to the devices. Home Assistant still runs beside it, so its automations may change something back within minutes. | Home sends your changes straight to the devices. Home Assistant still runs the automations Home hasn’t taken over yet, so those may change something back. (Gone once Home Assistant runs none of what Home brought in.) |
| The pause card (`control.pausedLine`) | {who} paused it at {time}. Nothing is sent to your devices until an owner turns control back on. | {who} paused it at {time}. Nothing is sent to your devices, and automations don’t act, until an owner turns control back on. |
| Settings, Control on (`control.settingOnNote`) | Home Assistant keeps running beside it, so its automations may change something back. | Home Assistant still runs the automations Home hasn’t taken over, so those may change something back. |
| A screen's lock chip | Locked · lights and blinds work | Locked · lights, blinds and scenes work |

What’s new, for the frontend's branch: “Whombat Home: an Automations tab shows each automation as a plain sentence
with its switch, when it last ran and why, and Edit with Dusty, and the switch-over page shows what Home Assistant
still runs. Rooms and wall screens get scene buttons.”

## What the frontend needs beyond Home API 2.1

- Whombat's screens: the homebox widget view (`DeskWidgetView` in `@whombat/core`) carries the Room widget's scene
  buttons, and a screen's press goes to the Home box as `scenes.apply` through the screen's session request, as its
  controls do; the widget's setting `part: scenes` is Whombat's own (`DeskWidgetOpts`). Nothing changes in Home API 2.1.
- Dusty: the tools that read rules and scenes and draft them over the link's `agents` job, and the card of 11 in the
  chat. Saving goes from the person's app in their own session, never through Dusty.

## For the person to look at in particular

- Switching an automation on doesn't ask, though it switches Home Assistant's version off; switching it off hands it
  back (6). Deleting one is the only thing that asks (8).
- A change is saved only from Dusty's card: the automation's page has no form to edit it (8, 11).
- On wall screens Scenes is a widget of its own in Add a widget, drawn from the room's Room widget (16).
- On a phone the Home tabs scroll sideways once there are five (1).
