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
  - on the web, right after the Inbox: Chat · Inbox · House · Servers · Connections · Automations · …, and in
    Search's places;
  - on the owner's phone as a tab: Chat · Inbox · House · Automations · Settings, and after the Inbox in the Places
    sheet; Servers and Connections stay in the sheet;
  - for a member, on the phone (Chat · House · Settings) and on the web (the members' sidebar: Chat · House). A
    member's web House is the owner's page without the owner's parts.
  Without a house nothing changes. An app shows House only when it knows the House protocol and `house.status` says
  there is a house the person may see. The app keeps the last answer, as it does for Finance, so the tabs and the
  sidebar don't jump while it loads; it asks again when it comes to the front and when the house sends a reset.
- **One way to each thing.** Once a house exists, the Home Assistant connection page's Controls, Rooms and Home now
  panels become a link to House (in the apps that know House; older apps keep them). Connections keep each
  connection's health and settings. The ESPHome Device Builder connection stays for building and flashing firmware;
  the house's own ESPHome integration (milestone 7) controls the devices.
- **The House page**, top to bottom:
  - one line: lights on, inside temperature, outside weather (Whombat's own weather for the box's place; Home
    Assistant's weather when no place is set), and what needs a look (only for people with `alerts`);
  - **For you**: the person's own row of tiles (rooms, devices, scenes, a gate they may open). It starts from the
    tiles the owner picked for them, at most eight; they pin or remove tiles themselves;
  - an alert line when something needs someone (the freezer is warm), only for people with `alerts`;
  - **People**: Home, Away or Unknown, for people who share it, shown to people with `see` (from milestone 3; until
    then the section isn't there);
  - **Rooms** in the owner's groups, each tile a room with its temperature and lights;
  - **Doors and gates**, only for people with `doors`, each with a confirm;
  - **Technical** (owner, or a member with `technical`): heat pump, solar, battery, folded with More detail;
  - **House settings** (owner only, behind the gear; on the owner's phone at the top of the page): the sources, rooms
    and groups, devices to place or mark, climate limits, members' permissions, Home Assistant users to people, room
    screens.
- **A room** opens a sheet: its lights with why each is on ("On since 17:48 · Lights on at sunset", "On since 18:20 ·
  Anna", "On since Tuesday 17:48", or just the time when the cause isn't known), blinds, temperature.
- **Room screens belong to a room.** A kitchen screen shows the clock, weather, a driveway still if the owner picks
  one, the kitchen's lights and blinds and safe scenes. No doors, locks, alarm, people, calendar or Dusty.

## Who may do what

The owner sets each member's house permissions; nobody else does (not admins). A member starts with none. Every
permission needs `see`; without `see` the member's apps get "no house" and show nothing of it. Permissions are for
the whole house, never per room.

| Permission | What it allows |
|---|---|
| `see` | The House place: rooms, their temperatures, which lights are on, People. |
| `use` | Everyday controls (the table below), room temperature within the owner's limits, Whombat scenes whose every action they may do. |
| `doors` | Seeing and opening locks, gates, garage doors, and the alarm mode, each with a confirm. |
| `cameras` | Camera stills (from milestone 3). |
| `alerts` | The alert line, alert notes on tiles, and house alert pushes (from milestone 3). |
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
| Victron, Protect and device-description controls | nobody through House in milestones 1–3 (read only) |

- **Classifying.** The bridge classifies by domain, device class and the door words Whombat already uses for Home
  Assistant (`HA_SENSITIVE_WORDS`: poort, deur, hek, gate, door, lock, garage…). A switch, button or cover whose name,
  entity id or room matches them is a door until the owner says otherwise. Setup lists the unclassified ones in one
  short step ("Everyday or a door?"); new ones that appear later wait in House settings, owner only.
- **Everything a member can't see is "not found"**, the same in reads, live frames, For you, images, pushes, and
  Dusty's house tools once they exist. Revoking a permission resets the member's open House views at once.
- **Someone tapping a light is that person acting**, not the assistant: no approval card. The tap is signed as them,
  or as the room screen it came from.
- **An action is committed before it is sent**, in the commit pipeline's commit-then-act form: the commit checks the
  permission and records the intent; its `complete` continuation, outside the write lock, calls the device and records
  done, failed, or not confirmed (no answer). Everyday taps carry no text, so they stay out of chats and Done recently.
  `house.act` has a command receipt like every change: the same request returns the same answer and never sends twice.
  Door actions are never resent by an app on its own (`operation-safety`), and a gate pulse that wasn't confirmed is
  never sent again by itself.
- **Sensitive actions confirm on the box.** Before a `doors` action the app asks `house.confirmBegin`, a begin op
  like the passkey ones: the box answers with a one-time token held in that session's memory, bound to the action,
  the device and its source, good for a minute. `house.act` with the token runs after the permission is checked again.
- **Home Assistant scenes and scripts are opaque**: only the owner runs them, never members, room screens or
  automations. Whombat's own scenes are checked action by action against the caller.
- **The connection's own limits hold.** House acts through the same path as a connection page's buttons, bound to
  the connection's target; a connection on Look only, or a Home Assistant tool set to Off, gives the house no
  controls of it.
- **Dusty in the house.**
  - The owner's Dusty keeps its Home Assistant tools; house tools come in milestone 3.
  - Once a house exists, a member's turn doesn't see the house's source connections at all: they are left out of
    the connections a member's turn sees, and `connection_tools`, `connection_call` and `things.action` refuse them
    in their handlers, also for calls run later. Until milestone 3 Dusty knows nothing of the house in a member's turn.
  - From milestone 3 a member's turn gets house tools that check the member's own permissions; within them a change
    runs as the member's own tap, also in a capped turn. In a channel, what Dusty reads out is limited to what
    everyone who sees that channel may see; what it does stays within the asker's permissions. Members still never
    make automations.
- **Where you are is yours to share** (milestone 3). The owner sets the house's spot and a radius in House settings,
  apart from the weather place. Each person turns sharing on in their own Settings, from the Whombat app, which
  watches that circle on the phone and reports only Home or Away to the box (`house.presence.set`, their own only).
  Unknown when no report came for 12 hours, or the phone doesn't allow background location. No person's coordinates
  are stored. A phone that can't reach the box reports when it can. People with `see` see it; room screens never;
  Dusty only in turns of people with `see`. Find My and Home Assistant's people never feed House. Someone not sharing
  is "Not sharing where they are".

## Where data lives

- **The server's database** (through the commit pipeline) owns the household: the house, rooms and groups, devices
  and their capabilities' ids, their room, class, limits and source, For you, permissions, sharing, room screens,
  scenes, automation definitions, and the action record (who, what, which device and source, the outcome, Home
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
  `climate` (temperature, target with the owner's limits, mode), `lock`, `alarm`, `valve` (watering or other),
  `sensor` (number, unit, kind), `binary` (open, motion, leak…), `camera` (still), `media`, `energy` (power, energy,
  direction), `button`, `scene`. Each capability says whether it is available, read-only, its ranges and steps, which
  permission acts on it, and whether it needs a confirm.
- **A device shows the readings that matter.** On the bridge: entities without a category that aren't hidden or
  disabled, mapped by domain and device class, at most a handful per device; the rest is under More detail.
- **Causes**: what Whombat did is in its action record; other causes come from the engine when it knows them.

## The engines

The server's house module (`apps/server/src/house/`) talks to engines through one interface (Zod in core):

1. **The Home Assistant bridge**, in the server, on the existing connection. It stays there for good and is removed
   when the last house has moved off.
   - **Reading the layout.** It reads the area, floor and device registries and the entity registry over the socket.
     When Home Assistant refuses the full entity registry to a non-admin user, it uses the display list and takes
     device classes from the states' attributes, read once at setup and when the owner refreshes. Registry replies
     may be larger than other socket replies (up to 32 MB on the house's socket).
   - **People.** Home Assistant users are named from the person entities' `user_id` (a label only, never presence);
     the owner confirms the mapping in House settings. Listing all users needs admin and isn't used.
   - **One live socket per connection**, shared by House and the smart-home triggers: always open while either needs
     it, subscribed to the union of what is needed now (every mapped light, one temperature per room, the open rooms'
     devices, For you tiles, the triggers' entities). When that union changes it unsubscribes and subscribes again on
     the same socket instead of reconnecting. It never subscribes to every state. Milestone 1 takes this out of the
     smart-home triggers' follower into one shared piece.
   - **Acting** goes through the page buttons' path (`things/kinds/act.ts`), bound to the connection's target, in the
     action's continuation. It keeps Home Assistant's context id for each call it makes.
   - **Why it's on.** A Whombat action counts only when its context id matches the light's last change, or it happened
     within ten seconds of it. Otherwise the bridge reads the logbook for the open room only, from five seconds before
     to five seconds after each light's last change, cached, and only while that change is within Home Assistant's
     recorder window (ten days by default). It names a person only through the confirmed mapping, or an automation by
     its name. A light on for more than a day shows the day.
   - **Admin steps.** The inventory and moving steps need more than a non-admin user (automation and script configs,
     `search/related`, switching an integration or automation off). They ask the owner for an admin token at that
     step, kept sealed and dropped after. Where the owner gives none, Whombat tells the owner what to switch off
     themselves.
2. **The server's own kinds**: Victron, Protect and the device descriptions of `apps/server/src/devices/` stay where
   they are and feed Technical and camera stills through the same interface, read only until their controls are
   planned. The house service never gets a second copy of those drivers.
3. **The house service** (`whombat-house`), from milestone 4, for every native integration.

## The first milestone's contract

Milestone 1 lands in two parts: **1a**, House for the owner on the bridge; **1b**, members. The ops are `api` ops of
`@whombat/core`'s `api.house`, like Finance's, named `house.*` on the session, each listed in `operation-safety`, on
the next session protocol minor after `main`'s when each part lands (1b takes another).

| Op | Who | Takes | Answers |
|---|---|---|---|
| `house.status` | everyone | nothing | no house, or the house's name and what this viewer may do |
| `house.overview` | `see` | nothing | summary, For you, groups with room summaries, doors (`doors`), Technical (`technical`) |
| `house.room` | `see` | room id | the room and its devices: capabilities, state, why each light is on |
| `house.device` | may see it | device id | one device with all its readings (More detail, a Technical device) |
| `house.watch` | `see` | room id or none | which room this session has open, for live frames |
| `house.confirmBegin` | `doors` | device, capability, action | a one-time token for that action, good for a minute (a begin op, kept in the session) |
| `house.act` | per capability | request id, device and capability, the action, a token for a door | the action record: done with the new state, failed with a reason, or not confirmed |
| `house.forYou.set` | `see` | up to eight tiles | the viewer's For you |
| `house.settings` | owner | nothing | the sources and those that could be, rooms and groups, offered areas, devices to place or mark, gone devices, user mapping, members' permissions |
| `house.setup` | owner | a name and zero or more sources, or take the house away | the house |
| `house.rooms.set` | owner | rooms, groups and their order, offered areas accepted or dismissed | the rooms |
| `house.devices.set` | owner | a device's room, class (everyday, door, owner), climate limits, hidden, or removed | the device |
| `house.people.set` | owner | Home Assistant users to people | the mapping |
| `house.permissions.set` (1b) | owner | a member's permissions and the tiles their For you starts with | the member's permissions |

- **Results**: every change resolves to the commit pipeline's one result shape (`ok`, `pending_approval`,
  `blocked`). Reads stay under the session's result limit (a handful of readings per device; the rest through
  `house.device`).
- **Live updates** are a `house` topic of short-lived frames, like `typing`: never written to the session event log,
  no cursor, no replay. Each frame is projected for the receiving session at send time from its current permissions
  (the realtime `Topic`, `authorizeTopic` and `memberMayReceive` learn the topic; members' sessions get it although
  other burrow-wide frames stay dropped). Frames carry room summaries and the session's open room's devices, at most
  about one a second per session; a change to the house or the viewer's permissions sends a reset, after which the
  app reads `house.status` and `house.overview` again, as it does after a reconnect.
- **A tap is fast**: from the tap to the device command, under 300 ms at the 95th percentile on a box, tested while
  another write holds the burrow lock.
- **Members (1b)** get `house.status`, `house.overview`, `house.room`, `house.device`, `house.watch`,
  `house.confirmBegin`, `house.act` and `house.forYou.set` in their allowlist, each with a guard on its input; House
  joins their phone and web.
- **Older apps** (below the minor) get no House and keep today's Connections and Controls.
- **The release gate (1b)**: no member gets House or house permissions while the release the box would go back to
  doesn't know the house tables and the rule that keeps the house's sources from members' turns. The gate reads the
  database schema the way-back release knows, so the house migration carries a marker the gate names.
- **Backup files** get a `house` category, offered where a house exists: the household's rows, and from milestone 4
  the house service's own backup (BF-13 and BF-14's way). The backup schema's version goes up only for files that
  hold a house, so other files still restore on older boxes. Automations in it come back switched off, as every
  restored automation does.
- **Copy** in English and Dutch. The house colours are a `houseColors` export of `@whombat/tokens` (`lit`, `litInk`,
  `litDot`, `litDotInk`), outside the theme colours the widget carries, with contrast tests in both themes. An
  architecture page `docs/architecture/house.md`; a What's new line with each part.
- **Visual check**, both themes: 1a the owner, `house.html#sam-1` at 1440×900 and `#samphone-1` at 390×844; 1b the
  members, `#anna-1` and `#mara-1` at 390×844, and a member's web page as `#sam-1` without the owner's parts.

## The house service

A program of its own on the box, in TypeScript on Node 24, in this repository. Its appliance work (milestone 4) is a
host release:

- **Its own Nix package** (`pkgs.whombat-house`, built only from `apps/house` and what it imports, with its own fixed
  pnpm store hash, and left out of the runtime's and the web's sources so their builds don't follow its libraries),
  linked into the runtime as `house/`. The update helper (`appliance/helper`, the activator) compares `house/` before
  and after switching the runtime and restarts `whombat-house.service` when it changed, on a rollback, and starts it
  when `house/` first appears. The unit does nothing while its program is missing.
- **It runs only when needed**: the unit starts once the house has its first native source (a marker the manager
  writes) and stays off on other boxes. It runs in `whombat-critical.slice`, registered in that slice's sum
  (`whombat.slices.critical.units.whombat-house`, `MemoryMin` 128M), with `MemoryHigh` 768M and `MemoryMax` 1G.
- **Its own user and place**: a fixed user and group (the next free id in `options.nix`); `/persist/house` on its
  own subvolume and quota group, with a `house-backup` subvolume for exports; both, and `/run/whombat-house`, are in
  `InaccessiblePaths` of the agent, the containers, the hosts service, the backup and the sandbox. Its socket
  `/run/whombat-house/api.sock` is 0660 in its group, which only the server's user joins, and the server also sends a
  service token the house service made and keeps only the hash of, as the hosts hub does (Node can't ask a socket who
  its peer is). The contract is Zod JSON lines, versioned, accepting the previous version. `pnpm dev` runs it.
- **Its store**: SQLite (`node:sqlite`). Migrations only add, with a floor, like the server's database. History is
  bounded: raw changes for 14 days, hourly figures and energy for two years. Secrets (cloud tokens, app keys, pairing
  keys) are sealed with a key in `/persist/secrets/house.key`, given to the unit as a credential.
- **Checkpoints, backup files and restore**:
  - The store is in the box's checkpoints, exported (`VACUUM INTO`) at the same checkpoint as the server's database,
    with the sealing key; a whole-box restore stops and starts `whombat-house` with the runtime, and the unit doesn't
    start while the box's restore quarantine stands (`ConditionPathExists=!/persist/backup/quarantine.json`). The
    owner's one answer that the old box is gone releases it.
  - A backup file's `house` category carries the house service's pairings, devices, settings, automations and hourly
    figures, not its raw history. Secrets travel unsealed only inside the file's own encryption and are sealed again
    with the new box's key, as sign-ins are.
  - After either restore the house service controls nothing, and house automations stay paused, until the owner says
    the old box is off.
- **Updates**: once a house has native devices or automations, the house service reporting ready counts in the
  update's health check, and the helper keeps the previous `house/` to go back to.
- **Network**, as each integration declares (mDNS, SSDP, broadcast, a multicast group, listener ports), for the house
  service's user only:
  - inbound on the home network's interfaces only, from private, link-local and multicast sources, to the declared
    discovery ports and a fixed block of listener ports outside the range the agent's containers use;
  - outbound to private, link-local, multicast and broadcast addresses on the home network, to the box's resolver
    (`127.0.0.53` and `127.0.0.54` on port 53), and to public addresses (never non-public ones) on 443;
  - never the box's own services, on loopback or on the box's own home-network address;
  - `AF_NETLINK` to see the network change, and the server's network move tells it as it tells the hosts service.
  The service opens only what its enabled integrations declare.
- **No serial devices yet.** Integrations up to milestone 9 talk over the network (NibeGW, Modbus TCP, network
  coordinators); there is no `serialport`. USB radios and RS-485 come in milestone 10 with their device rules (udev,
  `DeviceAllow`), and Thread's IPv6 route settings with it.
- **Release gate**: no device moves to the house service and no house automation runs while the release the box
  would go back to doesn't know the house service at this store version. Every rise of the store's floor ships with a
  marker migration in the server's database, which the release gate reads; the backup tools are part of that check.

## Integrations

- **Rebuilt, not ported.** Each is written in TypeScript from the maker's documentation, around Whombat's model.
  Home Assistant's code is read for quirks, never copied; its recorded device replies may be reused with credit in
  `THIRD_PARTY_NOTICES.md`. The `nibe` library's per-model register tables aren't copied: Nibe's own register export
  is the source.
- **Compiled into the house service** and shipped in Whombat's signed release. Nothing is loaded at run time: no
  plugins, no generated programs, no Home Assistant custom components. Simple Modbus or HTTP devices stay device
  descriptions in the server (`apps/server/src/devices/`), which feed the house through the server's engine.
- **Libraries**: maintained MIT, Apache or ISC libraries where they exist (zigbee-herdsman, zwave-js, matter.js,
  knxultimate, esphome-native-api, sonos, modbus-serial, hap-nodejs for the Apple Home bridge). Whombat writes its
  own where one is stale (Hue) or missing (Nibe). Controlling HomeKit devices needs a controller; the only one,
  hap-controller, is MPL-2.0 and unreleased since 2024, so HomeKit devices are built only for those the inventory
  shows have no native or Matter path.
- **One shape**: what it finds on the network; how it is set up, in steps (a card Dusty fills, a button to press on
  the hub, a PIN, a sign-in, a file to import such as a KNX project, a pairing window); several instances (five Hue
  bridges); push or poll; its devices and capabilities; actions with limits; its network needs; whether it can share
  a device with Home Assistant or must take it over; tests against recorded replies.
- **Cloud sign-ins**, per maker: a public client (PKCE or device code) where the maker offers one; otherwise a
  sign-in broker in control (private repository) with Cybex's registration, and for boxes without Link the person's
  own client. No secret ships in the box. The broker gets its own plan, contract and legal texts before the first
  maker that needs it, and each cloud maker starts with a check that its API and sign-in can be used.

## Automations

- People make house automations the way they make automations today, in Whombat's one Automations list.
- **Where one runs.** An automation whose triggers, conditions and actions are all on native devices runs in the
  house service, at once and also while the server is down. One that touches the bridge, Victron, Protect or anything
  in the server runs in the server's direct-automation path and acts through the engines. Each automation has one
  owner at a time.
- **What the house service knows.** The server gives it what its automations need: each person's Home, Away or
  Unknown, and the house's spot for sunrise and sunset, sent again whenever they change.
- **Versions and switching off.** The server owns the definition and hands the house service a copy with a version
  number. Turning one off or moving it raises the version; the house service takes the newest versions before it runs
  anything after it reconnects, and a run of an older version stops at its next step. While the house service can't
  be reached the automation shows "Turning off…", and the owner is told after two minutes.
- **What they may do by themselves**, a narrower list than `use`: lights, fans, switches marked everyday, covers
  that aren't doors, climate within limits, media, watering valves for at most the run time the owner set, Whombat
  scenes whose every action is on this list, helpers, notices to people with `alerts`. In the safe direction they may
  also lock a lock and arm the alarm mode. Never unlock, disarm, open or close a door, gate or garage, another valve,
  a button, an unmarked switch, or a Home Assistant scene or script. One more exception: a siren may sound while the
  alarm mode is armed and its alarm fires, and stops after five minutes.
- **Triggers**: a state, a state held for a time, a number crossing a line, sunrise and sunset with an offset, a
  schedule, a button, someone arriving or leaving, everyone away, the first one home. **Conditions**: state,
  presence, time, sun, a helper. What happens when it starts again while running: restart or ignore. A change an
  automation made itself doesn't start it again. No ten-minute default cooldown; a limit on runs per hour stops a
  loop. Helpers: a mode switch, a number, a timer. Scripts become named sequences.
- **Notices** made while the server is down wait in the house service; the server sends them later, marked with the
  time they happened, the latest one per automation. A missed schedule doesn't run late. An interrupted action runs
  again only when it comes out the same twice.
- Automations that need Dusty, mail or an approval stay in the server.

## Moving a device off Home Assistant

- **The inventory comes first** (milestone 2): what the house's Home Assistant uses (integrations, custom ones,
  devices per integration, automations, scripts, scenes, helpers, notifications, what its Apple Home bridge exposes),
  read with the owner's admin token, each marked moved, decided by the owner, or blocking. It decides which
  integrations milestones 5, 7 and 8 build.
- **One device, one active source.** Moving changes the device's source, nothing else: House, For you, room screens
  and house automations point at the Whombat id and need no change.
- **Shared integrations move device by device** (Hue, Shelly, HomeWizard: Home Assistant can keep talking to the
  device). Home Assistant's own automations for the device keep running until their Whombat replacement is on; then
  each is switched off in Home Assistant after the owner's yes (or the owner does it, without an admin token).
- **Take-over integrations move whole** (NibeGW sends to one address, HomeKit devices pair with one controller, a
  radio network moves whole), and only once house automations and Whombat's Apple Home bridge exist, as do devices
  Home Assistant shows in Apple Home.
- **Before a move** Whombat lists what depends on the device, Home Assistant's side through `search/related`. Older
  Whombat automations (`home_state` triggers, `run_action` steps) and widgets that name a Home Assistant entity are
  rewritten to the house device in the same commit (tested like AR-59). A device that one of them names in a way the
  house can't express isn't moved.
- **A move is a saved record** of its steps (prepare, switch, check, confirm), which carries on after a restart. The
  old source stays configured until the owner confirms the device works.
- **History moves too**: Home Assistant's long-term hourly statistics for moved energy and climate sensors are
  imported (milestone 6).
- **Switching Home Assistant off is a test**: the house counts as moved when the inventory's agreed list works with
  Home Assistant off, after a reboot and with the internet off.

## Alerts and pictures

- House alerts are checks in What Whombat watches, for people with `alerts`. They start on only when something is
  wrong now or the house is at risk: a leak, smoke, carbon monoxide, a freezer or fridge that is warm, a source that
  stopped working. Everything else starts off: a battery running low, a device offline, a door left open, the house's
  own warnings. A member's push for one is a `house_alert` push that opens the room; members' push targets allow it
  only with `alerts`.
- Camera stills reach a member only through `house.image`, with `cameras`; members' downloads stay closed otherwise.

## The order to build in

Each step lands on `main` and goes to Beta.

1. **House on the Home Assistant bridge.**
   - **1a, for the owner**: the model and contract, the server's house module, the shared live socket, setting up a
     house (or an empty one), rooms and groups from Home Assistant's areas and floors, classifying switches, buttons
     and covers, room sheets and device detail, everyday actions with the action record, doors with the box's
     confirm, why it's on, Technical read only from Victron, the backup file's category; House on the owner's web
     and phone.
   - **1b, members**: permissions, the members' allowlist and guards, per-viewer live frames, House on members'
     phones and web, the release gate, members' turns without the house's sources.
2. **The inventory** of the house's Home Assistant, in House settings.
3. **Members and screens**: Whombat scenes and a room's All off; Dusty's house tools; Home, Away or Unknown;
   house alerts and their pushes; camera stills; room screens (lights, blinds, scenes, a still) with their own kind of
   display and `screen.house.act`, signed as the screen and always showing (changes DK-03, DK-138 and DK-157 for room
   screens); the Home Assistant desk widgets read the house.
4. **The house service**: the program, its package and unit, its store, checkpoints, backup files and restore, the
   release gate and readiness, the socket, the network rules, the integration framework with discovery and setup
   steps.
5. **The first native integrations**: Hue, Shelly and HomeWizard, shared with Home Assistant, moving device by device
   with a way back. A real room runs on them through a server restart, a house service update and a restore onto a
   spare box.
6. **House automations**: triggers, conditions, the allowlist, helpers, sequences, scene triggers and schedules,
   where each runs; history, energy and the import of Home Assistant's statistics; Home Assistant's automations
   switched off as their replacements arrive.
7. **The local and bridge integrations**: Whombat's Apple Home bridge first, then ESPHome's own API, KNX with a
   project import, Nibe over NibeGW and Modbus TCP, Sonos, Motion Blinds, DoorBird; the alarm mode.
8. **Cloud makers the inventory names**: the sign-in broker first, then one maker at a time; HomeKit devices only
   where nothing else reaches them.
9. **Switching Home Assistant off** in the real house: the test, the bridge's removal from that house.
10. **Open standards**: Matter (paired with a code shared from Apple or Google Home first), Zigbee, Z-Wave, Thread
    through existing border routers, with serial devices and their host changes.
11. **On request**: integrations people ask for, most used first.

Left out until someone asks: live camera video, TVs and Apple TV, printers, DLNA, Twinkly, Roomba, Chromecast,
talking to Dusty on a room screen, doors, locks and calendars on room screens, unlocking or opening by an automation.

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
