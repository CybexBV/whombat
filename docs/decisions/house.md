# Whombat House (HOU)

The owner asked on 3 December 2026 for Whombat to replace Home Assistant fully: every integration Whombat's own, Home
Assistant only a bridge while a house moves over. The plan is [docs/house/plan.md](../house/plan.md); the visual
reference is `docs/design-handoff/house/house.html`. The council reviewed it before the build.

Rows that change a decision in force name it; its own file is marked when the milestone that changes it lands.

## What it is

| # | Decision | Why |
|---|---|---|
| HOU-01 | **Whombat replaces Home Assistant fully.** A household runs its house from Whombat; Home Assistant is a bridge while a house moves and is switched off at the end. | The owner's goal: one easy place for the house, with Dusty, instead of a second system to look after. |
| HOU-02 | **It lives in this repository and on the box**: the house model in `@whombat/core`, the server's house module, the apps, and the house service `apps/house`. | Whombat already has the apps, remote access, push, screens, approvals and backups a house needs; splitting repositories cost six steps per contract change before (`one-repo.md`). |
| HOU-03 | **Named House, not Home**: the place, `apps/house`, the unit `whombat-house`, the ops `house.*`. | "Home" already names the Home screen, `WHOMBAT_HOME` and the maintainer's box. |

## What people see

| # | Decision | Why |
|---|---|---|
| HOU-04 | **A house exists once the owner sets one up** (`house.setup`, from a Home Assistant, Victron or Protect connection's page, or through Dusty), not because a connection of some kind exists. Then House is a place: on the web after Servers (changes FSW-01), on the owner's phone as a tab, Chat · Inbox · House · Automations · Settings (changes PSH-01, AP-6310), on a member's phone Chat · House · Settings (changes MC-32). The connections stay in Connections. | People without a house see nothing new; an outage of one connection doesn't make House disappear; the phone bar held five tabs before. |
| HOU-05 | **The house is shown as rooms, not devices**: a status line, For you, an alert line, People, Rooms in the owner's groups, Doors and gates, Technical, House settings (owner). A room opens a sheet with its devices. | Households use a few controls in a few rooms; Home Assistant's own 2026 default and its 2024 survey point the same way. |
| HOU-06 | **For you is each person's own row**: it starts from the rooms the owner gave them and the doors they may open, at most eight tiles, nothing learned; they pin or remove tiles. | Each person uses the house differently, without anyone building dashboards. |
| HOU-07 | **A light says why it is on only from evidence**: Whombat's own record of who acted, or Home Assistant's logbook read for the open room around the light's last change, with Home Assistant users mapped to people by the owner. Otherwise "On since 17:48". | One shared Home Assistant user can't tell people apart, and a guessed cause is worse than none. |
| HOU-08 | **Rooms and groups start from Home Assistant's areas and floors** (one group without floors), read once; after that Whombat owns them and never writes back. New areas are offered. | The owner's layout is the start; Whombat's own grouping must survive the move off Home Assistant. |
| HOU-09 | **The few readings that matter**: on the bridge, entities without a category that aren't hidden or disabled, mapped by domain and device class, a handful per device; the rest under More detail. | A heat pump with 1,586 entities is what makes Home Assistant hard to use. |

## Who may do what

| # | Decision | Why |
|---|---|---|
| HOU-10 | **Members' house permissions, set only by the owner** (not admins), none to start: `see`; `use` (needs `see`: lights, switches, fans, covers that aren't doors, climate within limits, Whombat scenes they may fully do); `doors` (locks, gates, garage doors, the alarm mode); `cameras`; `alerts`; `technical`. Whole house, not per room. | A partner or child must use the house without the owner's yes; doors, cameras and the technical part stay the owner's choice. |
| HOU-11 | **What a member can't see is "not found"** in every read, live frame, replay, For you tile, image and Dusty answer; revoking drops it from open views at once. | One leak path is enough to break the promise. |
| HOU-12 | **A person's tap is that person acting**: signed as them, no approval card, through the commit pipeline, the device call after the commit, its outcome recorded as done or not confirmed. | The person is acting, not the assistant; writes stay in one pipeline. |
| HOU-13 | **Sensitive actions confirm on the box**: `house.act` first answers with a one-time confirm bound to the session, action, device and source, good for a minute; the second call runs after checking the permission again. A gate pulse whose result is uncertain is never sent again by itself. | A confirm only in the app can be skipped; a repeated gate pulse can open a closed gate. |
| HOU-14 | **Home Assistant scenes and scripts are the owner's only**: never offered to members, wall screens or automations (as DAU-03). Whombat's own scenes are checked action by action against the caller. | Their contents are opaque and can unlock a door. |
| HOU-15 | **A connection on Look only gives the house no controls.** | The owner's limit on a connection holds everywhere. |
| HOU-16 | **Dusty and the house**: in milestone 1 only the owner's turns get house tools; once a house exists, a member's turn isn't served the write tools of the house's sources (changes MC-22 for those connections). In milestone 2 members' turns get house tools that check the asking member's permissions. Members still never make automations (MC-43). | A member's turn runs with the owner's connections; without this, Dusty would open a door a member may not. |
| HOU-17 | **Where you are is yours to share**: each person turns it on in their own Settings, Home or Away only, from a geofence on their phone, no coordinates kept. Find My and Home Assistant's people never feed House. | Location is personal; a household page must not track people quietly. |
| HOU-18 | **Room screens belong to a room, not a person**: a display enrolled with a room (changes DK-02, DK-146), its session limited to the devices its widgets show and what the owner allows on wall screens. Doors, locks and the alarm are off unless the owner turns them on, then behind the screen's PIN; the calendar is a shared one the owner picks; no Dusty; locked, it hides people and doors (DK-157). | A kitchen screen is used by everyone, so it must never carry anyone's account or the owner's assistant. |

## Where data lives

| # | Decision | Why |
|---|---|---|
| HOU-19 | **The server's database owns the household** (house, rooms, groups, device placement, Whombat ids and sources, For you, permissions, sharing, wall screens, automation definitions, the record of what Whombat did), written through the commit pipeline. | One writer for what people decide, as A-04 says. |
| HOU-20 | **Each engine owns its devices' state**: the bridge reads Home Assistant; the house service keeps pairings, native devices, live state, causes, history and its copy of house automations. Device state never enters the server's database, and device rows never move between stores. | Like the hosts hub (ONE-11): fast-changing state stays with the program that owns the devices. |
| HOU-21 | **The audit log gets meaningful events only**: actions by people or Dusty, doors, locks, the alarm, automation runs, alerts, a source that stopped working. | Signing every state change would flood the append-only log. |
| HOU-22 | **Stable Whombat ids** for rooms, groups, devices and scenes, with a separate mapping to the source (engine, external id). | A move changes only the mapping; For you, screens and automations keep working. |

## How it is built

| # | Decision | Why |
|---|---|---|
| HOU-23 | **One house model in `@whombat/core`**: house, rooms, groups, devices with typed capabilities (light, switch, fan, cover, climate, lock, alarm, valve, sensor, binary, camera, media, energy, button, scene) that say availability, read-only, ranges and confirm; causes; permissions. | The apps and Dusty see one model while engines change underneath. |
| HOU-24 | **The server talks to engines through one interface**: the Home Assistant bridge (in the server, for good until the last house moved), the server's own kinds (Victron, Protect), and the house service. | The bridge already owns its connection's credentials and triggers; moving it would build it twice. |
| HOU-25 | **The bridge** reads registries over Home Assistant's socket, keeps one lasting socket per connection subscribed to mapped entities only (shared with the smart-home triggers), never reads every state, works with a non-admin user, and acts through its own house executor. | The real house has 6,000 entities; today's reads are built for 48 controls. |
| HOU-26 | **Live updates on a `house` topic**, projected per viewer by permission (members get it, changing MC-31 for this topic), room summaries plus the open room's devices, at most about one frame a second per session. | Power sensors change every second; members see only what they may. |
| HOU-27 | **The first milestone's ops**: `house.status`, `house.overview`, `house.room`, `house.act`, `house.forYou.set` (members too, guarded), `house.setup`, `house.rooms.set`, `house.permissions.set` (owner). Older apps get no House; a release gate keeps House from members until the way-back release knows it. | A builder needs the exact surface; older apps and rollbacks must stay safe (MC-06, MC-33). |

## The house service

| # | Decision | Why |
|---|---|---|
| HOU-28 | **`whombat-house` is its own program**: TypeScript on Node 24, its own Nix package linked into the runtime as `house/`, restarted only when that path changed and on rollback, outside the runtime target and the boot check, inert while its program is missing. | Lights and schedules keep working while the server, Dusty, the internet or Link are down or updating. |
| HOU-29 | **Its own user, subvolume and socket**: `/persist/house` with a quota, hidden from the agent, containers and other services; `/run/whombat-house/api.sock` checking the server's user; versioned Zod JSON lines accepting the previous version; MemoryMin 128M, MemoryMax 1G. | Like the hosts hub; the server and the house service restart at different times. |
| HOU-30 | **Its store is SQLite** (`node:sqlite`): migrations only add, with a floor; raw history 14 days, hourly figures two years; secrets sealed with a key kept outside the store. | A house's state must survive restarts; history and secrets must not grow or leak. |
| HOU-31 | **Backup, restore and quarantine**: an exporter (`VACUUM INTO`) in every backup and backup file; a restored house service touches no device until the owner confirms the old box is off; nothing runs in quarantine. | Two boxes must never drive the same house. |
| HOU-32 | **No device moves to the house service and no house automation runs** while the way-back release doesn't know the house service at this store version. | A rollback must never leave devices without a controller (as MC-06, DAU-18). |
| HOU-33 | **The appliance opens the home network for the house service only**: mDNS, SSDP, KNX multicast, Matter, a fixed block of listener ports; outbound to private, link-local and multicast addresses and to public addresses on 443; never the box's own services; rebinding after a network move. | Discovery and local protocols need it; the agent's commands and the server keep their walls. |

## Integrations

| # | Decision | Why |
|---|---|---|
| HOU-34 | **Integrations are rebuilt, not ported**: TypeScript from the maker's documentation, around Whombat's model; Home Assistant's code read for quirks, never copied; its recorded replies reused with credit. | A port copies Home Assistant's shape and must be kept in step with it forever. |
| HOU-35 | **Compiled into the house service and shipped in the signed release**; nothing loaded at run time (no plugins, generated programs or custom components). Device descriptions for built-in drivers stay as ONE-16 says; Whombat's own integration comes first when one exists (changes ONE-17). | The box never runs outside code against equipment (MR-44, ONE-16). |
| HOU-36 | **Maintained MIT, Apache, ISC or MPL-2.0 libraries** where they exist; Whombat writes its own where one is stale or missing; native modules are built in the house service's own package. | Radio stacks are years of work; licences must ship under the contributor agreement. |
| HOU-37 | **Every integration has one shape**: discovery, setup in steps (a card, a hub button, a PIN, a sign-in, a file import, a pairing window), several instances, push or poll, devices and capabilities, actions with limits, shared or taken over, recorded-reply tests. | One framework keeps many integrations reviewable and testable. |
| HOU-38 | **Cloud sign-ins**: a public client where the maker offers one; otherwise a broker in control with Cybex's registration, and the person's own client on boxes without Link. No secret ships in the box. | An open-source box can't hold a secret; makers need registered redirects. |

## Automations and moving

| # | Decision | Why |
|---|---|---|
| HOU-39 | **House automations run in the house service** (changes DAU-01 and DAU-11 for them): house triggers, conditions and the `use` list of actions, helpers and sequences, no default cooldown but a runs-per-hour limit. Only automations without an Ask step are handed down, versioned; turning one off reaches the house first. | They must run at once and while the server is down; Ask steps need the server. |
| HOU-40 | **Locks, alarms, gates, garages and valves never act by themselves** (DAU-03 stays). | A house service that stops must never leave a door open or a valve shut. |
| HOU-41 | **Moving a device**: one active source; per integration shared or taken over whole; dependants listed first; Whombat automations and widgets rewritten in the same commit (as AR-59); Home Assistant automations switched off after the owner's yes; a way back until the owner confirms. | A house never has a day without control, and nothing breaks silently. |
| HOU-42 | **Switching Home Assistant off is a test**: an inventory of what the house uses marked moved, decided or blocking, and the agreed list working with Home Assistant off, after a reboot and offline. | An empty bridge isn't proof the house works without it. |
| HOU-43 | **The build order**: (1) House on the bridge, (2) members and room screens, (3) the house service, (4) Hue, Shelly, HomeWizard and moving, (5) ESPHome, KNX, Nibe, (6) house automations, history, energy, (7) the rest of the real house, (8) Home Assistant off there, (9) Matter, Zigbee, Z-Wave, (10) on request. | Members get value first; the real house moves before the long tail. |
| HOU-44 | **Left out until asked**: live camera video, TVs, printers, DLNA, Twinkly, Roomba, Chromecast, Dusty on a wall screen, unattended locks and alarms, a promise of all 129 most-used integrations. | Scope: each would cost more than it gives a household now. |
