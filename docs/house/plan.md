# Whombat House (plan)

Status: proposed 3 December 2026, revised after the council's second round. Its choices are recorded in
`docs/decisions/house.md` (HOU-01…) and, once accepted, in `DECISIONS.md`. The visual reference is
`docs/design-handoff/house/house.html` (a made-up household: Sam the owner, Anna, Mara, Tijn); its Step switch shows
what the first milestone builds (`#sam-1`) next to where House ends up (`#sam`).

## The goal

Whombat replaces Home Assistant fully. A household runs its house from Whombat: the owner, a partner and children,
on their phones, on the web and on wall screens. Home Assistant is a bridge while a house moves over, and it is
switched off at the end.

"Replace" means what a household uses, not all of Home Assistant:

- **Integrations.** Home Assistant ships about 1,560 built-in integrations. About 900 are device or hub integrations
  in use. Home Assistant's public numbers (about 594,000 homes): 129 device integrations are used by at least 1% of
  homes, 326 by at least 0.1%. Whombat builds what a real house uses first, then the open standards (Zigbee, Z-Wave,
  Matter), then what people ask for. There is no promise to build all 129.
- **The rest of a house.** Automations, scenes, schedules and small helpers; history and energy; who is home;
  camera stills; an alarm mode; the bridge to Apple Home; wall screens.

What makes it Whombat's: a house shown as rooms, not devices; each person's own row; plain words for why something is
on; setup by talking to Dusty; the few readings that matter per device instead of hundreds of entities.

## What people see

- **House appears once the owner sets up a house.** The owner sets it up from a Home Assistant, Victron or Protect
  connection's page, from Settings, or by asking Dusty; a house can start empty, with no source, on a box that will
  only run native integrations. Then House is a place:
  - on the web, right after the Inbox: Chat · Inbox · House · Servers · Connections · Automations · …;
  - on the owner's phone as a tab: Chat · Inbox · House · Automations · Settings, and after the Inbox in the Places
    sheet; Servers and Connections stay in the sheet;
  - for a member, on the phone and on the web: Chat · House · Settings.
  Without a house nothing changes. An app shows House only when it knows the House protocol and `house.status` says
  there is a house the person may see; it asks again when the app comes to the front and when the house tells it
  something changed.
- **One way to each thing.** Once a house exists, the Home Assistant connection page's Controls become a link to
  House (in the apps that know House; older apps keep their Controls). The connection itself stays in Connections.
- **The House page**, top to bottom:
  - one line: lights on, inside temperature, outside weather, and what needs a look (only for people with `alerts`);
  - **For you**: the person's own row of tiles (rooms, devices, scenes, a gate they may open). It starts from the
    rooms the owner gave them, at most eight tiles; they pin or remove tiles themselves;
  - an alert line when something needs someone (the freezer is warm), only for people with `alerts`;
  - **People**: Home, Away or Unknown, for people who share it, shown to people with `see`;
  - **Rooms** in the owner's groups, each tile a room with its temperature and lights;
  - **Doors and gates**, only for people with `doors`, each with a confirm;
  - **Technical** (owner, or a member with `technical`): heat pump, solar, battery, folded with More detail;
  - **House settings** (owner only): the sources, rooms and groups, devices to place or mark, members'
    permissions, Home Assistant users to people, room screens.
- **A room** opens a sheet: its lights with why each is on ("On since 17:48 · Lights on at sunset", "On since 18:20 ·
  Anna", or just "On since 17:48" when the cause isn't known), blinds, temperature.
- **Room screens belong to a room.** A kitchen screen shows the clock, weather, the shared family calendar, a
  driveway still, the kitchen's lights and blinds and safe scenes. No doors, locks, alarm, people or Dusty.

## Who may do what

The owner sets each member's house permissions; nobody else does (not admins). A member starts with none. Every
permission needs `see`; without `see` the member's apps get "no house" and show nothing of it.

| Permission | What it allows |
|---|---|
| `see` | The House place: rooms, their temperatures, which lights are on, People. |
| `use` | Everyday controls (the table below), room temperature within the owner's limits, Whombat scenes whose every action they may do. |
| `doors` | Seeing and opening locks, gates, garage doors, and the alarm mode, each with a confirm. |
| `cameras` | Camera stills. |
| `alerts` | The alert line, alert notes on tiles, and house alert pushes. |
| `technical` | Seeing the Technical section's devices. |

**Every capability has a rule**; what isn't listed is the owner's only.

| Capability | Who acts |
|---|---|
| `light`, `fan`, `media` | `use` |
| `cover` with class blind, shade, curtain, shutter, awning or window | `use` |
| `climate` | `use`, within the owner's limits |
| `switch` of class outlet, or marked everyday by the owner | `use` |
| `lock`, `alarm`; `cover` with class door, gate or garage; any switch, button or cover marked door | `doors` |
| `switch`, `button` or `cover` not classified yet | the owner, until the owner marks it everyday or door |
| `valve`, `siren`, settings (number, select, text), Home Assistant scenes and scripts | the owner |
| `camera` still | `cameras` |
| readings (`sensor`, `binary`, `energy`) | whoever may see the device |
| Victron and Protect controls | nobody through House in milestones 1–3 (read only) |

- **Classifying.** The bridge classifies by domain, device class and the door words Whombat already uses for Home
  Assistant (`HA_SENSITIVE_WORDS`: poort, deur, hek, gate, door, lock, garage…). A switch, button or cover whose name,
  entity id or room matches them is a door until the owner says otherwise. Setup lists the unclassified ones in one
  short step ("Everyday or a door?"); new ones that appear later wait in House settings, owner only.
- **Everything a member can't see is "not found"**, the same in reads, live frames, For you, images, and Dusty's
  house tools once they exist. Revoking a permission resets the member's open House views at once.
- **Someone tapping a light is that person acting**, not the assistant: no approval card. The tap is signed as them,
  or as the room screen it came from.
- **Each action is recorded before it is sent.** One commit checks the permission, uses up a confirm when there is
  one, and saves the action; the device call follows the commit; a second small commit saves what happened: done,
  failed, or not confirmed (no answer). Sending the same request again returns the same record and never sends twice;
  a gate pulse that wasn't confirmed is never sent again by itself.
- **Sensitive actions confirm on the box.** The first `house.act` on a `doors` capability answers with a one-time
  confirm, bound to the session, the action, the device and its source, good for a minute; the second call with it
  runs after the permission is checked again.
- **Home Assistant scenes and scripts are opaque**: only the owner runs them, never members, room screens or
  automations. Whombat's own scenes are checked action by action against the caller.
- **The connection's own limits hold.** House acts through the same path as a connection page's buttons, bound to
  the connection's target; a connection on Look only, or a Home Assistant tool set to Off, gives the house no
  controls of it.
- **Dusty in the house.**
  - The owner's Dusty keeps its Home Assistant tools; house tools come in milestone 3.
  - Once a house exists, a member's turn gets no tools of the house's source connections, reading or writing, and the
    connection tools refuse them in their handlers and in calls run later. Until milestone 3 Dusty knows nothing of
    the house in a member's turn.
  - From milestone 3 a member's turn gets house tools that check the member's own permissions; within them a change
    runs as the member's own tap, also in a capped turn. Members still never make automations.
- **Where you are is yours to share.** Each person turns sharing on in their own Settings, from the Whombat app:
  Home, Away or Unknown (no report for 12 hours, or the phone stopped allowing it), from a geofence around the
  house's place on their phone, no coordinates stored. People with `see` see it; room screens never; Dusty only in
  turns of people with `see`. Find My and Home Assistant's people never feed House. Someone not sharing is "Not
  sharing where they are".

## Where data lives

- **The server's database** (through the commit pipeline) owns the household: the house, rooms and groups, devices
  and their capabilities' ids, their room, class and source, For you, permissions, sharing, room screens, scenes,
  automation definitions, and the action record (who, what, which device and source, the confirm, the outcome, Home
  Assistant's context id).
- **Each engine owns its devices' state.** The Home Assistant bridge reads Home Assistant; the house service keeps its
  own pairings, native devices, live state, causes, history and a copy of the house automations it runs. Device
  state is never written into the server's database, and device rows never move between stores.
- **The audit log gets meaningful events only**: a person's, a screen's or Dusty's action, a door, a lock, the alarm,
  an automation's run, an alert, a source that stopped working. Everyday state changes stay with the engine.
- **Stable ids.** Rooms, groups, devices, capabilities and scenes have Whombat ids. A device's source is a separate
  mapping: engine, source instance (the connection, or the integration instance in the house service), external id.
  On the bridge the external ids are Home Assistant's registry ids, which survive renaming an entity. An entity
  without a device becomes a device of its own. A device that disappears from its source shows as unavailable, then
  as gone in House settings after seven days, where the owner removes it. Moving a device to another engine changes
  only the mapping.

## The house model (`packages/core`)

Zod, pure, the same whatever runs the devices:

- **House**: rooms in groups, an "Other" group for devices outside rooms (a charger, the watering), Technical,
  Unplaced (owner only), people, the owner's choices.
- **Device**: a thing with a room, a source, a class (everyday, door, owner) and a few **capabilities**, each with its
  own id: `light` (on, brightness, colour temperature, colour), `switch`, `fan`, `cover` (position, tilt, class),
  `climate` (temperature, target with the owner's limits, mode), `lock`, `alarm`, `valve`, `sensor` (number, unit,
  kind), `binary` (open, motion, leak…), `camera` (still), `media`, `energy` (power, energy, direction), `button`,
  `scene`. Each capability says whether it is available, read-only, its ranges and steps, which permission acts on it,
  and whether it needs a confirm.
- **A device shows the readings that matter.** On the bridge: entities without a category that aren't hidden or
  disabled, mapped by domain and device class, at most a handful per device; the rest is under More detail.
- **Causes**: what Whombat did is in its action record; other causes come from the engine when it knows them.

## The engines

The server's house module (`apps/server/src/house/`) talks to engines through one interface (Zod in core):

1. **The Home Assistant bridge**, in the server, on the existing connection. It stays there for good and is removed
   when the last house has moved off.
   - Everyday reads work with a non-admin Home Assistant user: the area, floor, device and entity registries over the
     socket, and states. People map to Home Assistant users through the person entities' `user_id`, which the owner
     confirms in House settings.
   - **One follower per connection**: one lasting socket, subscribed to the union of what is needed now (every
     mapped light, one temperature per room, the open rooms' devices, For you tiles, the smart-home triggers'
     entities), changed as that union changes. It never subscribes to every state.
   - **Acting** goes through the page buttons' path (`things/kinds/act.ts`), bound to the connection's target, after
     the action's commit. It keeps Home Assistant's context id for each call it makes.
   - **Why it's on**: a Whombat action is matched exactly by its context id. For other changes it reads the logbook
     for the open room only, around each light's last change, cached, and names a person only through the confirmed
     user mapping or an automation by its name.
   - The inventory and moving steps need more than a non-admin user (automation and script configs, users,
     switching an integration off). They ask the owner for an admin token at that step, kept sealed and dropped
     after.
2. **The server's own kinds**: Victron and Protect stay where they are and feed Technical and camera stills through
   the same interface, read only until their controls are planned.
3. **The house service** (`whombat-house`), from milestone 4, for every native integration.

## The first milestone's contract

Milestone 1 lands in two parts: **1a**, House for the owner on the bridge; **1b**, members. Session operations, all
in `@whombat/protocol` with their Zod shapes in `@whombat/core`, on the next session protocol minor after `main`'s
when each part lands (1b takes another).

| Op | Who | Takes | Answers |
|---|---|---|---|
| `house.status` | everyone | nothing | no house, or the house's name and what this viewer may do |
| `house.overview` | `see` | nothing | summary, For you, groups with room summaries, doors (`doors`), Technical (`technical`) |
| `house.room` | `see` | room id | the room and its devices: capabilities, state, why each light is on |
| `house.watch` | `see` | room id or none | which room this session has open, for live frames |
| `house.act` | per capability | request id, device and capability (or scene), the action, a confirm if it has one | the action record: done with the new state, confirm needed with a token, failed with a reason, or not confirmed |
| `house.forYou.set` | `see` | up to eight tiles | the viewer's For you |
| `house.settings` | owner | nothing | sources, rooms and groups, offered areas, devices to place or mark, gone devices, user mapping, members' permissions |
| `house.setup` | owner | a name and zero or more sources, or take the house away | the house |
| `house.rooms.set` | owner | rooms, groups and their order, offered areas accepted | the rooms |
| `house.devices.set` | owner | a device's room, class (everyday, door, owner), hidden, or removed | the device |
| `house.people.set` | owner | Home Assistant users to people | the mapping |
| `house.permissions.set` (1b) | owner | a member's permissions and their For you rooms | the member's permissions |

- **Results**: every op that changes something resolves to the commit pipeline's one result shape (`ok`,
  `pending_approval`, `blocked`); `house.act`'s `ok` carries the action record, so a confirm request isn't an error.
- **Live updates** are a `house` topic of short-lived frames, like `typing`: never written to the session event log,
  no cursor, no replay. Each frame is projected for the receiving session at send time from its current permissions
  (the realtime `Topic`, `authorizeTopic` and `memberMayReceive` learn the topic; members' sessions get it although
  other burrow-wide frames stay dropped). Frames carry room summaries and the session's open room's devices, at most
  about one a second per session; a change to the house or the viewer's permissions sends a reset, after which the
  app reads `house.status` and `house.overview` again, as it does after a reconnect.
- **A tap is fast**: from the tap to the device command, under 300 ms at the 95th percentile on a box, tested while
  another write holds the burrow lock; the action's commits are small.
- **Members (1b)** get `house.status`, `house.overview`, `house.room`, `house.watch`, `house.act` and
  `house.forYou.set` in their allowlist, each with a guard on its input; House joins their phone and web.
- **Older apps** (below the minor) get no House and keep today's Connections and Controls.
- **The release gate (1b)**: no member gets House or house permissions while the release the box would go back to
  doesn't know the house tables and the rule that keeps the house's sources from members' turns.
- **Backup files** carry the household as a category of their own, with its schema named (MC-33).
- **Copy** in English and Dutch; new colours (`lit`, `lit-ink`, `lit-dot`) are tokens in `@whombat/tokens` with
  contrast tests; an architecture page `docs/architecture/house.md`; a What's new line with each part.
- **Visual check**, both themes: 1a the owner, `house.html#sam-1` at 1440×900 and `#samphone-1` at 390×844; 1b the
  members, `#anna-1` and `#mara-1` at 390×844.

## The house service

A program of its own on the box, in TypeScript on Node 24, in this repository:

- **Its own Nix package** (`pkgs.whombat-house`, built only from `apps/house` and what it imports), linked into the
  runtime as `house/`. The update helper restarts `whombat-house.service` only when that path changed, and on a
  rollback. A host release brings the unit first; the unit does nothing while its program is missing.
- **It runs only when needed**: the unit starts once the house has its first native source (a marker the manager
  writes) and stays off on other boxes. It runs in `whombat-critical.slice`, counted in that slice's sum
  (`MemoryMin` 128M, `MemoryHigh` 768M, `MemoryMax` 1G).
- **Its own user and place**: `/persist/house` (a subvolume with a quota), hidden from the agent, the containers and
  the other services. Its socket `/run/whombat-house/api.sock` is 0660 in a group only the server's user belongs to,
  and the server also sends a service token the house service made at its first start and keeps only the hash of, as
  the hosts hub does. The contract is Zod JSON lines, versioned, accepting the previous version. `pnpm dev` runs it.
- **Its store**: SQLite (`node:sqlite`). Migrations only add, with a floor, like the server's database. History is
  bounded: raw changes for 14 days, hourly figures and energy for two years. Secrets (cloud tokens, app keys, pairing
  keys) are sealed with a key in `/persist/secrets/house`, which the box's backups carry.
- **Checkpoints and restore**: the store is in the box's checkpoints only, like the hosts hub's, exported (`VACUUM
  INTO`) at the same checkpoint as the server's database so the two match. Backup files carry the household (the
  server's rows), not pairings or history. After a restore the house service doesn't start while the box's restore
  quarantine stands; the owner's one answer that the old box is gone releases both. House automations then start
  paused until the server and the house service agree on every automation's version.
- **Updates**: once a house has native devices or automations, the house service reporting ready counts in the
  update's health check, and the update helper keeps the previous `house/` to go back to.
- **Network**: each integration declares what it needs (mDNS, SSDP, a multicast group, listener ports). The
  appliance opens what the built-in integrations can need, for the house service's user only: discovery on the home
  network, listener ports in a fixed block outside the range the agent's containers use, outbound to private,
  link-local and multicast addresses and to public addresses on 443; never the box's own services. The service opens
  only what its enabled integrations declare and rebinds after a network move. Serial devices (USB radios, RS-485)
  and Thread's IPv6 route settings come with the milestones that need them, in a host release.
- **Release gate**: no device moves to the house service and no house automation runs while the release the box
  would go back to doesn't know the house service at this store version; the box's backup tools are part of that
  check.

## Integrations

- **Rebuilt, not ported.** Each is written in TypeScript from the maker's documentation, around Whombat's model.
  Home Assistant's code is read for quirks, never copied; its recorded device replies may be reused with credit in
  `THIRD_PARTY_NOTICES.md`. The `nibe` library's per-model register tables aren't copied: Nibe's own register export
  is the source.
- **Compiled into the house service** and shipped in Whombat's signed release. Nothing is loaded at run time: no
  plugins, no generated programs, no Home Assistant custom components. Simple Modbus or HTTP devices can still be a
  device description for built-in drivers, which Dusty writes and the owner switches on.
- **Libraries**: maintained MIT, Apache or ISC libraries where they exist (zigbee-herdsman, zwave-js, matter.js,
  knxultimate, esphome-native-api, sonos, modbus-serial, hap-nodejs for the Apple Home bridge). Whombat writes its
  own where one is stale (Hue) or missing (Nibe). Controlling HomeKit devices needs a controller; the only one,
  hap-controller, is MPL-2.0 and unreleased since 2024, so it is a named risk decided in milestone 8. Native modules
  (`serialport`) are built in the house service's own package, without build tools in the box.
- **One shape**: what it finds on the network; how it is set up, in steps (a card Dusty fills, a button to press on
  the hub, a PIN, a sign-in, a file to import such as a KNX project, a pairing window); several instances (five Hue
  bridges); push or poll; its devices and capabilities; actions with limits; its network needs; whether it can share
  a device with Home Assistant or must take it over; tests against recorded replies.
- **Cloud sign-ins**, per maker: a public client (PKCE or device code) where the maker offers one; otherwise a
  sign-in broker in control (private repository) with Cybex's registration, and for boxes without Link the person's
  own client. No secret ships in the box. The legal texts name each service.

## Automations

- People make automations in Whombat's one Automations list.
- **Where one runs.** An automation whose triggers, conditions and actions are all on native devices runs in the
  house service, at once and also while the server is down. One that touches the bridge, Victron or Protect runs in
  the server's direct-automation path and acts through the engines. Each automation has one owner at a time.
- **Versions and switching off.** The server owns the definition and hands the house service a copy with a version
  number. Turning one off or moving it raises the version; the house service takes the newest versions before it runs
  anything after it reconnects, and a run of an older version stops at its next step. While the house service can't
  be reached the automation shows "Turning off…", and the owner is told after two minutes.
- **What they may do by themselves**, a narrower list than `use`: lights, fans, switches marked everyday, covers
  that aren't doors, climate within limits, media, Whombat scenes whose every action is on this list, helpers, notices
  to people with `alerts`. Never locks, the alarm mode, doors, gates, garages, valves, buttons, unmarked switches, or
  Home Assistant scenes and scripts. One exception: a siren may sound while the alarm mode is armed and its alarm
  fires, and stops after five minutes.
- **Triggers**: a state, a state held for a time, a number crossing a line, sunrise and sunset with an offset, a
  schedule, a button, someone arriving or leaving, everyone away, the first one home. **Conditions**: state,
  presence, time, sun, a helper. What happens when it starts again while running: restart or ignore. No ten-minute
  default cooldown; a limit on runs per hour stops a loop. Helpers: a mode switch, a number, a timer. Scripts become
  named sequences.
- **Notices** made while the server is down wait in the house service; the server sends them later, marked with the
  time they happened. A missed schedule doesn't run late. An interrupted action runs again only when it comes out
  the same twice.
- Automations that need Dusty, mail or an approval stay in the server.

## Moving a device off Home Assistant

- **The inventory comes first** (milestone 2): what the house's Home Assistant uses (integrations, custom ones,
  devices per integration, automations, scripts, scenes, helpers, notifications, what its Apple Home bridge exposes),
  read with the owner's admin token, each marked moved, decided by the owner, or blocking. It decides which
  integrations milestones 5, 7 and 8 build.
- **One device, one active source.** Moving changes the device's source, nothing else.
- **Shared integrations move device by device** (Hue, Shelly, HomeWizard: Home Assistant can keep talking to the
  device). Home Assistant's own automations for the device keep running until their Whombat replacement is on; then
  each is switched off in Home Assistant after the owner's yes.
- **Take-over integrations move whole** (NibeGW sends to one address, HomeKit devices pair with one controller, a
  radio network moves whole), and only once house automations and Whombat's Apple Home bridge exist, as do devices
  Home Assistant shows in Apple Home.
- **Before a move** Whombat lists what depends on the device. Whombat automations and widgets are rewritten to the
  same device in the same commit (tested like AR-59). A device that a Whombat automation names in a way the house
  can't express isn't moved.
- **A move is a saved record** of its steps (prepare, switch, check, confirm), which carries on after a restart. The
  old source stays configured until the owner confirms the device works.
- **History moves too**: Home Assistant's long-term hourly statistics for moved energy and climate sensors are
  imported (milestone 6).
- **Switching Home Assistant off is a test**: the house counts as moved when the inventory's agreed list works with
  Home Assistant off, after a reboot and with the internet off.

## Alerts

House alerts are checks in What Whombat watches, for people with `alerts`. They start on only when something is
wrong now or the house is at risk: a leak, smoke, carbon monoxide, a freezer or fridge that is warm, a source that
stopped working. Everything else starts off: a battery running low, a device offline, a door left open, the house's
own warnings.

## The order to build in

Each step lands on `main` and goes to Beta.

1. **House on the Home Assistant bridge.**
   - **1a, for the owner**: the model and contract, the server's house module, setting up a house (or an empty one),
     rooms and groups from Home Assistant's areas and floors, classifying switches, buttons and covers, room sheets,
     everyday actions with the action record, doors with the box's confirm, why it's on, Technical read only from
     Victron; House on the owner's web and phone.
   - **1b, members**: permissions, the members' allowlist and guards, per-viewer live frames, House on members'
     phones and web, the release gate, members' turns without the house's sources.
2. **The inventory** of the house's Home Assistant, in House settings.
3. **Members and screens**: Whombat scenes and a room's All off; Dusty's house tools; Home, Away or Unknown; house
   alerts; room screens with lights, blinds, scenes and a still; the Home Assistant desk widgets read the house.
4. **The house service**: the program, its package and unit, its store, checkpoints and restore, the release gate and
   readiness, the socket, the network rules, the integration framework with discovery and setup steps.
5. **The first native integrations**: Hue, Shelly and HomeWizard, shared with Home Assistant, moving device by device
   with a way back. A real room runs on them through a server restart, a house service update and a restore onto a
   spare box.
6. **House automations**: triggers, conditions, the allowlist, helpers, sequences, scene triggers and schedules,
   where each runs; history, energy and the import of Home Assistant's statistics; Home Assistant's automations
   switched off as their replacements arrive.
7. **Take-over integrations**: Whombat's Apple Home bridge first, then ESPHome's own API, KNX with a project import,
   Nibe over NibeGW and Modbus.
8. **The rest the inventory names**, one maker at a time with its cloud sign-in; the alarm mode; HomeKit devices once
   the controller is decided.
9. **Switching Home Assistant off** in the real house: the test, the bridge's removal from that house.
10. **Open standards**: Matter (paired with a code shared from Apple or Google Home first), Zigbee on a network
    coordinator, Z-Wave, Thread through existing border routers, with their host changes.
11. **On request**: integrations people ask for, most used first.

Left out until someone asks: live camera video, TVs, printers, DLNA, Twinkly, Roomba, Chromecast, talking to Dusty on
a room screen, doors and locks on room screens, unattended locks and alarms.

## Risks

- **Upkeep never stops.** Every integration has recorded-reply tests. A box reports an integration that stopped
  working through Reports to the Whombat Team, with the owner's consent, sending only the integration, its version
  and an error code.
- **Cloud makers** can be slow or refuse a registration; such a maker is a named blocker for the move, not a silent
  gap.
- **HomeKit devices** have no maintained controller library; Whombat may have to write one.
- **A box that stops stops the house's automations.** Switches bound directly to lights (KNX, Zigbee bindings) keep
  working; safety stays on the devices; turning on house automations suggests night update hours.
- **Scope.** The real house first; open standards next; the long tail waits for requests.
