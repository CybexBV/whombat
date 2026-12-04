# Whombat House — House Settings' Doors and Gates and Technical (HOU-670…HOU-679)

Decisions for the owner changing, from House settings, what shows under Doors and gates and in Technical, and for
how a house automation's page and the Automations list say what the house is still doing (`HOU-554`). Builds on
`house.md` (device classes, Technical) and `house-automations.md` (ownership states).

Session protocol minor: none. Migration: none.

## Doors and gates, and Technical

| # | Decision | Why |
|---|---|---|
| HOU-670 | **House settings lists Doors and gates and Technical through `house.devices`, with no new op and no session minor.** Its filters `doors`, `door_choices`, `technical` and `technical_choices` give each list, every item carries `door`, `doorChoice` and `position`, and changes go through `house.devices.set`. The apps show the two rows in Rooms and devices only when `house.settings` sends `counts.doors` and `counts.technical`. | The marks and placements were already stored and writable; only the lists were missing. A box that counts them also answers the filters, so the counts' presence is the sign, without a protocol step. |
| HOU-671 | **A switch, button or cover is under Doors and gates by the owner's mark: switched off it is marked everyday, switched on it is marked a door.** A lock or the alarm always shows there, with no switch (“Always shown”). A device whose mark changes nothing, like a light, is offered in neither list. | “Only you” keeps a switch named like a door a door, so only everyday takes it out. Locks and the alarm are doors whatever they are marked. |
| HOU-672 | **The lists show what the House page shows.** Hidden and gone devices are in none. Doors and gates and its choices leave out a device not in a room yet. Technical's choices are every shown device not in Technical. | The owner changes what they see on the page; a device the page leaves out would be a row that changes nothing. |
| HOU-673 | **Technical is ordered as a room's devices are (position, then name), on the House page and in settings, and the owner moves a device up or down.** A move saves the new place of each device it shifts, one `house.devices.set` each, and stops at the first refused. Move up and Move down show only when the whole list is loaded. | One order everywhere, from positions the server already keeps. A device on a later page would keep a place among the renumbered ones. |
| HOU-674 | **Take out puts a Technical device with the devices to place; Add puts any shown device in Technical.** Taken out it is `unplaced`, with no room. | Every device waiting for a room is in one place, where the owner already picks rooms. |
| HOU-675 | **The House settings compare against the reference hides the two new rows** (`[data-house-settings-list]`); the reference draws neither row. The rows and their pages use House settings' own row style, and unit tests check them. | The mock has no rows for these; nothing else on the sheet changes. |

## What the house is still doing

| # | Decision | Why |
|---|---|---|
| HOU-676 | **An automation's page says what is under way beside its On/Off switch: Turning off…, Waiting for the house…, or Moving to….** Where it runs keeps the place and why; the list row says the place, then what is under way. All of it comes from `Automation.house`; nothing was added to the contract. | The owner sees what their switch started where they pressed it, and the page says it once. |
| HOU-677 | **The demo world switches a house automation as the server does, and its house answers 5 s later.** | The demo and the apps' tests show Turning off… and Waiting for the house…, which a fixture that never changes state can't. |
