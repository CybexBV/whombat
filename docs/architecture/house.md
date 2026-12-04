# Whombat House

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today. Plan: [house/plan.md](../house/plan.md).
Decisions and their reasons: [house.md](../decisions/house.md), [house-members.md](../decisions/house-members.md),
[house-scenes.md](../decisions/house-scenes.md), [house-presence-alerts.md](../decisions/house-presence-alerts.md),
[house-room-screens.md](../decisions/house-room-screens.md), [house-service.md](../decisions/house-service.md) and
[house-wiring.md](../decisions/house-wiring.md).

Whombat House lets a household view and control its home from Whombat. The server's database owns what people decide
(house, temperature unit, spot and geofence radius, groups, rooms, devices, capability ids, classes, limits, cold
watches, source mappings, Whombat scenes, For you tiles, confirmed user mappings, member permissions, presence
sharing/state, alert episodes, and the action record); each engine owns its devices' live state in memory. Live device
state and people's coordinates never enter Postgres.

## Where it lives

- Model and pure projection: `packages/core/src/domain/house.ts` (Zod shapes, Fahrenheit/Celsius temperature units,
  structured `HouseStatus` discriminated union including `{ kind: 'pressed', at }` for buttons, typed
  `HouseActionErrorCode` + source-only `detail`, unambiguous `HouseNameKey` values plus optional `nameNumber` and
  `HousePhase` (`L1`–`L3`) for Whombat-named Victron devices and readings, int4-bounded `HousePosition`,
  `HouseLiveVersion`, `serverStartId`, door tile metadata, Whombat scene definitions and run outcomes, `HouseSpot`,
  `HouseColdWatch`, presence and alert shapes, room-screen shapes `HouseRoomScreen*`, and ids) and
  `packages/core/src/house/` (`access.ts`, `classify.ts`, `doors.ts`, `scenes.ts`, `project.ts`, `presence.ts`,
  `alerts.ts`, `room-screen.ts`) plus EN/NL copy in `packages/core/src/i18n/messages/house.ts`. Every capability has its
  own id, availability, read-only flag, ranges/steps, `seenWith` (and optional `alsoSeenWith`) and `actedWith` rules,
  and door actions by kind. One rule, `houseClassOf` in `classify.ts`, gives each capability its class, and
  `classifyCapability`, the automation allowlist, scenes, room screens, Apple Home and the owner's lists all follow it:
  the owner's choice when they marked the device; else a door when its class, its source's door kind or a door word
  says so (whole words, `matchesDoorWords`; alarms and sirens aren't door words; door contacts check the room name);
  else the owner's for a setting (`meta.entityCategory` `config` or `diagnostic`, never a door), valves, sirens, Home
  Assistant scenes and scripts and unmapped Home Assistant domains; else everyday, every switch, button and cover
  nobody marked included. Nothing waits for the owner's word (`needsClass` is never true). Classes are derived on every
  read; the stored `device_class` counts only when `owner_set_class` is set, and `houseDeviceClassOf` gives a device's
  class for the lists. An explicit owner device class applies to every capability of that device (readings included); inferred
  door devices without everyday controls stay hidden from viewers lacking `doors` (in rooms and Technical alike, and
  mixed devices omit `deviceClass`); and Technical placement only tightens visibility without loosening a capability's
  own gate. Counts, tiles, room summaries (preferring sensor readings over a button's last press), structured statuses,
  sources not answering, and device details are computed after projecting for the viewer and converting temperatures
  into the house's unit (with no English prose built on the server or in core). The overview's `technicalGroupName` is
  the name the house gave its Technical group (none while it keeps setup's `Technical`); `houseTechnicalName` takes it,
  else the one device in the live `technical` list, as the name the Technical tile, sheet and picker show; that list
  is ordered as a room's devices are (`compareHouseRoomDevices`: position, then name). House and device climate limits store
  their own `unit` (`C` or `F`) and convert only where used: `effectiveClimateLimits` never widens when ranges disagree
  (an empty intersection blocks members, while an owner with an inverted device `min > max` gets `device_range`), owners
  see the device's own converted range while members see limits rounded inward to `0.1°` (min up, max down), and
  `resolveClimateTarget` snaps values within `0.1°` of a converted member or device bound before rounding to the device
  step (pulling back inside when rounding would cross a bound) and checks the exact rounded value sent to the source.
  Room devices sort stably by owner `position`, `name`, and `id` with a keyset cursor naming the last device, and every
  House read reply (`overview`, `room`, `device`) carries the server's `serverStartId` and monotonic per-house
  `liveVersion`.
- Contracts and session protocol (owner from session minor 42, `HOUSE_MINOR`; members and backup `house` category from
  session minor 46, `HOUSE_MEMBERS_MINOR`; scenes from session minor 48, `HOUSE_SCENES_MINOR`; presence, alerts, and
  stills from session minor 49, `HOUSE_PRESENCE_ALERTS_MINOR`; room screens from session minor 50,
  `HOUSE_ROOM_SCREENS_MINOR`; setup preview, setup `deviceClasses` and Beaufort wind `windBft` from session minor 51,
  `HOUSE_SETUP_PREVIEW_MINOR`; the house service's own integrations from 53, `HOUSE_NATIVE_MINOR`; alarm mode from 55,
  `HOUSE_ALARM_MINOR`; Home Assistant automations from 56, `HOUSE_HA_AUTOMATIONS_MINOR`; moving from 57,
  `HOUSE_MOVING_MINOR`; Apple Home from 58, `HOUSE_APPLE_HOME_MINOR`; history and energy from 59,
  `HOUSE_HISTORY_MINOR`; house automations from 60, `HOUSE_AUTOMATIONS_MINOR`; members listing and running scenes
  from 63, `HOUSE_MEMBER_SCENES_MINOR`; automations that can disarm from 64, `HOUSE_ALARM_AUTOMATIONS_MINOR`; light white
  levels, trigger ids, months, readings in alerts and media sources from 69, `HOUSE_AUTOMATIONS_EXTENDED_MINOR`;
  standalone scene/script/helper adoption and scene lock splitting from 75, `HOUSE_WIRING_MINOR`; a room screen's picked doors, whole-house
  scenes and calendar, and House's own desk widgets from 76, `HOUSE_WALL_SCREENS_MINOR`; Whombat-owned energy
  meter picks from 77, `HOUSE_ENERGY_PICKS_MINOR`; Move all matched, Nibe coil matching, NibeGW handover and
  `house.native.configure` from 78, `HOUSE_HEATING_MOVES_MINOR`; UniFi Protect moves and `smart_detection` from 79,
  `HOUSE_PROTECT_MINOR`; the alarm's trial run and moved Home Assistant alarm panels from 80,
  `HOUSE_ALARM_MOVE_MINOR`; Home or Away from a locked phone from 81, `HOUSE_PHONE_PRESENCE_MINOR`; button event kinds, trigger-device alert parts, expanded helper kinds, sequence summaries
  and `or`-group summary checks from 82, `HOUSE_IMPORT_LEFTOVERS_MINOR`; native-first setup preview from 83,
  `HOUSE_SETUP_FIRST_MINOR`):
  `packages/core/src/contracts/house.ts` (`api.house`:
  `house.status`, `house.overview`, `house.room` with cursor/limit paging and room scenes on minor 48+, `house.device`
  with cursor/limit paging, `house.act`, `house.door`, `house.scenes`, `house.scene.set`, `house.scene.remove`,
  `house.scene.run`, `house.forYou.set`, `house.settings` including owner-only `excludedEntities`, `spot`, and
  `houseThingId`, and active members' House permissions alongside Dusty access, `house.devices`, `house.preview`,
  `house.setup` with optional owner `deviceClasses`, and `houseSetup` merging same-named rooms (case and spacing folded)
  on the same floor across catalog and native sources (preserving the catalog `externalAreaId`; `setup-rooms.ts`),
  `house.remove`, `house.rooms.set`, `house.devices.set` including `coldWatch`, `house.people.set`,
  `house.permissions.set`, `house.presence`, `house.presence.set`, and `house.image` listed in `EXPORT_READ_OPS`, plus
  declared `HOUSE_ERROR_CODES` returned in `details.code` on pre-commit refusals),
  `packages/core/src/contracts/mcp-house.ts` (Dusty's six House tools: `house_overview`, `house_room`, `house_device`,
  `house_act`, `house_scene_run`, `house_door`), `packages/core/src/contracts/realtime.ts` (ephemeral `house` topic
  carrying compact diffed `house.update` and `house.reset`, both with `serverStartId`, and content-free `house.changed`
  on a member's `me:` topic), `packages/protocol/src/session/house.ts` (ephemeral `house.watch`, owner
  `house.roomScreens.{list,add,update,remove}`, and room-screen-only `screen.house.{state,act,image}`),
  `packages/protocol/src/session/members.ts` (eleven member House ops in `MEMBER_SESSION_OPS`, presence and stills
  among them; none in `ADMIN_SESSION_OPS`), `operation-safety.ts` (`house.door`, `house.remove` and
  `house.roomScreens.add` never resent; `house.act`, `house.permissions.set`, `house.scene.set`, `house.scene.run`, and
  `screen.house.act` use receipts; `house.scene.remove` and `house.roomScreens.remove` are destructive; `house.watch` is
  ephemeral; `house.presence.set` is in `SECRET_API_OPS` with `retry: 'never'` so command receipts keep no presence
  history), `packages/client/src/paths.ts` (`/house` in `BURROW_ROUTES`), and `assistant-settings/house.ts` (all House
  and room-screen ops excluded from Dusty's generic settings tools).
- Shared Home Assistant live socket and typed service planner:
  - `apps/server/src/things/kinds/ha-live.ts` (`HaLivePool`, built on `ha-socket.ts` with explicit `unsubscribe_events`
    handles, late-accept unsubscribe cleanup for timed-out subscriptions, `maxPayload` close detection with send-order
    first-event culprit tracking via `payloadTooLargeKey`, capped fast-reconnect backoff per time window, and
    synchronous close): keeps one 4 MiB live WebSocket per Home Assistant connection, shared by smart-home triggers
    (`automations/home-triggers.ts`, where `HomeFollower` splits its trigger entity set on culprit `maxPayload` closes
    and excludes and logs single oversized entities) and Whombat House (`house/ha-bridge.ts`). Each consumer owns
    independent subscriptions (triggers, stable House base batches, stable watched-room batches, and registry updates);
    failed subscriptions retry with backoff while the socket stays up. Reconnects occur only when address or credentials
    (`callTarget`) change (never on token refreshes or room watches), verify the open generation before storing a
    freshly read connection row, hand over or schedule a reconnect if an open is superseded, and verify the open
    socket's target before `call()` sends (`call()` returns `not_sent` if a socket never opened). Bulk registry/state
    reads open a short-lived 32 MiB socket of their own (`withReadSocket`) so large replies never stall or drop
    triggers.
  - `apps/server/src/things/kinds/home/ha-plan.ts`: shared typed service planner used by both Home Assistant's
    connection page Controls (`ha-controls.ts`) and House actions. Refuses Look-only connections, binds every call to
    the connection's `callTarget`, checks domain/service/feature bits (refusing missing `supported_features` on covers
    and alarms), resolves climate targets with `resolveClimateTarget` (unit-aware rounding and bound snapping), refuses
    unknown states on doors and toggles, derives `toggle`'s outcome from HA's reported state, blocks door-word matches
    on `house.act` unless the entity is a setting (`namesADoor`), and tags every thrown error with a structured `HouseActionErrorCode` (`houseActionErrorCodeOf`,
    mapping `not_allowed` to `'not_allowed'`).
- Server House module: `apps/server/src/house/`:
  - `engine.ts`: unified `HouseEngine` interface for sources.
  - `ha-mapper.ts`: pure Home Assistant mapper for the 4 registries (`area`, `floor`, `device`, short `entity`),
    extended entries (`config/entity_registry/get_entries`), full states (`get_states`, including state-only YAML
    entities), live state translation (mapping HA `button`/`input_button` ISO states to `state.lastPressedAt`), and
    three-pass registry diffing (`diffSourceDiscovery`, matching each stored row at most once, ignoring unchanged
    unmapped areas in `diff.changed`, and applying the 7-day `gone` rule).
  - `ha-bridge.ts`: Home Assistant bridge engine on `HaLivePool` (short-lived 32 MiB discovery/sync reads gated on
    `get_config.state === 'RUNNING'`, debounced registry sync events and post-reconnect syncs, stable
    `subscribe_entities` batches of at most 50 entities for base and watched rooms so adding or removing an entity
    re-subscribes only its own batch without affecting source health, half-splitting a batch the pool names as the culprit
    when a batch's own first event closes the socket for `maxPayload` with a 10 s split reconnect grace so health stays
    answering unless the socket stays down longer, persisted exclusion of single entities over 4 MiB with warning logs
    and daily + registry-update retries, `call_service` returning HA's context id and structured `errorCode` + HA-only
    `detail`, and cached `logbook/get_events` ±5 s sending only `start_time`, `end_time`, and `context_id` while
    filtering `entity_id` in code, sharing concurrent in-flight lookups for the same light and change, skipping cache on
    empty answers for changes younger than 15 s, and backing off ~1 minute per light after a failed read).
  - `victron-engine.ts`: read-only Victron engine wrapping `loadVictron` for Technical devices (carrying distinct
    `nameKey` values per reading path, `nameNumber` for numbered GX devices like "Solar charger 1", and `phase` for
    `L1`–`L3` readings until renamed by the owner) and the status line's grid power figure.
  - `native-engine.ts`, `native-token.ts`, `native-setup.ts`, `native-marker.ts`: native House engine (`engine: 'native'`)
    talking to `@whombat/house` over `WHOMBAT_HOUSE_SOCKET`, sealed hello-token management (`appliance_state.house_service_token_enc`),
    native setup session coordination and `house-setup-file` chunked uploads, and manager marker updates (`POST /v1/house/native`).
  - `protect-engine.ts`: read-only UniFi Protect engine wrapping the server's Protect integration (`protectSnapshot`,
    `protectFreshSnapshot`, and live `/v1/subscribe/events` stream hooks `onProtectStreamEvent` /
    `onProtectStreamConnected` from `things/kinds/home/protect-events.ts`) for cameras (still snapshots via
    `/v1/cameras/<id>/snapshot?highQuality=false`, `:motion`, doorbell `:ring`, and `:detection` with
    `nameKey: 'smart_detection'`), sensors (contact, `mountType === 'leak'` and `leakSettings.isExternalEnabled` probes
    reading `leakDetected` / `leakDetectedAt` never `opened`, `:motion`, low battery, and enabled-only
    temperature/humidity/illuminance), and read-only floodlights (`:motion`). It reports live state changes via
    `notifyEngineStateChanged` and event-id/timestamp-deduped rings and smart detections via `notifyEngineEvent`,
    comparing live overlays against each snapshot's `readAt`, ignoring out-of-order older snapshots, preserving live
    readings when a poll omits optional fields, treating one-moment `sensorOpened`/`sensorClosed`/`sensorWaterLeak`
    events by event type regardless of `end`, dropping live events for unlisted sensors, and reconciling fresh on
    WebSocket reconnect.
  - `presence.ts`: per-person opt-in Home/Away reporting (`house.presence`, `house.presence.set` in `SECRET_API_OPS`
    with `retry: 'never'` and a strict schema rejecting coordinates, deleting the row when a person without `see`
    turns sharing off or keeping a cleared `sharing: false` row for people with `see`, updating
    `house_automation_state.presence` in the same transaction without emitting signed presence events, recording only
    sharing on/off without state in `events`, deleting rows and automation presence on member removal or revoked `see`,
    and checking 12-hour `unknown` transitions every 30 seconds via `house.presence.sync_automations`).
  - `alerts.ts`: 10 house checks registered in What Whombat watches under `house:<houseId>` (6 ON, 4 OFF), 30-second
    alert evaluation with 5-minute What Whombat watches pass writes, urgent life-safety checks ignoring House quiet
    windows while quiet windows quiet only non-urgent alerts and never resolve open episodes, 3-minute
    `house.source_down` grace (never firing before first connect), 30-minute sustained `house.cold_warm`, definite-clear
    resolution that keeps open alerts on the House page (marked `sensorUnavailable: true`) across unknown/unavailable
    readings, `house_alert_events` episode tracking with plain-text `house.alert` audit events and 30-day pruning of
    resolved episodes, localized EN/NL `house_alert` pushes over both Control push and web/device push (per-recipient
    time zone, quiet hours with post-quiet delivery and life-safety bypass, and tap-time `alerts` permission re-check
    in `push.resolve`).
  - `stills.ts`: `house.image` camera still loader enforcing `cameras` permission and device/capability visibility
    before an in-memory 5 s / 16 MiB LRU single-flight cache, sizing JPEG/PNG/WebP bytes to at most 480 px (or 1280 px
    when requested) and fetching from Home Assistant `camera_proxy`, UniFi Protect, or registered native engines.
  - `why-on.ts`: pure "why it's on" resolver: for Home Assistant lights, matches Whombat action records by HA
    `last_changed` context id, else a context-filtered HA logbook entry within the 10-day recorder window naming an
    automation/script via `context_domain`/`context_entity_id`/`context_name` or a person via `context_user_id` through
    the owner-confirmed user mapping; for native lights, matches Whombat's own `house_actions` and house
    `automation_runs` / `automation_run_steps` (matching recorded target `deviceId`/`capabilityId`/`commandKind` and
    executed scene `targets` in step `output`, falling back for older runs without target output only to unconditional
    top-level light-on steps) within a tight window around `lastChanged` (15 s before, 5 s after); else shows time only.
  - `weather.ts`: outside weather from Whombat's configured place (raw MET symbol code), falling back to Home
    Assistant's persisted `weather.*` entity (raw HA state string).
  - `service.ts`: `HouseService` coordinating engines, process-scoped `serverStartId`, monotonic per-house `liveVersion`
    (clock-seeded so restarts stay monotonic), connection lifecycle outages (cancelling sync retries when a connection
    is removed or switched off, and syncing again when re-attached or re-enabled), per-session watched rooms
    (`house.watch`, clearing the watched-room baseline and scheduling an immediate whole-room `house.update` over
    multiple frames if size-capped, clearing only the watch via `clearWatch` when a room or house is gone, and guarding
    against mid-watch disconnects), shared per-trigger snapshot loading, per-subscription sequenced (`seq`) ~1 frame/sec
    compact diffed live updates (throttle measured from update start, trailing updates rescheduled on subscription reset
    or room switch, incremental size-cap trimming, and post-send state commits), and `house.reset` notifications.
  - `snapshot.ts`, `reads.ts`, `settings-lists.ts`, `commands.ts`, `commands-sync.ts`, `commands-actions.ts`, `commands-scenes.ts`,
    `commands-assistant.ts`, `room-screens.ts` (with `room-screen-access.ts`, `room-screen-world.ts`,
    `room-screen-calendar.ts`, `room-screen-camera.ts` and `room-screen-door.ts`), `tools.ts`, `routes.ts`, `watch.ts`, `access.ts`, `visibility.ts`,
    `presence.ts`, `alerts.ts`, `stills.ts`, `apple-home.ts`, `apple-home-feeder.ts`, `apple-home-principal.ts`,
    `history-recorder.ts`, `history-sql.ts`, `history-reads.ts`, `history-import.ts`, the automations' own
    `automations-service.ts`, `automations-commands.ts`, `automations-lookup.ts`, `automations-state.ts`,
    `automations-watch.ts`, `automations-agent.ts` and `automations-notify.ts`, and `index.ts`.
- Desk widgets: `apps/server/src/desk/widgets/house.ts` makes the house a thing of its own on the screens
  (`house:home`) with *Home now*, *Favourites*, *Rooms* and *Cameras* read from House over every engine;
  `apps/server/src/desk/widgets/house-ha.ts` (wired through `desk/widgets/things.ts` and
  `things/kinds/home/ha-controls.ts`) builds those panels and overlays Home Assistant desk widgets (`controls`,
  `home-now`, `rooms`, `cameras`, and `forecast`'s current reading) from House's live snapshot and routes Home Assistant
  control actions (`ha-switch`, `ha-cover`, `ha-temp`, `ha-lock`, `ha-alarm`, `ha-press`) through `house.act` /
  `house.door` whenever the connection is an enabled House source.
- Screen and client data layer: `packages/screen/src/room-screen.ts` (dependency-free TypeScript mirror of room-screen
  shapes, `applyRoomScreenLiveUpdate`, `roomScreenWidgets`, and fixtures) and `packages/client/src/session/room-screen.ts`
  (`RoomScreenController` plus `sessionOps` wrappers for `house.roomScreens.*` and `screen.house.*`).
- Database tables: `apps/server/src/db/schema/house.ts`, created by expand-only migrations `0080_house`,
  `0083_house_inventory`, `0084_house_scenes`, `0085_house_presence_alerts`, `0086_house_room_screens`,
  `0088_house_service` (`appliance_state.house_service_token_enc`, `house_sources.native_instance_id` and
  `house_sources.native_integration`), `0090_house_alarm`, `0091_house_ha_automations`, `0092_house_moving`,
  `0093_house_apple_home`, `0094_house_history`, `0095_house_automations` and `0103_house_without_ha`: `houses`
  (including `spot`, `apple_home`, and `energy_picks`), `house_sources` (including `excluded_entities` with timestamps
  and, from `0094_house_history`, `energy_prefs`), `house_groups`,
  `house_rooms`, `house_devices` (including `name_number`, and from `0092_house_moving` the Home Assistant registry ids
  `ha_identifiers`, `ha_connections`, `ha_serial_number` and a moved device's `origin_ha_*` columns),
  `house_capabilities` (including `phase`, `cold_watch` and a moved capability's `origin_ha_entity_id`),
  `house_scenes`, `house_for_you`, `house_people_map`, `house_permissions`, `house_actions` (with nullable
  `scene_id`), `house_inventories` (last read snapshot and sealed short-lived Home Assistant admin token),
  `house_inventory_decisions` (owner decisions per inventory part), `house_presence`, `house_presence_keys` (from
  `0103_house_without_ha`), `house_alert_events`,
  `house_room_screens` (with `ON DELETE SET NULL` on `room_id` and `camera_device_id`, and from
  `0103_house_without_ha` the owner's `picks`), `principals.revoked_at`,
  `house_alarms` (one alarm mode per house: settings, state, deadlines and siren deadlines), from
  `0091_house_ha_automations` (`apps/server/src/db/schema/house-ha-automations.ts`) `house_ha_automation_snapshots`
  and `house_ha_automation_imports` (see “Home Assistant automations” below), and from `0092_house_moving`
  `house_moves`, `house_bridge_hidden` and `house_ha_automation_handoffs` (see “Moving a device off Home Assistant”),
  from `0094_house_history` (`apps/server/src/db/schema/house-history.ts`) the history tables (see “History and
  energy”), and from `0095_house_automations` (`apps/server/src/db/schema/house-automations.ts`) `house_automations`,
  `house_helpers`, `house_sequences`, `house_automation_deadlines`, `house_automation_state`
  and `house_automation_alerts`.
- Native house service (`apps/house`, package `@whombat/house`): standalone Node 24 TypeScript service bundled with
  esbuild to `apps/house/dist/main.js` (Node 24 built-ins including `node:sqlite` external) and started beside the
  server by `pnpm dev` (`scripts/dev.ts`) under `$WHOMBAT_HOME/house`.

## Native house service (`@whombat/house`)

- **Process, store, and sealing (`apps/house/src/`)**:
  - `main.ts` reads `WHOMBAT_HOUSE_STATE`, `WHOMBAT_HOUSE_SOCKET`, `WHOMBAT_HOUSE_BACKUP`, the 32-byte sealing key from
    `$CREDENTIALS_DIRECTORY/house.key` (or `WHOMBAT_HOUSE_KEY_FILE` in development), `WHOMBAT_HOUSE_LISTEN_PORTS` and
    `WHOMBAT_HOUSE_BRIDGE_PORTS`, opens the SQLite store, binds the `0660` Unix socket, signals `sd_notify READY=1` via
    `systemd-notify` once both are open, starts the integration host in the background, and stops gracefully on
    `SIGTERM`/`SIGINT` (`STOPPING=1`). A stray uncaught error or rejection is logged and the program keeps running
    (`crash-guard.ts`). The bundle build (`scripts/build.mjs`) fails on any native addon. `serialport` and
    `@serialport/bindings-cpp` are one pure-JS stand-in, `stubs/serialport-bindings-cpp/index.cjs`, in the bundle (the
    build aliases them to it) and in the install (pnpm's override): listing ports finds none, and opening one fails with
    one error saying the house service opens sticks only through its serial bridge.
  - `store/store.ts`, `store/migrations.ts`, `store/seal.ts`: `node:sqlite` (`DatabaseSync`, WAL mode) with additive
    migrations and a stored compatibility floor (`store_version`, `store_floor`), `instances` with AES-256-GCM sealed
    config (fresh 12-byte random nonce per write, AAD binding instance id and integration), `instance_kv` for each
    instance's sealed keys (`ctx.store`), `integration_ports`, `cached_devices` and `cached_states` for immediate
    readings across restarts, `service_kv` (sealed key-value entries per service scope, such as the Apple Home bridge's
    pairing data under `apple_home`), the automations' own tables (from store migration `0003_automations`), and the
    SHA-256 hash of the service token bound on the first `hello`. The cache is written with `synchronous = NORMAL`;
    config, keys, the token, ports and the pause flag with `FULL`. `store/backup-export.ts` writes checkpoint backups.
  - `host/host.ts` and `net/` (`interfaces.ts`, `mdns.ts`, `ssdp.ts`, `fetch.ts`, `serial.ts`): runs every integration
    listed in `INTEGRATIONS` (`src/integrations/index.ts`); gives each integration its own `listenerPorts` from
    `WHOMBAT_HOUSE_LISTEN_PORTS` (kept in `integration_ports`, the same for its setups and every instance); supplies
    `localAddress` (restarting running instances when the box's address moves); calls optional `remove(ctx, config)`
    on permanent instance removal before forgetting config (`stop()` stays the restart path); runs shared mDNS
    (`UDP 5353`, `224.0.0.251`) and SSDP M-SEARCH (the listener block's first port, `239.255.255.250`) discovery
    joined on every home-network IPv4 interface; runs config migrations (`migrateConfig`), per-instance restart
    backoff, actions, camera stills and live pushes (`devices_changed`, `state_changed`, `health_changed`, `event`).
    An instance's timer that throws restarts only that instance (a `stop()` that throws doesn't keep it down, and a
    removed instance never starts again); devices, readings and found things that don't fit the contract are cut or
    left out one by one, and readings of devices the instance doesn't list are dropped; `start()` gets 60 s, a still 10 s, a search its `timeoutMs`. An
    action gets `notAfter` (at most 20 s ahead) and a signal aborted then or when its instance stops, and is `not_confirmed` if still busy
    1 s later, if it throws or if its answer doesn't fit (only the integration answers `failed`, when it knows nothing
    was sent). The host hands an integration no action whose `notAfter` passed or whose signal fired on its way in
    (`not_reached`). Each integration checks both right before its command goes to the device, after any queue,
    connection, lock, ping or retry wait (`integrations/deadline.ts`), answers `not_reached` when nothing went out,
    ends its requests and waits with the action's signal and never retries past `notAfter`; Z-Wave's and Matter's door
    deadlines and Zigbee's send gate end by `notAfter` too. A Zigbee door, lock, gate, valve, siren or alarm command
    goes out at once or not at all; an everyday command to a sleeping Zigbee device waits in herdsman until the device
    wakes and is answered `not_confirmed`, saying so (`zigbeeSendRule` in `zigbee/door-send-guard.ts`). A device removal asked again for a device the instance no longer lists answers `forgotten` at once.
    `events.config` is the instance's whole config, checked by its schema, latest wins within a minute.
  - `host/setups.ts`: setup sessions. A definition's setup makes a new instance; a `single` integration's later setups
    go to its running instance (`beginSetup`/`continueSetup` with a signal). Every turn has its step's limit (the
    `seconds` a button, pairing window or form step says it waits, at most 270, and 20 s, else a minute; a turn
    past it ends the setup as `timed_out`), nothing a cancelled turn answers takes effect, setups end with a pause, when the socket peer that began them goes,
    and by themselves an hour after their last turn or file piece (the server ends them sooner); staging an earlier run
    left is cleared at start; setup files arrive in pieces (one file held at a time, sha256 checked), and a
    setup that finishes with an existing instance's `uniqueKey` asks to set it up again (repair: new config, same id,
    devices, data folder and stored keys).
  - `socket/server.ts`: answers signed-in requests side by side and never waits for an instance to start; stops
    reading a peer that doesn't read its answers, drops it past 64 MiB unread, and destroys a refused peer.
- **Socket wire contract (`packages/core/src/house/service-contract.ts`)**: versioned Zod JSON lines accepting the
  current and previous protocol version (`hello`, `status`, `discover`, `setup.begin`/`continue`/`cancel`,
  `setup.file`/`fileDone`, `instance.remove`/`enable`/`disable`, `device.remove`, `devices`, `act`, `still`, `export`,
  `quarantine`, `network`, the backup file's `copy.export`/`read`/`write`/`import`/`release`, the Apple Home methods `homekit.configure`/`update`/`status`/`unpair`/`reset`/`answer`,
  plus the push events, `homekit_act` and `homekit_status` among them). Line limits are 16 KiB before authentication and 16 MiB after;
  setup files cross in 1 MiB pieces. Every `act` carries `notAfter` (the box's clock + 10 s for a door, + 20 s
  otherwise): the house service starts it only before then and otherwise answers `not_reached`.
- **Server native engine and setup ops (session minor `53`, owner only)**:
  - `NativeHouseEngine` (`apps/server/src/house/native-engine.ts`) implements `HouseEngine` over `WHOMBAT_HOUSE_SOCKET`
    using the sealed token in `appliance_state.house_service_token_enc` (or `WHOMBAT_HOUSE_TOKEN_FILE`), reconnects
    with exponential backoff, reports a socket outage once across its native sources in `sourcesNotAnswering` with a
    stable `downSince` and stale readings (a paused house service keeps one paused-since time), maps devices and
    capabilities via `encodeNativeCapabilityId` / `nativeRoomAreaId`, and resolves climate targets via
    `resolveClimateTarget` into the source's unit before `act`. A device's door words count in the name its
    integration reported: the mapping puts them into its capabilities' metadata (`doorKind`, or `deviceClass: door` on
    an `opening` contact), so the owner renaming it changes nothing. It waits for an action's answer until
    `notAfter` + 2 s; a request written and then cut off, or answered with something it can't read, is
    `not_confirmed`, one never sent `not_answering`.
  - `api.house` adds `house.native.found`, `house.native.setupBegin`, `house.native.setupContinue` (secret op),
    `house.native.setupCancel`, `house.native.instances` (with each instance's down `reason`),
    `house.native.instanceRemove` and `house.native.deviceRemove` (both destructive, never resent).
    `house.native.deviceRemove` asks the house service first and removes the device from the house only after
    `unpaired` or `forgotten`; a removal cut off or unanswered is `not_confirmed` and keeps the device.
    `house.devices.set`'s `remove` only hides a device. While a restored box waits in quarantine, `house.native.found`
    and `house.native.setupBegin` answer `paused_for_restore` at once. `house.native.instances` carries `heldSince`
    while a house taken back from a backup file waits, and `house.native.release` (owner only, never resent, not one
    of Dusty's tools) starts it: `{ released: true }` once the hold ended, with the owner's signed
    `house.native_released` event, the marker and Apple Home brought in line; `{ released: false }` when nothing
    waited; `house_service_unavailable` when the house service doesn't answer.
  - A setup runs from the session of its owner's last turn: 2 minutes after that session ends (unless the owner carries
    on from a new one), or after 15 minutes without a turn while no file piece arrives for it, it is cancelled in the
    house service (a housekeeping round every 30 s). Each turn waits as long as its step lets the person take; the
    session client (`packages/client/src/session/house-setup-wait.ts`) remembers each setup's step and waits its limit
    and a minute, never less than its usual 10 minutes.
    Setup files up to 32 KiB travel inline in `house.native.setupContinue`; larger files (up to 64 MiB) use the chunked
    resumable session upload target `{ type: 'house-setup-file', burrow, setupId, name }` (`managed/resources.ts`), one
    at a time per box, sent on to the house service in 1 MiB pieces read from the partial file, returning
    `{ turn, sha256 }` in `stream_done.output`; the same round removes abandoned partial files.
  - Native instances join a house through the commit pipeline via `house.setup` (`nativeInstanceIds`) or
    `house.rooms.set` (`addNativeInstanceIds`), and detach via `house.native.instanceRemove` (`house.detach_native_source`)
    or `house.rooms.set` (`removeSourceIds`).
  - **The marker** (`native-marker.ts`, `POST /v1/house/native { enabled }` on the manager, which writes or removes
    `/var/lib/whombat/house-native`; stood in under `$WHOMBAT_HOME/house-native` in development) means the house
    service is wanted. Opening Add a source or beginning a setup turns it on and waits up to 20 s for the socket (else
    `house_service_starting`); every start and sync turns it on while any house has a native source and never off; it
    goes off only when an instance removal leaves the house service with no instance, no setup open and no house with a
    native source.
  - **Release gate**: `NewerAutomationsGate.houseServiceReady()` reads `0088_house_service` from `runtime_releases` and
    refuses `house.native.setupBegin`, `house.native.setupContinue`, `house-setup-file` uploads, and native source
    attachment with `release_gate_closed` while the rollback target predates it.
  - **Checkpoints and restore quarantine**: `AdminSocket` `POST /drain` (`reason: 'backup'` or full update drain) triggers
    an idempotent `export` per `requestId`, reporting a `backup` blocker (`house-export`) while in flight and writing
    a new folder `<exportId>/` in `WHOMBAT_HOUSE_BACKUP` (`house.db` from `VACUUM INTO` with `paused = 'restore'` on the
    copy only, `house.key`, `data.tar` when instances keep files), then swaps `manifest.json` in to name it (with its
    sums, read in 1 MiB pieces, `writtenAt` and the drain's `requestId` as `checkpointId`) and only then deletes older
    folders. Restored
    house services start paused and control nothing (and begin no setup) until the server's
    `MaintenanceGate.quarantined` clears, which forwards `quarantine { paused: false }` over the socket.
  - **Held after a backup file**: a house service that took back a backup file's copy (Backup files below) records
    `held_since` in its store meta and stays paused while it is set, through restarts and whatever `quarantine` says,
    until `copy.release`. The engine keeps `heldSince` from `hello` and `status`. Discovery of an instance that reports
    no devices and doesn't answer counts as incomplete, so a held or starting house service marks nothing gone.
  - **A source without its instance**: the engine learns which instances the house service has at `hello`, in a
    discovery and when a source is attached while connected; a source whose instance it doesn't have is not answering
    (from when that was seen) until the instance reports.

## House automations

- **One list, one owner.** A house automation is a row of the Automations list whose definition carries a
  `HouseAutomationProgram` in `definition.house` (outer `triggers` and `steps` empty). Saving runs the allowlist and
  `decideHouseAutomationPlacement` (`apps/server/src/house/automations-lookup.ts`); `house_automations` keeps who runs
  it (`owner`: `house`, `server` or nobody), where placement wants it (`target_runner`), the program's `revision`, the
  revision the house service confirmed, and the state the screens show (`running_in_house`, `running_in_server`,
  `turning_off`, `moving_to_house`, `moving_to_server`, `off`). The state machine is `automations-state.ts`; every
  change goes through the commit pipeline (`automations-commands.ts`, signed by the smart-home principal for the
  engines' own events). A move or a turn-off waits until the old engine said it stopped. The list's glance, Dusty's
  plan card and the automation's page (`packages/core/src/automations/house-program.ts`) read the steps inside branches
  and loops too, and saving checks every server step there.
- **The house service** (`apps/house/src/automations/runner.ts`) runs the core engine over its SQLite store
  (definitions as versioned copies, deadlines, helpers, pending notices, interval anchors, run records and the alerts
  of valves and sirens it couldn't switch off), switches overdue valves and sirens off first after a restart, closes
  runs a restart cut short as stopped, and talks socket protocol v2, answering the server one request at a time. After
  a start or a reconnect it holds every trigger until the server's `automations.sync` (the copies to run, helpers,
  presence with its version, spot, climate limits, the switch-off times the server still keeps, saved or not yet) or
  the hold's end, so only the newest revisions run: a held trigger starts its automation only when the sync left it at
  the same revision, and the sync drops only handed-over switch-off times it took before the sync arrived. It gets back
  what happened while it was away, finished runs 200 at a time through `automations.ackRuns`; a notice made during the
  sync is kept and pushed once the sync is done. `automations.upsert`, `automations.remove` (answering whether a run was still going),
  `automations.helper`, `automations.presence` (newer versions only) and `automations.spot` follow changes;
  `automations.dropDeadline` clears a switch-off time the server handed over with an `act` (kept in memory and still
  answered when saving it fails), and
  `automations.ackDeadlines` tells it an alert is recorded. The house pushes `automation_run`, `automation_notice`,
  `automation_helper` and `automation_deadline_failed` (once when it opens, and its settling, again after a restart
  until acknowledged).
- **The server engine** (`automations-service.ts`, `HouseAutomationsService`) runs the same core engine per burrow
  for automations placed in the server, acting through `HouseService.engineFor(kind).act`. Its deadlines, schedule
  anchors, alarm firing start and last-active time live in `house_automation_deadlines` and `house_automation_state`;
  pending actions aren't replayed after a restart. A native valve or siren it turns on takes its switch-off time along
  in the `act`, so the house service switches it off on time while the server is down; the server drops it there once
  it cleared. In both engines a device already on keeps its switch-off time until the new turn-on went through, and
  gets it back when that failed. Foreign steps commit `house.automation_foreign_step`, which checks the step again and never acts on a
  house device: `post_message` posts, `dispatch_agent` posts one plain line and briefs the assistant in a turn with
  trigger `automation` for the person, `request_approval` makes an approval card the step waits on until the answer
  comes or its run is cancelled; a card nobody waits on any more closes as declined by the automation
  (`house.automation_question_withdrawn`). While `NewerAutomationsGate.houseAutomationsReady()` says not yet, neither engine
  runs house automations: the server engine runs none and the house gets none in its sync. A housekeeping job every
  30 s visits every burrow with house automations or a kept switch-off time, reading its house once, sends a changed
  spot, sends the sync again when the device facts, limits or the gate changed (writing only what its answers change),
  decides placement again, switches off an automation whose device may no longer be used when two visits in a row see
  it (`house.automation_not_allowed`, which says so in its room and keeps why in `house_automations.off_reason`),
  switches one it switched off that way back on once that is allowed (`house.automation_allowed_again`; any change by
  its person clears the reason), and tells the owner once when an automation has been Turning off… for two minutes
  while the house service can't be reached.
- **Runs, notices and helpers.** A run stopped by its own steps (an error, the step budget, a loop's round limit)
  is recorded as failed; one stopped from outside only as stopped. A run is recorded once, when it ends (`automation_runs` with trigger kind `house`,
  steps of kind `house`, kept once per `house:<runId>`), with `house.automation.ran` or `house.automation.refused` in
  the audit log. Notices are posted by the automation's principal in its room or the owner's chat; one made while the
  server was away says the local time it happened, and only each automation's latest is posted after an outage.
  Helpers keep the newest value by `changedAt` (`house_helpers`); sequences live in `house_sequences`; Whombat scenes
  live in `house_scenes` (converted into `HouseSceneDefinition` in `loadHouseAutomationCatalog`, synced to both engines
  on `house.scene.set` / `house.scene.remove` and tracked in the 30-second sweep's `factsOf`); presence lives in
  `house_automation_state` (kept in step by `house.presence.set`, `house.presence.sync_automations`, `house.permissions.set`,
  member removal, and `house.automations.presenceSet`, delivered in order to both engines). The house's spot is the
  box's place and time zone.
- **Moves and brought-over automations.** The service registers itself as the runtime for brought-over Home
  Assistant automations (`setHouseHaAutomationRuntime`) when it starts, and tells device moves that house automations
  run (`registerHouseAutomationsReady`) while the release gate is open and it runs. A brought-over automation turned on
  is a house automation like any other (“Home Assistant automations” below), so the engines read only
  `house_automations`, `house_helpers` and `house_sequences`, never `house_ha_automation_imports`. A device move's
  switch and Move back tell the engines in the same commit, so an automation acts through the device's new engine from
  the next trigger. A connection set to Look only makes its devices read-only in the catalog, so the housekeeping job
  switches off an automation that counts on acting there.
- **Whombat's own alarm.** The catalog (`loadHouseAutomationCatalog`) holds the house's enabled alarm as a capability
  with its stable ids, marked as Whombat's own; placement sends an automation that uses it to the server
  (`uses_server_device`). The server engine starts automations on its state changes (fed by the alarm through
  `HouseAutomationHooks.onAlarmChanged`, once per change with the state it changed to and the automation that made it,
  so that automation's own change doesn't start it again; refreshing a running engine leaves the alarm's state to those
  calls), checks its state in conditions, and arms or disarms it through `HouseAlarmManager.applyDoorCommand` as the automation; the
  alarm judges each ask, and a refusal is a failed step with its reason (`errorCode` on the step record). Siren steps
  follow its firing as they follow a Home Assistant alarm's.
- **Watching** (`automations-watch.ts`): `house.automation_failed` and `house.automation_refused` start off,
  `house.automation_deadline_failed` starts on; open problems are `house_automation_alerts` rows shown in Needs You
  (source `house-automations`). A valve or siren left on is logged once, when its alert opens, and the alert settles
  when its switch-off time clears in any way (switched off at its time, by someone else, replaced).
- **Ops (session minor 60, `HOUSE_AUTOMATIONS_MINOR`, owner only):** `house.automations.helpers`, `helperSet`, `sequences`,
  `sequenceSet`, `presenceSet`, `watch` and `setWatch`. `Automation.house` carries the ownership view for the list and
  the automation's page on web and phone (`houseAutomationWhere`): the page says what is under way beside its On/Off
  switch (Turning off… until the house answers, Waiting for the house… while the house hasn't taken the newest
  revision, Moving to… during a move), Where it runs says the place and why, the list row says the place and then
  what is under way, and neither offers Try it; nor does a house plan's card, which reads its automation to know
  (`automationRunsInHouse`). Its `canDisarm` says whether the automation can turn an alarm off, the
  sequences it runs included (`alarm-older-apps.ts`), and the page and plan say so from it; an app below minor 64
  (`HOUSE_ALARM_AUTOMATIONS_MINOR`) can't turn such an automation on or make one switched on at once (`update_app`).
  Dusty's `automation_read` carries the house (`AgentHouseContext`) once
  `NewerAutomationsGate.houseAutomationsReady()` reads `0095_house_automations` from `runtime_releases`; apps below
  minor 60 get house automations without their program, and apps below minor 69 (`HOUSE_AUTOMATIONS_EXTENDED_MINOR`)
  get one that uses a light's white level, a trigger id, months, a reading in an alert or a media source without its
  program, and can't save over a scene that holds a white level (`update_app`) (`automations/older-apps.ts`).

## Discovery, mapping, and outages

- **Initial setup (`house.setup`)**: reads each selected source outside the burrow write lock on its own read socket
  (leaving no runtime behind if the commit is refused), then inserts groups, rooms, devices, and capabilities in
  chunked multi-row batches, persisting each source's temperature unit and weather entity id. After setup, Whombat owns
  rooms and groups; new HA areas are offered in House settings (`newAreas`) and never overwrite the owner's layout.
- **Device identity**: a Home Assistant device's entities in the same area form one Whombat device; an entity placed
  in a different area than its device, or without a device, becomes a device of its own. Capabilities store HA's
  entity registry `id` so renames keep the same Whombat device and capability ids; entities without a registry entry
  come from `get_states` with `unregistered: true` and rewrite their external ids if matched later by entity id;
  ambiguous matches are marked `ambiguous` (unavailable until placed).
- **Registry updates and missing devices**: one sync runs per source at a time (a newer request waits and runs next so
  an older read never commits after a newer one), triggered at startup, after reconnects, hourly, and on debounced
  registry events. Discovery waits until Home Assistant's `get_config` reports `state: 'RUNNING'`; an incomplete or
  timed-out read commits nothing, retries with backoff, and never marks an answering live socket down. Each sync matches
  capabilities source-wide across device buckets (moving an entity between `dev:<id>` and `ent:<id>` updates `device_id`
  in place while preserving capability id, paired contact, and action history), writes only changed device, capability,
  and lifecycle rows via chunked `UPDATE ... FROM (VALUES ...)` batches (leaving unchanged rows untouched), and commits
  as `smart_home` with `text: null`. A device missing from complete reads gets `missingSince` (unavailable) and after 7
  days gets `goneAt` so the owner can remove it. Stored house and per-device climate limits keep their explicit `unit`
  when the house temperature unit changes (nothing is rewritten). Saving a different name in `house.devices.set` sets
  `ownerSetName = true` and clears `nameKey` and `nameNumber` so subsequent syncs keep the owner's name, while saving
  the unchanged name leaves them intact.
- **Source not answering**: for Home Assistant, answering means the live socket is connected (re-subscribing an entity
  batch never marks the source not answering, and a split reconnect holds a 10 s grace window unless the socket stays
  down longer); removed or switched-off Home Assistant and Victron connections cancel sync retry timers immediately,
  mark their sources not answering, and trigger a fresh sync when re-attached or re-enabled. Outages appear once in
  `sourcesNotAnswering` (every down source for the owner including sources without devices yet; only sources behind
  visible devices for members; room sheets keep outages scoped strictly to that room's sources), keep last-heard
  readings marked `stale: true`, and refuse actions. Excluded oversized HA entities are persisted with timestamps on
  `house_sources` via the commit pipeline (`house.set_excluded_entities`), retried daily and after HA registry update
  events (not reconnects), and listed for the owner in `house.settings`.

## Commit-then-act, scenes, and receipts

`house.act` (everyday controls), `house.door` (locks, door/gate/garage covers, pulse door switches), and
`house.scene.run` (Whombat scenes and per-room built-in All off) run through the commit pipeline in commit-then-act
form:

1. The transaction validates fresh rows (ownership or member House permissions, missing/ambiguous status,
   classification, door/everyday separation, unit-safe climate limits, door action support, source health, Look-only
   limits, `callTarget`, and domain/service fit), inserts `pending` row(s) in `house_actions` keyed by the session
   request id (`<requestId>:<index>` per step in `house.scene.run`), and calls `scope.deferResult()`.
2. After the transaction commits and releases the burrow lock, the `complete` continuation runs the same fresh-row
   classification, permission, door-action, and missing/ambiguous validation before executing engine call(s) via
   `externalEffect` (catching every error; bounded concurrency for scenes) and settling via `house.settle_action` or
   `house.settle_scene_actions` (`done`, `failed`, or `not_confirmed`, plus HA's `context.id` per action).
3. Everyday taps emit signed `house.acted` events with `text: null` and scene runs emit signed `house.scene_ran` with
   `text: null` (out of chats and Done recently); door actions emit signed `house.door_acted` events with plain text.
4. Session command receipts hold only `{ actionId, outcome, errorCode?, detail? }` (or `{ sceneId, outcome, results }`
   for scenes) — never device state or Whombat prose — so a repeated `house.act` or `house.scene.run` with the same
   request id answers from its receipt without calling the engine again.
5. On server startup, `recoverPendingHouseActions` captures `startedAt` and turns only open `pending` rows created
   before `startedAt` into `not_confirmed` (`errorCode: 'restarted'`) without resending. A daily housekeeping pass
   (`pruneOldHouseActions`) deletes action records and resolved `house_alert_events` episodes older than 30 days.

## Presence, house alerts, and camera stills

- **Presence**: the owner sets the house's circle (`spot: { lat, lon, radiusM, label? }`, 50–2,000 m, default 150 m)
  in `house.rooms.set`, separate from the burrow's weather place. Each person with `see` reads their own sharing state
  and the house circle through `house.presence`, evaluates fixes locally on their phone via `decidePresenceFromFix`
  (Haversine distance with 20–100 m outward hysteresis and accuracy gating), and reports only `home` or `away` through
  `house.presence.set` (`SECRET_API_OPS`, `retry: 'never'`, strictly rejecting coordinate fields so neither `events` nor
  `command_receipts` stores movement history). Turning sharing off is always allowed even without `see` (deleting the
  row for callers without `see`, or keeping a `sharing: false` row with cleared state for callers with `see`), removing
  a member deletes their row, and only toggling sharing on/off writes a `house.presence_updated` event without state.
  Effective status turns `unknown` after 12 hours without a report, when background location is denied, or before a
  first report; both `house.presence.set` and the 30-second housekeeping tick (`house.presence.sync_automations`) keep
  `house_automation_state.presence` and both automation engines in step inside the commit pipeline while broadcasting a
  live `house.update` on status transitions. Turning sharing off when sharing was previously on, revoking `see`, or
  removing a member deletes their automation presence entry and cancels their presence holds so they cannot block
  `everyone_away` (sending `sharing: false` while not sharing leaves any owner-set manual entry untouched).
  `HouseOverview.people` is shown to viewers with `see` and always omitted on room screens (`HouseViewer.roomScreen`).
- **Home or Away from the phone** (`apps/mobile/src/presence/`): “Your sharing” on the phone holds the switch for the
  open Whombat (`usePresenceSharing`, `HouseMySharing.tsx`); the web shows the status and points to the phone. Turning
  on asks for location (“While using”, then “Always”), sends `{ sharing, backgroundAllowed }` and hands the house to
  one engine per app process (`engine.ts`, `runtime.ts`). The engine watches two system geofences per house through
  expo-location: the house's circle (enter is Home) and the circle plus `decidePresenceFromFix`'s margin (exit is
  Away), with the pure rules in `model.ts`. It sends `{ state, seenAt }` once per change, renews it when the last one
  the box took is 3 hours old (an hourly expo-background-task and the app's return to the foreground, on a fresh fix
  only), and keeps each house's circle, last seen and last sent state in `whombat-presence.json` (`store.ts`). A report
  goes to the box whose house it is: over the open app's connection when it is open (`offerLivePresenceLink`), else a
  short session from the phone's list of Whombats (`open.ts`); the box saying not sharing, or the Whombat being
  forgotten on the phone, stops the watch, and a report that can't go out waits with its own `seenAt` (`send.ts`). The
  background tasks are defined in `apps/mobile/index.ts` (`tasks.ts`). A crossing looks with a fresh fix; a renewal may
  take a recent one. On a locked iPhone the phone's own key can't be read: the report goes through the house's
  presence-only key (`keys.ts`, readable after the first unlock), which the phone gave the box over its own session
  (`house.presence.reporter.set`, session minor 81), and only on the box's direct ways; a box reached only through the
  relay waits for the unlocked phone.
- **Presence-only keys** (`apps/server/src/house/presence-keys.ts`): `house_presence_keys` (migration
  `0103_house_without_ha`) binds a key to one person, house and parent device, never in `appliance_endpoints`, a
  backup or the device list. `TrustService.identify` gives such a key `presenceReporter` with no endpoint and no account;
  the connection admits it only directly from minor 81, with `channel: 'presence'`, in a registry class of its own (two
  per key, sixteen in all, a minute each), and refuses subscribe and streams. The dispatcher lets it send only
  `house.presence.set`, six a minute, as `house.presence.keyReport`, which checks the key, sharing and `see` in its
  transaction and answers `{ me, spot }`. Revoking the parent device, turning sharing off, removing `see`, removing the
  member and deleting the house delete the key, and the parent's revocation closes its sessions.
- **House alerts and pushes**: ten checks register in What Whombat watches under `house:<houseId>` (`house.leak`,
  `house.smoke`, `house.carbon_monoxide`, `house.gas_heat`, `house.cold_warm`, and `house.source_down` start ON;
  `house.low_battery`, `house.device_offline`, `house.door_open`, and `house.warning` start OFF). The owner marks
  freezer or fridge temperature sensors via `house.devices.set` (`coldWatch`, validated in °C between −40 °C and
  40 °C). Every 30 seconds, `syncHouseAlertsPass` evaluates live alerts, applies What Whombat watches settings (writing
  quiet pass state on the 5-minute rhythm so Ignore lasts ~60 minutes; urgent life-safety checks ignore House quiet
  windows while quiet windows quiet only non-urgent alerts and never resolve open episodes), enforces the 3-minute
  `house.source_down` grace (skipping sources still awaiting their first connect after startup) and 30-minute sustained
  `house.cold_warm` window, and closes an open `house_alert_events` episode only on a clearly fine reading,
  device/source removal, or explicit quiet/off change. While an open alert's sensor or source is unavailable, it stays
  on `snapshot.alerts` (and overview, room, and tile views) marked `sensorUnavailable: true`. Opening and closing
  commit plain-text `house.alert` audit events, and resolved episodes older than 30 days are pruned daily. Pushes go
  out over both Control push (`generic` kind with `HouseLink`, falling back to `houseRoomHref(roomId)` for minors
  42–46 and `/inbox` for owner sessions below minor 42) and web/device push in each recipient's EN/NL locale and time
  zone, with life-safety alerts (`leak`, `smoke`, `carbon_monoxide`, `gas_heat`) bypassing quiet hours and held
  non-urgent alerts pushing on the first pass after quiet hours or Do Not Disturb end. `push.resolve` and
  `memberPushTarget` re-check `see && alerts` at tap time.
- **Camera stills**: `house.image` runs on the session export-read path (`EXPORT_READ_OPS`), keeping members'
  `openDownload` closed. It enforces `cameras` permission and capability/device visibility before checking the 5 s /
  16 MiB LRU single-flight cache, fetches from Home Assistant `camera_proxy`, UniFi Protect, or a native engine's
  `still()`, sniffs JPEG/PNG/WebP bytes, and resizes to at most 480 px (or 1280 px when requested).

### Whombat scenes and built-in All off

- The owner creates, updates, and deletes Whombat scenes via `house.scene.set` and `house.scene.remove` (stored in
  `house_scenes`, up to 100 scenes with up to 60 actions each). Allowed targets are lights (on/off, brightness, colour
  temperature, colour), fans, media players, everyday covers (position, tilt, command), climate targets (stored with
  their temperature unit and checked against device bounds), and everyday switches. Doors, locks, alarms,
  the owner's controls, read-only devices, and Home Assistant scenes/scripts are refused. `house.scene.remove` refuses
  with `in_use` (naming the users) while an automation, sequence, or brought-over item still uses the scene; otherwise
  removing a scene cleans matching `For you` scene pins across `house_for_you` and `house_permissions.default_for_you`. Capabilities referenced
  by saved scenes join Home Assistant's `baseEntities` subscription so their live state stays ready when rooms are
  closed.
- Every room with at least one controllable non-door light, fan, or media player automatically exposes a built-in
  **All off** scene (`hsc_alloff_<room>`, capped at 200 controls, settled in chunks of 200) that needs no setup and
  cannot be edited or removed. `house.room` carries compact `HouseRoomSceneSummary` entries on its first page only,
  budgeted inside the 48 KiB room reply cap; full scene actions are read from `house.scenes` (with `QueryBool`
  `includeBuiltIn`).
- Scene visibility and execution are computed dynamically from every action in the scene: a member sees and runs a
  stored scene only when they may see and perform every action in it (including current device classes and member
  climate limits). A member's session lists, runs and pins to For you the scenes they may run (`house.scenes`,
  `house.scene.run`, `house.forYou.set`) from session minor 63; an older app gets no room scenes and no scene tiles, as
  an owner's app below 48 doesn't. Changing or removing a scene stays the owner's. Controls on owner-marked door devices (`actedWith === 'doors'`) are treated as doors and excluded
  from scenes and All off. Built-in All off includes only the room's lights, fans, and media that the viewer may switch
  off. Home Assistant scenes and scripts stay owner-only.

## Dusty's House tools

- Six personal MCP tools (`house_overview`, `house_room`, `house_device`, `house_act`, `house_scene_run`, `house_door`)
  are served only when a house exists and the turn has an explicitly recorded asker with House access
  (`resolveHouseAsker`; unattributed turns never default to the owner), never in automation steps, outsiders' turns,
  Looks ahead checks, update notes, or Finance turns; write tools stay out of search answers, `house_scene_run` requires
  `use`, and `house_door` requires `doors`. All six are reviewed in `CAPPED_TOOLS` so Ask members with House access can
  view and operate permitted controls through Dusty.
- Reads and name-or-id lookups use House's own `projectDevice` / `projectOverview` rules (so `doors` reaches
  owner-marked doors and `technical` sees Technical devices, while hidden or unpermitted items are not found), cap
  every reply (including `house_scene_run`) at 48 KiB (well below the 64 KiB session limit), and recompute `house_room`
  `nextCursor` from the last kept device if trimming occurs. Base Home Assistant subscriptions classify capabilities as
  `snapshot.ts` does, subscribing doors, contacts, and controls on owner-marked door devices without unrelated sensors.
- Card-free writes run only in a person's own chat turn (`dm`, `mention`, `expand`) or a `retry`, `schedule`,
  `approval_granted`, or `approval_declined` turn whose origin chain traces back to one. Inside such a turn,
  `house_act` runs card-free as the asker's own tap (`actorId: asker.principalId`) only for everyday room controls
  (lights, fans, media, everyday covers, climate target within limits, everyday switches) allowed by the asker's own
  House permissions; `house_scene_run` runs permitted scenes card-free. HA scripts/scenes, valves, sirens, buttons,
  settings, owner-only or door-device controls, climate targets outside limits, see-only member changes, and every write
  outside a person's own turn (`look`, `notify`, `task_finished`, `t3_thread`, `council`, `delegation`, `run_control`,
  `undo_requested`, etc.) route through `house.assistant_act` or `house.assistant_scene_run` (keyed on
  `connections.write`, clamped to `ask`; scene cards bind the approved `capabilityIds`) so the owner decides on an
  approval card.
- `house_door` always routes through `house.assistant_door` (keyed on `connections.write`, clamped to `ask`), binding
  the connection's `callTarget` into the approval hash. Cards name both control and device (and gate/garage/door for
  doors), resolve `toggle` into concrete `turn_on`/`turn_off` at ask time, wake Dusty with plain short lines after
  approval (including when execution fails before anything is sent, naming the failing device's or scene's real source
  rather than assuming Home Assistant, and saying "Part of the scene ran" in EN/NL on partial scene runs), and keep raw
  source details on the card/receipt, never in chat.

## Access, older apps, and live updates

- The box owner accesses House from session minor 42 (`HOUSE_MINOR`), and active members granted `see` in
  `house_permissions` access House from session minor 46 (`HOUSE_MEMBERS_MINOR`), enforced by one check
  (`houseViewerFor`, with `roomScreen: true` for room-screen sessions so People is always omitted) across House reads,
  `house:` topic subscriptions, live frame delivery, `house.watch`, `house.forYou.set`, `house.presence`, `house.image`,
  and actions. Management ops (`house.settings`, `house.devices`, `house.setup`, `house.remove`,
  `house.rooms.set`, `house.devices.set`, `house.people.set`, `house.permissions.set`) stay strictly owner-only (never
  admins or Dusty). Every member House op passes an input guard in `apps/server/src/managed/member-guard.ts` using
  shared DB-backed visibility helpers (`apps/server/src/house/visibility.ts`) matching `projectDevice` and
  `viewerCanSeeCapability`, answering plain `not_found` for anything hidden by the member's permissions across reads,
  live frames, For you, watch, and actions (and `denied: not_found` on `house:` subscribe). A member's For you falls
  back to the owner's `defaultForYou` picks until they save their own `house_for_you` row via `house.forYou.set`, and
  HA base subscriptions include devices from members' `defaultForYou` (refreshed whenever `defaultForYou` or a member's
  `see` permission changes) as well as door devices and paired contacts.
  Apps below their required minor receive `{ exists: false }` from `house.status`, `not_found` from other House ops,
  `not_found` when subscribing to `house:<burrowId>`, no `house.changed` events, and `{ type: 'external', url: '/inbox' }`
  on `push.resolve` for a `HouseLink` (member sessions receive `not_found` unless they hold `see` and `alerts`); apps
  at minors 42–48 receive no `people` or `alerts` fields, receive `{ type: 'external', url: houseRoomHref(roomId) }` on
  `push.resolve`, and cannot call `house.presence`, `house.presence.set`, or `house.image`. Read cursors on `house.room`,
  `house.device`, and `house.devices` are validated before loading snapshots or device rows, and every pre-commit House
  refusal carries a declared `HouseErrorCode` in `details.code`.
- Changing or revoking a member's permissions (`house.permissions.set` or `house.remove`) publishes a content-free
  `house.changed` event on only that member's `me:` topic, increments their subscription's House epoch in
  `SessionEventLog` (dropping queued or in-flight `house.update` frames before and after `prepareLiveFrame`), clears
  their cached House viewer and watched room (when `see` is revoked), and sends a targeted `house.reset` to their open
  `house:` subscription without disturbing the owner or other members. If permissions are revoked between an action's
  commit and its `complete` continuation, the continuation refuses and settles `house_actions` with `outcome: 'failed'`
  and `errorCode: 'not_allowed'` without touching the engine.
- `house.update` and `house.reset` are listed in `EPHEMERAL_EVENTS` (`managed/events.ts`): they never write to
  `session_events` and carry no cursor; `house.changed` is persisted on `me:` so offline member sessions pick up
  permission changes on resume. `SessionEventLog` resolves each subscription's House viewer once (invalidated when
  people events or `house.changed` arrive) and skips ephemeral House frames on transient DB errors rather than
  answering `snapshot_required`. `SessionEventLog.deliver` calls `HouseService.prepareLiveFrame` so all subscribed
  sessions share one snapshot load and each subscription receives a viewer-projected, sequenced (`seq` starting at 1
  only when `house:` is newly granted to that subscription, preserved across `setTopics` calls that keep `house:` and
  across superseded subscribes closed with `replacing: true`), compact diffed frame carrying `serverStartId` and the
  house's monotonic `liveVersion`. Re-subscribing while keeping `house:` schedules an update so changes during the
  handoff window arrive in the next frame. Starting `house.watch` clears the watched-room diff baseline and schedules an
  immediate update carrying every visible device of the room (over multiple frames if size-capped); watching a gone room
  or house clears only the watch (`clearWatch`) without resetting `seq`. Per-subscription sequence, throttle timestamp
  (measured from update start), and diff baselines advance only after `subscriber.send` accepts the frame; a frame made
  before the session's watch changed but sent after it starts no throttle window and sets no watched-room baseline, so
  the watch's own whole-room frame still goes out at once and whole; changes inside the throttle window go out on a
  trailing frame (rescheduled if cleared by a subscription reset or room switch), and size-capped overflow devices stay
  unrecorded for the next frame.
- On the client (`packages/client/src/query/house.ts`, `packages/client/src/session/realtime.ts`, and
  `packages/client/src/session/house-watch.ts`), each house owns its own version bucket keyed by `houseId` (cleared
  whenever `serverStartId` changes), and `createSessionRealtime` resolves `burrowId` from `house:` when a member holds
  no `burrow:` topic. Live frames never cancel in-flight House reads: each patched part is stamped with `liveVersion`,
  arriving replies merge while keeping newer cached parts (for overview, room pages, infinite room pages, and device
  detail), frames arriving before a room's first page wait in a small per-room buffer (dropped on unwatch), and
  `house.update` with `revision > cachedOverview.revision` is treated as a reset instead of copied onto the cached
  overview. On `house.reset`, the house's version store clears, `minRevision` is set directly to the reset's revision,
  and House reads re-read with cancel (`cancelRefetch: true`, after silently cancelling pending initial fetches) so
  structural changes are never swallowed by an older read; on `house.changed`, all House version buckets clear,
  `house.status`, `house.overview`, `house.room`, and `house.device` re-read with `cancelRefetch: true`, and
  `createSessionRealtime` re-subscribes on the open session when any held `house:` topic was previously denied so a
  member first granted `see` receives live frames without reconnecting. Sequence gaps
  and reconnects keep `cancelRefetch: false`. `HouseWatchReporter` flushes again whenever an in-flight watch ends unsent
  while the session is open and the wanted room differs from what the server was told, and every session ready (new or
  resumed) re-sends `house.watch` for an open room and re-reads House without cancelling.
- House's screens (`apps/web/src/features/house/`, `apps/mobile/src/screens/house/`) subscribe to the `house`
  topic only while a House screen is open and re-read on opening. `packages/client/src/house/sheet.ts` decides for
  both what a room sheet shows (lights, blinds and windows, temperature, controls, then each reading device under its
  own name), how a reading reads, and what “Add to For you” offers (paged from `house.devices`, searched once the
  house doesn't fit one page); `page.ts` names the Technical tile as the house does (“Technical” when it has no single name) and words the Technical row and tile from the house's own Technical devices,
  says what a pinned device tile looks like and does by its capability, and which door buttons show (kept, switched
  off, while a source is down); `useHouseTapState().runOnce` sends a door's or a blind's command once until the box
  answers. `format.ts` words every status in English and Dutch. Setting up reads `house.preview` once (a `GET`; from
  `HOUSE_SETUP_FIRST_MINOR` listing running native integrations in `nativeSources` and their rooms first and marking
  catalog connections optional with `selected: false`), pairs it with `house.native.found` and inline `HouseSetupFlow`
  setup (`addToHouse: false`) so the owner can add native hubs before a house exists, deduplicates room chips per floor
  as sources are toggled, and submits `nativeInstanceIds` alongside optional `connectionIds`; it asks about no switch,
  button or cover (the preview's `needsWord` is always empty, and the apps show its section only when an older box fills
  it). Once a house exists, the Home Assistant page drops what House covers (Rooms, and the
  lights, switches, covers, climate and locks in Controls and Home now) and keeps the rest
  (`filterHaHousePanels`).
- House settings' Doors and gates and Technical (owner only; `docs/decisions/house-settings.md`) list devices from
  `house.devices` (`settings-lists.ts`). A device is in these lists only while the House page shows it: not hidden,
  not gone, its source switched on. `doors` holds the placed devices that are a door now, plus Whombat's own alarm
  while it is on (`alarmDoorItem`, it has no device row); `door_choices` the placed devices the owner may mark a door
  (never one they keep to themselves); `technical` Technical's devices by position, then name; `technical_choices`
  every other shown device; `to_mark` the devices with a switch, button or cover whose mark matters
  (`deviceHasClassChoice`), shown as “Switches, buttons and covers”, a calm row with no count (`counts.toMark` is 0)
  whose list offers Everyday, Door and Only me on each, with its class now (`deviceClassNow`) pressed. Each item says `door`, `position` and
  `doorChoice`: whether the owner may switch it there, which a door known by what it is (`reportsADoor` in core: a
  lock, the alarm, a door, gate or garage cover, a door its integration reports) never is. `house.settings` counts
  `doors` and `technical` the same way; the apps show the two rows only when those counts come. The rows' words come
  from `houseDoorRowMark` and `houseSettingsRowLine` in the client (“Always shown”, “Only you”). Switching a door off
  asks first and then marks it everyday; switching one on marks it a door. Technical's Take out makes a device
  `unplaced`; Add puts it in Technical, where `house.devices.set` gives a device without a position the last one plus
  one; Move up or down saves the positions of the devices it shifts (`houseMoveInList`) while the list waits, with one
  toast at the end.
- The house's own integrations are set up from House settings (owner only; `docs/decisions/house-setup-screens.md`):
  Add a source and each integration's page stack inside the settings sheet (`HouseNativeScreens.tsx`, with the step
  renderer in `HouseSetupSteps.tsx` on web and `HouseNativeSetup.tsx` on the phone). `packages/client/src/houseNative/`
  holds what both apps share: the hooks over `house.native.*` (each call waiting as long as the box may take for it,
  asking again every 2 s while the house service starts, cancelling a setup when its screen closes, files the box
  would count over 32 KiB through the `house-setup-file` upload, a new integration put into House with
  `house.rooms.set`, a set up again that ends on another instance counted as a new integration), the device list from
  `house.devices` filtered by `sourceId`, and the words. Matter, Zigbee and Z-Wave have no Set up again; Z-Wave's
  device removal asks the person to press the device's button. The phone deletes a picked setup file's cached copy once
  it is used. Setup keys are phrased from the client's `houseSetup` catalog (keyed as the integrations send them), then
  the turn's own English `words`, then a plain line; never a raw key. A box below `HOUSE_NATIVE_MINOR` keeps the connections list.
  `fixtures.ts` is a made-up integrations world for the fixture modes, off unless asked for.
  On a house with an enabled Home Assistant source (checked from `house.settings`, owner only, after role is known,
  with a 5-minute `staleTime` and no focus/reconnect refetch so native-only houses never call `house.move.matches`),
  a calm “Let Whombat take over” card (`HouseTakeoverCard` and `HouseTakeoverFlow` in `HouseTakeoverScreens.tsx`,
  offers and per-integration grouping in `@whombat/client/house-moving`'s `houseTakeoverOffers` / `groupTakeoverOffers`)
  lists shared integrations Whombat runs side by side (`hue`, `shelly`, `homewizard`, `esphome`, `sonos`, `motionblinds`,
  `doorbird`): `move_matched` counts only movable matched devices (excluding `needsAttention` items exposed on
  `house.move.matches` at `HOUSE_SETUP_FIRST_MINOR`), hub integrations (`hue`, `motionblinds`) stop offering another hub
  once one runs, and device integrations match found keys strictly against `haTokens` via core's `extractFoundKeyTokens`.
  Opening a row stacks into House settings, sets up or attaches the native integration if needed, and hands straight into
  the `scope: 'matched'` move preview (or a calm “Connected to Whombat” card when nothing matched after step 1) so
  nothing moves without the owner's yes and Home Assistant stays running side by side.
- A member sees House in their own app once `house.status` says the owner shares it (remembered per box): a sidebar
  row after Chat on the web (`BurrowShell`), a tab after Chat on the phone (`MEMBER_HOUSE_TABS` in `memberApp.ts`).
  The page is the owner's page as the box projects it for them, with their own row heading For you, no House
  settings and no “Ask the assistant about the house” field or notes; a `not_found` reads as the owner not sharing
  House. Their “Add to For you” lists only what their overview
  holds (rooms, doors, Technical), because `house.devices` stays the owner's.
- House settings' People (`HouseMembersScreens.tsx` in both apps) lists each member with their rights and opens an
  editor that sends `house.permissions.set`: the six rights (turning See off clears the rest) and the eight tiles
  their For you starts with, picked from the house's rooms, doors and Technical. The member's access to the assistant
  shows beside it and opens Settings → People. `packages/client/src/house/members.ts` holds the shared drafts and
  words; `fixturesHousehold.ts` adds made-up members, the inventory and a member viewer to the fixture world.
- What Home Assistant has (`HouseInventoryScreens.tsx`) opens from the Home Assistant source's row in House settings
  and walks a stack inside the sheet: the sections, one integration, one device or entity with what uses it
  (`house.inventory.related`), and the admin token page. Every `house.inventory.decide` is asked first in a dialog
  (web) or in place (phone); a lost answer is sent again only when the person presses it. The token field keeps
  nothing once its page closes, and the request that sent the token is forgotten once sent (`gcTime: 0`, `reset()`).
  The inventory's own refusals have their own words (`formatInventoryError`). Words and helpers are `@whombat/client/house-inventory`.
- Apple Home (`HouseAppleHomeScreens.tsx`) has its row in House settings before This house: on/off, the bridge's
  status, the setup code and QR, what Apple Home shows, the doors' default, “Start with what Home Assistant showed”
  (each device counted once), and Reset pairing behind a confirm. While it is open the page reads the bridge's status
  again (`appleHomePollMs`: every 2.5 s while it starts or failed, every 30 s while it runs). The picks are a draft
  saved at once with Save; picking past 149 devices blocks saving with its words. A device that is both everyday and a
  door has two switches, each with its word beside it. A door may also act only by its own switch, offered only for a
  door Apple Home can move, with the warning shown beside it. `useHouseAppleHome` never asks for the setup code (and
  strips it if one came); `useHouseAppleHomeCode` asks for it (`code`) on Show code into the screen's own state, and a
  reset hands its new code to the screen, never to the mutation's kept result. Helpers and hooks are
  `packages/client/src/house/appleHome*.ts`.

## Alarm mode

Whombat's own alarm, one per house, for houses without an alarm panel or that used Home Assistant's `manual` one.
Decisions are in [house-alarm.md](../decisions/house-alarm.md).

- **Where it lives**: the state machine is pure in `packages/core/src/house/alarm/` (`machine.ts`, `model.ts`,
  `ha-manual.ts` for mapping Home Assistant's `manual` panel), with clock, timers and side effects injected. The server
  runs it: `HouseAlarmManager` (`apps/server/src/house/alarm-runtime.ts`) holds one machine per house inside
  `HouseService`, reads sensors through the engines (`engineFor`), reloads whenever the house refreshes, and recovers
  state and deadlines at start-up (`attachHouseAtStartup`). Settings, state, left-out and active sensors and siren
  deadlines live in `house_alarms` and change only through the commit pipeline (`alarm-commands.ts`).
- **What people see**: an enabled alarm is a built-in `alarm` capability (`kind: 'alarm'`, `doorKind: 'alarm'`, seen
  and worked with `doors`, engine `native` with Whombat's own device, capability and source ids and no house source
  row). It is armed and disarmed only through `house.door` (`arm_home`, `arm_away`, `arm_night`, `disarm`); arming names
  the sensors it leaves out (open, or not reporting).
- **Who may do what**: the owner reads and changes its settings with `house.alarm.get` and `house.alarm.set`
  (`HOUSE_ALARM_MINOR`, owner only, out of Dusty's settings tools). People with `doors` arm and disarm it, members by
  the members rules (`houseViewerFor`). House automations the owner made arm and disarm it, as they may any alarm
  panel, Home Assistant's included (“House automations” above): an automation's page and plan say “This automation can
  turn the alarm off”, and the log line and the change's `changedBy` name the automation. Through `house.door` the
  smart home and automation signers only arm it, and the Apple Home bridge's signer neither arms nor disarms it. Dusty has
  `house_alarm_status` and `house_alarm_arm` (`alarm-tools.ts`) when the asker, found as for every House tool
  (`resolveHouseAsker`), may arm; no tool disarms it.
- **Sirens and alerts**: sirens sound through the automation engine's siren deadlines (`soundAlarmSiren`,
  `silenceAlarmSirens`, at most five minutes, switched off after a restart that passed the deadline). Entering
  `triggered` sends one breakthrough push to the people with `alerts` (`alarm-notify.ts`). A camera in the sensor's room
  then goes to the still follow-up (`alarm-stills.ts`, set at start-up with `setStillFollowUp`): it reads the camera
  once through `readHouseCameraImage` for each recipient who may see it, and those get a second notification in the
  alert's group that repeats the alert and opens the room, where the picture is; the push itself carries no image.
- **Trial run**: `trial` in the settings (`HOUSE_ALARM_MOVE_MINOR`, 80) keeps the alarm arming, watching, firing and
  alerting but sounds no siren: the machine skips `onSoundSirens`, switching the trial on while it sounds quiets the
  sirens, and the alarm's capability carries `alarmTrial`, so `deriveAlarmStatus` never counts it as firing and
  automations' siren steps stay refused. The alarm runtime's own engine gets `alarmTrial` too and sets the alarm's
  status as not firing while the trial lasts, so a siren whose deadline is still being saved when the trial starts
  stops before it is switched on. A run started by an alarm on trial may never sound a siren (`firedBySoundingAlarm`),
  and while the trial lasts the Home Assistant panels it stands in for carry `alarmTrial` as well
  (`automations-lookup.ts`), so the old alarm's firing doesn't sound sirens through Whombat either. Its alerts start
  with “Trial run, no sirens”. Apps before minor 80 get the
  settings without `trial` and `haPanels` (`alarmConfigForApp`), and a save without them keeps the stored ones.
- **Urgent pushes**: a breakthrough alert is an urgent push. On a managed box `ControlPush` (`managed/push.ts`) sends
  `urgent: true` in the `PushRequest` (only ever `true`, never on a clear); the manager checks it and forwards it to
  control's `push.send`, which sends it time-sensitive to APNs and with `urgent` to FCM. When an older manager or
  control can't read the request (the manager's 400, or control's 400 passed on as `control_refused`), the runtime
  sends the same push again without it; a refusal for anything else (Link ended or off) isn't sent again. The phone app shows it on Android's Alarm channel
  (`whombat.alarm`, category alarm) and, on iPhone, as time-sensitive (the app's entitlement).
- **Standing in for Home Assistant's panel** (`ha-alarm-panels.ts`): the owner says on the brought-over list that a
  Home Assistant alarm panel (Alarmo, `manual`, any panel's integration) is Whombat's alarm
  (`house.haAutomations.alarmPanel`, owner only, minor 80). The panels are `haPanels` in the alarm's settings, which only
  that op changes. While the alarm is on, `loadHaTranslationContext` puts Whombat's alarm in place of each such panel,
  under its entity id and Home Assistant device (the translator's device index takes one house device on several Home
  Assistant devices), so brought-over triggers, conditions and steps reach Whombat's alarm; the op translates the
  source's items not running yet again and moves running automations and scripts that use the panel onto Whombat's
  alarm (a new version of each automation without an open draft). An item that can't come over any more once
  translated again loses its old program, sequence or scene, and turning it on is refused (`not_movable`).

## Backup files

Decisions: [house-members.md](../decisions/house-members.md) (the category, members' permissions) and
[house-backup-file.md](../decisions/house-backup-file.md) (a house on Whombat's own integrations).

- Backup files include the `house` category (`packages/core/src/backup/`, `apps/server/src/backups/collect/house.ts`,
  `apps/server/src/backups/restore/house.ts`), offered only where a house exists and omitted from backup defaults,
  estimates, lists, and previews for apps below `HOUSE_MEMBERS_MINOR` (which also receive `newer_format` if inspecting a
  file holding a house, and preserve a previously saved `house` entry when saving backup defaults).
- Files containing `house.jsonl` write `schemaVersion: 11` (`BACKUP_SCHEMA_VERSION`); files without `house` stay at
  schema version 9 or below and strip `house` from `settings.jsonl`'s `backupDefaults` so older releases parse them.
  `house.jsonl` records house settings (with the spot, the Apple Home settings, the energy meter picks as a JSON object
  the restore checks, and cold watches), sources (with
  `nativeInstanceId` and `nativeIntegration`, and a paused Home Assistant's `pausedAt` or a kept source's `retiredAt`),
  groups, rooms, non-gone devices and the gone ones a kept source holds, and their capabilities (rooms, classes,
  climate limits, paired contacts), Whombat scenes with their actions and tiles (a room's All off tile names its room),
  the alarm's settings (`config` as a JSON object, never its state), For you tiles (after the alarm, so a tile on its
  panel finds it), helpers, sequences (`definition` as a JSON object, the people its checks name in the directory), HA user mappings, active members' House permissions, and the hourly history (`house_history`: one
  capability's hours, at most 744 a record, read in keyset pages of 5,000 rows). Records name devices and capabilities
  `device` and `capability`. Never in it: `house_actions`, live device state, 5-minute history, removed members, and
  room screen credentials. House automations travel in `automations.jsonl`.
- **The house service's copy** (`apps/server/src/backups/house-service.ts`, `apps/house/src/host/copies.ts`, `apps/house/src/store/copy.ts`): when the
  house service is set up and running, or a house needs it, making a file asks it for `copy.export`: its instances with
  their settings and keys opened, the devices each last reported, its own key-value scopes (the Apple Home pairing),
  and its instances' data folders as a ustar it writes to `<state>/copies/out-<id>.tar` (0600). The server reads that
  in 1 MiB base64 pieces (`copy.read`; the house service removes the file once read to its end), checks its size and
  sha256, and spools `house/service.tar` (`service.json` with the copy and the data's size and sum, then `data.tar`)
  encrypted; the file writes it after the hosts backup. A file with it has `includesSecrets`. Whatever the house needs
  that the file doesn't carry (no copy at all, a native source whose instance isn't in it, Apple Home on without the
  `apple_home` scope) is noted as `sign_in_left_out` under House, with the integrations' names (`names`, at most 20).
- Restore runs `house` after `connections` and `servers`. Each house, source, group, room, device, capability, scene,
  helper and sequence keeps the file's id when no row has it and gets a new one otherwise (`keptOrNewId`); references
  follow the restore's map. Sources match by catalog connection or, for native ones, keep their `nativeInstanceId`; a
  source with neither restores with `connectionId: null` and stamps `missingSince` on its devices and capabilities so
  they stay unavailable. A paused Home Assistant comes back switched off with `paused_at` (replacing one here can pause
  it, never resume it), so the box never starts talking to it by itself. A kept source comes back kept: no
  connection, off, read-only, matched only to a kept source here (and a live one never to a kept one), its devices
  hidden with `gone_at` and `missingSince` at its `retired_at`, with their capabilities and history. People match by active member (owner maps to the restorer; active members match only by
  same-box id or email; unmatched, same-named-other-email, or removed people receive no permissions, no For you,
  unconfirmed mappings, and leave the alarm's notify list). Scene actions and the alarm's sensors and sirens keep only
  what came back; the alarm comes back `disarmed`, a running helper timer stopped, and a sequence whose references
  didn't come back is left out (`missing_reference`) and only a sequence that was stored is remembered in the map.
  A room's All off (`allOffSceneId`) follows its room wherever a scene id is named. History rows are inserted without
  replacing any.
- Before the `later` pass the restore hands `house/service.tar` (spooled encrypted while the file is read) to the house
  service, so its parts come back held before the house's Apple Home is switched on: it turns the marker on and waits
  up to 60 s for the socket, streams `data.tar` with `copy.write` in pieces of at most 1 MiB (into
  `<state>/copies/in-<id>.tar`), then sends `copy.import`. The house service checks the data's size and sum, decides
  per instance (`added`; `here` when it has the id; `taken` when another instance runs the same unique key; `unknown`
  for an integration it lacks or a newer `configVersion`), unpacks the data folders (0600 files, no links followed,
  nothing replaced), records `held_since`, and seals each added instance's settings and keys under its own key with the
  same id. A copy whose data doesn't unpack, or that wrote nothing, leaves a box that wasn't held as it was. A
  key-value scope comes back only where it has none.
- The `later` pass links `insideSensorIds`, `pairedContactId`, the energy meter picks (each capability id through the
  restore's map, one that didn't come back dropped, `remapHouseEnergyPicks`; written where the house has none or on
  replace, and left alone when none came back) and the Apple Home picks
  (`apps/server/src/backups/restore/house-apple-home.ts`): each picked device and each door's own rule by its id here
  (looked up in the restore map too, as a rule names its device by key), a device that didn't come back no longer
  picked, and each door here with the strictest rule of every file door that became it (its own, else the default),
  kept as its own when one had its own or it is stricter than the default. Every restored native source whose instance the house service doesn't run,
  and Apple Home on without its `apple_home` scope taken back, is noted by name as `sign_in_left_out` under House. Once
  `house` commits the restore turns the house service marker on as the houses need, refreshes the engines, sets Apple
  Home up again (held, the bridge stays paused) and emits `house.reset` and `house.changed` (again after connection
  checks when connections were restored). House settings shows the held house with Start the house (web and phone)
  until the owner sends `house.native.release`; the apps say it started only when `released` is true.

## Home Assistant inventory

The owner's inventory of what Home Assistant uses lives in `packages/core/src/domain/house-inventory.ts`,
`packages/core/src/house/inventory-map.ts`, `packages/core/src/house/inventory.ts`,
`apps/server/src/house/ha-inventory.ts`, `apps/server/src/house/commands-inventory.ts`,
`apps/server/src/house/inventory-reads.ts`, and `@whombat/client/house-inventory` (with React hooks in
`@whombat/client/house-inventory/react`). Decisions are recorded in [house-inventory.md](../decisions/house-inventory.md).

- **Ops and access (`HOUSE_INVENTORY_MINOR`, minor 47)**: `house.inventory.read`,
  `house.inventory.refresh`, `house.inventory.token`, `house.inventory.decide`, and `house.inventory.related` are owner
  only, excluded from Dusty's settings tools (`NONE`) and members' allowlists, and answer `not_found` to apps below the
  minor. `house.inventory.token` is in `SECRET_API_OPS` with `retry: 'never'`, so its input stays out of receipts,
  digests, and logs. `house.inventory.decide` is destructive: after a lost answer the app offers to send it again
  rather than resending it by itself.
- **Admin token lifetime**: before saving, `verifyHaAdminToken` checks `auth/current_user` (`is_admin: true`). Every
  refresh also checks `auth/current_user` so `readWithAdminToken` reflects actual administrator access. The token is
  sealed with `KeyCustody.seal` (`house_inventory_token:<houseId>:<sourceId>`), stored in `house_inventories` for at
  most 24 hours, dropped on every real close (`token: null`, guarded against React Strict Mode double-mount) or when
  Home Assistant rejects it, and cleared both inline on expired reads and by a 15-minute housekeeping sweep
  (`pruneExpiredInventoryTokens`). Without an admin user, refresh still reads `config_entries/get`, `manifest/list`,
  registries, states, services, and scenes (falling back to platform inference if `config_entries/get` is refused) and
  reports structured `missingParts` codes for admin-only or unfinished parts.
- **Reading and classifying**: refreshes serialize one at a time per source (concurrent refreshes join the in-flight
  read) within a 75-second overall deadline on a short-lived 32 MiB socket (`HaLivePool.withReadSocket` with optional
  `accessToken` override). If the device registry, entity registry, or state read fails, refresh refuses with
  `source_unavailable` rather than overwriting a good stored snapshot; if the area registry fails, it marks `areas`
  missing and preserves area metadata from the previous snapshot. A refresh reads `auth/current_user`, `get_config`,
  area/device/entity registries (including area floors and device/entity/area labels), `get_states`, `get_services`
  (`notify.*`), `config_entries/get`, `manifest/list` filtered by `{ integrations: domains }` (falling back to plain
  `manifest/list`), bounded-concurrency `automation/config` and `script/config` (up to 300 each, reporting
  `missingParts` when capped, past deadline, or on any error other than `not_found`), scene entity targets (plus admin
  `/api/config/scene/config/{id}`), and admin HomeKit Bridge diagnostics (`/api/diagnostics/config_entry/{entry_id}`
  under the connection's destination policy with an 8 MiB download cap, parsing `data["config-entry"].options`,
  `data.bridge[<aid>].entity_id`, and `data.accessory.entity_id` while ignoring pyhap's raw `data.accessories`).
  Automation, script, and scene config parsing extracts `entity_id`, `device_id`, `area_id`, `floor_id`, and `label_id`
  targets from both `target:` and legacy `data:` forms and stores them on the snapshot. Victron domains (`victron`,
  `victron_gx`, etc.) classify as `server` (`victron`) even when installed as HACS custom integrations (preserving
  `custom: true`); all other custom integrations (`is_built_in: false`, or missing a manifest when manifests were read)
  classify as `none` with `custom: true`; built-in integrations classify as `native` (`HOUSE_INTEGRATIONS`, including
  `deconz`→`zigbee` and splitting mixed `mqtt` brokers into Zigbee2MQTT `zigbee` and remaining MQTT), `server` (UniFi
  Protect, active device descriptions matched by domain or title), `cloud` (`cloud_push`/`cloud_polling` manifests or
  the built-in cloud-maker fallback), or `none`. Ignored entries are skipped; HomeKit bridges live in
  `appleHomeBridges`, helper entries (`template`, `group`, `input_*`, `timer`, `counter`, `schedule`) live in `helpers`,
  and devices linked to several config entries are counted once by `primary_config_entry`.
- **Status, decisions, paging, and dependants**: owner decisions (`keep_in_ha`, `drop`, or cleared) commit through the
  pipeline into `house_inventory_decisions` and survive refreshes; every part resolves to `moved`, `decided`, or
  `blocking`. A device is `moved` only when Whombat serves it through a live (`gone_at IS NULL`) non-Home Assistant
  `house_devices` row matching its HA device or entity ids (`server` stays a takeover grouping and never marks items
  `moved` by itself; a move records those HA ids on the moved Whombat rows, as “Moving a device off Home Assistant” says),
  and not while readings its move left behind aren't dropped (“Switching Home Assistant off”); integration decisions are
  inherited by undecided devices, and status rolls up across each integration's devices. `house.inventory.read` serves
  the stored last read immediately, returns top-level `summary` counts, and pages every section (`integrations`,
  `devices`, `automations`, `scripts`, `scenes`, `helpers`, `notifications`, `apple_home`) under a 48 KiB UTF-8 byte
  cap (truncating large integrations' inline device lists so they page via `section: 'devices'`).
  `house.inventory.related` calls `search/related` on demand for one opened device or entity, merges stored automations,
  scripts, and scenes whose `area_id`, `floor_id`, or `label_id` targets match the device's area, its entities' areas,
  those areas' floors, or labels on the device, its entities, or its areas (which HA's `_async_search_device` omits),
  resolves friendly names from the stored inventory, and merges dependent Whombat automations (`home_state` triggers
  and `run_action` steps) and exposing Apple Home bridges.

## Room screens and House on the desk screens

- **Room screens**: a room screen enrolls through the 6-letter display flow (`enroll.display.request`, which records the
  requesting app's `protocolMinor`, and `enroll.display.status`) and `house.roomScreens.add` (refusing apps below
  `HOUSE_ROOM_SCREENS_MINOR` with `screen_update_required`) as `enrolled_via = 'display'`. The session distinguishes room
  screens from personal desk displays by the presence of a `house_room_screens` vs `screens` row (`Welcome.screenKind`
  reports `'room'` vs `'desk'`; a `display` endpoint with neither row fails closed, as does an older release after
  rollback). Each screen gets its own `system: 'room_screen'` signing principal (with both `name` and `shortName` synced
  to the screen name) bound to a room and optional camera. Room-screen sessions resolve only
  `screen.house.{state,act,door,image}` (with export-stream fallback via `too_large` / `use_export_stream` for large
  camera stills), ignore `desk_screens.locked_view`, need no PIN, cannot unlock or lock desk screens, and subscribe only
  to a read-only, room-scoped `house:<burrowId>` stream whose room watch is managed automatically by the server. Of the
  room itself only lights, everyday non-door blinds, and step-verified safe scenes from `house_scenes` are shown or
  actionable; light causes are scrubbed on the screen while actions commit intent as the screen's own principal (so
  people see the screen in "Why it's on") and settle via `smart_home` (so removing a screen mid-tap never leaves
  `house_actions` stuck in `pending`). People, presence and house alerts never reach a room screen. Removing a screen,
  revoking its endpoint, or removing the house atomically sets `principals.revoked_at` (blocked in `Pipeline.commit` and
  `Session.append`), revokes the endpoint, and drops the session. Room-screen credentials and keys never enter backup
  files.
- **What the owner puts on a room screen** (`house_room_screens.picks`, set on the change page of House settings on web
  and phone from `HOUSE_WALL_SCREENS_MINOR`; `house.roomScreens.list` offers `doors` and `scenes`,
  `house.roomScreens.calendars` the owner's calendars). The server holds an app below that minor to the room alone
  (`protocolKnowsWallScreens`): its screen's state and live frames carry no doors, picked scenes or calendar (nor is the
  calendar read), and its `screen.house.door`, `house.roomScreens.calendars` and pick fields in `house.roomScreens.update`
  are refused with `screen_update_required`; its `screen.house.act` runs only its room's own scenes (`ownRoomOnly`):
  - *Doors, gates and locks* from any room (up to 12) that a member with `see` and `doors` could see: placed, not
    Technical, not owner-only, never an alarm (`projectRoomScreenDoors`, `roomScreenDoorActionAllowed` in
    `packages/core/src/house/room-screen.ts`). `screen.house.door` (DESTRUCTIVE_NEVER, mutating, so command receipts
    apply) checks the pick and the command against the live snapshot, then commits `houseRoomScreenDoor` as the screen's
    signer, which emits `house.room_screen_door` and runs `prepareAndRunHouseAction` with op `house.door`: the door
    path's own checks with the screen as actor (`roomScreenDoorAccessFor` reads the picks, the signer and the key again
    inside the commit), a 15-second `notAfter`, and settlement as the smart home. Open and unlock need `confirmed`
    (the screen's own confirm); a lock that needs a code shows without commands. Live frames carry the picked doors
    (`doors`, null when none are picked).
  - *Whole-house scenes* (up to 8): stored scenes whose every step is a light or an everyday blind in a placed room
    (`isSafeWholeHouseScene`), checked again on every read and run; a picked scene of the screen's own room shows once.
  - *One calendar* of the owner's (`room-screen-calendar.ts`): checked against the owner's account when picked, read
    with the owner's token through `accountCalendar` (kept five minutes), the next events today and tomorrow in the
    house's time zone, at most six, time and title only (`screenCalendarEvents`: an all-day event that ended yesterday is
    left out, and events go in the order they happen, an all-day one at its day's start). `RoomScreenController` reads
    the state again every five minutes while a calendar shows.
  - *The camera* comes from any engine (`room-screen-camera.ts`): `screen.house.state` signs a ref for the camera
    capability (`HOUSE_STILL_REF_PATH`), and `screen.house.image` checks it, refuses a camera that is ambiguous or
    missing, and reads the still through `readCameraStill`. A device with more than one camera (a doorbell and its
    package camera) shows its first camera by id on both sides (`screenCameraOf`).
  The room screen page (`apps/web/src/features/screens/screenMode/RoomScreen.tsx`) follows the device's light or dark
  setting and draws the doors (with a confirm for open and unlock), the scenes, and the calendar beside the camera.
- **House's own desk widgets**: the house is one thing on the screens (`house:home`, `desk/widgets/house.ts`), listed in
  *Add a widget* for anyone with a part of the house. Its page is made from the live snapshot over every engine with the
  person's House rights: a `figures` row (lights on, doors open; never an alarm), *Home now*, *Favourites* (the person's For you,
  `forYouRefsOf`), *Rooms* and *Cameras*, read-only. Home now and Cameras are private on a locked screen, and so is a
  favourite that is a door. A camera's picture is a ref signed for its capability, served through `thingPicture` after
  `houseCameraImageFor` checks the person's House rights. Its badge warns only of sources behind what the person sees,
  and what the screens keep of a page (`things.ts`: its name, its panels, *Add a widget*'s group) is kept per person. An
  app below `HOUSE_WALL_SCREENS_MINOR` gets layouts, *Add a
  widget* and grids without `house:` widgets and keeps them when it saves (`desk/widgets/older-apps.ts`).
- **Home Assistant desk widgets**: when a Home Assistant connection is an enabled House source, `desk/widgets/things.ts`
  decorates its `ThingPage` via `decorateHaThingPageFromHouse` using the viewer's House permissions
  (`houseViewerForPrincipal`, `viewerCanSeeCapability`, `viewerCanActCapability`) so `controls`, `home-now`, `rooms`,
  `cameras`, and `weather` reflect House's live snapshot, names, hidden/technical exclusions, outages, and locked-screen
  privacy flags (never showing Technical devices, and showing cameras only with `cameras` permission). Favourites
  (`controls`) keeps the person's pinned items rather than replacing them with the whole house, draws door-marked pulse
  switches/buttons as doors with a confirmed Open button, omits buttons on code-requiring locks, keeps the owner's
  controls owner-usable, and keeps climate steppers in the capability's own unit. On writable House sources, Home
  Assistant control buttons (`things.action` for `ha-switch`, `ha-cover`, `ha-temp`, `ha-lock`, `ha-alarm`, `ha-press`)
  route through `house.act` or `house.door` with command-verb titles and one signed audit line per door action (devices
  hidden in House fall back to Home Assistant's direct path from HA's own page, while gone devices are refused).
  Read-only House sources keep Home Assistant's own working buttons for the owner on desk widgets and keep their direct
  action path unchanged, as do non-House Home Assistant connections. While the owner has paused Home Assistant in
  House, nothing in Whombat talks to it (“Switching Home Assistant off”): its widgets say so and show nothing of it,
  and its buttons are refused rather than sent to Home Assistant.

## Apple Home bridge (`apps/house/src/homekit/`)

- The house service exposes an opt-in Apple Home bridge built on `hap-nodejs` (Apache-2.0) and `@homebridge/ciao`
  (`apps/house/src/homekit/bridge.ts`, `accessory.ts`, `services-controls.ts`, `services-sensors.ts`, `policy.ts`,
  `convert.ts`, `storage.ts`). It is a self-contained module with injected inputs (`@whombat/core` house snapshots, a
  push stream, `AsyncIterable`, or per-start stream factory, `act`, `HomeKitStorage`, exposure picks, allocated
  listener-block `port`, and required home-network `bind` interfaces) and is imported lazily when enabled because
  `hap-nodejs` loads `source-map-support/register` at import time. Stopping pauses an unowned `AsyncIterable` without
  closing it (or disposes a factory-created stream and opens a fresh one on restart) so `stop()` → `start()` always
  resumes following the house; if a stream ends or throws while running, every bridged device is marked unavailable
  (`SERVICE_COMMUNICATION_FAILURE`) until updates flow again.
- **Exposure and safety**: nothing is exposed by default. Everyday devices come from `exposedDeviceIds` (excluding
  the owner's switches/covers, `button` action entities, hidden/gone/unplaced/technical/owner-only devices); doors,
  locks, gates, garage doors, door contacts, and the alarm require a separate `doors.exposedDeviceIds` pick. The
  bridge-wide `doors.actionPolicy` defaults to `'read_only'` and permits at most `'safe_only'` (locking locks and
  arming the alarm only — never moving gates, garage doors, or doors). Full door control (`'allow_act'`) is available
  only as an explicit per-device override in `doors.devicePolicies` (off by default, with a plain notice that Apple
  Home automations on the iPhone can then unlock, open, close, or disarm that device too); pulse doors and
  code-protected locks/alarms always stay read-only. Every write executes through the injected `act` path as the Apple
  Home principal so Whombat's permissions, climate limits, and action records apply. Unavailable, stale, or unknown
  states update HAP characteristics with `HapStatusError(SERVICE_COMMUNICATION_FAILURE)` rather than falling back to
  off, closed, clear, or disarmed.
- **Mapping and stability**: maps lights (on, brightness, mired colour temperature, HSV ↔ RGB, coalescing parallel HAP
  writes in one microtask), everyday switches and outlets, fans (on/off), everyday covers (position, horizontal tilt,
  hold), thermostats (°C/°F ↔ HAP °C, owner climate limits, mode writable only when `modeActedWith === 'use'`),
  sensors (temperature, humidity, lux, contact, motion/occupancy, leak, smoke, CO), locks, door/garage covers, and
  alarms (offering `NIGHT_ARM` as a target only while in night mode, keeping the current target on unknown-target
  `arming`/`pending`, and targeting `DISARM` when triggered while disarmed). Whenever narrowed thermostat or alarm
  `validValues` change at runtime, the bridge triggers a HAP configuration update (`c#` bump + mDNS TXT refresh) so
  paired Apple devices pick up the new mode list. Accessory names prefix the room name without duplicating it; UUIDs
  derive from `HouseDeviceId` and service subtypes from `HouseCapabilityId`; partial snapshots keep already-bridged
  devices as unavailable rather than removing them; and the 149-accessory HAP cap preserves already-bridged devices
  first.
- **Pairing, storage, and networking**: a MAC-routed `HAPStorage` adapter stores bridge identity, long-term keys,
  paired controllers, and the AID/IID cache as UTF-8 JSON strings in the host's sealed `HomeKitStorage` (never creating
  `node-persist` disk files), clearing stale keys whenever a new identity is minted. The network transport binds `ciao`
  mDNS to the required `bind` interfaces (while `hap-nodejs` listens on `0.0.0.0`/`::` behind the house service's
  firewall), catches TCP listen errors with a timeout, serializes `start`/`stop`/`rebind`/`unpair`/`reset`, unlinks
  rebuilt accessories' `ControllerStorage`, and exposes the setup code and `X-HM://` QR payload.
- **Running in the house service (`apps/house/src/host/apple-home.ts`)**: `AppleHomeHost` holds one bridge per box and
  follows what the server says over the socket. `homekit.configure { enabled, houseId, picks, snapshot }` turns it on
  or off and replaces the picks and the house; `homekit.update` carries a new house or only changed states. When on,
  it imports `apps/house/src/homekit/`: the esbuild bundle is one file, and its `hap-nodejs` part is evaluated on
  that first import only. It takes its port from the listener block under the port owner `service:apple_home` (kept
  across restarts, the first free port after SSDP's, `21001` by default), binds mDNS to the box's home-network
  address, and keeps every HAP key in the sealed `service_kv` scope `apple_home`. The scope also records the house id
  it belongs to: before a bridge starts for a house the scope doesn't name (another house, or keys kept without a
  house), the scope is wiped, so pairings never carry over to another house; a reset while off keeps only that house
  id. Each step runs one at a time; a busy port, a missing home
  network, a failed import or a failed start becomes `failed` with a `problem` and a retry with backoff, never a
  crash. A paused (restored) house service stops the bridge until it is released. Status changes go to the server as
  `homekit_status` pushes; `homekit.status { withPairing }` reads the status, with the setup code and QR payload only
  when asked. Every HAP write becomes a `homekit_act` push (`requestId`, `houseId`, `deviceId`, `capabilityId`,
  `action`, `notAfter` 8 s ahead) and resolves when the server sends `homekit.answer`. Without a connected server it
  fails at once; with no answer after 8.5 s it reports not confirmed, before the Home app gives up on the write at
  9 s. When the server has been gone 30 s, every bridged
  device shows as unavailable until it is back.
- **Feeding and acting from the server (`apps/server/src/house/apple-home*.ts`)**: the owner's settings are
  `houses.apple_home` (`{ enabled, picks }`, `HouseAppleHomeSettings` in `@whombat/core`), written only by
  `house.appleHome.set` through the commit pipeline, which refuses more than 149 distinct picked devices
  (`too_many_devices`, worded in the owner's language). One house per box may have Apple Home on. `AppleHomeFeeder`
  (owned by `HouseService`, listening to `NativeHouseEngine`) sends `homekit.configure` with the picked devices of
  that house (every source, Home Assistant included, in pick order, each with only the capabilities Apple Home shows,
  and every room for names) whenever the socket connects or the settings change, also sending `enabled: false` on
  connect so a bridge left on by an earlier setting stops. While the house service is connected but refuses, it tries
  again with backoff (2 s doubling to 60 s), and at once when a `homekit_status` push arrives. It reads the house with
  `loadHouseSnapshot`'s `deviceIds`, loading only the picked devices (no outside weather). Only changes that touch a
  picked device reach it: state changes of a picked device's entity or native capability (the engines name them),
  health changes of its source, and structural changes (`emitReset`); a change during set-up is fed right after it.
  They go out throttled: a structural change, or more changed states than one `homekit.update` carries (4000), sends
  the whole house, otherwise only changed states. A `homekit_act` push runs as the burrow's system principal “Apple
  Home” (`system = 'apple_home'`) through `house.act` or `house.door` with its `notAfter`, after the server checks
  again, against fresh settings and the one device read, that the device is picked and that the door rules
  (`checkAppleHomeWrite`) let the command through; the answer goes back with `homekit.answer`. That principal acts as
  a member whose permissions follow the picks (`see` and `use`, `doors` only when a picked door can act), so the
  owner's climate limits, `modeActedWith`, read-only rules and action records apply. Inside the commit, and again
  before sending, `validateHouseActionTarget` reads the picks as they are then and lets an Apple Home action through
  only for an everyday pick or a picked door whose policy allows the command (`appleHomeActionAllowed`). `house.act`
  and `house.door` refuse an action past its `notAfter` (`not_reached`) at commit and again before sending. Having Apple Home on keeps the house
  service's manager marker on (turning it off lets the marker go when nothing else uses the house service), and the release gate that guards native setup guards turning it on.
- **Owner-only ops (session minor `58`, `HOUSE_APPLE_HOME_MINOR`)**: `house.appleHome` (on/off, picks, bridge status
  and paired controllers, and with `code` the setup code and QR payload, which only then are read from the house service;
  a secret op), `house.appleHome.set` (on/off and picks, receipt),
  `house.appleHome.devices` (paged candidates with how each would show and what is picked),
  `house.appleHome.fromHa` (picks suggested from Home Assistant's HomeKit Bridge: `readHaAppleHomeBridges` reads
  the stored inventory, each bridge's filter matched with `appleHomeBridgesForEntities`; nothing is saved until the owner sets picks), `house.appleHome.unpair` (one controller or all) and
  `house.appleHome.reset` (a new bridge and setup code; a secret op). Unpair and reset are never resent. No realtime event
  carries the bridge's status: the open Apple Home page reads `house.appleHome` again by itself.

## House automations (`packages/core/src/house/automations/`)

One pure model and engine run House automations in the house service and in the server's direct path; decisions
are in [house-automations.md](../decisions/house-automations.md) and
[house-automation-model-2.md](../decisions/house-automation-model-2.md).

- **Model (`model.ts`, `helpers.ts`, `notify-format.ts`)**: a `HouseAutomationProgram` has triggers, conditions and
  steps; a named sequence (`HouseSequenceDefinition`) has steps. Helpers come in seven kinds: `mode` (on/off switch),
  `number` (bounded value/counter with `number_reset` and `numeric.equals`), `timer`, `select` (2–64 options), `text`,
  `datetime` (date, time, or date-time with `datetime_at` clock triggers and `afterHelperId`/`beforeHelperId` time-window
  bounds), and `schedule` (weekly on/off blocks evaluated live and ticked at boundaries). Steps act on a device, a scene
  or a helper, notify (with plain text, fixed capability readings, or `trigger_device` parts naming the triggering
  device and/or its room), wait a fixed time, call a named sequence, or run a server step (`foreign`), and they nest:
  `if` (`then`, `else`), `choose` (up to ten options and a `default`), `repeat` (a count up to 100, or `while`/`until`
  a check holds), `wait_for` (until a trigger fires or a device check holds, for at most a day, going on, ending the steps
  or ending the whole run when the time runs out) and `condition` (ends the steps quietly when it doesn't hold). The
  schema is built level by level for at most five nested branch or loop steps; `validateHouseAutomationStructure` checks
  step ids, check depth, cycles, the shared depth of branches and sequence calls, the 500 expanded steps (a counted loop
  counts as often as it repeats) and that no `wait_timed_out` check sits among the automation's own checks.
  `nestedStepLists` and `stepOwnConditions` let every checker walk inside a step.
- **Button events on the server path (`ha-mapper.ts`, `base-capabilities.ts`, `native-engine.ts`, `automations-service.ts`)**:
  Home Assistant `event.*` entities map to read-only `button` capabilities (`meta.eventTypes`, `state.lastPressedAt` and
  `state.lastEventKind`) and stay in the base live subscription so presses arrive even when no room is open. Native
  integration `event` pushes flow through `HouseEngine.onDeviceEvent` on the server path with their exact `eventKind`
  (such as `short_press`, `double_press`, `long_press`, `double_short_release`), while Home Assistant `event.*` updates
  emit `lastEventKind` when `lastPressedAt` advances.
- **Safety and placement (`allowlist.ts`, `placement.ts`)**: the allowlist judges every step inside every branch and
  loop as it judges a top-level one, at save time and again right before each device action; placement reads every
  step, check and wait trigger, so one bridged device anywhere puts the automation on the server.
- **Engine (`engine.ts`, `engine-flow.ts`, `engine-waits.ts`, `engine-executor.ts`, `engine-schedules.ts`)**: a run is a
  stack of frames (its own steps, a named sequence, the path a branch took, a loop's round) that `driveHouseRun` works
  through; every device, scene, helper or notify step goes through `executeAutomationStep`, so deadlines, siren and
  watering rules apply wherever it sits. `notify` steps with `trigger_device` parts resolve the triggering capability's
  device name and room name from the engine's snapshot at firing time in both the server and house service. `datetime_at`
  triggers reschedule whenever their `datetime` helper changes, and `schedule` helpers tick at their weekly block
  boundaries. A failed `condition`, or a `wait_for` that runs out without going on, ends the named sequence
  it is in or else the run (`run_completed` with `endedBy`); a `wait_for` with `onTimeout: 'end_run'` ends the whole
  run. A `wait_for` on triggers is matched by a stand-in entry next to the automations, so held triggers work the same
  there; a stand-in entry only ever ends its run's wait and never starts a run. A loop round that sent a device command
  without waiting pauses 250 ms (`REPEAT_ROUND_PAUSE_MS`) before the next, and reads its checks after the pause; a
  loop that doesn't let go stops the run after 100 rounds (`repeat_limit_reached`), and every run has a 500-step
  budget. Waits end when the engine stops and nothing resumes them at the next start.
- **Helpers and sequences screens (`@whombat/client/house`, `HouseAutomationsScreens.tsx`)**: House settings on web and
  phone gives the owner Helpers and Sequences screens (`house.automations.helpers`, `house.automations.helperSet`,
  `house.automations.sequences`). Helpers show every helper's live value (with live `schedule` evaluation on the server)
  and interactive controls for switches, numbers/counters, timers, choices, text, and date/times; sequences list every
  named sequence and open its indented plain-words steps using server-resolved `summaries` at minor 82+ (with a local
  fallback on older boxes).

## Home Assistant automations

Home Assistant's automations, scripts, scenes and helpers become Whombat's in four layers; decisions are in
[house-ha-automations.md](../decisions/house-ha-automations.md).

- **Translator (pure, `packages/core/src/house/ha-automations/`)**: turns one stored read
  (`HouseHaMigrationSnapshot`) and the house's mapping (`HouseHaTranslationContext`: live capabilities with their
  safety classification and moved devices' `originHa*` ids, rooms and floors by Home Assistant area and floor id,
  confirmed people, climate limits, time zone) into `HouseHelperDefinition`s with their current state,
  `HouseSceneDefinition`s, `HouseSequenceDefinition`s and `HouseAutomationProgram`s, in that order so references
  resolve (preferring a moved non-HA device over a bridge copy, mapping device-level `originHaEntityIds` only on an
  exact 1-to-1 match of one unmapped old id and one unowned control of that kind). Whombat scenes keep locks out, so an
  allowed lock (`door: lock`) action inside a Home Assistant scene moves onto calling automations as a door-lock step
  (`scene_locks_to_steps`, with `onError: 'continue'` on the preceding scene step so a light failure never blocks
  locking), a lock-only scene stays out of Whombat scenes (`scene_locks_not_allowed`), and unlocks stay refused (apps
  below `HOUSE_WIRING_MINOR` receive compatible fallback codes). Each item is `can_move`,
  `can_move_with_changes` (with `HouseHaChange` codes) or `stays_in_ha` (with `HouseHaReason` codes, an allowlist
  refusal carrying its exact code). Parts switched off in Home Assistant are skipped. What can't be expressed exactly
  is refused or named as a change, never dropped: device triggers, conditions and actions resolve their entity through
  the read's registry-id map (`entityRegistryIds`); each service call may carry only the settings listed for it
  (`SERVICE_DATA_KEYS`); button triggers (`event.*` state triggers, button device triggers, and unambiguous
  `hue_event`/`shelly.click` events) translate into `HouseEventTrigger` while ambiguous multi-button triggers stay in
  Home Assistant; an overnight time window on weekdays becomes two one-sided windows on the same days; a check is lifted
  into the conditions only where it would end the whole run in Home Assistant too. Helpers translate `input_boolean`,
  2-option `input_select` (`mode`), 3–64-option `input_select` (`select`), `input_number` and `counter` (`number`),
  `timer`, non-password `input_text` (`text`), `input_datetime` (`datetime`), and `schedule` (weekly blocks fetched via
  `schedule/list`); `input_text` with `mode: password` stays in Home Assistant. Branches, loops and waits come over as
  their own steps (`translate-steps.ts`): `if`/`else`, `choose` with its default, `repeat` with a count, `while` or
  `until`, `wait_for_trigger` with its timeout, and a `wait_template` that is a plain device check; a check between steps
  becomes a `condition` step at the top of an automation or script and an `if` around the rest of any other block, since
  Home Assistant ends only that block. A wait without a timeout ends the whole run after a day, and every automation that
  runs that script names the change. Templates (except supported fixed-reading and trigger-device notification templates
  such as `trigger.to_state.name`, `device_attr` and `area_name`), `for_each`, waits on the clock, waits side by side
  (also in a script a `parallel` runs), empty or unreadable `choose` options and branches nested too deep stay in Home
  Assistant with their reasons. Translated steps stop at a failure unless the original had `continue_on_error: true`, and
  skip an unavailable target (`skipUnavailable`) the way Home Assistant does; a `script.turn_on` runs in line, refused
  when steps follow it (after its branch too, and a loop's next rounds) and the script waits or has a step that can stop
  the run. Light settings go through `light-values.ts`: brightness in whole percent (any above zero at least 1 %, the
  same function the readings use), a brightness limit split the way Home Assistant's 0–255 one is, and values Home
  Assistant refuses refused. A notification (`notify.*`, a plain `telegram_bot.send_message`) keeps its words, fixed
  live readings and trigger-device parts; phone settings that change what the person gets are refused, looks-only ones
  named. A zero `for` or `delay` is none. `sun.sun` above or below the horizon is the sun check or trigger; an area Home
  Assistant's registry shows holds nothing a call reaches is skipped. `projectHouseHaProposal` pages the list under
  48 KiB with counts; `projectHouseHaProposalDetail` gives one item in full. Summaries are structured nodes, never prose:
  an `and` opens into its checks, a `not` of an `or` into each check turned round, an overnight `or` of two times into
  one time window, and an `or` group carries its inner `checks` at minor 82+ (stripped to a count for older apps); the
  steps inside a branch or loop are lines one `depth` deeper than its head line, which both pages indent. The words come
  from one vocabulary in core (`houseKnownStateWords`, the alarm's modes as its card says them, exactly every armed mode
  as “on (any mode)”); a trigger is named by its own words, never its id, and an alert's preview names a live reading or
  trigger device in plain words. The automation page and plan card word every house check the same way
  (`describeHouseConditions`), with “a house device” where this page names one.
- **Server (`apps/server/src/house/`)**: `ha-automations-reader.ts` reads the configs over a short-lived 32 MiB socket
  with the held admin token (scene configs over REST) and calls `automation.turn_off`; `ha-automations-context.ts`
  loads the translation context, Whombat's alarm included while it is on (in place of any Home Assistant panel the
  owner said it stands in for, “Alarm mode”); `commands-ha-automations.ts` holds the commit-pipeline commands
  (`save_snapshot`, `import`, `set_enabled`, `ha_switched_off`, `remove`, and `alarm_panel` from `ha-alarm-panels.ts`),
  which translate again inside the transaction; `ha-automations-reads.ts` orchestrates the owner-only ops behind
  `HOUSE_HA_AUTOMATIONS_MINOR` (56), the alarm panel's behind `HOUSE_ALARM_MOVE_MINOR` (80), and the list names the
  source's alarm panels (`alarmPanels`, `whombatAlarmOn`) for apps that can switch them.
  Brought-over items live in `house_ha_automation_imports` (automations off at first, named as in Home Assistant, with
  their Home Assistant entity and config ids, last-seen state there, both-on time and switched-off time); the last
  read lives in `house_ha_automation_snapshots`. `ha_switched_off` decides inside its transaction whether the Whombat
  copy is still on, and the switch-off and turn-off answers carry `nothingRunsIt` when neither runs the automation.
  `house.haAutomations.switchOffHa` is the only op that switches Home Assistant's original off; while a move holds the
  automation it goes through the move (“Moving a device off Home Assistant”), so both record the same.
- **Running on the box (`ha-automations-adopt.ts`, `ha-automations-follow.ts`)**: turning a brought-over automation
  on adopts it in the same commit: it becomes a row of the Automations list under its `aut_` id, published as the
  owner's and posting in the owner's own Chat (`ensurePersonalDm`), and the helpers, scripts and valid scenes it uses
  become `house_helpers`, `house_sequences` and `house_scenes` rows under their `hhp_`, `hsq_` and `hsc_` ids; the
  server or house engine then runs it. Brought-over helpers, scripts (with their transitive dependencies) and scenes
  can also be adopted on their own via `house.haAutomations.set_enabled` (`enabled: true`, shown as "Add to Whombat" on
  web and phone). Before adoption every device acted on, its scripts' and scenes' too, must be one Whombat can change
  (`device_not_writable` with the device's name and `look_only`, `read_only` or `gone` otherwise), and scenes are
  re-checked against the scene allowlist and 100-scene cap (`uses_scene` applies only when an automation references a
  brought-over scene without a valid scene definition). Turning an adopted automation on again switches it on as it is
  now. From then on its record follows the automation: every switch, on either page or by the housekeeping job, goes
  through `applyHouseAutomationChange`, which calls `followAdoptedAutomation` to update the record and sign the
  replacement event; deleting the automation, helper, sequence or scene removes its record (`forgetBroughtOverItem`),
  an automation deleted while on signing its replacement off first, and removing an adopted automation or scene on the
  Home Assistant page deletes it from the Automations list or `house_scenes` (stripping For you pins) too. A Home
  Assistant source can be removed once nothing brought over still needs it (`broughtOverStillDependingOn`) and no
  adopted automation that is on still starts on, checks or acts on a device of it that never moved, including through
  adopted scenes (`adoptedActingOnSources`; `automation_acts_on_source` names it); the house itself can't while
  anything brought over remains (`has_house_automations`).
- **The originals, followed live (`ha-automations-originals.ts`, `ha-automations-originals-watch.ts`)**: the Home
  Assistant bridge follows the `automation.*` entity of every brought-over automation on a `subscribe_entities` of its
  own (`followOriginals`), set at each house refresh and after an import or removal; its changes go to the follower, not
  into House's live frames. The follower gathers what one fresh look or one 3-second burst of changes shows for a source
  into one check, and keeps each record as a fresh read would (`recordAfterSeen`, `house.haAutomations.original_seen`).
  When Home Assistant turns an original on while Whombat's copy is on and the record had it off, `originalStep` decides.
  Who turned it on is judged by the change itself (`turnedOnBy`): a user in its own context is a person; on a fresh look
  the logbook's line at its `last_changed` decides (`logbook/get_events` on a read socket), and a state with no line is
  Home Assistant's own only for an automation with `initial_state: true`, else unknown. The same read shows whether Home
  Assistant started then, which only chooses the words. On by itself, it is switched off again with the button's call
  (`switchOffOriginalInHa`), after reading Whombat's copy again just before; a person's turn-on, one nobody can place,
  one a live change brings back within 10 minutes of Whombat's own switch-off, or one Home Assistant won't switch off
  stays on and the record says both run. The assistant then says what the check found in the owner's Chat
  (`house.haAutomations.originals_back_on`): one message per kind (switched off again, running twice, nothing runs it),
  up to five names and how many more in one list style, running twice naming the owner once. Each automation is named
  once a day per kind: the signed events about it carry the day it was named on. “After a restart” is said only for a
  state with no logbook line of its own while the logbook shows Home Assistant started around it, and one whose
  translation named `ha_turns_it_back_on` adds that removing `initial_state: true` stops it.
- **Hooks (`ha-automations-hook.ts`)**: the server's house automation service registers with
  `setHouseHaAutomationRuntime` and settles the engines after every change to brought-over items; turning one on is
  refused (`house_automations_unavailable`) while nothing is registered or the release gate is closed. Listeners registered with `registerHouseHaReplacementListener` hear each
  turn-on and turn-off after its signed `house.ha_automation_replacement_on` / `_off` event; the moving flow uses it to
  offer switching the original off. Binding the house service registers the originals' follower
  (`setHouseHaOriginalsFollower`): the bridge hands it what it sees, and an import or removal follows the new set.
- **Apps (`@whombat/client/house-ha-automations`)**: availability, refusal codes, cache invalidation and every code
  phrased in English and Dutch (`houseHaAutomationsText`, including `describeSummary`), with React hooks in
  `@whombat/client/house-ha-automations/react`. The inventory marks brought-over helpers, scripts and scenes `moved`,
  and an automation once its Whombat copy is on and Home Assistant's is off.

## Moving a device off Home Assistant

`apps/server/src/house/moving.ts` (reads and the steps' server side), `moving-match.ts` (pairing devices and their
capabilities), `move-targets.ts` (target source device loading for native integrations and UniFi Protect),
`commands-moving.ts` (the commits),
`move-plan.ts` (what the preview and the switch share) and `house-triggers.ts`; decisions in
`docs/decisions/house-moving.md` and `docs/decisions/house-protect.md`.

- **Matching and preview**: `house.move.matches` pairs Home Assistant devices with devices a running native integration
  or UniFi Protect source reports, by registry identifiers, connections and serial number only (`ha_identifiers`,
  `ha_connections` and `ha_serial_number` on `house_devices`, kept by the Home Assistant sync; Home Assistant
  `unifiprotect` devices match UniFi Protect devices on MAC, 24-hex Protect device id, or `<nvrId>_<deviceId>` and move
  device by device as `unifi_protect`, gated at `HOUSE_PROTECT_MINOR`), plus single-pump Nibe matching by overlapping
  numeric coil addresses with mandatory owner confirmation (`owner_confirmation_required` until `confirmedDeviceMatch`
  is set). `house.move.preview` gives the plan for one device (`scope: 'device'`), every clearly matched device on one
  shared native source (`scope: 'matched'`, listing the integration's remaining devices in `stayingDevices` with
  reasons `needs_attention`, `unmatched`, `ambiguous`, `moving`, `other_source` — per-device problems such as ambiguous
  capabilities, looser access, Apple Home exposure or unmatched/in-use controls put only that device in `needs_attention`
  so the rest of the batch still moves), or a whole take-over integration (`scope: 'integration'`,
  blocked while a device of that integration in Home Assistant has no match; KNX moves entity by entity, below), and the
  blocks that stop it. Capabilities pair in `matchDeviceCapabilities`: readings by kind, class and unit (or exact coil
  address); controls of one kind only when one fits on each side or on proof (writable controls other than readings and
  cameras never pair with read-only targets, and read-only event buttons never pair with writable buttons): Home
  Assistant's unique id (`haUniqueId` in the capability meta, never sent to the apps) against `haUniqueIds`, `channel`,
  or `registerAddress` (numeric Nibe coil address, resolving `button` collisions for `number`/`select` settings).
  Several controls of a kind left without proof block the move, a reading left over doesn't; moved Protect capabilities
  keep exact `protect:<type>:<id>[:<suffix>]` external ids. The switch drops what has no native partner, except that
  leftover controls and used readings block a move (`leftoverBlocks`): a door, lock, gate, alarm or climate control
  (`move_unmatched_control`, named), and any part a For you door tile (`unmatched_capability_in_use`) or a Whombat
  automation (`unmatched_entity`) uses. What depends on the device: Home Assistant automations, scripts, scenes, groups and
  Apple Home bridges, from `search/related` for all moving devices over one socket, eight at a time, within 15 seconds
  (`readHaRelatedMany`; a preview asks afresh, the prepare that follows reuses its answers for two minutes), and from
  the stored inventory for whatever it didn't answer (`haFromStoredList`); Whombat
  automations (those that can't be rewritten, including ones made on the native integration's own copy of the device),
  For you pins, screens, and Whombat scenes (`whombatScenes`) referencing moving devices. Device detail carries a
  `moveOffer` for the owner when one clear match exists.
- **KNX, entity by entity** (`move-entities.ts`, `matchHaEntitiesByUniqueId` in `@whombat/core`): most of Home
  Assistant's KNX entities have no device there, and its KNX devices are groupings, not hardware. Every Home Assistant
  House device of the KNX platform (`haPlatform` in the capability meta, kept by the Home Assistant sync and never sent
  to the apps; else the inventory) pairs capability by capability: its `haUniqueId` (or, for UI-created entities
  `knx_es_<ULID>`, the canonical YAML-shape unique IDs derived by `knxUiEntityToMatchInfo` from `knx/get_entity_config`
  stored in `knxUiEntities` or read live over the read socket) against the native capabilities' `haUniqueIds`, whole and
  of the same kind, with `integration_uid` (`knx:<unique id>`) as the proof. Native KNX supports setpoint-shift
  thermostats (DPT `6.010` count steps in setpoint context, and DPT `9.002` Kelvin deltas or bare DPT `6` when
  explicitly shift-named, always alongside a `9.001` setpoint so a standalone shift never creates a climate). The live
  client keeps only the last target temperature and shift heard and computes `base = target − shift` only on write
  (never fabricating target from a shift telegram when a target status address exists). KNX emits
  `{temp}_{state}_None_{shift}` (shift mode) and `{temp}_{state}_{target}_{shift}` / `{temp}_{state}_{target}_None` IDs;
  `switchHouseMove` fails closed if `instance.configure` fails and forwards the matched write mode (`setpoint` vs
  `shift`), Home Assistant's KNX `temperature_step` / `meta.step` as the shift step in shift mode (sending no step in
  setpoint mode), and `min_temp`/`max_temp` bounds onto the native KNX instance. Two entities
  naming one native capability, or one naming several, block (`ambiguous_capability_match`, each named); a House
  device whose entities pair with several native devices is `ambiguous`. An entity without a partner stays in Home
  Assistant, and so does every entity of a House device of which only some pair (the device stays whole; the paired
  ones `with_its_device`): the preview's `entities` counts all of the integration's entities, how many move, and names
  each that stays with why (`made_in_ha_ui`, `own_unique_id`, `not_in_project`, `read_differently`, `ha_connection`,
  `with_its_device`, `setpoint_shift`, `setpoint_differs`, and `unclear` for what the blocks above name, so the counts add up);
  only a door, lock, gate, alarm or climate control among them blocks (`move_unmatched_control`),
  so `integration_device_unmatched` doesn't apply to KNX. The move screens show the count under What moves and fold
  what stays, grouped by why (a part kept by its device right after the thermostat reasons). When anything stays, the
  preview's top line and What Home Assistant keeps say Whombat takes over what it can and Home Assistant keeps running
  the integration for those; only when nothing stays do they say it stops. Several House devices may pair with parts of one native device (`nativeDeviceRoles`): one with
  a control (the thermostat, not its reading) takes the native key and the native capabilities nobody pairs with; each
  other one is a *part*, a native row whose `externalId` is the native id of the first capability it holds and whose
  `deviceExternalId` is the native key (`isNativePart`). Removing the device under the native key removes its parts in
  the same commit; a part goes alone only once that device isn't a moved one (`device_is_part`, naming it). A native
  device that a moved row or part holds already, a gone one too (`movedNativeHolders`), blocks a later move onto it
  (`device_already_moved`, in the preview and again at the switch), and the switch's clean-up of stray native rows and
  capabilities leaves every moved row and part alone.
- **NibeGW handover and read-only side-by-side relay** (`apps/house/src/integrations/nibe/nibegw.ts`,
  `apps/server/src/house/moving.ts`, `native-setup.ts`): single-pump coil matching requires the owner to confirm the
  exact `(confirmedHaDeviceId, confirmedNativeDeviceKey)` pair (`owner_confirmation_required`, projected for older
  sessions in both preview and prepare). A NibeGW move preview builds a `handover` record with the
  gateway's previous target (`gatewayPreviousTarget`) for rollback, Whombat's address and UDP ports `9999`/`9999`/`10000`,
  and live-read verification before switching; `house.move.check` reports live readings and bounded settings separately
  (`liveReadings`/`totalReadings`, `liveSettings`/`totalSettings`), and `house.move.rollback` refuses while the relay is
  on or Whombat is still receiving frames from the gateway, instructing the owner to point NibeGW back to the noted
  target first. NibeGW's optional UDP relay (configured during setup or live via owner-only
  `house.native.configure` / `instance.configure`, `HOUSE_HEATING_MOVES_MINOR`) accepts only a strict IPv4 target and
  runs isolated from the gateway client so any relay fault (`invalid_target`, `bind_failed`, `send_failed`) surfaces on
  the relay card without interrupting Whombat's own heat pump control. The setup step, handover card and relay card
  instruct the owner to change Home Assistant's Nibe integration gateway address to Whombat's address and leave only
  Whombat in NibeGW's allowed sources; while the relay is on, Whombat forwards valid gateway frames (except `0x6C`),
  queues Home Assistant's `0x69` reads through the same RS-485 queue, binds UDP `10000` (opened in
  `appliance/nix/packages/house/ports.nix`) to answer Home Assistant's `0x6B` writes with `0x6C 0x00` denied, confirms
  an accepted `0x6C` only after reading the register back via `0x69`/`0x6A` (returning `not_confirmed` on mismatch),
  quietly accepts late `0x6A` replies to recently timed-out reads, and flags unsolicited `0x6A`/`0x6C` replies as
  `external_controller` without letting them confirm Whombat's pending write.
- **The proof fields** a native integration gives a capability (`HouseServiceNativeCapability`, read by
  `matchDeviceCapabilities`): `haUniqueIds` is the exact list of `unique_id`s Home Assistant's own integration gives
  that entity, compared whole (case aside); `channel` is compared only with the number that ends Home Assistant's
  `unique_id`, so it proves a channel's control and nothing for an id that ends otherwise, such as a channel's reading,
  which needs `haUniqueIds`. Shapes from Home Assistant 2026.12.0:

  | Integration | `unique_id` | Example | Proof given |
  |---|---|---|---|
  | Hue | `{resourceId}` (CLIP v2 UUID) | `11111111-2222-4333-8444-555555555502` | `haUniqueIds` |
  | Shelly Gen2+ control / button | `{MAC}-{comp}:{N}` | `A8032AB12345-switch:0` | `haUniqueIds` and `channel: N` |
  | Shelly Gen2+ reading / input | `{MAC}-{comp}:{N}-{key}` | `A8032AB12345-switch:0-power` | `haUniqueIds` |
  | Shelly Gen1 control | `{MAC}-{relay\|roller\|light}_{N}` | `B8032AB12345-relay_0` | `haUniqueIds` and `channel: N` |
  | Shelly Gen1 reading / input | `{MAC}-{block}_{N}-{attr}` or `{MAC}-device-{attr}` | `B8032AB12345-relay_0-power`, `B8032AB12345-device-deviceTemp` | `haUniqueIds` |
  | Shelly BLU (BTHome) | `{AA:BB:CC:DD:EE:FF}-{key}[_{N}]` | `A4:C1:38:12:34:56-window` | `haUniqueIds` |
  | HomeWizard | `{productType}_{serial}_{key}` (external P1: `homewizard_{type}_{id}`) | `HWE-P1_5c2faf123456_total_power_import_kwh` | `haUniqueIds` (`battery_count` omitted: no HA entity) |
  | ESPHome | `{MAC}/{deviceId}/{type}/{name}` and legacy `{MAC}-{type}-{objectId}[@{deviceId}]` (`text` → `text_info`) | `11:22:33:44:55:AA/0/sensor/Shed Temp` | `haUniqueIds` |
  | KNX, a light or switch (YAML) | `{address}` | `1/2/3` | `haUniqueIds` |
  | KNX, a cover (YAML) | `{move_long_address}_{position_address}` | `2/1/1_2/1/3`, `None_2/1/3` | `haUniqueIds` |
  | KNX, a climate (YAML) | `{temperature}_{target_state}_{target}_{setpoint_shift}` | `3/1/1_3/1/3_3/1/2_None`, `3/1/1_3/1/2_None_3/1/6` | `haUniqueIds` (direct and setpoint shift) |
  | KNX, a reading (YAML) | `{state_address}` | `4/0/1` | `haUniqueIds` |
  | KNX, a scene or button (YAML) | `{address}_{scene number or payload}` | `5/0/1_1` | `haUniqueIds` |
  | KNX, made in Home Assistant's screens | `knx_es_{ULID}` | `light.porch_ui` → `1/4/1` | group addresses via `knx/get_entity_config` |
  | Nibe (`nibe_heatpump`) | `{config_entry.entry_id}-{coilAddress}` | `entry1-40004` | `registerAddress` (coil number) + owner confirmation |
  | Sonos | `{rinconUuid}` | `RINCON_A8032AB1234501400` | `haUniqueIds` |
  | Motion Blinds (`motion_blinds`) | `{mac}`, `{mac}-Top`/`-Bottom`, `{mac}[-Top\|-Bottom]-battery`, `{mac}-RSSI` | `a8032ab123450001-Top` | `haUniqueIds` |
  | DoorBird | `{MAC}_live`, `{MAC}_{relayId}`, `{MAC}___ir_light__` | `1CCAE3123456_1` | `haUniqueIds` (events omitted: use HA station name) |
  | Matter | `{fabricId:016X}-{nodeId:016X}-{postfix}-{ep}-{key}-{cluster}-{attr}` | — | none (uses HA's own fabric and node ids) |
  | Zigbee (`zha`) | `{ieee}-{ep}` or `{ieee}-{ep}-{clusterId}[-{suffix}]` | `00:15:8d:00:01:02:03:04-1-6` | `haUniqueIds` (standard ZCL; quirks/actions omitted) |
  | Z-Wave (`zwave_js`) | `{homeId}.{nodeId}-{cc}-{ep}-{prop}[-{propKey}][.{stateKey}]` | `3245146787.5-37-1-currentValue` | `haUniqueIds` |

  Home Assistant writes each group address as `main/middle/sub` and a missing one as `None`. The native KNX integration
  builds these ids from the addresses of the ETS project (`apps/house/src/integrations/knx/ha-ids.ts`), covering both
  direct-setpoint and setpoint-shift thermostats. Each native KNX device gives its group addresses as identifiers
  (`groupAddresses`, up to 1024, tokens `integration_uid:knx:<address>`). An id an owner set in YAML (`unique_id:`) or a
  light built from separate colour addresses has nothing to pair with.
- **Steps**: a move is a `house_moves` row that goes `prepared` → `switched` → `checked` → `confirmed`, or
  `rolled_back` from any step before `confirmed`; each step is one commit, so a restart finds it where it was.
  `house.move.switch` reads the native integration fresh (never its cache; `native_source_not_answering` when it
  doesn't answer) and refuses a plan whose capabilities changed on either side (`planStaleReason`), that would let
  members see or use a door, lock, gate, alarm or safety capability more (`movedCapability`), or that would drop a
  leftover control or a used part (`leftoverBlocks`). It rewrites the older Whombat automations that name a moving
  entity (`olderAutomationRewrites`; one it can't rewrite refuses the switch): conditions compare House's words, free
  text keeps Home Assistant's (`{{trigger.to}}` becomes `{{trigger.haTo}}`), and a number on an energy capability,
  whose House state is its direction, is refused. It takes the
  rollback snapshot (devices, capabilities, absorbed native rows, automation versions), moves the device row and its
  matched capabilities onto the native source in place with the Home Assistant ids on the `origin_ha_*` columns (a
  part under its own native id, after the device that takes the native key, which absorbs the native integration's
  own row first; only that device takes new native capabilities), and
  writes `house_bridge_hidden` rows for the moved entities (entity id and registry id) and for the device's Home
  Assistant grouping. A matched capability keeps House's strictness in its meta (`doorKind`), and the
  native source's later syncs keep it (`keepMovedStrictness`), and split a native device whole again into its moved
  parts before comparing (`splitNativeParts`), so each part keeps what it holds; the device's class stays the owner's
  only when they set it. `house.move.check` asks the native device for its states; `house.move.confirm` needs a check taken after the
  switch that found every device and every moved capability answering, makes the hidden rows permanent and drops the
  snapshot; `house.move.rollback` puts the rows back from the snapshot (keeping a name or class the owner changed since
  the switch) and adds the pre-move definitions as new versions of automations nobody changed since. A take-over move
  goes back only once Home Assistant answers for each of its devices again (`haAnsweringDeviceIdsFor` reads its states
  once; `ha_not_answering_for_device`), which the preview says beforehand (`moveBack: 'needs_home_assistant'`). The
  Home Assistant sync leaves out entities matching a hidden entity or registry id and, from the switch on, everything
  in a hidden grouping, so the bridge's copy never comes back as a second device or stands in Move back's way. A device
  an unfinished move holds, or moves onto, can't be removed (`moveHoldOnRemoval`), nor can the native integration it
  moves onto (`moveHoldOnSources`); after the confirm removing either drops the hidden rows that go with it.
- **Home Assistant's automations**: prepare saves a `house_ha_automation_handoffs` row for each Home Assistant
  automation using a moved device, offered for switching off at once (`offer_turn_off`) when its brought-over copy is
  on already. `followHaAutomationReplacements` (started with the house service) hears a
  brought-over automation turned on or off and calls `notifyHaAutomationReplacementOn`/`Off`, which move it to
  `offer_turn_off` and back. The owner switches the original off with `house.haAutomations.switchOffHa`; while a move
  holds it, that goes through `switchOffHaAutomationForMove`: it commits the intent (`turning_off`, only while the
  brought-over record says its replacement is on, read under the move's lock by `runningReplacementOf`), calls `automation.turn_off` the way every switch-off does (`switchOffHaAutomationInHa`: the held
  admin token, else the connection's own), then commits `turned_off` or `manual_required`; the owner's
  `confirmManual` records `manual_done` under the same check.
- **House triggers and steps**: `HouseTriggers` follows the capabilities live automations' `house` triggers name and
  the states they name (`houseListenedOf`), hears the house service's `onStateChanged`, and signs a change into or out
  of a named state (`houseStateKey`: numbers compare as numbers) as `house.state_changed` (`house.noted`, Smart home
  system principal) for the trigger scan. A `house` step acts through `house.act` as the automation's publisher
  (`automations/house-step.ts`); one found running after a restart is marked not confirmed and never sent again. Both,
  and the switch, wait for `houseMovingReady` on the release gate.
- **Gates (`move-gates.ts`)**: take-over integrations need `registerHouseAutomationsReady` and devices in Home
  Assistant's Apple Home bridge need `registerHouseAppleHomeBridgeReady`, which `AppleHomeFeeder` sets while Whombat's
  own bridge is `running`; both start closed until the part that provides them registers.
- **Access**: every `house.move.*` op is the owner's, at session minor 57 (`HOUSE_MOVING_MINOR`), never an MCP tool;
  `switch`, `confirm` and `rollback` are never resent. The apps use
  `@whombat/client/house-moving` and its React hooks.

## Switching Home Assistant off

What still needs the house's Home Assistant, pausing it and removing it live in
`packages/core/src/domain/house-switch-off.ts` (the shapes), `packages/core/src/house/switch-off.ts` (the counting,
pure), `apps/server/src/house/switch-off.ts` (the reference providers, the commands and the handlers),
`apps/server/src/house/ha-left-behind.ts`, `apps/server/src/house/ha-paused.ts`, and `@whombat/client/house-switch-off`
(with React hooks in `@whombat/client/house-switch-off/react`). Decisions are in
[house-switch-off.md](../decisions/house-switch-off.md).

- **Counting (`computeHaNeedsFor`)**: one function serves the owner's list and the removal check. It reads the saved
  inventory snapshot (`house_inventories`), the owner's decisions, House's devices and capabilities, the import rows of
  Home Assistant's automations, scripts, scenes and helpers, and the moves, and hands them to the pure
  `computeHaNeeds` in core. Every entity the house used counts once as moved, dropped or needed; entities a finished
  move left behind (`haEntitiesLeftBehind`, from the move's plan, which outlives its confirmation) count as needed
  until the owner drops their device or its integration, and the inventory reads the same set (`partlyMovedKeys`) and
  weighs the same decisions, so such a device isn't called moved until then. Import
  rows count by their state: adopted and off in Home Assistant is done, on in both asks to switch Home Assistant's
  off, not adopted asks to turn it on (a scene asks to be left behind), `keep_in_ha` is needed, and a drop is done.
  Then each entry of `HA_REFERENCE_PROVIDERS` (house automations of any origin and older ones on the connection,
  sequences, scenes, For you, the alarm's sensors and sirens, Apple Home picks, room-screen cameras and the doors picked
  on a room screen (`room_screen_door`, one item per screen naming its first such door), widgets made from
  the connection and the screens that place them or the connection, and the meters picked in Energy, from
  `houseEnergyPicksOnSources`, leaving out a meter whose device the owner leaves behind) adds Whombat's own things that
  use this Home Assistant, and open moves and unfinished history imports are added last. Without a saved read the result isn't `ready`.
- **Reading (`house.ha.needs`, minor 74 `HOUSE_SWITCH_OFF_MINOR`)**: owner only, not one of Dusty's settings tools,
  `not_found` below the minor. It answers totals per kind, `ready`, `paused`/`pausedAt`, the read's time, and the items
  paged under 48 KiB; an item that can be dropped carries the inventory key `house.inventory.decide` takes.
- **Pausing (`house.ha.pause` → `house.ha.set_paused`)**: when Home Assistant answers, a fresh inventory read is saved
  first; otherwise the saved one must exist. The commit sets `house_sources.paused_at`, turns `enabled` off and moves
  the house's revision on, and after it the source is detached from the live pool, the burrow refreshed, the house's
  update scheduled at once and the house triggers ticked. `sourcesNotAnswering` lists enabled sources only, so a
  paused one raises no `house.source_down` and an open one ends. Paused, nothing in Whombat talks to that connection
  (`house/ha-paused.ts`: `haConnectionPaused`, `notPausedInHouse` inside a query, `haPausedError` with code
  `source_paused` and the reason `house.ha.paused` in the owner's language): the smart-home triggers skip it;
  `callConnectionTool` refuses in `requiredKey` (no card) and `apply`, and `executeConnectionCall` (every call Dusty,
  an automation step or an undo makes, its other reached connections included) and `runConnectionRead` send nothing;
  `connection_call` refuses before its tools are read, and `ensureTools`/`syncTools` keep the stored tools and their
  sync time without listing or setting up MCP, so the first use after resuming lists them again; the service test
  (`runServiceTest`, Run now and Watch it in `worksAction`) refuses and `worksOnPage` shows no card; Settings →
  Connections' Check again (`recheckConnection`) refuses, so no result written while paused outlasts resuming;
  `planDirectAction` fails an older automation's action step with the reason; widgets read nothing and say why;
  switching an original off refuses and the originals watch skips the source; the Home Assistant kind
  (`pausedInHouseAware`) shows “Paused” and refuses its buttons; and the health pass (`checkConnectionHealth`) writes a
  glance saying “Paused in House” (status `unknown`, never offline or ok) without running the check or writing Watch's
  line states, so no alert opens. `house.settings` marks the source `paused` for apps at the minor; inventory
  refreshes refuse with `source_paused`. Resuming clears `paused_at` and turns `enabled` back on.
- **Removing (`house.ha.remove`, destructive, never resent)**: the command counts again inside its commit
  (`assertHaNotNeeded`) and refuses with `ha_still_needed` (`details.count`, `details.blockers`: the first ten) or
  `ha_not_read`. `removeConnection` of a Home Assistant connection runs the same check for each of its House sources.
  Once clear, `retireHaSource` makes a kept source (engine `homeassistant`, no connection, read-only, off,
  `retired_at` set), moves the devices that never moved onto it hidden and gone, with their capabilities and history
  imports, moves each moved device's history imports to that device's own source, and deletes the old source, so
  nothing cascades and no history is marked to forget (with no device or capability left there, no kept source is
  made); history reads still
  serve those capabilities to the owner. `house.settings` lists the kept source as `retired` (apps below the minor
  don't see it) with all its devices counted; removing it on the owner's word deletes it as any source.
- **Screens**: House settings shows “What still needs Home Assistant” under the Home Assistant source (web
  `HouseSwitchOffScreens.tsx`, phone `screens/house/HouseSwitchOffScreens.tsx`); the page has the read's time and Check
  again (`house.inventory.refresh` first unless paused, then the list again), the totals, the items by kind with Leave behind where they can be dropped, the Pause switch, and Remove
  behind a question, with a refusal's names. A paused source's row says so and hides the inventory and Move to
  Whombat; a kept source has its own row with Remove them.

## History and energy

The house's history of its readings, its energy figures and the import of Home Assistant's long-term statistics live in
`packages/core/src/domain/house-history.ts`, `packages/core/src/house/history-units.ts`,
`packages/core/src/house/history-rollup.ts`, `packages/core/src/house/history-energy.ts`,
`apps/server/src/house/history-recorder.ts`, `apps/server/src/house/history-sql.ts`,
`apps/server/src/house/history-reads.ts`, `apps/server/src/house/history-import.ts`, and
`@whombat/client/house-history` (React hooks in `@whombat/client/house-history/react`); the apps' parts are
`apps/web/src/features/house/` and `apps/mobile/src/screens/house/` (`HouseCapabilityHistoryChart`,
`HouseEnergySection`). Decisions are recorded in [house-history.md](../decisions/house-history.md).

- **Tables (migration `0094_house_history`)**: `house_history_hourly` (kept for good, with `origin`
  `whombat` or `ha_import`), `house_history_short` (5-minute rows, deleted after ten days by the daily
  `house prune history` housekeeping, in batches), `house_history_imports` (import jobs with one checkpoint per sensor
  in `mappings`, the move's time and when a job may run again) and `house_history_forget` (removed capabilities whose
  history is still to be deleted). Measurements store `mean`, `min`, `max`; totals `sum`, `state` and the bucket's
  non-negative `change`; every row its `samples` and `covered_ms`. The history tables are keyed by capability and
  bucket, with no house id and no foreign keys: an `AFTER DELETE` trigger on `house_capabilities` marks a removed
  capability, and the hourly `house forget removed history` housekeeping deletes the marked capabilities' rows in
  batches of 5,000 rows taken across all of them, outside the pipeline's lock.
- **Recording**: `HouseHistoryRecorder` (one per server, started with House, idle in read-only mode) takes readings
  from every engine: the Home Assistant bridge's `onStateChanged` with the changed entity ids, Victron after each poll,
  the native engine with the changed capabilities, and `HouseService.notifyEngineStateChanged` for any other engine. It
  keeps each source's capabilities cached (dropped after a sync or house change) and records only what keeps history
  (`capabilityKeepsHistory`: from Home Assistant a reading with a `state_class` or a thermostat's temperature, never a
  diagnostic or configuration reading, never a hidden device), a `sensor`, `energy` or `climate` reading with a number
  and a known unit, in the unit family's canonical unit (`classifyCapabilityStatKind`,
  `extractNumericCapabilityReading`). `HouseHistoryAccumulator` weights a measurement by how long it held (at most an
  hour after the last reading) and tracks counters by their highest reading (a dip under 10% is noise, a deeper drop a
  reset). Every minute the heartbeat reads each recorded capability again (a reading gone unavailable ends its value),
  carries steady values to the current 5-minute bucket and writes the dirty buckets in one `pipeline.transactAccount`
  batch; it also writes at 2,000 buckets and on close. In the same write Postgres makes the row of each hour that is
  over from its 5-minute rows (`rollUpHoursStatement`); at start `recoverUnwrittenHours` makes the ones a stop left. A
  write the database refused waits for the next minute. Upserts merge by covered time; Whombat's hour replaces an
  imported one. At its first reading of a source the recorder reads each counter's newest stored state and sum back
  (`counterBaselinesStatement`: one row per counter from the end of its key index). The Home Assistant bridge's base
  subscription includes every reading that keeps history; a change of only such history-only entities is recorded
  without a live update, unless a room someone has open shows one of them (`HaBridge.inWatchedRoom`).
- **Reading (`HOUSE_HISTORY_MINOR`, session minor 59)**: both reads take hourly rows with the hours not written yet
  made from their 5-minute rows (`hourlyWithLiveRows`), so they reach now. `house.history` returns one capability's
  points for a preset or custom range (5-minute, hourly, or daily rolled up by Postgres per local day; `auto` picks by
  span and what exists), converted to the house's temperature unit, paged by the last point's start and trimmed to
  48 KiB, with a summary Postgres computes over the whole range. `house.energy` selects meter roles
  (`selectEnergyCapabilities` in `packages/core/src/house/history-energy.ts`) from Whombat's own per-house picks
  (`houses.energy_picks`, keyed by Whombat capability id with `origin: 'owner' | 'ha_seed'`) first, falling back to
  Home Assistant's `house_sources.energy_prefs` (matching live `entity_id` or moved `origin_ha_entity_id`) and then
  name guesses (grid in and out, solar, battery in and out, device use; an overall counter over phase and tariff
  counters, a lifetime counter over a daily one, an inverter never a device; Victron flow power times the time it
  covered when there is no counter). `apps/server/src/house/energy-picks.ts` seeds `houses.energy_picks` once from Home
  Assistant's `energy_prefs` when first available and mapped (on setup, source attach, sync, device move switch,
  history import enqueue, or first read, falling back to Home Assistant's setup if a lazy seed fails); in `ha_seed`
  mode devices with a picked meter stay exact while unpicked devices on other sources (Victron, native, another Home
  Assistant without a setup) keep name-based guessing for every role. Picked capabilities remain readable even while
  their source is disabled, and `houseEnergyPicksOnSources` reports every effective energy meter (stored, mapped, or
  guessed) belonging to given sources. `house.energy` lets Postgres
  add up the hourly `change` per local hour, day or month of the house's time zone (`buildEnergyPeriodSpec`,
  `energyGroupFormat`), and returns totals, home use, self-sufficiency, buckets and paged devices
  (`aggregateHouseEnergy`). Both use House's own resolver (`houseViewerFor`): the owner sees everything, a member what their House
  permissions show, and anything hidden answers `not_found`. `house.history.import`, `house.history.imports` (paged under
  48 KiB), and the energy picker operations (`HOUSE_ENERGY_PICKS_MINOR`: `house.energy.picks`, `house.energy.candidates`,
  `house.energy.picks.set`) are owner only and not member ops.
- **Importing Home Assistant's statistics**: `importHaStatistics(services, deviceId, haEntityIds?, options)` (the
  owner's `house.history.import`, and `onHouseDeviceMoved` / `HouseService.onDeviceMoved` for a device moved off Home
  Assistant, with the move's entity → capability pairs and its time) matches the device's capabilities to Home
  Assistant entities (an unpaired entity only to the one capability that fits) and commits a job through
  `house.history.import_enqueue`. A worker per Home Assistant source runs its jobs one at a time on a short-lived
  32 MiB read socket: `recorder/list_statistic_ids`, then hourly `recorder/statistics_during_period` pages of 30 days
  walking back from the current hour (or the move's hour), each with the hour before for a counter's previous sum and
  a short pause after it, asking for Whombat's units where Home Assistant knows the unit class
  (`haStatisticsReplyUnit`), converted (`normalizeHaStatisticRows`) and written with the page's checkpoint in one
  transaction, skipping hours Whombat recorded itself. An empty page ends a sensor after one monthly read of what lies
  before it. For a moved device the job then waits (`not_before`) until Home Assistant has written the move's hour and
  adds the part before the move to Whombat's own hour. Home Assistant away retries with backoff up to five runs;
  refusals end the job with a code (`source_unavailable`, `source_refused`, `access_denied`, retried once with the
  inventory's admin token) and per-sensor errors; asking again for the same sensors and move reopens a failed job or answers with
  the waiting one, while other sensors or another move get a job of their own; jobs left waiting or running carry on
  at start (`resumePendingHistoryImports`).
- **Apps**: `@whombat/client/house-history` holds the shared chart models, formatting, `houseHistoryImportStatus`,
  the energy meter picker helpers (`packages/client/src/house-history/energy-picks.ts`, EN/NL catalog in
  `packages/client/src/i18n/messages/houseEnergyPicks.ts`), and the hooks (`useHouseCapabilityHistory`, which reads
  every page of a range so the card ends at now; `useHouseEnergyInfinite`; `useHouseHistoryImport`, which follows a
  running import every three seconds and reads history again when it ends; `useHouseEnergyPicks`,
  `useHouseEnergyCandidates`, `useHouseEnergyPicksSet`). The energy chart stacks what the home used by where it came
  from: grid in, the sun's energy used at home (solar less grid out and battery in), battery out. The history card and
  the Energy section are ready for device detail and Technical on web (`TimeChart`) and phone (`LineChart`,
  `ColumnChart`, `Meter`), and House settings opens the owner's Energy meters picker on web
  (`apps/web/src/features/house/HouseEnergyPicksScreens.tsx`) and phone
  (`apps/mobile/src/screens/house/HouseEnergyPicksScreens.tsx`).
