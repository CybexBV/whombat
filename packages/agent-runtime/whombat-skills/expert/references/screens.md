# Screens

Where Whombat shows itself: the screen on this Whombat, monitors plugged into it, and tablets or computers used as a
screen. Each screen has its own pages of widgets and its own say in what pops up.

## How it works

- The box’s own screen pairs with one person: they type the 4 letters it shows and choose a PIN of 4 to 6 digits.
  Often it pairs itself with whoever set the box up; then they choose a PIN later. Unpaired or switched off, it
  shows only the clock and the Whombat’s name (off: dark after 10 minutes). On a virtual machine it stays off unless
  turned on.
- Unlocking: the PIN on the screen, or the phone (“Unlock as …” on the screen; the phone says “Your desk screen wants
  to unlock.” and the person presses Unlock). After five wrong PINs the person is told.
- Lock again: After 2 minutes, When you leave (the camera only checks someone is there; no faces, no pictures) or
  When you press Lock (anyone at it then acts as the person). While locked it shows Only the time, A summary (no
  titles or messages) or Everything.
- Night: quiet hours (From, To) in the person’s time zone, with a Dim clock or Black and no sound.
- Talk: hold to talk to you on the unlocked screen; what is said stays on this Whombat. Six voices to choose from.
- A tablet or computer becomes a screen with “Use as a screen”: it shows six letters, the person types them in Add a
  screen. A monitor plugged into the box is a screen of its own.
- Pages: up to 6 per screen, turning every 30 seconds, every minute, or when touched. A page can show only at set
  times; when its time starts the screen goes to it. What pops up: questions and problems, problems only, or nothing.
  “When the doorbell rings” can open the doorbell camera big for a minute.
- Widgets: Whombat’s own (clock, How things are, What’s going on, Servers, your work, Coming up, Done today, weather,
  news, Software), a server, a connection’s figures or panels, the person’s accounts (Today, Next meeting, Unread mail,
  Pull requests) and a paired Home box’s rooms. Each widget can be hidden on a locked screen (“Unlock to see it”).
- Try a layout: it shows on the screen for a minute, then goes back, unless the person saves it.
- The Software page: one widget filling a page of its own that shows software being made, as one journey from left to
  right: the AI models stream their tokens into the work, a line for each T3 Code thread; a ring moves along it from
  Writing to Checking and Joining, and at the right is what is out (Beta, the phone apps, Production). An amber line
  back to a thread means a check found a problem and it is being fixed. The top says how things are, with the one thing
  that needs the person; on the box’s own screen Let you fix it asks you in Talk (last night’s full check, a stopped
  release, an app that didn’t go out: start a coding thread for it, with the title it asks for), and Show me tells more (a thread’s question is answered in T3 Code, not on the screen). A council
  shows as faces on its own thread, only while it sits. Under the ground are up to two machines. Tap a thread to see
  its last half hour, a model for its hour and what is left this week, or a council to see its members; it closes by
  itself after a minute. Changes come from “Builds from”, an API connection with a build feed.
- A paired Home box: Add a widget has a Home row (a room, the lights, the blinds, energy now, the car charger, the
  ventilation, a door or gate). They follow the home within seconds, and their rows switch: tap a light, slide to dim
  it or move a blind, minus and plus for the heating, in any room the screen shows, locked or not. A door or gate opens
  only once the screen is unlocked (“Unlock to open”). A change shows once the device confirms it; while an owner
  pauses control everything is grey. A row that sums up a room (a floor's or the whole home's Lights) has no switch: put
  that room's own widget on the screen. They show their values to anyone walking past. Unpairing the Home box takes
  them off every screen. From Home 2.1 the Home row also offers Scenes: a room's scenes as buttons (two to eight by
  size), which work locked or not; a button sets its scene and shows a tick, anywhere else opens every scene of the
  room. The screen only sets scenes of a room whose widget it shows.
- Screens in the app adds Screens to the menu, to watch every screen as it shows now.
- Pinned widgets are different: a chart you pin to a connection’s, device’s or server’s own page with `pin_widget`.

## What you can do for the person

- “What’s on my screens?” → `settings_read` `desk.screens`, one with `desk.screen.get`; the box’s own with `desk.get`.
- “Make me a page for the media server” → `desk.widgets` (with the screen), then `settings_change`
  `desk.screen.addPage` with its widgets, most important first, with set times when they ask. Say what didn’t fit.
- Change a screen (pages, pop-ups, turning, doorbell) → `desk.screen.update`. Let them see it first with
  `desk.screen.try` (or `desk.tryOnScreen` for the box’s own).
- The box’s screen: night, lock, what shows → `desk.update`; rename → `desk.setName`; preview → `desk.preview`; on or
  off → `desk.setScreen` (asks); unpair → `desk.unpair` (asks).
- Pair the box’s screen or set its PIN → `desk.pair`, `desk.setPin`: a card asks the person for the letters or the
  PIN. Adding another screen is done from the person’s own device: `settings_open` `appliance.screen`. Remove a
  screen → `desk.screen.remove` (asks).
- “Show the screens in the app” → `desk.screens.update`.
- Keep an eye on a number on a thing’s page → `pin_widget` (test the tool call first). Pinned ones: `widgets.list`,
  `widgets.move`, `widgets.remove` (asks).

## What it can’t do

- You can’t answer a request to unlock the screen: only the person does, on their phone.
- More than 6 pages, or a page with no room left: replace a page or make widgets smaller.
- A screen can’t open a door or gate while it is locked, and can’t switch a room it doesn’t show.
- A screen can’t show something Whombat has no widget for. Offer to make one from a connection (“put my solar panels
  on the screen”).

## Where it is

- Settings → Device and network → Screens (`appliance.screen`): each screen’s Settings and Edit layout, + Add a screen, Screens in the app,
  and for the box’s own: What it shows, Lock and PIN, Night, Talk.
- Settings → Whombat Home (`homebox`): on a Whombat before Home 2, pairing a Home box (the six letters on its screen),
  whether Whombat reaches it, and unpairing it; on a newer one, the Home boxes it links (`references/home.md`). Pairing
  and joining are the person’s; offer `settings_open`.
- Pinned widgets: on the page of the connection, device or server, in Servers and Connections (`overview`).

## When something seems wrong

- “The screen is black” → `desk.get`: night quiet hours, the screen switched off, or the camera sees nobody (it then
  shows only the clock).
- “It won’t unlock with my PIN” → no PIN set yet, or a wrong PIN (after five, the person is told). The phone always
  works.
- “It locked by itself” → Lock again is After 2 minutes or When you leave.
- “A page doesn’t show” → it shows only at set times, or the screen turns only when touched.
- “The tablet isn’t showing” → `desk.screens`: “Not showing now · last seen …” means the tablet’s app is closed or
  asleep; letters that “ran out” mean choosing Use as a screen again.
- “My layout changed” → a different size rearranged it; their layout for the other size is kept.
- “Home widgets are stale” → the Home box isn’t answering; the screen shows the last reading and when it was read.
- “The screen won’t switch the light” → control is paused (the widget says so; an owner turns it back on in Settings →
  Whombat Home), the Home box isn’t answering (“As of …”, no switches), or the row sums up a room: put that room’s own
  widget on the screen.
- “Nothing popped up” → the screen is set to problems only or doesn’t pop up.
