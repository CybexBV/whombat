# Whombat House — Wall screens and House's own desk widgets (HOU-790…HOU-809)

The household's wall tablets stay room screens (`house-room-screens.md`) and need no PIN. Besides their room they show
what the owner put on them by hand: doors, gates and locks from any room, whole-house scenes, one of the owner's
calendars and a camera from any engine. House also shows on the screens without Home Assistant, with widgets of its
own. Changes HOU-342, HOU-344 and HOU-345 in part (marked there).

Session protocol minor: **76** (`HOUSE_WALL_SCREENS_MINOR`). Migration: **`0104_house_wall_screens`**.

## Room screens

| # | Decision | Why |
|---|---|---|
| HOU-790 | **What the owner puts on a screen is stored with it.** `house_room_screens.picks` (jsonb) holds the picked doors (up to 12), whole-house scenes (up to 8) and one calendar (its account, its id and its name). Anything unreadable counts as nothing picked. The owner sets them in `house.roomScreens.update`, which sends only the picks that changed. | The picks belong to the screen and go with it when it is removed; a column of their own would add three tables for a handful of ids. |
| HOU-791 | **A door may be picked when a member with *see* and *doors* could see it.** Only doors, gates and locks that are placed in a room, not Technical, not owner-only, and never an alarm. A lock that needs a code shows its state but can't be worked from the screen. | The screen is for everyone in the house, so it gets what an ordinary member with door rights gets, and never the alarm. |
| HOU-792 | **A picked door works without a PIN, through the door path's own checks.** `screen.house.door` (lock, unlock, open, close, stop) commits as the screen's signer and runs `house.door`'s checks: door kind, availability, a 15-second deadline, never sent again, a `house_actions` row with the screen as actor, settled as the smart home. Open and unlock need the screen's on-screen confirm (`confirmed`). | The household asked for a gate button without a PIN; going through the same path as a person's tap keeps one way to each door, with the same receipt and log. |
| HOU-793 | **Removing a pick or the screen ends it at once.** Every door command reads the screen's picks, its signer and its key again inside the commit, so a removed pick, screen or key finds no rights, also for a tap already on its way. | A gate must never open from a screen the owner just took it off. |
| HOU-794 | **Whole-house scenes are lights and everyday blinds anywhere.** A stored scene may be picked when every step is a light or an everyday blind in a placed room; it is checked again on every read and run. A scene with a door step stays refused. A picked scene of the screen's own room shows once. | A *Good night* for the whole house is what a hall tablet is for; a door inside a scene would open it without the screen's confirm. |
| HOU-795 | **One calendar of the owner's, time and title only.** The screen reads the picked calendar with the owner's token: the next events today and tomorrow in the house's time zone, at most six, each its time (or all day) and title. No place, notes, guests, links or any other calendar. The screen reads it again every five minutes. | A family calendar on the fridge is the point; the screen must not become a way into the owner's account. |
| HOU-796 | **A screen's camera comes from any engine.** The still goes through House's stills path (`readCameraStill`), whatever the camera's engine (Home Assistant, UniFi Protect, a native integration). The picture ref is signed for that camera capability and checked on every fetch. | A house with a Protect camera and no Home Assistant still has a front door to show. |
| HOU-797 | **Picked doors stay live.** The room screen's live frames carry the picked doors' state (`doors`, null when none are picked), and the screen merges them as it does the room's lights. | A gate that opened by itself or from a phone shows open on the wall at once. |
| HOU-798 | **Room screens follow the device's light or dark setting.** A room screen no longer forces dark; desk screens stay dark. | A tablet in a bright kitchen reads better light; the owner sets the tablet, not Whombat. |
| HOU-799 | **The picks are set on the change page, on web and phone, from minor 76.** Adding a screen stays as it was; the change page offers doors, scenes and a calendar on a box at `HOUSE_WALL_SCREENS_MINOR`. The server holds an older app to the room: an older screen gets no doors, picked scenes or calendar (in its state or its live frames) and runs only its room's scenes, and an older owner's app can't list calendars or set picks, while its other changes keep them. | One place to change a screen, an older phone can't wipe what a newer one set, and an older screen never works a door it can't show. |

## House's own desk widgets

| # | Decision | Why |
|---|---|---|
| HOU-800 | **House shows on the screens without Home Assistant.** The house is a thing of its own on the screens (`house:home`) with four widgets: *Home now*, *Favourites* (the person's For you), *Rooms* and *Cameras*. They read House directly from every engine, with the person's House rights, and are read-only. Home now and Cameras stay off a locked screen, and so do favourites that are doors. Home Assistant's own widgets keep working while it is a House source. | Once Home Assistant is switched off, the screens still need the house; one reading of House keeps them the same as the House page. |
