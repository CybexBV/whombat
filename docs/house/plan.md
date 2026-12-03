# Whombat House (plan)

Status: proposed 3 December 2026, revised after the council's third round. Its choices are recorded in
`docs/decisions/house.md` (HOU-01…) and, once accepted, in `DECISIONS.md`. The visual reference is
`docs/design-handoff/house/house.html` (a made-up household: Sam the owner, Anna, Mara, Tijn, and Noor who may only
look); its Step switch shows what the first milestone builds (`#sam-1`) next to where House ends up (`#sam`).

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
  only run native integrations. Setup shows the sources, the rooms and groups it found, and the switches, buttons and
  covers that need a word from the owner ("Everyday or a door?"). Then House is a place:
  - on the web, right after the Inbox: Chat · Inbox · House · Servers · Connections · Automations · …, and in
    Search's places;
  - on the owner's phone as a tab: Chat · Inbox · House · Automations · Settings, and after the Inbox in the Places
    sheet; Servers and Connections stay in the sheet;
  - for a member, on the phone (Chat · House · Settings) and on the web (the members' sidebar: Chat · House). A
    member's web House is the owner's page without the owner's parts.
  Without a house nothing changes. An app calls `house.status` only when the session's protocol knows House, keeps
  the last answer, as it does for Finance, so the tabs and the sidebar don't jump while it loads, and asks again when
  it comes to the front or hears `house.changed`.
- **One way to each thing.** Once a house exists, the Home Assistant connection page's Controls, Rooms and Home now
  panels become a link to House (in the apps that know House; older apps keep them). Connections keep each
  connection's health and settings. The ESPHome Device Builder connection stays for building and flashing firmware;
  the house's own ESPHome integration (milestone 7) controls the devices.
- **The House page**, top to bottom (the phone has the same order under its top row of Places, the title and Search):
  - one line: lights on, the inside temperature (from the sensors the owner picks), outside weather (Whombat's own
    weather for the box's place; Home Assistant's weather when no place is set), the power from the grid (from
    Victron, for people with `technical`), and what needs a look (only for people with `alerts`);
  - **For you**: the person's own row of tiles (rooms, devices, scenes, a door they may open, the Technical summary).
    A member's row starts with the tiles the owner picked for them, at most eight; the owner's starts with the
    owner's own picks. Each person pins or removes tiles themselves;
  - an alert line when something needs someone (the freezer is warm), only for people with `alerts`;
  - **People**: Home, Away or Unknown, for people who share it, shown to people with `see` (from milestone 3; until
    then the section isn't there);
  - **Rooms** in the owner's groups, each tile a room with its temperature and lights;
  - **Doors and gates**, only for people with `doors`;
  - **Technical** (owner, or a member with `technical`): the devices the owner put there (a heat pump through Home
    Assistant, Victron's solar and battery), folded with More detail;
  - **House settings** (owner only, behind the gear; on the owner's phone the gear sits in the page's first row): the
    sources, rooms and groups, devices to place or mark, the inside temperature, climate limits, Home Assistant users
    to people, members' permissions, room screens.
- **When a source doesn't answer**, the page says so in one line ("Home Assistant isn't answering since 18:31") and
  shows what it last heard, dimmed, without controls for that source's devices.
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
| `see` | The House place: rooms, their temperatures and readings, which lights are on, blinds, People. |
| `use` | Everyday controls (the table below), a room's target temperature within the owner's limits, Whombat scenes whose every action they may do. |
| `doors` | Seeing and working locks, gates, garage doors and anything marked door, and the alarm mode. |
| `cameras` | Camera stills (from milestone 3). |
| `alerts` | The alert line, alert notes on tiles, and house alert pushes (from milestone 3). |
| `technical` | Seeing the Technical devices and the grid figure. |

**Every capability has a rule** for who sees it and who acts on it; what isn't listed is the owner's only.

| Capability | Seen with | Acted on with |
|---|---|---|
| `light`, `fan`, `media` | `see` | `use` |
| `cover` with class blind, shade, curtain, shutter, awning or window | `see` | `use` |
| `climate` | `see` | `use`: the target within the owner's limits; the mode is the owner's |
| `switch` of class outlet, or marked everyday by the owner | `see` | `use` |
| readings (`sensor`, `binary`, `energy`) in a room | `see` | — |
| `lock`, `alarm`; `cover` with class door, gate or garage; a door contact; anything marked door | `doors` | `doors` |
| `camera` still | `cameras` | — |
| devices the owner put in Technical | `technical` | the owner |
| `switch`, `button` or `cover` not classified yet; `valve`, `siren`, settings (number, select, text); Home Assistant scenes and scripts | the owner | the owner |
| Victron, Protect and device-description controls | as their device | nobody through House in milestones 1–3 |

- **Each capability is judged on its own.** A device with an everyday switch and a door contact shows the switch to
  people with `see` and the contact only to people with `doors`. Counts, tiles and summaries are made after that
  projection, never before.
- **Classifying.** Door classes and the door words Whombat already uses for Home Assistant (`HA_SENSITIVE_WORDS`:
  poort, deur, hek, gate, door, lock, garage…) are applied first: a switch, button or cover whose name, entity id or
  room matches them is a door until the owner says otherwise. Then the everyday classes. What is left waits for the
  owner, at setup and later in House settings.
- **Door actions by kind**: a lock has Lock and Unlock; a gate, garage or door cover has Open, Close and Stop; a pulse
  switch or button marked door has one Open, and shows a state only from a contact sensor the owner pairs with it; a
  lock or alarm that needs a code has no button. Opening and unlocking ask "Open Poort?" in the app first; locking
  and closing don't.
- **Everything a member can't see is "not found"**, the same in House's reads, live frames, For you, images, pushes
  and house tools. A grant or a revocation sends `house.changed` to that person's own topic and resets their open
  House views.
- **Someone tapping a light is that person acting**, not the assistant: no approval card. The tap is signed as them,
  or as the room screen it came from.
- **An action is committed before it is sent**, in the commit pipeline's commit-then-act form:
  - the commit checks the permission, records the intent and leaves the result to the continuation
    (`deferResult`), keyed by the session request's own id;
  - the `complete` continuation checks the permission and the device's source once more, sends the command, and
    records done (the source accepted it), failed, or not confirmed (no answer), catching every error;
  - the receipt holds only that outcome and the action's id, never device state: the app sees the state through
    House's reads and frames, which follow the viewer's current permissions;
  - a restart turns actions left without an outcome into "not confirmed"; nothing is resent by itself;
  - everyday taps carry no text, so they stay out of chats and Done recently. Action records are kept 30 days.
- **Two ops, two kinds of safety.** `house.act` (everyday controls) may be answered again from its receipt;
  `house.door` (everything that needs `doors`) is never resent by an app on its own (`operation-safety`), and a gate
  pulse that wasn't confirmed is never sent again by itself.
- **Home Assistant scenes and scripts are opaque**: only the owner runs them, never members, room screens or
  automations. Whombat's own scenes are checked action by action against the caller.
- **The connection's own limits hold.** House acts with the same checks as the connection page's buttons: a
  connection on Look only gives the house no controls, and every command is bound to the connection's own target.
- **Dusty is the owner's assistant** (MC-05, MC-20, MC-23). House permissions shape House, not what Dusty may read:
  what Dusty does for a member follows their access in Settings → People (Talk, Ask or Work). An Ask member's changes
  come to the owner as cards; door actions through Dusty always ask, as they do today. The permissions screen says so
  next to each member. From milestone 3 Dusty has house tools: they show the asker what House shows them, and a change
  a member's House permissions allow runs as their own tap, without a card (changes MC-23 for house tools only).
- **Where you are is yours to share** (milestone 3). The owner sets the house's spot and a radius in House settings,
  apart from the weather place. Each person turns sharing on in their own Settings, from the Whombat app, which
  watches that circle on the phone and reports only Home or Away to the box (`house.presence.set`, their own only).
  Unknown when no report came for 12 hours, or the phone doesn't allow background location. No person's coordinates
  are stored. A phone that can't reach the box reports when it can. People with `see` see it; room screens never.
  Find My and Home Assistant's people never feed House. Someone not sharing is "Not sharing where they are".

## Where data lives

- **The server's database** (through the commit pipeline) owns the household: the house, rooms and groups, devices
  and their capabilities' ids, their room, class, limits and source, For you, permissions, sharing, room screens,
  scenes, automation definitions, and the action records (who, what, which device and source, the outcome, Home
  Assistant's context id).
- **Each engine owns its devices' state.** The Home Assistant bridge reads Home Assistant; the house service keeps its
  own pairings, native devices, live state, causes, history and a copy of the house automations it runs. Device
  state is never written into the server's database, and device rows never move between stores.
- **The audit log gets meaningful events only**: a person's, a screen's or Dusty's action, a door, a lock, the alarm,
  an automation's run, an alert, a source that stopped working. Everyday state changes stay with the engine.
- **Stable ids.** Rooms, groups, devices, capabilities and scenes have Whombat ids. A device's source is a separate
  mapping: engine, source instance (the connection, or the integration instance in the house service), external id.
  Moving a device to another engine changes only the mapping.

## The house model (`packages/core`)

Zod, pure, the same whatever runs the devices:

- **House**: rooms in the owner's groups, Technical and Unplaced (the only groups that aren't rooms; Unplaced is the
  owner's), people, the owner's choices. A charger or the watering is a room the owner names.
- **Device**: a thing with a room, a source, a class (everyday, door, owner) and a few **capabilities**, each with its
  own id: `light` (on, brightness, colour temperature, colour), `switch`, `fan`, `cover` (position, tilt, class),
  `climate` (temperature, target with the owner's limits, mode), `lock`, `alarm`, `valve` (watering or other),
  `sensor` (number, unit, kind), `binary` (open, motion, leak…), `camera` (still), `media`, `energy` (power, energy,
  direction), `button`, `scene`. Each capability says whether it is available, read-only, its ranges and steps, the
  permission that sees it and the one that acts on it.
- **A device shows the readings that matter.** On the bridge: entities without a category that aren't hidden or
  disabled, mapped by domain and device class, at most a handful per device; the rest is under More detail.
- **Tiles** in For you: a room, a device, a scene, a door, or the Technical summary.
- **Causes**: what Whombat did is in its action record; other causes come from the engine when it knows them.

## The engines

The server's house module (`apps/server/src/house/`) talks to engines through one interface (Zod in core):

1. **The Home Assistant bridge**, in the server, on the existing connection. It stays there for good and is removed
   when the last house has moved off.
   - **The layout.** It reads the area, floor, device and entity registries over the socket; a non-admin Home
     Assistant user may read all four. Registry replies may be larger than other socket replies (up to 32 MB on the
     house's socket).
   - **Devices.** A Whombat device is a Home Assistant device's entities that share an area; an entity in another
     area than its device becomes a device of its own there, and so does an entity without a device. The external id
     is the entity registry's `id`, which survives renaming an entity, with the device registry's id beside it. An
     entity without a registry entry is keyed by its entity id and marked as such; when a match becomes ambiguous the
     device is unavailable until the owner places it again.
   - **Keeping up.** It listens for the area, device and entity registries' update events on the shared socket,
     waits for them to settle, reads again, and commits the differences as the smart-home signer, without text. A
     device missing from a complete read is unavailable; after seven days of complete reads without it, it is listed
     as gone in House settings, where the owner removes it. A source that doesn't answer is no evidence of anything.
   - **People.** Home Assistant users are named from the person entities' `user_id` (a label only, never presence);
     the owner confirms the mapping in House settings.
   - **One live socket per connection**, shared with the smart-home triggers, open while either needs it. It holds
     separate subscriptions: the triggers' own (changed only when automations change), House's base set (lights,
     each room's temperature and summary readings, doors, Technical, the status line's readings, For you tiles), and
     one per watched room. Each is added and removed on its own, so opening a room never touches the triggers'.
     `ha-socket.ts` gains subscription handles and a larger reply limit for this; milestone 1 takes the socket out
     of the triggers' follower into one shared piece, with a test that a smart-home trigger still fires while rooms
     are opened and closed.
   - **Acting.** Commands go through Home Assistant's `call_service` on the shared socket, whose answer always
     carries the context id. A shared, typed planner checks what the page buttons check (Look only, the connection's
     own target, a service that fits the domain); the connection page keeps its own Controls list on top of it.
     "Done" means Home Assistant accepted the command; the device's new state shows when it reports.
   - **Why it's on.** A Whombat action counts only when its context id is the light's last change's. Otherwise the
     bridge reads the logbook for the open room only, five seconds either side of each light's last change, cached,
     and only within Home Assistant's recorder window (ten days by default); it names a person or an automation only
     from an entry that links to that change. Anything else shows just the time. A light on for more than a day
     shows the day.
   - **Admin steps.** The inventory and moving steps need more than a non-admin user (automation and script configs,
     `search/related`, switching an integration or automation off). They ask the owner for an admin token at that
     step, kept sealed and dropped after. Where the owner gives none, Whombat tells the owner what to switch off
     themselves.
2. **The server's own kinds**: Victron, Protect and the device descriptions of `apps/server/src/devices/` stay where
   they are and feed Technical, the grid figure and camera stills through the same interface, read only until their
   controls are planned. The house service never gets a second copy of those drivers.
3. **The house service** (`whombat-house`), from milestone 4, for every native integration.

## The first milestone's contract

Milestone 1 lands in two parts: **1a**, House for the owner on the bridge; **1b**, members. Each takes the next
session protocol minor after `main`'s when it lands. Most ops are `api` ops of `@whombat/core`'s `api.house`, like
Finance's; `house.watch` is a session op held on the session, like `viewing.set`. Every op is listed in
`operation-safety` and is out of Dusty's settings tools (`settings_read`, `settings_change`).

| Op | Kind | Who | Takes | Answers |
|---|---|---|---|---|
| `house.status` | api, read | everyone | nothing | no house, or the house's name and what this viewer may do |
| `house.overview` | api, read | `see` | nothing | summary, For you, groups with room summaries, doors (`doors`), Technical (`technical`), sources not answering |
| `house.room` | api, read | `see` | room id | the room and the devices this viewer may see: capabilities, state, why each light is on |
| `house.device` | api, read | may see it | device id | one device with all its readings this viewer may see |
| `house.watch` | session, ephemeral | `see` | room id or none | which room this session has open, for live frames |
| `house.act` | api, receipt | per capability | device, capability, action | the outcome and the action's id |
| `house.door` | api, never resent | `doors` | device, capability, action | the outcome and the action's id |
| `house.forYou.set` | api | `see` | up to eight tiles | the viewer's For you |
| `house.settings` | api, read | owner | nothing | the sources and those that could be, groups, the inside sensors, user mapping, counts of devices to place, mark or remove, members' permissions |
| `house.devices` | api, read | owner | a filter (to place, to mark, gone, all) and a page | devices with their room, class and limits |
| `house.setup` | api | owner | a name and zero or more sources | the house |
| `house.remove` | api, never resent | owner | the house's name | done; refused while native devices or house automations exist |
| `house.rooms.set` | api | owner | the rooms and groups as the owner last saw them (their revision), with the changes | the rooms, or "changed meanwhile" |
| `house.devices.set` | api | owner | a device's room, class (everyday, door, owner), climate limits, hidden, or removed | the device |
| `house.people.set` | api | owner | Home Assistant users to people | the mapping |
| `house.permissions.set` (1b) | api | owner | a member's permissions and the tiles their For you starts with | the member's permissions |

- **Results**: every change resolves to the commit pipeline's one result shape (`ok`, `pending_approval`,
  `blocked`). Every answer stays under the session's 64 KiB result limit: lists that can grow are paged
  (`house.devices`), and the tests run on a made-up house of 6,000 entities.
- **Live updates** are a `house` topic of short-lived frames, like `typing`: never written to the session event log,
  no cursor, no replay. Each frame is projected for the receiving session at send time from its current permissions
  and the room it watches (the realtime `Topic`, `authorizeTopic`, `memberMayReceive` and the log subscriber learn
  the topic and the session's key). Frames are compact: room summaries and the watched room's changed devices, at
  most about one a second per session. A change to the house sends a reset on the topic; a change to someone's
  permissions sends `house.changed` on their own `me:` topic, which every open app follows, and drops their queued
  House frames. After either, or a reconnect, the app reads `house.status` and `house.overview` again.
- **A tap is fast**: from the tap to the device command, under 300 ms at the 95th percentile on a box, with the tap
  queued behind ordinary short writes (a message being posted), outside checkpoints. A checkpoint or a long write
  delays a tap; after 300 ms the app shows it as pending, then its outcome.
- **Members (1b)** get `house.status`, `house.overview`, `house.room`, `house.device`, `house.watch`, `house.act`,
  `house.door` and `house.forYou.set` in their allowlist, each with a guard on its input; House joins their phone
  and web. A release without members' House shows them nothing of it, so 1b needs no release gate.
- **Older apps** (below the minor) get no House and keep today's Connections and Controls.
- **Backup files (1b)** get a `house` category, offered where a house exists and left out of the backup lists for
  apps below the minor. It carries the rooms and groups, devices' rooms, classes and limits, For you, the user
  mapping and members' permissions. A restore matches sources by connection and people by member: an unmatched
  source's devices stay unavailable, and an unmatched person is given nothing. Action records and room screens'
  credentials stay out. The backup schema's version goes up only for files that hold a house, so other files still
  restore on older boxes. A whole-box restore brings everything back as it was.
- **Copy** in English and Dutch. The house colours are a `houseColors` export of `@whombat/tokens` (`lit`, `litInk`,
  `litDot`, `litDotInk`, `shade`), outside the theme colours the widget carries, with contrast tests in both themes.
  An architecture page `docs/architecture/house.md`; a What's new line with each part.
- **Visual check**, both themes: 1a the owner, `house.html#sam-1` at 1440×900 and `#samphone-1` at 390×844, with
  setup (`#setup-1`) and a source not answering; 1b the members, `#anna-1`, `#mara-1` and `#noor-1` at 390×844 and
  `#annaweb-1` at 1440×900.

## The house service

A program of its own on the box, in TypeScript on Node 24, in this repository. Its appliance work (milestone 4) is a
host release:

- **Its own Nix package** (`pkgs.whombat-house`, built only from `apps/house` and what it imports, with its own fixed
  pnpm store hash, and left out of the runtime's and the web's sources so their builds don't follow its libraries),
  linked into the runtime as `house/`.
- **Its unit** runs the program from the runtime profile's `house/`. It is not part of the runtime target, so a
  server update doesn't restart it. It starts only when its program exists, the house has a native source (a marker
  the server asks the manager to write), and the box's restore quarantine isn't standing
  (`ConditionPathExists=!/persist/backup/quarantine.json`). The update helper (`appliance/helper`, the activator)
  compares `house/` before and after switching the runtime and restarts the unit when it changed, on a rollback, and
  after a restore (`RestartAfterRestore`).
- **Memory**: the unit runs in `whombat-critical.slice`, registered in that slice's sum
  (`whombat.slices.critical.units.whombat-house`, `MemoryMin` 128M, reserved on every box), with `MemoryHigh` 768M
  and `MemoryMax` 1G.
- **Its own user and place**: a fixed user and group (the next free id in `options.nix`); `/persist/house` on its
  own subvolume and quota group. `/persist/house` and `/run/whombat-house` are in `InaccessiblePaths` of the agent,
  the containers, the hosts service, the backup and the sandbox. Its socket `/run/whombat-house/api.sock` is 0660 in
  its group, which only the server's user joins, and the server also sends a service token the house service made
  and keeps only the hash of, as the hosts hub does (Node can't ask a socket who its peer is). The contract is Zod
  JSON lines, versioned, accepting the previous version. `pnpm dev` runs it.
- **Its store**: SQLite (`node:sqlite`). Migrations only add, with a floor, like the server's database. History is
  bounded: raw changes for 14 days, hourly figures and energy for two years. Secrets (cloud tokens, app keys, pairing
  keys) are sealed with a key in `/persist/secrets/house.key`, given to the unit as a credential.
- **Checkpoints, backup files and restore**:
  - The house service writes its export (`VACUUM INTO`) and its sealing key into `/persist/house-backup`, which the
    backup reads as the checkpoint's `house` source, at the same checkpoint as the server's database.
  - A backup file's `house` category also carries the house service's pairings, devices, settings, automations and
    hourly figures, not its raw history. Secrets travel unsealed only inside the file's own encryption and are sealed
    again with the new box's key, as sign-ins are.
  - After either restore the house service controls nothing, and house automations stay paused, until the owner says
    the old box is off (the box's quarantine answer).
- **Updates**: once a house has native devices or automations, the house service reporting ready counts in the
  update's health check, and the helper keeps the previous `house/` to go back to.
- **Network**, as each integration declares (mDNS, SSDP, broadcast, a multicast group, listener ports), for the house
  service's user only, in a chain of its own that ends by dropping everything else:
  - inbound on the home network's interfaces only, from private, link-local and multicast sources, to the declared
    discovery ports and a fixed block of listener ports outside the range the agent's containers use;
  - outbound to private, link-local, multicast and broadcast addresses on the home network (never the cloud metadata
    addresses `169.254.169.254`, `100.100.100.200`, `fd00:ec2::254`), to the box's resolver (`127.0.0.53` and
    `127.0.0.54` on port 53), and to public addresses (never non-public ones) on 443;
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
- **Versions, switching off and moving.** The server owns the definition and hands the house service a copy with a
  version number. Turning one off raises the version; the house service takes the newest versions before it runs
  anything after it reconnects, and a run of an older version stops at its next step. While the house service can't
  be reached the automation shows "Turning off…", and the owner is told after two minutes. Moving an automation to the
  other engine waits until the old one has confirmed it stopped; until then it shows as moving.
- **What they may do by themselves**, a narrower list than `use`: lights, fans, switches marked everyday, covers
  that aren't doors, climate within limits, media, watering valves for at most the run time the owner set, Whombat
  scenes whose every action is on this list, helpers, notices to people with `alerts`. In the safe direction they may
  also lock a lock and arm the alarm mode. Never unlock, disarm, open or close a door, gate or garage, another valve,
  a button, an unmarked switch, or a Home Assistant scene or script. One more exception: a siren may sound while the
  alarm mode is armed and its alarm fires, and stops after five minutes.
- **Time limits survive a crash.** A watering run or a siren uses the device's own time limit when it has one;
  otherwise the house service keeps the deadline in its store and, after any restart, first switches off whatever has
  passed its deadline.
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
- **Before a move** Whombat lists what depends on the device, Home Assistant's side through `search/related`. In
  milestone 5 a device that an older Whombat automation names (a `home_state` trigger, a `run_action` step) doesn't
  move; from milestone 6 those automations are rewritten to the house device in the same commit (tested like AR-59).
  A device that one of them names in a way the house can't express isn't moved.
- **A move is a saved record** of its steps (prepare, switch, check, confirm), which carries on after a restart. The
  old source stays configured until the owner confirms the device works.
- **History moves too**: Home Assistant's long-term hourly statistics for moved energy and climate sensors are
  imported (milestone 6).
- **Switching Home Assistant off is a test**: the house counts as moved when the inventory's agreed list works with
  Home Assistant off, after a reboot and with the internet off.

## Alerts, pictures and room screens (milestone 3)

- House alerts are checks in What Whombat watches, for people with `alerts`. They start on only when something is
  wrong now or the house is at risk: a leak, smoke, carbon monoxide, a freezer or fridge that is warm, a source that
  stopped working. Everything else starts off: a battery running low, a device offline, a door left open, the house's
  own warnings. A member's push for one is a `house_alert` push (sent to control as its existing generic kind) with a
  link to the room (a House room link, which older apps get as House); members' push targets allow it only with
  `alerts`.
- Camera stills reach a member only through `house.image`, with `cameras`; members' downloads stay closed otherwise.
- Room screens are a kind of display of their own: always showing (they ignore the box screen's locked view and
  can't unlock it), signing their taps as a screen principal made for each, acting through `screen.house.act` within
  their room's widgets, and following a read-only `house` subscription scoped to their room. The Home Assistant desk
  widgets read the house only when their connection is one of its sources.

## The order to build in

Each step lands on `main` and goes to Beta.

1. **House on the Home Assistant bridge.**
   - **1a, for the owner**: the model and contract, the server's house module, the shared live socket, setting up a
     house (or an empty one), rooms and groups from Home Assistant's areas and floors, classifying switches, buttons
     and covers, room sheets and device detail, everyday and door actions with their records, why it's on,
     Technical and the grid figure read only from Victron and Home Assistant, a source not answering; House on the
     owner's web and phone.
   - **1b, members**: permissions, the members' allowlist and guards, per-viewer live frames, `house.changed`, House
     on members' phones and web, the backup file's category.
2. **The inventory** of the house's Home Assistant, in House settings.
3. **Members and screens**: Whombat scenes and a room's All off; Dusty's house tools; Home, Away or Unknown;
   house alerts and their pushes; camera stills; room screens (lights, blinds, scenes, a still), signed as the screen
   and always showing (changes DK-03, DK-138 and DK-157 for room screens); the Home Assistant desk widgets read the
   house.
4. **The house service**: the program, its package and unit, its store, checkpoints, backup files and restore, the
   release gate and readiness, the socket, the network rules, the integration framework with discovery and setup
   steps.
5. **The first native integrations**: Hue, Shelly and HomeWizard, shared with Home Assistant, moving device by device
   with a way back. A real room runs on them through a server restart, a house service update and a restore onto a
   spare box.
6. **House automations**: triggers, conditions, the allowlist, helpers, sequences, scene triggers and schedules,
   where each runs; history, energy and the import of Home Assistant's statistics; older automations rewritten to
   house devices; Home Assistant's automations switched off as their replacements arrive.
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
