# Whombat House (plan)

Status: proposed 3 December 2026, revised after the council's first round. Its choices are recorded in
`docs/decisions/house.md` (HOU-01…) and, once accepted, in `DECISIONS.md`. The visual reference is
`docs/design-handoff/house/house.html` (a made-up household: Sam the owner, Anna, Mara, Tijn).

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
  connection's page, or by asking Dusty. Then House joins the places: on the web after Servers; on the owner's phone
  as a tab (Chat · Inbox · House · Automations · Settings); on a member's phone as Chat · House · Settings. Without a
  house nothing changes. The connections stay in Connections too.
- **The House page**, top to bottom:
  - one line: what needs a look (only for people who get alerts), lights on, inside temperature, outside weather;
  - **For you**: the person's own row of tiles (rooms, devices, scenes, a gate they may open). It starts from the
    rooms the owner gave them, at most eight tiles; they pin or remove tiles themselves;
  - an alert line when something needs someone (the freezer is warm), only for people who get alerts;
  - **People**: Home or Away, only for people who share it;
  - **Rooms** in the owner's groups, each tile a room with its temperature and lights;
  - **Doors and gates**, for people who may open them, with a confirm;
  - **Technical** (owner, or a member given it): heat pump, solar, battery, folded with More detail;
  - **House settings** (owner only): the sources (the connections that feed the house), rooms and groups, members'
    permissions, wall screens.
- **A room** opens a sheet: its lights with why each is on ("On since 17:48 · Lights on at sunset", "On since 18:20 ·
  Anna", or just "On since 17:48" when the cause isn't known), blinds, temperature.
- **Wall screens belong to a room.** A kitchen screen shows the clock, weather, the shared family calendar, a
  driveway still, the kitchen's lights and safe scenes. Doors, locks and the alarm are off on wall screens unless the
  owner turns them on, and then they need the screen's PIN. There is no Dusty on a wall screen.

## Who may do what

The owner sets each member's house permissions; nobody else does (not admins). A member starts with none.

| Permission | What it allows |
|---|---|
| `see` | The House place: rooms, their temperatures, which lights are on. |
| `use` (needs `see`) | Lights, switches, fans, blinds and windows that aren't doors, room temperature within the owner's limits, and Whombat scenes whose every action they may do. |
| `doors` | Locks, gates, garage doors and the alarm mode, each with a confirm. |
| `cameras` | Camera stills. |
| `alerts` | The alert line, alert notes on tiles, and house alert pushes. |
| `technical` | The Technical section. |

- **Everything a member can't see is "not found"**, the same in reads, live frames, replays, For you, images and
  Dusty's answers. Revoking a permission drops it from their open views at once.
- **Someone tapping a light is that person acting**, not the assistant: no approval card. The tap is signed as them.
- **Sensitive actions confirm on the box.** Opening a door asks the box for a one-time confirm (bound to the session,
  the action, the device and its source, good for a minute); the second call runs it, the box checks the permission
  again, and the answer says what the device did or that it couldn't be confirmed. A gate pulse whose result is
  uncertain is never sent again by itself.
- **Home Assistant scenes and scripts are opaque**: only the owner runs them, never members, wall screens or
  automations. Whombat's own scenes are checked action by action against the caller.
- **A connection on Look only** gives the house no controls.
- **Dusty in the house.** In the first milestone only the owner's turns get Dusty's house tools. Once a house exists,
  a member's turn no longer gets the write tools of the connections that feed it (Home Assistant, Victron, Protect).
  In the second milestone members' turns get house tools that check the asking member's permissions. Members still
  never make automations.
- **Where you are is yours to share.** Each person turns sharing on in their own Settings, from the Whombat app:
  Home or Away only, from a geofence around the box's place on their phone, no coordinates stored. Find My and Home
  Assistant's people never feed House. Someone not sharing is "Not sharing where they are".

## Where data lives

- **The server's database** (through the commit pipeline) owns the household: the house, rooms and groups, which
  device is in which room, each device's Whombat id and its source, For you, permissions, sharing, wall screens,
  automation definitions, and the record of what Whombat itself did (who, what, when, through which source).
- **Each engine owns its devices' state.** The Home Assistant bridge reads Home Assistant; the house service keeps its
  own pairings, native devices, live state, causes, history and a copy of the house automations it runs. Device
  state is never written into the server's database, and device rows never move between stores.
- **The audit log gets meaningful events only**: a person's or Dusty's action, a door, a lock, the alarm, an
  automation's run, an alert, a source that stopped working. Everyday state changes stay with the engine.
- **Stable ids.** Rooms, groups, devices and scenes have Whombat ids. A device's source is a separate mapping
  (`engine`, external id). Moving a device to another engine changes only the mapping; For you, wall screens and
  automations keep pointing at the same device.

## The house model (`packages/core`)

Zod, pure, the same whatever runs the devices:

- **House**: rooms in groups, devices outside rooms (a charger, the watering) in an "Other" group, people, the owner's
  choices.
- **Device**: a thing with a room, a source and a few **capabilities**: `light` (on, brightness, colour temperature,
  colour), `switch`, `fan`, `cover` (position, tilt; a `door`, `gate` or `garage` cover needs `doors`), `climate`
  (temperature, target with the owner's limits, mode), `lock`, `alarm`, `valve`, `sensor` (number, unit, kind),
  `binary` (open, motion, leak…), `camera` (still), `media`, `energy` (power, energy, direction), `button`, `scene`.
  Each capability says whether it is available, read-only, its ranges and steps, and whether it needs a confirm.
- **A device shows the readings that matter.** On the bridge: entities without a category that aren't hidden or
  disabled, mapped by domain and device class, at most a handful per device; the rest is under More detail.
- **Causes**: what Whombat did is in its own record; other causes come from the engine when it knows them.

## The engines

The server's house module (`apps/server/src/house/`) talks to engines through one interface (Zod in core):

1. **The Home Assistant bridge**, in the server, on the existing connection. It stays there for good and is removed
   when the last house has moved off. It reads Home Assistant's registries (areas, floors, devices, entities) over its
   socket, keeps one lasting socket per connection subscribed to the mapped entities only (shared with the smart-home
   triggers), never reads every state, and works with a non-admin Home Assistant user. It acts through its own house
   action executor. For "why it's on" it reads Home Assistant's logbook for the open room only, around each light's
   last change, cached, and maps Home Assistant users to people through a list the owner sets.
2. **The server's own kinds**: Victron and Protect stay where they are and feed the house's Technical section and
   camera stills through the same interface.
3. **The house service** (`whombat-house`), from milestone 3, for every native integration.

## The first milestone's contract

Session operations, all in `@whombat/protocol` with their Zod shapes in `@whombat/core`, on the next session protocol
minor after `main`'s when it lands:

| Op | Who | What |
|---|---|---|
| `house.status` | everyone | Is there a house, and what may this viewer do: cheap, for the menu. |
| `house.overview` | `see` | The House page for this viewer: summary, For you, rooms, doors, Technical, as far as their permissions reach. |
| `house.room` | `see` | One room's devices, their readings and why each light is on. |
| `house.act` | `use`, `doors` | One typed action on one device or scene. A sensitive one first answers with a confirm; the second call with it runs. |
| `house.forYou.set` | `see` | The viewer's own For you row. |
| `house.setup` | owner | Set up a house from its sources, or take it away. |
| `house.rooms.set` | owner | Rename, group, order rooms; move a device to a room. |
| `house.permissions.set` | owner | A member's house permissions, rooms and For you start. |

- **Live updates**: a `house` topic, projected per viewer by their permissions (members' sessions get it although
  other burrow-wide frames stay dropped), with room summaries and only the open room's devices, at most about one
  frame a second per session.
- **Members** get the first five ops in their allowlist, each with a guard on its input.
- **Older apps** (below the minor) get no House and keep today's Connections. A backup file names the new schema.
- **The release gate**: House isn't offered to members while the release the box would go back to doesn't know the
  house tables.
- **Copy** in English and Dutch; new colours (`lit`, `lit-ink`, `lit-dot`) are tokens in `@whombat/tokens` with
  contrast tests; a What's new line; an architecture page `docs/architecture/house.md`.
- **Visual check**: the app against `house.html#sam` at 1440×900 and `#anna` at 390×844, in both themes.

## The house service

A program of its own on the box, in TypeScript on Node 24, in this repository:

- **Its own Nix package** (`pkgs.whombat-house`, built only from `apps/house` and what it imports), linked into the
  runtime as `house/`. The update helper restarts `whombat-house.service` only when that path changed, and on a
  rollback. The unit is outside the runtime target and outside the boot check; a host release brings the unit first,
  and the unit does nothing while its program is missing.
- **Its own user and place**: `/persist/house` (a subvolume with a quota), hidden from the agent, the containers and
  the other services; its socket `/run/whombat-house/api.sock` (0660), which checks that the peer is the server's
  user. The contract is Zod JSON lines, versioned, accepting the previous version. `pnpm dev` runs it too.
- **Memory**: a protected floor and a hard cap (`MemoryMin` 128M, `MemoryHigh` 768M, `MemoryMax` 1G).
- **Its store**: SQLite (`node:sqlite`). Migrations only add, with a floor, like the server's database. History is
  bounded: raw changes for 14 days, hourly figures and energy for two years. Secrets (cloud tokens, app keys, pairing
  keys) are sealed with a key the box keeps outside the store.
- **Backup and restore**: an exporter (`VACUUM INTO`) the backup asks for, like the hosts hub's, in every backup and
  every backup file. A restored house service starts in quarantine: no device is touched until the owner confirms the
  old box is off.
- **Network**: its own rules, on the home network only: mDNS, SSDP, KNX multicast, Matter, and a fixed block of ports
  for its listeners (Apple Home bridge, NibeGW, Sonos callbacks, webhooks); outbound to private addresses, link-local
  and multicast, and to public addresses on 443 for cloud integrations; never the box's own services. It rebinds
  after a network move.
- **Release gate**: no device moves to the house service and no house automation runs while the release the box
  would go back to doesn't know the house service at this store version.

## Integrations

- **Rebuilt, not ported.** Each is written in TypeScript from the maker's documentation, around Whombat's model.
  Home Assistant's code is read for quirks, never copied; its recorded device replies may be reused with credit in
  `THIRD_PARTY_NOTICES.md`. The `nibe` library's per-model register tables aren't copied: Nibe's own register export
  is the source.
- **Compiled into the house service** and shipped in Whombat's signed release. Nothing is loaded at run time: no
  plugins, no generated programs, no Home Assistant custom components. Simple Modbus or HTTP devices can still be a
  device description for built-in drivers, which Dusty writes and the owner switches on.
- **Libraries**: maintained MIT, Apache, ISC or MPL-2.0 libraries where they exist (zigbee-herdsman, zwave-js,
  matter.js, knxultimate, esphome-native-api, sonos, modbus-serial, hap-nodejs, hap-controller); Whombat writes its own
  where one is stale (Hue, Chromecast) or missing (Nibe). Native modules (`serialport`) are built in the house
  service's own package, without build tools in the box.
- **One shape**: what it finds on the network; how it is set up, in steps (a card Dusty fills, a button to press on
  the hub, a PIN, a sign-in, a file to import such as a KNX project, a pairing window); several instances (five Hue
  bridges); push or poll; its devices and capabilities; actions with limits; whether it can share a device with Home
  Assistant or must take it over; tests against recorded replies.
- **Cloud sign-ins**, per maker: a public client (PKCE or device code) where the maker offers one; otherwise a
  sign-in broker in control (private repository) with Cybex's registration, and for boxes without Link the person's
  own client. No secret ships in the box. The legal texts name each service.

## Automations

- People make automations in Whombat's one Automations list.
- **House automations** run in the house service: triggers in the house (a state, a state held for a time, a number
  crossing a line, sunrise and sunset with an offset, a schedule, a button), conditions (state, presence, time, sun,
  a helper), actions (lights, switches, fans, climate within limits, covers that aren't doors, gates or garages,
  Whombat scenes whose actions pass the same list, a helper, a notice to people with `alerts`), and what happens when
  it starts again while running (restart or ignore). No ten-minute default cooldown; a limit on runs per hour stops a
  loop. Helpers: a mode switch, a number, a timer. Scripts become named sequences.
- The server hands down only automations without an Ask step, as a versioned copy with exact targets and limits;
  the house service runs them at once, also while the server is down, and keeps a record the server reads and
  signs. Turning one off reaches the house service at once or, if it can't be reached, before anything else does. A
  missed schedule doesn't run late. An interrupted action runs again only when it comes out the same twice.
- Automations that need Dusty, mail or an approval stay in the server.
- **Locks, alarms, gates, garages and valves never act by themselves**: DAU-03 stays.

## Moving a device off Home Assistant

- **One device, one active source.** Moving changes the device's source, nothing else.
- **Per integration**: one that can share a device with Home Assistant moves device by device; one that must take it
  over (NibeGW sends to one address, HomeKit devices pair with one controller, a radio network moves whole) moves as a
  whole, with a step that switches it off on Home Assistant's side.
- **Before a move** Whombat lists what depends on the device: Home Assistant automations, scripts and scenes, its
  Apple Home bridge, Whombat automations and widgets. Whombat automations and widgets are rewritten to the same
  device in the same commit (tested like AR-59). Home Assistant automations that name it are switched off in Home
  Assistant after the owner's yes. A device that a Whombat automation names in a way the house can't express isn't
  moved.
- **Each move can go back**: the old source stays configured until the owner confirms the device works.
- **Switching Home Assistant off is a test**: an inventory of what the house uses (integrations, custom ones,
  automations, scripts, helpers, notifications, the Apple Home bridge) marks each as moved, decided by the owner, or
  blocking. The house counts as moved when the agreed list works with Home Assistant off, after a reboot and with the
  internet off.

## The order to build in

Each step lands on `main` and goes to Beta.

1. **House on the Home Assistant bridge.** The model and contract; the server's house module; set up a house; House
   on the web and phones; rooms and groups from Home Assistant's areas and floors; For you; room sheets; why it's on;
   doors with the box's confirm; members' permissions; Technical from Victron; Dusty's house tools for the owner.
2. **Members and screens.** Members' Dusty house tools; sharing Home or Away from the app and People; house alerts as
   checks; room screens with controls, stills and a PIN for doors.
3. **The house service.** The program, its package and unit, its store, backup and restore, quarantine, the release
   gate, its network rules, the socket contract, the integration framework with discovery and setup steps.
4. **The first native room.** Hue, Shelly and HomeWizard, and moving a device with its way back. A real room runs on
   them through a server restart, a house service update, and a restore onto a spare box.
5. **The harder local ones.** ESPHome's own API, KNX with a project import, Nibe over NibeGW and Modbus.
6. **House automations.** The inventory of the real house's automations and scripts first; then triggers,
   conditions, actions, helpers, sequences, scenes, history and energy.
7. **The rest of the real house.** The Apple Home bridge; Sonos; Motion Blinds; DoorBird; the alarm mode; cloud
   sign-ins and Miele, Home Connect, Netatmo, SmartThings, MELCloud; HomeKit devices; Apple TV.
8. **Switching Home Assistant off** in the real house: the inventory, the test, the bridge's removal from that house.
9. **Open standards**: Matter (paired with a code shared from Apple or Google Home first), Zigbee on a network
   coordinator, Z-Wave, Thread through existing border routers.
10. **On request**: integrations people ask for, most used first.

Left out until someone asks: live camera video, TVs, printers, DLNA, Twinkly, Roomba, Chromecast, talking to Dusty on
a wall screen, unattended locks and alarms.

## Risks

- **Upkeep never stops.** Every integration has recorded-reply tests. A box reports an integration that stopped
  working through Reports to the Whombat Team, with the owner's consent, sending only the integration, its version
  and an error code.
- **Cloud makers** can be slow or refuse a registration; such a maker is a named blocker for the move, not a silent
  gap.
- **A box that stops stops the house's automations.** Switches bound directly to lights (KNX, Zigbee bindings) keep
  working; safety stays on the devices; turning on house automations suggests night update hours.
- **Scope.** The real house first; open standards next; the long tail waits for requests.
