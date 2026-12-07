# Whombat Home · controls · design mocks

`index.html` is the visual and copy reference for controlling the home by hand from Whombat (Home API 1.2,
`docs/decisions/home.md` HOM-24, HOM-44…HOM-51): the controls in the Home section on the web and the phone app, the
pause everyone sees, and the owners' Control switch in Settings → This Whombat → Whombat Home. It is one standalone
file in the form of the Home section's reference (which stays in Whombat Home's repository, HOM-26): Whombat's tokens
inlined as light and dark variables, a mock bar (screen, theme, width 1440, 390 or the iPhone app, control on or
paused, an owner or a member looking) and numbered notes under the frame. Open it in a browser; an address such as
`index.html?screen=room&theme=dark&width=native&paused=yes&who=member` opens one state directly (`&shot=1` hides the
mock's own chrome).

Only the controls are new here. Everything else on these screens (the shell, the header, the tiles, the cards, the
rows' names and values) is the Home section as it is built today; the room is the Kitchen of the reference's made-up
home of Burrow HQ (Mara Okafor, an owner; Theo Brandt, a member). “Today” is Saturday 12 December 2026, 14:32.
Group addresses and figures are stand-ins.

## Pictures

In `pictures/`, taken with Playwright's Chromium from `index.html?…&shot=1` at 1440 × 900 (390 × 844 for the phone),
a longer screen taken whole. Retake them with `node render.mjs` (`PLAYWRIGHT=<path to playwright's index.mjs>` when it
isn't installed here; a Whombat checkout with its packages has one).

- Desktop, both themes (`<screen>-desktop-<theme>.png`): `room` (the Kitchen: a light waiting, a blind on its way, a
  valve something else changed), `room-paused` (an owner looking), `rooms-paused` (a member looking), `device` (the
  kitchen thermostat), `energy` (the car charger and the Victron GX), `settings`, `settings-paused`, `states` (each
  control in each state, one by one: a sheet for building, not a page of the app).
- The iPhone app, both themes (`<screen>-app-<theme>.png`): `room`, `room-paused` (a member), `energy`,
  `settings-paused`.
- Phone web, both themes: `room-phone-<theme>.png`.

## Decisions taken in this mock

| # | Decision |
| --- | --- |
| 1 | **Where controls are.** A writable value carries its control wherever the Home section draws it as a row: a room's cards (Lights, Blinds, Climate), a device's page (a card “Set it here” under the tiles, with the range in words and who set it last) and Energy (the car charger, the Victron GX); the ventilation's page draws its on and off and its air set point the same way. The Devices list stays a list that opens devices: no controls there, its values follow live. The room cards on Rooms get no quick switches. Doors and gates aren't drawn: they open only from a screen once unlocked (HOM-18), which comes with the screens. |
| 2 | **A row is a name and a control.** A device row is no longer one link: the name with its where-from line opens the device (the whole left part of the row is the link, so a finger still has a big target), and the value and its control sit beside it. The same holds for rows without a control, so every row works one way. A tap on a switch, a slider or Stop never opens the device. |
| 3 | **Which control a value gets, from its range.** On or off: a switch, lit orange for a light (the chart orange, as lit lights already are), the app's green for anything else (the charger's Charging, the ventilation). A light's brightness: an orange slider beside its switch. A blind's `closed`: a slider (left open, right closed) and Stop. A valve's `position`: a slider (left shut, right fully open), in Climate. A temperature or a power (°C, W): minus and plus around the figure, because exact figures matter; plus and minus move one step of the range and stop at its ends. Any other number (%, A): a slider. A few states: a row of choices, the current one dark. Sliders and steppers never leave the range the Home box gives (`snapToRange`). |
| 4 | **Never ahead of the device.** The value beside a control always says what the device reports. Until it reports back, the control shows what was asked in a waiting look: the switch outlined with a hollow knob on the asked side, the slider's knob hollow and dashed where it was let go while its fill stays at what the device reports, the stepper's figure grey with a small spinner. Under the value: “Waiting…”, and for a blind or a valve that has started, “On its way to 60 %” while its fill follows the live values. When the device reports the value asked, the control fills in and the line goes. |
| 5 | **Not confirmed.** When the Home box answers `not_confirmed`, or nothing confirms within its wait, the control goes back to what the device reports, the value says “Not confirmed” and a note under the row says “The light didn’t report back, so it may not have switched.” (blind: “may not have moved”; thermostat: “so the set point may not have changed”). The note goes with the next control, or when a live value with that request and `confirmed: true` arrives after all. |
| 6 | **Something else changed it.** When a value's `lastSet` is `overridden` (a live value with `overridden`, HOM-49), a note under the row says what was set, by whom and that something else changed it: “You set 60 % open at 13:50. Something else changed it since, such as Home Assistant or a switch on the wall.” Who: “You” for the person looking, else the person's name, or “The Kitchen wall screen”. What else, by maker: KNX “Home Assistant or a switch on the wall”; Shelly “Home Assistant or its own button”; the car charger and the Victron “the energy manager in Home Assistant”; the ventilation “Home Assistant or the unit’s own panel”. It shows on the row while that set is less than 24 hours old and is the newest; the device's page keeps it in “Set it here” after that. Whombat never sets it back by itself. |
| 7 | **Sending, within the Home box's limit per device.** A tap on a switch sends at once. A light's slider sends while it is dragged, at most every 0.6 s, and its last value when let go, so the light follows the finger; a blind's, a valve's and any other slider send once, when let go. Taps on minus or plus within 0.6 s of each other go as one control with the last figure (two taps from 21.5 °C send 22.5 °C). One app sends at most 8 controls per device in any 5 s (the Home box takes 10 per 5 s): a control past that waits its turn, and only the newest waiting value is sent. Each tap, slide or press is a new request id; after a lost answer the same request goes again with the same id. Keyboard: arrow keys move a slider by one step, Page Up and Down by ten, and it sends as a let-go would. |
| 8 | **When it can't go**, in a word under the value: `paused` (an owner paused just before) “Paused: nothing was sent”; a device that doesn't answer “Doesn’t answer”. `out_of_range` and `not_controllable` can't come from these controls (they keep to the range and to writable values); if one does, the app's usual “That didn’t work. Try again.” |
| 9 | **The pause, for everyone.** While control is paused, every Home page (Rooms, Devices, Energy, Compare, a room, a device) starts with one card under its header, in the calm amber of a warning, not red: “Control is paused” and “Mara Okafor paused it at 14:02. Nothing is sent to your devices until an owner turns control back on.” (“You paused it …” for that owner). Owners get a Settings button to Settings → This Whombat → Whombat Home; members get no button. Every control is greyed and can't be used; values stay live. While paused nothing waits, so no row shows a waiting state. The card comes and goes with the live `control` message. |
| 10 | **The owners' switch.** Settings → This Whombat → Whombat Home starts its card with a row of its own, Control, with a switch: on by default (control works), off pauses all control (`pause.set`). It acts at once, both ways, without asking: it is the stop for when something goes wrong. On: “On. Everyone on this Whombat can switch lights, blinds and heating, in Home and on screens. Turn it off to pause all control at once.” and under it “Home Assistant keeps running beside it, so its automations may change something back.” Off: “Paused since 14:02 by you. Home sends nothing to any device until an owner turns this back on.” (another owner's name for the others) and “Everyone on this Whombat sees that control is paused, and by whom.”; the row takes the amber tint. Members don't see this page (HOM-21). The phone app's Whombat Home page has the same row. |
| 11 | **Can't reach the Home box.** The section's banner as today; every control off, the values as of then. |
| 12 | **A Home box at 1.1** (it only watches): no controls anywhere and the old words stay; everything here shows only once the Home box speaks 1.2 and says `switching`. |
| 13 | **On a phone** a slider takes a line of its own under the name, the whole width, 44 px tall; the switch, Stop and the value stay on the name's line; minus and plus stay beside the name, 44 px each; switches are 48 × 30. The pause card's Settings button takes the card's width. |
| 14 | **Accessibility.** A switch is a switch named after its device (“Ceiling”); a slider is a slider with its words as its value (“80 %”, “20 % closed”, “35 % open”); minus and plus are named “Lower set point” and “Raise set point”; Stop is “Stop Garden door”; the line under a value is a polite live region. A greyed control keeps its name and says why (“Control is paused”). |
| 15 | **A choice that can cut power asks once.** Of the Victron's inverter choices, Off asks first: “Turn the inverter off? Whatever runs on it loses power.” with Turn off and Cancel. Nothing else asks. |
| 16 | **The words.** Wherever Home switches (1.2, `switching`), the lines that said Home only watches say what is true now (the table below). Compare keeps running and keeps its words: Home still only reads Home Assistant. |

## The words

New lines (English; the Dutch follows `docs/decisions/i18n.md`'s informal “je” in the same change):

| Where | Words |
| --- | --- |
| Under Rooms and a room | Home sends your changes straight to the devices. Home Assistant still runs beside it, so its automations may change something back within minutes. |
| Under a value | Waiting… · On its way to {value} · Not confirmed · Paused: nothing was sent · Doesn’t answer |
| Not confirmed, the note | The light didn’t report back, so it may not have switched. · The blind didn’t report back, so it may not have moved. · The valve didn’t report back, so it may not have moved. · The thermostat didn’t report back, so the set point may not have changed. |
| Changed by something else | {You / Name / The {screen} screen} set {value} at {time}. Something else changed it since, such as {what}. |
| The pause card | Control is paused · {You / Name} paused it at {time}. Nothing is sent to your devices until an owner turns control back on. · Settings |
| Settings, Control on | On. Everyone on this Whombat can switch lights, blinds and heating, in Home and on screens. Turn it off to pause all control at once. · Home Assistant keeps running beside it, so its automations may change something back. |
| Settings, Control off | Paused since {time} by {you / Name}. Home sends nothing to any device until an owner turns this back on. · Everyone on this Whombat sees that control is paused, and by whom. |
| A device, Set it here | Set it here · Home sends it straight to the {device} · From {min} to {max}, in steps of {step} · Last set by {who} at {time} |
| The Victron's Off | Turn the inverter off? Whatever runs on it loses power. · Turn off · Cancel |

Lines that change (old → new), for a Home box at 1.2:

| Where | Old | New |
| --- | --- | --- |
| Rooms and a room (`section.shadowNote`) | Home only watches for now: it reads your devices and sends nothing to them. Home Assistant still runs your home. | The switching line above. |
| A KNX device's page (`knxNote`) | Home only listens: it never sends to the KNX bus. | Home sends only what you can set here, within its range. The rest it only reads. |
| A Modbus device's page (`modbusText`) | … Home only reads: it never writes to this device. | Every {seconds} seconds, one request at a time, these {values} values. A change you make takes its turn in that line. |
| A Shelly's page (`shellyText`) | … Home only reads: it never switches this device. | Every {seconds} seconds, one request at a time. Home switches it only when someone does. |
| Energy (`readGently`) | … It only reads; it changes nothing on them. | Home reads gently: {list}, one request at a time. A change you make takes its turn in that line. |
| Settings, What it reads (`readsKnx`, `readsNote`) | KNX (listening only) · Shadow mode: it sends nothing to them. | KNX · It switches them directly, never through Home Assistant. |
| Settings, Who sees Home (`whoSeesText`) | Everyone on this Whombat. Only owners pair, unpair, bring in and change settings. | Everyone on this Whombat, and everyone can switch its devices. Only owners pair, unpair, bring in, pause and change settings. |
| Settings, Wall screens (the note) | Each screen can change this in Screens, once Home may switch. | Lights, blinds and heating work on any screen that shows them, locked or not. |
| What the Home box reads (`sources.lead`) | … Home only reads: nothing here can make it send to a device. | Where each device is on your home network and how often Home reads it. What Home may send a device comes from Bring in, not from here. |
| Bring in, left out (`automationsLine`) | Home only watches in this step | Home Assistant keeps running them for now |

What’s new, for the frontend's branch: “Whombat Home: switch lights, dim them, move blinds and set the heating from
Home on the web and the phone. Changes show once the device confirms them, and owners can pause all control in
Settings → Whombat Home.”

## For the person to look at in particular

- The Control switch is on when control works and off when it is paused, and it acts without asking (10).
- A note under a row when something else changed what Whombat set, and for how long it stays (6).
- Devices stays a list without controls; controls are in the rooms, a device's page and Energy (1).
- The inverter's Off is the one control that asks first (15).
