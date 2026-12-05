# Whombat House without Home Assistant (HOU-760…HOU-779)

The last step of moving off Home Assistant: what still needs it, pausing it to try life without it, and removing it
once nothing does (`docs/architecture/house.md`, “Switching Home Assistant off”). Builds on the inventory
([house-inventory.md](house-inventory.md)), moving devices ([house-moving.md](house-moving.md)) and bringing
automations over ([house-ha-automations.md](house-ha-automations.md)).

## What still needs Home Assistant

| # | Decision | Why |
|---|---|---|
| HOU-760 | **One server function says what still needs Home Assistant, and both the owner's list and the removal check use it** (`computeHaNeedsFor`). Every Home Assistant entity the house used counts once: replaced by Whombat, dropped by the owner, or still needed. | The list the owner reads and the check that guards removal can never disagree. |
| HOU-761 | **Readings a move left behind still need Home Assistant until the owner drops them.** The move's plan (kept after the move is confirmed) names the capabilities the native device had no place for; while they aren't dropped, the device counts as needed and the inventory doesn't call it moved. Dropping the device or its whole integration lets them go, in both the list and the inventory. | A device that moved without its power reading would otherwise look finished, and removing Home Assistant would lose that reading without anyone choosing it. |
| HOU-762 | **Brought-over automations, scripts, scenes and helpers count by their real state.** Turned on here and off in Home Assistant is done; on in both asks to switch Home Assistant's off; brought over but not turned on asks to turn it on; a Home Assistant scene, which can't run here yet, asks to be left behind. `keep_in_ha` always counts as needed, and the owner's drop counts as done in both the list and the older brought-over guard. | Counting by the import row alone called things moved that still ran in Home Assistant. |
| HOU-763 | **Whombat's own things that use Home Assistant count too**, through one list of providers (`HA_REFERENCE_PROVIDERS`): house automations of any origin, older automations on the connection, scenes, For you, alarm sensors and sirens, Apple Home picks, room-screen cameras and doors, widgets Dusty made from the connection and the screens that place them or the connection, and the meters picked in Energy (Whombat's own picks, changed there; one on a device the owner leaves behind doesn't count). Moves not finished and history still copying count as well. A new feature that can point at Home Assistant adds its provider there. | Removing Home Assistant must never break something the household uses without saying so first; one list keeps the next feature from being forgotten. |
| HOU-764 | **The check counts from the saved Home Assistant read**, so it works while Home Assistant is paused or switched off. With no read ever saved it isn't ready, and removal refuses (`ha_not_read`). | The point of pausing is to see whether anything breaks without Home Assistant, so the check can't depend on asking it. |
| HOU-765 | **`house.ha.needs` is the owner's read** (minor 76, `HOUSE_SWITCH_OFF_MINOR`): totals per kind, each item with why and what to do, paged under 48 KiB. Owner only, not one of Dusty's settings tools, `not_found` to older apps. | The same rules as the inventory: Home Assistant's internals are the owner's business. |
| HOU-773 | **A door picked on a room screen counts like the screen's camera**: a door still on Home Assistant makes the screen an item of its own (`room_screen_door`, one per screen, naming the first such door), and removal refuses until the pick changes. The screen's scenes are Whombat scenes, already counted; its calendar isn't Home Assistant's. An app that doesn't know the kind reads it as “In Whombat”. | A screen by the front door would otherwise lose its lock the day Home Assistant goes, without the owner being told. |

## Pausing

| # | Decision | Why |
|---|---|---|
| HOU-766 | **Paused, nothing in Whombat talks to that Home Assistant connection** (`house.ha.set_paused`): House's bridge stops (`house_sources.enabled` off, `paused_at` set), and Dusty's tools (their listing included), the service test, Check again in Connections, older automations (following it and their action steps), widgets and desk screens, switching an original off, the health pass and the connection's own controls each refuse with the same plain reason in the owner's language, before anything is sent. Resuming undoes it. Nothing changes in Home Assistant. | The owner learns what would break by trying, and any path that still reached Home Assistant would make that test lie. |
| HOU-767 | **A paused Home Assistant raises no `house.source_down`** (one already open ends at once), and House settings, the connection's page and its glance say “Paused” in plain words: never “not answering”, never fine, and Watch opens no alert for it. | Paused on purpose isn't an outage (`on-purpose.md`). |
| HOU-768 | **Pausing saves a fresh read first** when Home Assistant answers; when it doesn't, the read saved before stands, and with none saved it can't be paused. | The removal check needs a read to count from while Home Assistant is off (HOU-764). |

## Removing

| # | Decision | Why |
|---|---|---|
| HOU-769 | **Removal runs the check again inside its own commit** (`house.ha.remove`) and refuses with `ha_still_needed`, naming the first ten things and how many there are. Open moves block it like anything else. | Something can start using Home Assistant between the list and the button. |
| HOU-770 | **Deleting the Home Assistant connection in Connections goes through the same check.** | There must be no second door that skips it. |
| HOU-771 | **Devices that never moved are kept, not deleted**: a source of their own (`retired_at`, off, read-only, no connection) keeps them hidden from rooms with their capabilities and history, so nothing cascades and history stays readable. A moved device's history imports go to the device's new source; with nothing left on the old source no kept source is made. House settings shows it as “Kept from Home Assistant”, and the owner can remove it later on purpose. Apps before minor 76 don't see it. | Years of readings shouldn't vanish because a device wasn't worth moving. |
| HOU-774 | **A backup file carries a paused or removed Home Assistant as it is**: the `house_source` record has optional `pausedAt` and `retiredAt` (schema stays 11; a file without them restores as before). A paused one comes back switched off and paused, and a restore never resumes one paused here. A kept source comes back kept (no connection, off, read-only), with its devices gone and hidden and their capabilities and history, which the file now carries; it matches only a kept source here, and a live source never a kept one. | A restored box must not start talking to a Home Assistant its owner paused, and years of readings kept on purpose shouldn't be lost to a restore. |

## Screens

| # | Decision | Why |
|---|---|---|
| HOU-772 | **The page opens from the Home Assistant source in House settings, on web and phone**: last read and Check again (which reads Home Assistant first unless it is paused), totals per kind, each item with why and what to do, Leave behind for what can be dropped from the list, the Pause switch, and Remove behind a question. Whombat's own things that use Home Assistant are changed where they live, so they get no Leave behind. While paused, the inventory and Move to Whombat are hidden. | One place answers “can I switch Home Assistant off yet?”, and dropping something stays a choice the owner makes knowingly. |
