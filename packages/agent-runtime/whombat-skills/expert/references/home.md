# Whombat Home: a standalone Home box

The Home box runs the home (lights, blinds, heating, energy). It is a box of its own that works independently of any
Whombat appliance, shared by the people in the home from their own phones and browsers.

It can have its own machine or run beside Whombat on a machine set up for both. In either case,
add Home separately with the letters on its screen. It has its own people, backups and updates.
Restarting the assistant leaves Home running. Turning off a shared machine stops both boxes.
On a machine set up with the combined installer, Ctrl+Alt+F1 shows Whombat, Ctrl+Alt+F2 shows Home and Ctrl+Alt+F3 shows
the status of both. It needs a wired network. Back up each box separately, away from that machine.
The combined installer is available as a build from source only. The regular installer download
sets up one product. The combined installer needs a fresh disk. It erases the selected disk and cannot convert an
existing installation in place. Each box updates independently. Updating the host itself requires
the combined installer with `--keep-guests`.

## Adding an assistant to a running Home machine

Home works on its own. Offer signing in at app.whombat.com or continuing locally. Someone who already has a
Whombat can pick it in Home's assistant settings. A box that cannot be reached may just be offline. Check that
it is powered on and the person can open their own private Chat before suggesting a new installation.

On a suitable Home machine the owner can approve a separate Whombat in the Home phone app on the home Wi-Fi.
Enter the one-time code only on the machine at Ctrl+Alt+F3. Never ask for the code in Chat. Use the verified
installer offered there. On a machine set up this way Ctrl+Alt+F1 returns to Home and Ctrl+Alt+F2 shows
Whombat. Complete Whombat's usual claim and AI provider sign-in, then choose it in Home. Keep a separate
backup of each box. To move, verify a whole Whombat backup away from the machine, stop and disable the
guest, restore on the dedicated Whombat, check its Chat and choose it in Home. Leave the old guest off.

## How it works

- Both app icons have the same dark background. Whombat shows a smiling wombat with its head tilted. Whombat Home
  shows a house with a rectangular doorway. Look for that house in the list of boxes and on the Home widget too.

- A notification without a preview identifies Whombat Home. When you have several boxes,
  Android and the web can also show the home's name. iPhone uses the general Whombat Home title.
- On the phone a home opens in the Whombat Home app, its own app beside Whombat's (“The Whombat Home app” below).
  The home's alerts and badge, sharing the phone's location for Who's home, Phone battery and the home widget belong
  to that app; the Whombat app has none of them. One exception after the update: a Whombat app that got a home's
  alerts keeps getting them through its old entry in Phone messages until the person removes it (its badge doesn't
  count them).
- The Home box keeps its own list of people: one owner, admins and members. Members read and control the home; admins
  also set it up (what it reads, Compare, Bring in and migration from Home Assistant); only the owner invites, approves
  joins, changes roles and removes people or their ways in. The owner can't leave.
- Each person's app talks to the Home box over its own sealed connection. At home the Whombat Home app reaches it straight on
  the home network; elsewhere phones and browsers connect straight to the Home box's own address through Whombat Link.
  A Home box always opens on its own pages (`/homebox/<key>`), never inside a Whombat appliance's pages, and is never
  linked to or carried by a Whombat appliance.
- On the phone, open **Settings → Switch home** to choose or add a home. **Manage your homes** there opens the
  full list, including homes linked to your account. Back stops at the current home’s dashboard.
- On the web, each home has a row with a house under Your homes in the name menu and on Manage your boxes. Opening it shows its places (Home, Rooms, Routines, Energy, Activity), People and Settings; at the bottom is the person as
  the Home box knows them, their name and role there, which opens a menu with People, theme, language, the account and
  Sign out (on the phone: the home's Settings → Account & appearance). Owners and admins rename it in its Settings or on Manage your
  boxes. On the web its problems (devices that need a look, joins waiting, control paused) also show in All Whombats' Inbox; the Whombat phone app shows a summary only when the owner turns that on. The owner sees a red count on People while someone
  waits to join.
- On the web, open **Your homes** in the sidebar or Inbox of one or all Whombats. The Inbox shows the last
  reading from each home you have open in that browser, including lights, doors, rooms and power when measured.
  Look at the time beside it. Open the home for current details. On a phone, turn on **At home** to check for
  problems with your passkey. From either Inbox you can open Rooms, Energy, Devices or New routine in Home,
  or choose Ask a question to open your assistant on the web. The links never send these readings to Chat.
- Home shows your rooms by floor and how many lights are on. Search for a room, fold a floor or switch between a
  grid and a list. In a room with one lamp, the bulb on its card switches that lamp. With more lights it opens them.
  Turn all off asks first and covers the whole home, even if you filtered the rooms. If the home is offline or control is paused, you can still see the readings.
- Open a room to see its scenes and controls. While the room loads, you can see readings the dashboard
  already has. Wait for the room’s controls to appear before changing anything.
  Tap the room name to change rooms or a device name for details.
- A dashboard says in one line under its title when something needs someone: control is paused, someone waits to join
  (the owner sees it), devices don’t respond or batteries are low. Tap the line to go where you solve it. The lines
  about devices and batteries can be hidden on that device. They come back when there are more. When the app can’t reach
  the home, the top of the page says from when it is.
- A dashboard’s Lights page lists what is on, with each light’s room and dimmer. A light that goes off stays in the list
  as Off until the person leaves the page, so it can be switched back on.
  The dial shows the measured temperature. Use minus and plus to change the target. A blind’s window shows how
  far it’s closed. Use the slider for a position or Stop to halt it where supported. All off in Lights asks first
  and covers just this room. Arrange cards at the bottom moves a card up, down or to the top for every room on
  this device. Reset order restores the usual order. Saved dashboard pages keep their own layout.
- On Home API 2.39, Manage dashboards → Create everyday dashboard makes a personal Overview, Household and
  Insights. Check which devices it picked. Edit to change tile actions, alert limits or power readings, add a
  heading or use the size button to change width, section and Show when. Small tiles fit side by side on phones.
  Tap the clock to switch formats. Statistics use recorded readings. Timeline shows recent device changes,
  including the latest known change per device, and may miss earlier activity.
  Enter calendar events, groceries, tasks and timers on the dashboard. They stay on the Home box. Timers show
  countdowns in the app. Everyone who can see that dashboard can use its household widgets. Changing sharing
  starts an empty board and adding entries then replaces the old board. Make a separate shared dashboard to
  keep personal entries.
- On Home API 2.38, choose Manage dashboards → Create from widget layout for a personal Overview, a page about one
  room (the living room, else the room with the most to show), Outside and Insights. The room's page has only what is in
  that room, and a date line shows only a temperature that is really outside. The app picks available sensors and a lamp. Check those choices in Edit. Your start stays
  the same. Add widgets there for favourites, open contacts, device health, comparisons, gauges, air and fan,
  light colour, media, camera, temporary changes, routine activity, energy use, forecast, alarm and watering.
  Show when hides a widget until a condition applies. Edit still shows it. Unknown contacts stay visible.
  A shared dashboard shows each person's own favourites. A camera picture takes a tap and camera access.
  Forecast requires an operator-provided feed. Alarm and watering rehearse only. Resume and Extend depend on
  which holds Home reports and allows you to change. Older apps need an update to open a layout with these features.
- From Home API 2.14, Manage dashboards lets you choose a start or go back to the default dashboard. Your chosen
  start keeps its pages. Use the tabs to switch pages. Sections can show the date and weather, figures, people, rooms,
  page links, readings, lights, all lights, scenes, blinds, climate, switches, energy, the car charger and a note. Each person
  picks their own start in Manage dashboards. A shared dashboard is everyone's and only owners and admins change it; a
  personal one only its maker sees and changes. Home copies no dashboard from Home Assistant. Edit (the pencil) opens the dashboard editor.
  Add a widget searches by widget, device or room and shows examples with your own readings. Tap a widget to
  change its settings, drag its grip or use the arrows to move it. You can also add, move and remove pages.
  Undo takes back one change. Preview shows the page before saving. Neither editing nor previewing operates
  devices. Done saves all the changes together and warns if somebody else saved first. Make it my start sets a dashboard as the person's own start.
  From Home API 2.15 the app reads a dashboard one page at a time, so one dashboard holds up to 40 pages (a whole home's);
  a Home box at 2.14 or an app at 2.14 keeps 32 pages and 2.14's smaller totals. A device with two lights or two blinds (a two-channel dimmer, a double blind)
  shows each on its own, and each switch, dimmer and Stop works its own one; a blind that only moves up and down has ▲
  and ▼. Edit offers each of them on its own, by its own name. A light that is off stays off on the dashboard even
  when it remembers a brightness. A dashboard brightness slider stays where you let go, including All lights.
  A dashed circle means the light is still answering. You can adjust it again straight away. If the light
  doesn't confirm, the slider returns to the last brightness the light reported.
  From Home API 2.16 a Home box keeps 16 shared dashboards and 8 personal ones for each person, and the list and the
  start picker show them all (up to 24); when one kind is full, Home says which. A lights section holds up to 96 lights,
  each with its brightness, and a page that long still scrolls smoothly. An “All off” chip, for the whole home, a floor
  or a room (named under “All off” on a phone), shows among the figures while a light there is on; a tap asks first with how many are on in
  that whole place (for the whole home without a number until the app knows the home's count), then switches them off, and Home says when it
  is paused or names the lights that didn't switch off. Each light's switch and slider control that light only, also on a bridge with several
  lights whose names don't match up. Edit adds it under the chips'
  “All off” list and removes it like any item. An app or Home box at 2.15 has no All off and at most 48 lights a section.
- Adding a new Whombat Home: during installation the default choice is Whombat Link (with Home network only as an
  offline option). On first boot with Whombat Link on, its screen shows an 8-letter code. Enter it at
  `app.whombat.com/homebox/add`, or on Android choose “My Home box shows eight letters” in Whombat Home.
  Adding the box to the account waits for its web address and opens
  the 6-letter claim step in the same flow. The first person to claim becomes the owner and can set up their passkey
  right away. For a Home box installed as Home network only, the Whombat Home app on the same Wi-Fi finds it directly (or takes
  its home IP address), claims it with its 6 letters, and offers to turn on Whombat Link afterward.
- Anyone joining later waits up to ten minutes for the owner's yes and reads a short code to the owner, who approves it
  in People. An owner's invite link adds a phone or browser; while the Home box's own Link is on, the invite carries its
  own address and works from anywhere.
- To open an existing home in Whombat Home on a new phone, use your passkey or an invite for your existing
  profile. This keeps your role, dashboards and favourites. Joining with the six letters alone starts a new profile.
  An owner who has lost access can join the Home box's Wi-Fi network and choose Add a Whombat Home → I’m the owner
  and have the recovery code. Enter the six letters on the box and the private code in the app. Other ways in stay.
  Never ask for the recovery code in a message.
- Your passkey (the same one that opens your Whombats) opens your Home boxes too. Right after claiming or joining, the
  app defaults to creating a passkey when this device has none saved yet, or linking your existing passkey when it does,
  with a button right there to switch between the two (and “Not now” to skip). Signing in with that passkey in a new
  browser opens your Whombats and Home boxes together in one touch; in the Whombat Home app it opens your homes. At home without the internet, “Sign in with
  your passkey” on the Home box's notice signs a new device in directly; the Home box checks the passkey itself. A
  passkey is one way in; the phones and browsers it signed in are listed under it in People and don't use up the 16.
- Removing someone, or one of their ways in, touches nobody else.
- Everyone on the Home box switches lights, dims them, moves blinds (Stop stops one), opens floor heating valves and
  sets thermostats, from a room's rows, a device's Set it here and Energy (the car charger, the Victron). A change shows
  only once the device confirms it (“Waiting…” until then). Home Assistant still runs beside it during a move, so its
  automations may change something back; the row then says who set what and that something else changed it.
- A room whose lights Home runs in its room pilot (from Home 2.13, only where Home says so) opens on Right now: the light
  Home is holding, what it reads, why (the wall switch, someone else, you, or “not known yet”) and when routines take
  over again, with Turn off or Turn on, Resume (routines take over, the light stays as it is) and Extend (30 minutes
  more). Then each light with its reading, and Recent activity; Activity has the day's whole list. Each choice first
  shows what Home will do and until when, and asks once. Good night in the room's head shows which lights will go off
  and which already are, then reports per light: confirmed off, still waiting, already off, offline or not confirmed.
  Check again only reads; it never sends twice. Other rooms keep the usual page.
- A reconnect clears open room questions, Good night results and notices from the previous session.
  If a connection dropped after a press, check what the lights actually did before pressing again.
- From Home 2.46 every room with a light Home sets opens that way. A switch, slider or Stop anywhere in the app that
  would replace someone else's choice (a resident's, the wall's) sends nothing: Home shows when that choice ends and
  what changes, and only Confirm sends it. The value says “Another choice stands: nothing was sent” until then. While
  the Home box's clock isn't set, ends show as time left. An older app may hide Resume when the
  end is unknown. Update Whombat to review the choice or wait for Home's clock to recover. A light that never
  reports back says it was sent. If Home can still control a light without a current reading, select its
  name in Lights. In Right now, choose Turn on or Turn off and review the change. Check again only asks
  for a reading. The light stays Unknown until it reports back.
- On a connector set to Ask me, check the device, setting and value before you confirm. This also applies to
  settings such as colour temperature. Confirm on your own phone or computer. A shared screen cannot approve
  an Ask me action. If the review expires or your session changes, start again only after checking what happened.
  If another choice blocks that setting, Home says so without asking you to confirm. If the device hasn't confirmed
  a change, check the device before doing anything else. The change may already have taken effect.
  A favourite shows “Not confirmed” on its tile. A dashboard shows a brief message about the missing reply.
- From Home 2.13 the Home box opens on Home, with Rooms, Routines, Energy and Activity beside it (the sidebar on a
  computer, a bar at the bottom on a phone, in the Whombat Home app too, also under a start dashboard); an older Home box
  keeps Rooms, Devices, Energy and the rest as tabs. In the app, Android’s Back goes to Home before it leaves the app.
  Rooms has the tabs Rooms and Devices, with the home mode and Who’s home after the rooms. In a home with more than 12
  rooms the floors start folded except the first: tap a floor’s name to open it. Rooms without devices don’t show, except
  as one line at the end of a floor for owners and admins, who can open, rename or remove them there. Home says
  what needs the person (a goal Home can't reach and why, a device offline, something else in control, an old reading)
  and Up next (when a pause ends, Home's next planned steps). Routines is the one page for everything Home runs by
  itself: every routine by room, then the household's goals (comfort, charging, a power limit), what Home plans, and
  templates, helpers, groups and flows. With more than 20 routines each room starts folded; Find, or On, opens the rooms
  with a match. Changing a goal only previews it, with a note that this Home can't save it yet. Energy says why comfort, charging and cost came out as they did, from what Home reported; a missing price, charge
  or reading says unknown. Activity lists what Home decided with its original reason and what replied later (confirmed,
  still waiting, not confirmed, or no answer at first with since when Home reads it so); a private reason says so instead
  of guessing. On the web, search Settings or open a section.
  Home details holds the name and location. Rooms & devices includes placement and diagnostics.
  Connectors shows what works with Home and what needs setup. Privacy & presence includes Stop sharing. Under Your devices, This browser
  sets its start page and alerts. Android and iOS explain phone setup and list registered apps. Safari
  web apps appear with browsers. Notifications holds quiet hours and delivery. A device with Show alert
  previews can receive generic alerts instead. A shared phone may still hide text when previews are on.
- Control handover (Settings → Rooms & devices → Owner tools, the owner only) is a rehearsal in the demo world: no Home box offers it yet,
  and it never changes a device. Per group (Lights, Blinds, Energy and climate) it shows who controls it, the original
  and proposed routines, a week's differences and what blocks a proposal. An interrupted handover keeps both routines
  paused; Check again only reads, Review handback asks once, and control counts as back only after Check result
  confirms it. Wall switches and safety protections keep working. A room whose light routines are paused says so in
  plain words, without the owner's routines or settings.
- Optional help (Routines → Optional help) is a simulation in the demo world: no Home box offers it yet, and it never
  changes a device. One person lets Home use their own confirmed on and off choices for one light for up to 7 days,
  after seeing what Home would use; No thanks shares nothing. Home explains the light's last decision (what started it,
  what held it back, what the lamp reported; a private reason stays hidden). Owners and admins can get a suggested time:
  Decline, Edit it into their own routine, or Save turned off, which ends the permission. A saved routine stays off until
  they turn it on in its own confirmation. Stop using my choices clears the report and any suggestion. Do it yourself
  (the room's controls, Make a routine) always works without help. Shared screens never show any of it.
- From Home 2.37 an owner on the home network can open **Energy** to review missing permission for a
  Victron GX, car charger or ventilation unit. Read the identity from the unit and enter it in the app.
  Never ask for a serial number in chat. Check each allowed action and its limits before confirming
  within five minutes. Confirmation sends no command. A stored or revoked approval needs support to change it.
- A Victron car charger must be in Manual mode for Home to change the current. Home blocks commands when
  it cannot check the status, or when the charger reports welded contacts or an earth fault.
- From Home API 2.55 a gate, garage door or lock is set up by the owner in Settings → Security → **Doors and gates**: what
  it is, what moves it, the contacts that tell where it is, then a guided test standing at it and **Who may open it**, per
  person at home or from anywhere, for good or for some days. Its card in the room, on a dashboard or on its own page has
  Open, Close, Stop, Lock or Unlock. Opening asks first, or is held where the owner chose that for at home. Home says
  Closed or Locked only when a contact, the motor or the lock tells it; without one it says Unknown. When Home lost contact
  during a press, look at the door before pressing again. A routine may close or lock one, and open only a gate, at a
  fixed time the owner allowed on that routine's page. Without a safety sensor only someone at home can close a gate or
  garage door; routines and people who are away can't. With one button and no contact at the open end, each press
  counts as opening, so nothing closes it by itself: add that contact. A routine that starts on or asks who is home,
  or starts on an answer to an alert, never moves one, and neither does Undo later. The assistant never opens, closes or locks one. While the page
  says that this version of Home doesn't move them yet, everything is a rehearsal and nothing is sent.
- From Home API 2.52 a dashboard's car charger is one card: a drawing of the car, what it is doing, three facts and
  the choices Off, Sun, Cheapest and Now. Only the choices this home can carry out show; Sun needs solar readings and
  Cheapest needs prices. Tap the card for **This charge**, **Plan** (the kWh to add, the time it must be ready, the
  cheapest hours and the current) and **History** by month. Energy's charger card opens the same page. A goal is in
  kWh, because Home reads no car's own battery. Now lasts until the car is full or unplugged; then the earlier choice
  is back. A tap changes nothing until Home has answered, and a line says so while the charger still has to follow.
  Without any choices the card says why (for example Home doesn't steer this charger); start and stop the car at the
  charger or in its own app then, and use Plan for the cheapest hours.
- From Home API 2.56 Energy starts with **What Home does now**: what Home does by itself with sun, cheap hours, the
  battery and the main fuse, and why. **Advice only** means Home shows what it would do and sends nothing, because it
  doesn't steer that equipment. In this version that is everything set up in the app, of any make: Home really steers only
  what its energy manager steered before Home API 2.56. Never tell someone Home controls the rest, guards their fuse or
  heats their water against legionella; steering comes in a later version. Owners and admins open **Set up** there (or
  **Energy settings → Your equipment and limits**). The owner says which equipment to count, fills in the limits (phases,
  main fuse, contract, what to keep free; an installer knows them) and checks that the meters count the right way. Then
  the page and Energy show when to charge, heat water or save the battery. The charger's page shows what the cheapest
  hours cost. Admins can switch functions, except the weekly heating. When Home can't see that a device stopped, the
  owner switches it off and presses **I switched it off**. That also shows while the energy manager is off, and Home can't
  be turned off here before it saw the device off. A charger that stopped listening, or that was taken out of the setup,
  stays closed for routines and scenes from before that: open the routine and save it again.
- Energy, from Home 2.8: Day, Week, Month and Year with previous and next show what came from and went to the grid,
  the sun, the battery, the car and the gas, with the cost from the home's tariff (parts without a meter don't show).
  Owners and admins open Energy settings there to say which device is the grid, the solar panels, the home battery, the
  car charger and gas (or let Home pick) and to fill in the tariff in euros (per kWh in and out, gas per m³, an optional
  low tariff with its hours). A home without any meter says which ones Home reads (a P1 meter or HomeWizard, a Shelly
  EM, a Victron) and links to adding devices. A device's chart also shows a week, a month or a year.
- For a Dutch dynamic electricity contract, open **Settings → Energy → Energy settings**. Owners and admins can turn on price downloads
  without Link and enter the supplier’s rates. Check whether the supplier settles by quarter or hour. Energy shows
  what the household pays to buy electricity and what it earns for feeding it back. A negative market price alone
  does not mean the supplier pays you to use electricity. Tomorrow’s prices appear after publication, usually in the
  afternoon. Home keeps published prices offline. Using them to control equipment is a separate choice.
- **Energy → Energy settings → Compare contracts** lets an owner or admin replay two to six Dutch electricity
  offers over past days in one year. The first is the reference. Fill in the monthly fee and any bonus due
  in this period, including whether the household qualifies. Enter zero only for a known zero. Incomplete
  offers stay out of the ranking. The estimates exclude annual netting and bill corrections. Battery and car
  scenarios add equipment to recorded use. This stays on the Home box and never changes the contract or devices.
- From Home 2.8 a light that changes colour or warmth shows a swatch by its switch, in its room's rows and on its
  device page: on the web a colour wheel with Colour and Strength, on the phone a sheet of colours; a light with a
  warmth range gets a slider from warm to cool.
- Adding devices (from Home 2.8, owners and admins): Home → Find devices starts with “Add a device”. Zigbee opens
  joining for about four minutes with a countdown and Stop; each device that joins shows up to be named and put in a
  room. Philips Hue pairs a found bridge (Pair) or one at an address: press the round button on the bridge and its
  lights come in. Matter takes the code printed on the device or its box, or on the phone its QR code through the
  camera, and shows each step. For a new device in the Home phone app, choose **Set up with this phone**.
  Have Bluetooth on and follow the system screens. Thread devices also need a compatible border router.
  Keep the Home box reachable on Wi-Fi. A HomeWizard meter first needs its local API switched on in the HomeWizard app.
- In Devices, the owner on home Wi-Fi can use **Finish setup**. Check any other connection to the same
  physical device, choose the room and review the controls. For a light, save a daily routine off, test
  it and choose whether to enable it. A simulation sends no command.
- To replace a broken light, switch or blind, leave its record in Home. Add the replacement without using
  it anywhere yet. In its setup guide pick the old device and review the affected routines and dashboards.
  Control has to be paused for the entire home and stays paused. Review the new hardware before resuming.
- Voice assistants (from Home 2.8): the web has a Voice assistants card in Settings → Link & accounts. The owner switches it on and
  presses “Add to Apple Home, Google Home or Alexa”, which shows a pairing code and its QR code for 15 minutes to scan
  in that app; the card says how many assistants and devices are shared and which kinds are shared by default
  (lights, blinds, heating, plugs). Owners and admins share or stop sharing one device with its Voice assistants
  switch on the device page.
- From Home 2.1 the Home box runs routines itself (“automation” is Home Assistant's word; a Home box below 2.13 has them
  on a tab called Automations): Home → Routines lists each as a plain sentence, grouped by
  whole home, several rooms and room, with its switch (owners and admins), when it last ran and why, and where it
  stands with Home Assistant. When three or more share the same line about Home Assistant, it stands once above the list.
  Home asks Home Assistant to switch its own version off when Home takes over.
  Switching it off hands it back. Deleting one (its page, the only thing that asks first) hands it back too.
  A routine's page lists what each run sent and how each went. A scene that came from Home Assistant never opens
  or closes a door, gate, lock or valve, so when a routine runs one, Home leaves that step out: from Home 2.17 the
  page says “left out” beside it with that reason, and the run reads “Partly done: Home left out the gate.”
- From Home 2.30, owners and admins can make a message an alert and start the same routine on an answer.
  Open the alert on the phone that received it and answer before the time shown. A sent message does not tell
  you whether someone opened it. If you lose the connection while answering, use Send again on that phone.
  In Home settings you can set quiet hours and choose which outside inputs can count towards your presence.
  Turning sharing back on after stopping it requires a fresh yes for each input.
- From Home 2.28, switching a routine on (owners and admins) first shows every step it sends, in order and under
  the choices it depends on, what Home checks for each, and why a step can't run as written; it also shows each
  routine that switches on with it. Switch on approves exactly what was shown. If something changed meanwhile, Home
  refuses, nothing changes, and the review reads it again. Switching off still acts at once. The editors show what a
  draft would send above Save, and Save waits until Home would accept it. A routine's page shows its approval and
  offers Approve again when its terms changed. On Routines, open **What Bring in left with Home Assistant**
  to see which calls still need Home Assistant and which motion lights need attention.
- On Home 2.21, owners and admins can open Routines to make reusable templates and helpers, including
  timers and weekly schedules; Templates and helpers, beside New routine, goes straight to them. Check a routine to see what would change and who could get a message.
  A check sends nothing. A routine made from a template starts off. Review the devices before switching
  it on. An undo is available for 30 minutes while the saved change still stands. Only the owner can
  choose which routines hear an event and which fields they can read.
- From Home 2.29 a helper can also be a counter (a whole number counted up, down, reset or set by hand, between its
  own lowest and highest) or a number without a unit, and routines can test and set both. Under the helpers,
  **Helpers from Bring in** says what the last Bring in did with each helper it found, those that need someone first:
  why one wasn't made or can't be used, and what keeps its routines on Home Assistant. Change opens the helper to
  fix it. Owners and admins see it; it never shows what a text helper holds or a Home Assistant id.
- Owners and admins make and change routines themselves: New routine on Routines, or Edit on one (its row or
  its page). The editor has When, Only if, Do and an optional Undo later; values are picked by room, and the Home box's
  own sentence shows as they change. Save keeps it; a new one starts off until they switch it on. The Home box's own
  programs (the energy manager, floor heating) can't be changed there.
- From Home 2.64, open Routines on the web or Automations on the phone as the owner. **Turn on suggestions**
  lets the box look at up to a week of activity from that point on. Only the owner can see these suggestions.
  Check the days, conflicts and missing readings in the replay. For a new light schedule, choose **Review routine**
  and **Save turned off**. Switch it on separately when ready. Turning off suggestions leaves saved routines alone.
  On a Home box from Home 2.8 a routine can also start when the home mode changes or someone arrives or leaves,
  check the home mode or who is home, switch the home mode and send a message to everyone or chosen people; its page
  says whether each message reached a phone and why not.
- From Home 2.54, owners and admins can start a routine with any button Home knows: choose **Someone uses a button**,
  then pick it by room or tap **Push the button now** and push it. Home listens for a minute, and the button still does
  what it always does. The step **Switch a room off** turns off the room's lights, also ones added later, or the lights
  and chosen devices. **What goes off with this room**, on the room's page or in that step, leaves a light out or lets a
  plug go too; heating, doors and essential devices never go. A button's own page shows what it does, makes a
  routine with it and renames it.
- From Home 2.13, try a sentence on a blank New routine page, for example “When the last person leaves, turn off
  the hall lights and switch to Away, unless we have guests.” Use the room's exact name. Preview lists the switches
  and what happens with Guests on. Use draft opens the ordinary fields. Review, save, then switch it on separately.
  Only people who share presence can trigger arrivals. To know everyone has left, Home needs everyone on the box
  to share presence and to have reported Away in the last 12 hours. Check the box's own confirmation on older versions.
  The app reads the sentence locally in English or Dutch. If a lamp lacks
  a current, writable switch or someone changed it during review, check the room and start a fresh review.
- On a new Home box, Get your home going (Rooms, for the person's own screen) follows one lamp the person can switch:
  its room, a switch the lamp itself confirmed and a routine that sets that lamp and is on. Another device in a room,
  another device's switch or a routine about something else ticks nothing. A routine for the lamp that is saved but
  off keeps the step open with Open routine, to switch it on. A lamp Home only watches says it can't be switched here.
- Copy to another room (a routine's page, owners and admins, from Home 2.20) saves the copy switched off, then reads
  it back from the Home box and says what it controls in the new room. If Home holds something other than the review
  (another control, the original room, or switched on), it says so: Undo it and check the choices again.
- Home modes and who's home (from Home 2.8), on Rooms after the rooms: the mode (Home, Away, Night or Holiday) with since
  when and who or what set it, changed with one tap by anyone in the home, and a Guests staying switch that tells
  routines someone is there. Who's home lists the people who share it (Home, Away or Not known yet, and since when).
  Nobody shares until they turn on “Share whether I'm home” themselves; nobody can turn it on for someone else, and
  turning it off forgets it at once. This only reports Home or Away. Once sharing, the person can
  tap “I'm home” or “I'm away”, and in the Whombat Home app turn on “Use this phone's location”: the phone watches a circle around
  the home (150 m unless they pick 100 m to 1 km) and tells the home only Home or Away when they arrive or leave. It needs
  location “Always” and the home's location in Settings (an admin sets it).
- The Who's home card on a dashboard first says who is home, with a small portrait each, then one row for everybody else
  with where they are. Since when someone is home is in their details.
- In People, tap a portrait for details. If a live location is available, choose Show map once on this device for this
  home. The map follows the latest pin and shows its age and accuracy. Hide map stops loading map images without
  changing who can see the location. Places lets an admin add a shared place by address, map or current position.
  The settings button on the card (What your household sees) lets each resident choose The place I'm at, Only home or
  away, or Nothing. Only one phone reports named places. Photo, phone and visits holds the photo and the phone's name.
  Only you can see your optional visits for up to seven days or a box restart.
  Routines can watch arrivals and departures at these places. Missing reports never count as a last departure.
- Almost home (from Home 2.51): with “When I'm almost home” on, the card shows which saved place someone left and, from
  halfway, about when they'll be home. The phone works it out from the first half and earlier trips and sends only the
  minutes. Nobody types anything in. It works from about 1.5 to 100 km. No time shows until halfway, without location
  “Always”, or when the person left somewhere that isn't a saved place. It never sets anyone to Home and starts no routine.
  Opening a map sends the pin to the map provider. A battery level appears only for fresh readings shared with the
  household, on the card only when it is low.
- Scenes: buttons on a room's page and, for the whole home, on Rooms; pressing one sets its devices, not while control
  is paused. When it couldn't set everything (Home refused some of it, such as a door or gate a scene from Home
  Assistant never opens, or some of it didn't report back) the line under the buttons, or on a dashboard a note, names
  what Home didn't set and what didn't report back. A value a routine set says so, with its name; the Home box's own doing says “Home”.
  Owners and admins make one with New scene on the Scenes card (pick values, or “Use how the room is now”), and change
  or delete one after pressing Edit scenes.
- Favourites (from Home 2.8): each person keeps their own, up to 24 lights, switches, blinds, thermostats and scenes,
  as tiles at the top of Home on the web and the phone. One tap switches a light or switch, opens or closes a blind or
  applies a scene; a thermostat or a reading opens its device. Edit moves, removes and adds them (Add lists the scenes
  and the devices). “All lights off” switches off every light at home (it asks once first), on a floor (beside the
  floor's name) or in a room (on its page), and says how many went off and how many didn't answer.
- Wall screen (from Home 2.8, on the web): Home → Wall screen opens `/homebox/<key>/wall`, full screen and dark for a
  tablet on the wall: the time, the home mode, the person's favourites, the scenes and All lights off, with big
  buttons, keeping the screen awake where the browser allows. Set one up by joining the Home box on the tablet with an
  invite (a member is enough), signing in once, opening Wall screen and adding it to the home screen. From Home 2.13 it
  shows only the lights and blinds Home shares with screens instead: Light 1, Blind 1 and the like, when Home was read,
  and nothing of who is home or why; once that shared view runs out it says to open Home to refresh.
- Its own Link (the owner's, in the Home box's Settings under Link & accounts on the web): on, the Home box connects to Whombat's relay
  itself and gets its own address, so phones and browsers reach it from anywhere. It counts as one of the boxes on the
  owner's Whombat Link subscription (€4 a month covers up to 3 boxes, €1.50 a month for each one more). A Home box gets
  its updates, clock sync and optional nightly Link Backups while its own Link is on.
- To get signed updates at home without Link, open the Home box’s Settings and turn on **Updates without Link**.
  Only the owner sees it, on Home API 2.10 or later with a download site configured. It starts off. Turning it on
  leaves remote access off. Check the clock if an offline box refuses a release.
- In Manage your boxes, a Home owner sees the last backup and whether an update went back. After two days
  without a fresh copy, All Whombats’ Inbox shows the late backup. Open it for that Home’s Settings.
- From Home 2.64 the owner can open Settings → Updates & backups → Restore test. Check both the last attempt
  and the date of the backup that passed. Home retrieves and restores a separate copy without contacting devices.
  A newer upload can still be waiting for its test. Keep the recovery code safe even after a test passes.
- For Home 2.10 or later, owners can open Settings → Updates & backups → Save a recovery kit on the web. Enter the code there
  and use a linked passkey that supports encryption. Keep the file somewhere safe outside the box and keep
  the written code. The kit and backup are separate files. To restore, connect the backup location,
  select a copy, then use the code or open the kit with the same passkey. In a browser, use the same passkey
  site you used to save it. The Whombat Home app accepts both sites. Check the names and fingerprints before moving
  to another Home. Control stays paused after a restore. Turn off the old box before resuming on the new one.
  Never ask for a recovery code in chat.
- The Whombat Home app's widget (Android; on iPhone once the app's shared storage is switched on): the person's
  favourites on the Home box they opened last (four, or eight on a big widget) with their states, and All lights off.
  A tap opens the app and does it at once (a light switches to the other side of what the tile shows, a scene is set);
  a number or a colour only opens Home. It shows what the app saw last, so it is up to date after Home was open. It
  needs Home 2.8; an older Home box gets no widget. Empty → open the Home box in the app once. From Home 2.13 it shows
  the lights Home shares with screens instead, with plain labels and when Home was read; a tap only opens the app, and
  after the shared view runs out it says “Open Home to refresh.” On iPhone the widget is off for now; the app works the
  same without it.
- The owner can pause all control at once: the Control switch under Settings → Device control on the web. While it is off,
  every Home page starts with “Control is paused”, says who paused it, and every control is greyed.
  Restoring a Home backup pauses control even when the backup was made with control on. Check that the
  previous box has stopped controlling the devices before the owner turns Control back on.
- Phone messages (from Home 2.8, everyone's own, in the Home box's Settings): turn them on for this phone or browser,
  see your phones and browsers there with Remove, and choose what you hear about (routines' messages, device
  problems, problems with the Home box, urgent ones right away). The phone turns them on by itself where it is allowed
  to notify; a browser only when you switch it on. An owner can still get security alerts after a Link subscription ends.
  Turning Link off on the Home box stops all phone messages. Tapping
  one opens the routine, the device or Settings it is about. From Home API 2.59 **Test this phone** (or this browser)
  sends one message there and nowhere else; only the person can say whether it rang. Join requests, remote help and Link Backup
  warnings go only to registered owners with box alerts on. Open the box to read the details.
- Remote help (from Home 2.7, the owner's, in the Home box's Settings): as on a Whombat, the owner lets the Whombat
  Team in for an hour, a day or a week, to Look or to Look and fix, and confirms with their passkey (or in a dialog
  when they have none on that device). A Home box always shows a help code, which the person gives support. Support
  reaches it only through its own Link, so while that is off the card says “Turn on its own Link first: support
  reaches your Whombat Home through it.” and offers no Turn on. What support did is listed under it, with each visit's
  command line.
- In Settings → Connectors, owners and admins can open a brand, then a device. Needs attention lists
  problems. Check the room, battery, recent Wi-Fi signal and readings where available. Controls operate
  real equipment. Used by shows links, Technical details includes the last reported address and signal
  when available, and Manage device offers naming and room changes. Refresh reads what Home knows.
- To check compatibility or add equipment, open Settings → Connectors as an owner or admin.
  Choose Add connector if Home shows installed brands. An empty home opens the catalogue directly.
  Search by maker or technology. Check the model, required bridge and supported features before
  recommending a purchase. Support for a family alone cannot confirm a particular model.
  If several bridges appear, ask which to use. For Philips Hue, approve pairing in Home and press
  the button on that bridge. Home saves the bridge and its devices once paired. Skipping the room
  choices leaves it connected. A KNX interface still needs the addresses of what it serves.
  Never ask for a project file, password or pairing code in Chat. Use the form in Home.
- KNX devices (from Home 2.53, owners and admins): Settings → Connectors → KNX, then Add a device. Choose what it
  is: a light, plug, blind, thermostat, floor valve, sensor or wall button. “Set by” is the address the wall button
  sends to; “Reports on” is the one the device answers on, which ETS often calls status or feedback. There are
  three ways to an address: type it, choose it by name from an ETS project (it stays on that device), or press Use
  it now and use the device or button while Home listens for two minutes. A new device only listens. Use it once so
  Home sees it change, choose Check again, then Review control and Turn on control. A blind that doesn’t report its
  position can be moved, but Home can’t check that it did. Two devices may share an address when they do the same
  thing; the review says so. Home sets such an address through one of them, and the other only listens. A changed
  address must be checked again. For a gate, garage door or lock, add its relay and contact there and set it up under
  Doors and gates (from Home 2.55; before that, don’t add one). When Push the button now hears a KNX button Home
  doesn’t know, Add this button opens this form filled in.
  A Home box before 2.53 sets up KNX lights only.
- Cameras, players, brokers and ESPHome (from Home 2.60, the owner alone, on the home network or the box’s own Link):
  Settings → Connectors → Add connector → Cameras & media, or MQTT or ESPHome. It takes UniFi Protect, Frigate, HEOS
  speakers, AV receivers, PJLink projectors, a screen on a switch or motor, MQTT brokers and ESPHome devices. Other
  ONVIF cameras show only on a box that offers them. First Home says who answers and the owner checks it. Only then does
  the login go to that device. Nobody sees pictures until the owner gives access, and a player starts at Ask me.
  Nobody can read a saved login back; Change login sets a new one. Never ask for a login, key or fingerprint in Chat.
  An MQTT broker without encryption asks for “I understand”: others at home can read the login and the messages. If it
  does ask for a login, lights, plugs and blinds can be allowed later. A broker without a login never gets past Ask me.
  Neither is ever used for the alarm, locks or gates. After a backup is restored these wait at the top of Connectors
  until the owner presses Use again. Removing or changing one can be undone for 30 minutes.
- Add by address (from Home 2.61, the owner or an admin): Settings → Connectors → Add connector, for equipment that
  doesn’t announce itself, such as a NIBE heat pump, a SolarEdge inverter, Orcon ventilation or Motion Blinds. The page
  says what to turn on first. Home then looks at that one address, which can take up to a minute and a half, and saves
  nothing until the person says yes. When a device can’t say its own name, compare the readings with what it shows.
  Several devices can sit behind one gateway: start again with the same address and the other device number. Home may
  need its own Link to fetch the connector. Got a new address? Open the device in Connectors → Technical details →
  Change address; its name, room, history and routines stay. Never ask for a key in Chat.
- Weather (from Home 2.60, the owner): Settings → Weather. Choose your own outdoor sensors, switch on Area forecast,
  enter your solar panels and say what may use it. Home fetches the forecast of a whole square and never says where in it
  the home is: one by one degree in the Netherlands, Germany and around, hour by hour, and five by five degrees
  elsewhere in Europe. Outside Europe there is no area forecast yet; own sensors work everywhere. The page shows the
  square. The forecast needs the home’s place in Settings first. Climate uses your own sensors only.
- What can start a routine (from Home 2.60, the owner): Routines → What can start a routine. Add a calendar (one on a
  dashboard, an .ics file, or a file on a server at home), a message from another device (a webhook), an MQTT message or
  a camera. For a calendar with a login, Home first says who answers there, and warns when the login would go without
  encryption; the login goes out only after the owner agrees. Of a calendar file Home gets the times only, and the file has to be added again before it runs out. A
  webhook works on the home network only and shows its key once; lost means Make a new key. Nothing may start with a new
  one until the owner chooses that under it. For a button or remote, use the button itself in the routine. On People the
  owner can let a router or keypad say when someone is home; it counts only after that person says yes in their own app.
- Only when the price is below (from Home 2.60): in a routine, add a condition under Only if, choose A value and then
  one of the electricity prices. The owner enters the limit in € per kWh, below zero too. It is only a condition, so give
  the routine its own start, such as a time. It never holds until Use contract prices for control is on in Energy.
- Teach Home (Home API 2.11). In the Connectors catalogue → Learning devices, only the home owner can turn on Let Home learn
  devices and sign in to Claude with their subscription or an Anthropic API key. The owner and home admins
  can then choose Teach Home beside a device in Found on your network. Before every attempt they agree to send
  the device’s readings to Claude. The owner can stop any attempt, an admin only their own. Members cannot teach.
  Learning only reads. When it finishes, review the readings and choose Start reading to add the device.
  If Claude is unavailable, check the sign-in and the plan. Home checks Claude against its signed Home update
  before running it. If the file does not match, check for a Home update. There is no separate Claude update.
  Never ask for a code or API key in chat. The owner enters it in Home.
  On Home 2.21 an owner who knows the matching Home Assistant integration can name it when teaching a
  device. If a device Home learned stops working after an update, open the Connectors catalogue → Learning devices.
  Review the proposed repair and its permissions, or restore a version that worked. Check fresh readings
  before trying a control. Only the owner can apply a repair or restore a version.
- Migrate from Home Assistant on Home 2.23 or later, on Home's web pages and in the Whombat Home app alike (owners and admins only):
  three steps, Connect, Bring in and Take over. Connect takes the address and a long-lived administrator
  access token directly. If the person asks to pick one their Whombats reach, the website checks the connections
  on their own Whombats. The Whombat Home app opens that choice on app.whombat.com and checks the Home box’s
  progress on return. The Whombat that reaches it makes the Home box a token of its own there, named “Whombat Home · ” and the
  home's name, and changes nothing else in Home Assistant; when that Whombat also reaches Home Assistant's
  configuration folder, Home reads it too. Otherwise the owner or admin can choose “Add the folder as a zip”
  on Bring in. Choose a zip of Home Assistant's configuration folder, not a backup archive. It goes directly to
  the Home box. Never ask for the file in chat. Check the preview before pressing Bring in. It shows what comes in (rooms by floor, devices, the routines
  Home makes from Home Assistant's automations, off until Take over, and scenes as buttons in their rooms) and what
  stays in Home Assistant; then a page of Home's guesses, each counting as right unless someone changes it (Change).
  A person without favourites gets the lights and scenes of their Home Assistant start page; favourites someone already
  had stay. From Bring in until Take over Home only reads the devices and Home Assistant keeps running the home.
  Take over is one button: Home takes control (the owner's alone; an admin sees that only the owner can), then each
  room's routines, then the energy manager, one row each. A row that needs a look says why and has Try again; it
  doesn't undo the others, and the button then takes over the rest. Afterwards each room has Hand back, and Hand back
  everything asks once. What still needs Home Assistant lists what it still runs and the devices only it reaches;
  where Home's AI is set up it can suggest Home routines for them (nothing changes until someone accepts; Accept all
  safe takes only the safe ones, and a safety rule is the owner's to accept). Bring in again adds what's new. Start
  over, the owner's, removes everything brought in for everyone and starts again at Connect; while Home runs the home
  it hands everything back first. Nothing is ever deleted in Home Assistant. Later keeps the person's place. A Home box
  below 2.23 says it updates itself first.
- From Home 2.46, Take over asks Home Assistant once to stop the matching automations or switches.
  If Home Assistant refuses, cannot find one or does not reply, Home leaves the affected routine or group
  off. Other routines keep running. Check which copy is on and whether Home Assistant is reachable.
  Try again once that is resolved. Home does not retry in the background.
- Only the owner can choose **Take over anyway** after seeing the warning that Home Assistant may
  still run the same routine. Both copies could then act. An older app can only retry. Accepting an
  unmatched check is a separate choice. An unreviewed suggestion or a deleted part can also hold up
  a routine. Read that routine's note before advising the owner.
- Hand back stops Home's routines and waits for outstanding commands before asking Home Assistant
  to restart what it ran before. If Home says it is busy, leave the other copy off and retry Hand back later.
- When asked whether it's safe to turn Home Assistant off, check What still needs Home Assistant. An old reading
  doesn't prove that a device works without it. Check which controller actually writes to each device before
  saying the home works independently.
- From Home 2.24 owners and admins can switch **What still needs Home Assistant** to **Automations**: each Home
  Assistant automation once, how far it got (Found, Draft ready, Accepted, Proven, On Home alone), why it isn't
  further, what it does and the next step. The score counts only automations on Home alone; one that still goes
  through Home Assistant never counts. After a change the list before keeps its own score beside the new one.
- Only the owner chooses the essential tasks, adds one Bring in missed and accepts a changed automation. They do it
  on the home network or the Home box's own Link, with a list read in the last two minutes, so through a Whombat it
  only shows. An added task starts essential and not tested. Accepting a change starts its trials again. Nothing on
  that page switches an automation or a device. If Home didn't answer, Try again won't save it twice.
- From Home 2.25 the owner opens **Channels and local devices** from Devices (or from Find devices for MQTT and
  ESPHome). **Channels** shows what stands behind each value: its protocol, who switches it and how fresh it is. When
  two devices claim the same output, such as one lamp found twice, the owner chooses which one switches it, or revokes
  that choice; routines that depend on it wait until then, with a next step. **MQTT and ESPHome** adds devices from
  the home's own broker or encrypted ESPHome nodes: each shows what Home can't use, and an addition only reads unless
  the owner ticks Ask me. It also removes devices, changes or revokes a node's key by name, and revokes a broker
  connection. Every change shows a preview with what it touches and the room it leaves; one over the limit can't be
  confirmed. Only the owner sees this, on the home network or the Home box's own Link, never through a Whombat. Keys,
  addresses and topics never show. If Home didn't answer, Try again won't save it twice.
- From Home 2.26 the owner sees **Groups** on Routines, beside Templates and helpers: Home Assistant's groups,
  sensor groups and the areas Bring in used, and groups the owner made from lights, switches and other outputs. Each
  says what changed since the owner last looked, what Home writes through it and what waits for a review. A member
  that joined is never written through the group until the owner reviews the change. An unknown or missing reading
  stays unknown. Each change (approve, make, change, remove) shows a preview first: every member before and after,
  the writes gained or lost, and every routine it holds. A held routine writes nothing new until someone checks
  it. Only the owner can see or change groups, on the home network or the Home box's own Link, with a list read in
  the last two minutes. An admin, a member, a shared screen and the assistant can't see or change them, so send the
  person to Groups instead of answering about them. If Home didn't answer, Try again won't save it twice.
- From Home 2.27 owners and admins can switch **What still needs Home Assistant** to **Entries**: Home Assistant's
  entries by what each needs (readings, events, writes, freshness). The score counts an entry only once everything it
  needs is proven on Home alone, and needs 95 % rounded up. A list that wasn't read whole has no percentage. What Home
  can't support is kept apart: hardware, accounts, kinds of value, Home Assistant alone. Only the owner, on the home
  network or the Home box's own Link, opens each entry and takes changed entries into the fixed list, after a preview.
- From Home 2.27 a person can let their phone share its battery level and whether it's charging, in Settings → This phone →
  **Phone battery**, only from the Home app on that phone. They choose what, who sees it (only them or everyone in the
  home) and for 1, 7, 30 or 90 days; nothing is picked for them, and Stop ends it at once. The phone measures only while
  the app is open, never in the background, and never shares where it is or its network.
- From Home 2.29 an opened group also has **Send a command**: the owner picks one of its actions and the exact
  value (on or off, a brightness, a temperature), sees what each member gets and which members are left out and why,
  and only then sends it. Home sends it once and shows how each member went; Check again shows members that report
  later. If Home didn't answer, Try again sends the same command, so nothing goes twice. **Make routine steps**
  turns the command into one ordinary step per member in a new routine; a member that joins the group later isn't
  in those steps. **Compare a routine** says whether a routine's steps still match the group; comparing
  changes nothing. Only the owner sees these, on the home network or the Home box's own Link.

- In a routine, review the actions in order before saving or switching on. Check every possible branch and
  linked scene, even if the preview didn't take that path. An owner or admin can compare lighting routines and
  review a replacement for a missing light or sensor. When copying a routine, check the room and its new targets.
- In Settings, a person can choose quiet hours for alerts and decide whether a presence input may count them
  as home. Accepting an alert for delivery doesn't mean it reached the phone. A reply can expire.
- Home shows camera events under **Around the house**. A doorbell ring doesn't give picture access. The owner
  chooses a person, a camera and a time limit in Settings → **Camera access**. A snapshot needs that person's
  permission and the home network or the box's own Link. From Home 2.41, a camera that
  offers live view can show it in the app on the home network with a stream grant. A snapshot grant alone
  won’t open live view. A shared screen can’t show either picture.
- **Climate, water and charging** on Home runs on simulated equipment. The owner can try a draft,
  save it switched off, start the reviewed rehearsal and give a member specific controls for a limited time.
  Members see idle watering zones by name. Their controls disappear when the grant ends or the setup
  changes. The box checks the grant again on use. Anyone can stop all watering. Reviewing a charging request
  doesn't make a payment or start a charger.
  From Home 2.43 the owner can choose what a watering zone's switch measures. Choose water flow for
  a flow switch and valve position for a switch that detects an open valve. On a pumped supply the
  rehearsal checks the valve before it starts the pump and looks for flow afterwards.
- From Home 2.57 **Climate** opens with the rooms: how warm each is, what it goes to and what Home *would* do. It still only
  rehearses, so the heating keeps working as it did; never tell someone that Home heats or cools a room. **Change** makes a
  room warmer or cooler in the rehearsal for a while; a room with a thermostat is set there. **Heating or cooling** shows
  which way a floor runs and, when it changes over, the step it is at and why it waits.
- From Home 2.58 **Water** opens with **Stop all watering** (anyone, from anywhere, one press), then **Next watering** and
  **Garden**. “Stays open if Home or the network fails” means that valve has no limit of its own.
- **Checks on your equipment**: an owner or admin at home opens a valve or switches a pump by hand while Home watches and
  keeps the result. Home moves nothing for it. **Real equipment** says what stands in the way. Whombat hasn't released real
  use yet; nobody in a home can change that, so don't suggest that finishing the checks switches it on.
- To set up either: Setup → **Start from what Home found**, check each room, valve and sensor, then **Check draft** and save.
  Everything is chosen by name; **Fine settings** can stay as they are.
- **Alarm** is a disconnected rehearsal. A lock or gate request is recorded and held back. No alarm request
  sounds a siren or alerts anyone. Ask the owner to open Settings → **Alarm setup** on the home network or
  the box's own Link to add zones, locks and gates. A gate needs a safety beam. Give each person release
  rights separately. A save starts switched off. Even the owner
  needs separate rights to disarm. If the status is old, read it again before asking for anything.
  From Home API 2.59 the setup has **Steps to a real alarm**: eight steps, one at a time. The review and this version of
  Home have no button, so the alarm still only rehearses: never say or suggest that it protects the home. It uses the
  home's own locks and gates, which it checks but never moves. A person sets their own six to eight digit code on their
  own phone, for a shared tablet; never ask for a code or repeat one. There is no **Panic** button while the alarm only
  rehearses, as it would warn nobody; the setup says so. A routine can turn the alarm on in a mode the owner opened
  in the setup, never off, and never from who is home. A routine that starts from the alarm, or looks at it, doesn't run
  while the alarm only rehearses; its history says that it would have. Leaving a zone out takes what turning the alarm off
  takes: a passkey, or the person's own code on a shared tablet at home. Away from home that tablet asks for the passkey
  too. Opening a lock or gate on it takes the code as well; locking or closing one doesn't. Five wrong codes lock codes on that tablet for a while,
  not anyone's own phone. After the siren the alarm guards on until a person turns it off. The assistant never turns the alarm on or off, or uses panic.
- **Safety** (Home API 2.59) sends a message when a smoke, heat, carbon monoxide, gas or water detector goes off, also
  without an alarm and in quiet hours. Home watches every detector it recognises from the start and warns the owners and
  admins; nobody has to set it up first. In Settings → Security → **Safety** they check that and **Keep it like this**, or
  choose the detectors and who is warned: everyone, the owners and admins, or some people. They test each one there too. “Not
  heard from yet” means the detector never said anything: press its own button once. A test sends its message only to who
  asked, unless the detector keeps going for two minutes. **I know** stops the repeats and nothing else. A detector under Needs a look isn't watching or soon won't be:
  check its battery. “Others on your network could fake or block this warning” means that detector works without
  protection; it can still be used beside certified ones. Where a routine already warns for a detector, the page names
  it: the person switches that off themselves. Messages need the box's own Link and a phone set up for them. Home
  replaces no certified detector.
  When someone says a detector goes off now, first say what to do: with smoke, gas or carbon monoxide everyone goes
  outside and calls the emergency number there. Never say that it is a false alarm. The assistant can't silence or test one.
- On Home, open **Players and screens** to see what the player can do. If a press gets no answer, check the
  equipment before pressing again. The app won't repeat it. Owners and admins can review a routine's player
  actions, grant them for a chosen time on the home network or the box's own Link, and revoke them anywhere.
  From Home 2.40, a scene can have player actions too. Review and grant those for the scene itself. A
  room scene can use only players in that room. A shared screen can still set the lights, but it skips
  player actions. Check each result before trying again.
- From Home 2.37 **Routines** shows when a routine would send too many commands together.
  Home refuses that run before sending anything. An owner or admin can switch the routine off,
  remove steps or add a wait, then review the change before switching it on.
- On Home 2.36, owners and admins can open **Flows** and **Scripts** on Routines. Try a flow to see
  what would happen without sending anything. Review its effects, save it switched off and turn it on
  separately. Changing a script leaves saved flows on the copy they used. Edit each flow to use the new
  version and review its effects again. Only the person who saved can undo, for up to 30 minutes.
- Only the owner sees **Online accounts** in Settings, on the home network or the box's own Link. Adding
  an account doesn't start reading or controlling an appliance. The standard box keeps provider access off.
  If a configured box offers sign-in, use the owner's app on the home network. Enter the short code on
  the provider's page, then check in Home. Never ask for the code, a password or a token. During a move,
  owners and admins can review maintenance jobs and what each step does. Only the owner can confirm one.
  A confirmation doesn't prove a backup succeeded or that the home can run independently.

## The Whombat Home app

- Whombat Home is its own phone app, for Android and iPhone, beside the Whombat app. It needs no Whombat, no assistant
  and no account: at home it reaches the Home box on the Wi-Fi, also without the internet. Away from home it needs the
  Home box's own Link. The download page, app.whombat.com/mobile (for Home app.whombat.com/mobile?app=home), says how
  to get each app. If Home has no Production download yet, the page can offer a Beta version. Explain that it’s a
  test version and the person can also use the web. Installing a Beta leaves the update channel alone. The Android
  app follows Beta when the owner or an admin opens a home on Beta. Otherwise it checks for regular releases.
  For a newer test version, check the download page while it still offers Beta.
- Until the iPhone app is out, an iPhone opens app.whombat.com/homebox in Safari and adds it to the Home Screen. Setting
  up a home without Link, joining with the letters, the owner's recovery code and “Use this phone's location” need the
  app, so for now they work only on Android.
- Ways in on a new phone: “Sign in with your passkey” (the same passkey as for Whombats), an invite the owner made for
  that person, the owner's recovery code with the six letters at home (“I’m the owner and have the recovery code”), or,
  only for someone new to the home, the letters on the Home box's screen with the owner's yes.
- The phone can ask for notifications for alerts, camera access to scan a code or take a profile photo,
  the local network to reach the Home box and location to add a pin or report Home or Away. Picking a photo
  doesn’t grant library access. Tapping the microphone in Ask Home can ask for permission to record.
  Declining it leaves typing and the usual controls available.
- One account and one Whombat Link subscription cover Whombats and homes together (app.whombat.com/account). The
  iPhone app sells nothing and names no price.

### Moving from the Whombat app

Homes no longer open in the Whombat phone app. Nothing was moved or deleted: the home, its people, rooms, routines,
dashboards and favourites stay on the Home box, and the Whombat app keeps its own data. The Whombat Home app makes a
new key of its own; the apps never pass keys or sign-ins to each other.

1. Install Whombat Home and open it.
2. “Sign in with your passkey”. That opens the home as the same person, with their role, dashboards and favourites.
3. Without a passkey, ask the owner for an invite for the existing person. An owner can make a new invite for
   themselves in People on any phone or browser that still opens the home.
4. An owner who has lost access can use “I’m the owner and have the recovery code” under Add a Whombat Home.
   On the same Wi-Fi as the box, enter the six letters and the private recovery code in the app. Never ask for
   that code in chat. If there is no way back in, offer to tell the Whombat Team (`report_to_whombat_team`).
   Never suggest resetting the home or joining with the letters alone.
5. Allow notifications. Who's home needs the location set up again: if the phone told the home when the person
   arrives or leaves, turn on “Use this phone's location” in Whombat Home (location “Always”). Turn Phone battery on
   again if they used it. The home widget is Whombat Home's now: add it again on Android; there is no iPhone widget yet.
6. Until it is removed, the Whombat app's old entry keeps getting the home's alerts. First check that an alert arrives
   in Whombat Home. Then, in Settings → Phones & browsers, remove only the entry that shows
   Whombat app and this phone's name (Remove, then Stop messages). That stops only its alerts: ways in, other phones
   and the Whombat app's own notifications stay. Never remove every Whombat entry: two phones can have the same name,
   and another phone may get its only alerts there. An older Home box may not show the app: leave the entries until
   it has updated.

## Ask Home on your own network

- Open Ask Home on a personal Home screen. Type a question such as “Which lights are on?” or tap to talk.
  Speak in English or Dutch for up to 15 seconds. Check names and numbers in what Home heard. Edit and send
  the question. If several devices match, pick one. You can follow up about the same device or start over.
  To correct a request, name the right room or device. Check the revised request before confirming any change.
- Try “Why did the bedroom lights turn on at 3 AM?” or “Waarom ging het licht in de slaapkamer om 03:00 aan?”
  Include today or yesterday to narrow the results. Home checks up to a week of recent requests. If Home
  can confirm the routine and the lamp's reply, the owner can say “Make sure that never happens again”.
  Check how many starts a daily quiet hour would prevent, including other days. Confirm the change and
  check together or save just the check. Ask for “Saved checks” to rerun or remove one. A quiet result
  covers only that routine at that moment. Ask about the cheapest electricity supplier to open the
  contract comparison and enter the actual offers.
- The Home box turns speech into text on your home network, even if the internet is down. It doesn’t save the
  recording. A remote connection alone can’t carry audio. If the browser blocks a direct connection to the
  paired box, type or use the Home phone app on Wi-Fi. You don’t need a Whombat or a Chat subscription.
- On a personal web screen, ask everyone in the room before turning on Room microphone. For one minute it
  sends short clips of speech to the Home box to check for “Hey Home” in English or “Hé computer” in Dutch. Say the phrase and
  request together. If Home misses the phrase, tap to talk or type. Leaving the tab stops it. Check the draft and tap to send. A change still needs a
  separate confirmation. A new routine starts off. Check its times and exceptions before enabling it.
- Owners can open Home Doctor in Rooms. Read the cause as a possibility and check which devices
  and routines the repair might affect. A gap in readings can leave recovery unconfirmed.
- Energy plan shows a forecast and an alternative cost. Check its date and whether it covers the whole period.
  To see what actually happened, check the device or its activity. Home gives advice by default. The owner
  can confirm automatic scheduling when there is a complete, current forecast. Charging may stop and start
  more often and bills can rise. Switch back to advice on the same page. Equipment limits still apply.
  This choice never enables new equipment. Devices in rehearsal keep simulating their actions.
- When moving from Home Assistant, start with unfinished essential tasks and checks that block many routines.
  Keep Home Assistant running for anything that still depends on it. Imported routines and simulated matches
  alone never prove that equipment works independently.

## Asking a Whombat about Home

A Home owner or admin who also has their own Whombat can choose **Ask my Whombat** on Energy or a device,
ask on a connector’s own page, or choose **New with my Whombat** on Routines. Home works without any of this. In the Whombat Home app these continue on
app.whombat.com, where the person is signed in to both, and the whole review happens in that one browser tab.
In Settings → Your assistant, the Home app lists Whombats from the signed-in Link account and the saved
passkey list. Passkey sign-in shows available names automatically. On a phone that already had a list, tap
**Show names with my passkey** once to refresh the names without opening any Whombat or signing out.
Tap **Use** beside the Whombat you want and confirm with your passkey. Home checks that you
own it and have a private Chat there. If you see an address or a number, tap **Check** and connect with your
passkey to see the name. Then tap **Use** or **Choose another**. Checking alone leaves your choice unchanged.
You can also tap **Sign in to see names** and use email or a QR code to see the names on your Link account.
Where the app offers **Connect in the browser**, you can also connect
there and choose **Use** when it’s online. A new browser may ask for your passkey to open this home first.
Signing in to your account alone doesn’t give that browser access to the home.

The person can pick one Whombat for this home, choose each time or turn assistance off. A new choice allows
questions and routine drafts. Suggesting an immediate setting needs a separate opt-in. A switch of assistant
turns that option off again. Check the destination and the whole message before **Share and ask**. The private Chat keeps the message
and its AI provider receives it. Only the preview goes there. Never ask for a password, token or device address.

- Energy compares the selected period with the previous one. Cost is optional. A device shares its kind, maker and
  available health details. For “Why did my car stop charging last night?” ask them to open the charger and
  review the optional recent readings and decisions. Compare their times, distinguish commands from confirmed
  changes and say when the records do not explain why. These are snapshots. You have no live access.
- For a change the person picks one control in the app. Clarify what they want in this thread. You can suggest an
  on/off, open/closed or numeric value. A routine can set it at a local time, sunrise or sunset on chosen days.
- For a routine, use only the numbered controls the person shared. If they ask to switch off lights, lower the
  heating and arm the alarm when everyone leaves, check the last-person-out trigger and the desired temperature.
  Explain which steps are missing. The alarm is a rehearsal, and never turns on from who is home. Never claim full coverage
  when part of a home or a control is missing.
- On a connector’s page, the owner can ask their assistant right beside the step without leaving the page. Home’s
  own answers work right away (also offline and on the phone); a question to their assistant sends only the
  connector’s public name, the current step, the page’s own words, what Home found (in general terms) and why the
  last try failed — never an address, key, password, code, device name or picture. The assistant answers in a few
  short sentences right there, without posting a card or using tools, and follow-up questions stay in the same
  private Chat thread.
- **Review in Home** checks the suggestion in the same browser tab. Only the person can confirm a change.
  For a routine they read Home’s own description and choose **Save switched off**, then turn it on separately
  on Routines. You cannot see the outcome. Never say you operated a device or saved a routine.
- Review is good for one use for ten minutes. Closing the tab or reloading, losing access, pausing control or a
  change to the device can prevent review. Check Home before asking again if a response was lost.

## Where it is

- For a Home box with Link, use the eight letters at `app.whombat.com/homebox/add` or in Whombat Home on
  Android. For an offline box, choose Add a Whombat Home in the app on the same Wi-Fi.
- The Home box's own pages: the name menu → its row; People for invites, joins, roles and removing; Settings for its
  name, key, own Link, updates, Home Assistant migration and remote help.
- The move: Home's Rooms card, or the Home box's Settings (owners and admins): the Migrate from Home Assistant row
  (where the move stands, Open goes back in). While Home Assistant still runs automations Home brought in, Home →
  Routines shows how many, with Open into the move.
- Dashboards: Home's dashboard name opens the others and Manage dashboards; ⋯ in the app has Manage dashboards
  and Settings; the pencil edits the dashboard when the person may change it. Rooms and devices are under Rooms in the menu. Manage dashboards has New dashboard, and
  per row Make it my start, Open and ⋯ (Rename, Share with everyone or Only me, Delete).
- People: Waiting to join first (check the code, then “Yes, as member”, “Yes, as admin” or “No”), then You (your name,
  Rename, your ways in), Everyone (the owner changes a role from the menu beside a person), then Invites (Make an
  invite: for whom, lasting one to fourteen days, a week unless changed). A member or admin ends with Leave this home.

## When something seems wrong

- “This phone (or browser) isn’t one of your ways into … yet” → the Home box doesn't know this device. When the person's
  passkey already opens it, “Sign in with your passkey” there lets this device in. Otherwise make an invite for
  yourself in its People on a phone or browser it does know and open it on this one; a member asks the owner for an
  invite in their name. Trying again doesn't help. Joining with the letters (Add a box, the owner says yes) is only for
  someone new: it makes a new person, without the role, favourites and dashboards of the one they were.
- “Someone else changed this dashboard” → another person saved it first; theirs opens, so make the change again.
  “This dashboard got too big to save” → take out a page or some sections, then Done again.
- “Can't reach the Home box” → its own Link is off (or has no address yet), the phone isn't on the home network, or the
  Home box is off. The page keeps the last values and tries again by itself; Try again tries at once.
- “The invite has no address” → the owner switches on the Home box's own Link and makes a new invite, or the person uses
  it on the home network with the Whombat Home app.
- “It says waiting for the owner's yes” → the owner must approve the join in People within ten minutes; after that, join
  again.
- “I don't see the Home box in my menu” → the person hasn't claimed or joined it from this device, or their join is still
  waiting.
- “A routine didn't run” → its row's line on Routines says why (open its room first when the list is folded): what didn't hold (“the window was open”), that control was
  paused, or that a device didn't answer. A note under it says what keeps it from working (a device gone, Home doesn't
  know where the home is for the sun, Home Assistant didn't take its version back).
- “Home Assistant may still run this routine” → check the matching automation in Home Assistant and the
  connection, then try again. Home leaves its own copy off until the switch succeeds or the owner explicitly
  accepts the risk of both running.
- “It says it waits to take over” → Home's AI has a suggestion for that routine nobody accepted (accept or decline it
  on What still needs Home Assistant), or a routine made from the same Home Assistant automation was deleted. The owner can take it
  over anyway from the routine's page.
- “I get no messages from the Home box” → its own Link is off (Settings says so; the owner turns it on), the phone or
  browser is off in Phone messages, the kind of message is switched off there, or the phone's own settings block
  Whombat Home's notifications (Open settings). From Home API 2.59, try **Test this phone** there.
- “I get the home's alerts twice” or “in the Whombat app” → the Whombat app's old entry in Phone messages still gets
  them. Once an alert arrives in Whombat Home, remove only the entry that shows Whombat app and this phone's name. It
  takes away no way in.
- “Where are my automations?” → on Home → Routines, by room. A Home box older than Home 2.13 has them on a tab called
  Automations, and one older than 2.1 has none; update it.
- “A light keeps saying unknown” → its bridge, stick or connection was lost, or it hasn't reported since. A light that
  only reports changes stays known for as long as its connection holds, however long ago it changed.
- “I don't see Favourites, All lights off or Wall screen” → the Home box is older than Home 2.8; update it.
- “All lights off says some didn't answer” → those lights didn't report back in time; they may still go off. Hovering
  the line on the web names them. While control is paused, nothing is switched off and the line says who paused it.
- “I don't see the mode or Who's home” → the Home box is older than Home 2.8; update it.
- “My phone doesn't say when I'm home” → the person must share whether they're home, turn on “Use this phone's location”
  in the Whombat Home app and allow location “Always” (with precise location on). Without the home's location in Settings the phone can't
  tell; an admin sets it. On a locked iPhone the news can wait until the phone is unlocked and the app opens.
- “Good night left a light on” → open the room: Right now says which light, why (often the wall switch) and when
  routines take over again; Turn off there, or Resume to let routines decide. A light that says Waiting or Offline
  hasn't reported back; Check again reads it again without sending anything.
- “A light won't switch from Home” → control is paused (the card in Home says by whom; the owner turns Control back on
  in the Home box's Settings), the Home box can't be reached, or the row says “Doesn't answer” or “Not confirmed”: the
  device didn't report back.
- “Controls are greyed and it says Paused until you take over” (older apps: “Paused for Shadow”) → Home only reads
  since Bring in. Take over (or the Control switch, its first step) gives control to Home; until then Home Assistant
  runs the home.
- “Home Assistant won't connect during migration” → check the URL is reachable from the Home box on the home network and
  that the long-lived access token belongs to a Home Assistant administrator account.
- “My Home Assistant isn't in the list” → the list shows only Home Assistant connections on the person's own Whombats
  that app.whombat.com is signed in to (the Whombat Home app opens this step there), once those Whombats have taken the update. Connect Home Assistant in that Whombat's
  Connections and press Test again, or enter its address and a token yourself.
- “My Matter device won't add” → the message under the steps says why: the code was mistyped, the device wasn't
  found on the network, or still needs Bluetooth. Try Set up with this phone in the Home app on Wi-Fi.
  If another app already added the device, share it from there and use the fresh pairing code in Home.
- “Hue says press the button but nothing happens” → press the round button on top of the bridge within a minute of
  pressing Pair, then Try again.
- “Siri, Google or Alexa doesn't see a device” → Voice assistants is off in the Home box's Settings, or that device's
  own Voice assistants switch is off.
