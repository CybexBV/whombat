# Whombat House

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today. Plan: [house/plan.md](../house/plan.md).
Decisions and their reasons: [house.md](../decisions/house.md) and [house-service.md](../decisions/house-service.md).

Whombat House lets a household view and control its home from Whombat. The server's database owns what people decide
(house, temperature unit, groups, rooms, devices, capability ids, classes, limits, source mappings, For you tiles,
confirmed user mappings, and the action record); each engine owns its devices' live state in memory. Live device state
never enters Postgres.

## Where it lives

- Model and pure projection: `packages/core/src/domain/house.ts` (Zod shapes, Fahrenheit/Celsius temperature units,
  structured `HouseStatus` discriminated union including `{ kind: 'pressed', at }` for buttons, typed
  `HouseActionErrorCode` + source-only `detail`, unambiguous `HouseNameKey` values plus optional `nameNumber` and
  `HousePhase` (`L1`–`L3`) for Whombat-named Victron devices and readings, int4-bounded `HousePosition`,
  `HouseLiveVersion`, `serverStartId`, door tile metadata, and ids) and `packages/core/src/house/` (`classify.ts`,
  `doors.ts`, `project.ts`). Every capability has its own id, availability, read-only flag, ranges/steps, `seenWith`
  (and optional `alsoSeenWith`) and `actedWith` rules, and door actions by kind. Door classes and `HA_SENSITIVE_WORDS`
  run before everyday defaults (including door contacts checking the room name); unmapped Home Assistant domains stay
  owner-only; an explicit owner device class applies to every capability of that device (readings included); inferred
  door devices without everyday controls stay hidden from viewers lacking `doors` (in rooms and Technical alike, and
  mixed devices omit `deviceClass`); and Technical placement only tightens visibility without loosening a capability's
  own gate. Counts, tiles, room summaries (preferring sensor readings over a button's last press), structured statuses,
  sources not answering, and device details are computed after projecting for the viewer and converting temperatures
  into the house's unit (with no English prose built on the server or in core). House and device climate limits store
  their own `unit` (`C` or `F`) and convert only where used: `effectiveClimateLimits` never widens when ranges disagree
  (an empty intersection blocks members, while an owner with an inverted device `min > max` gets `device_range`), owners
  see the device's own converted range while members see limits rounded inward to `0.1°` (min up, max down), and
  `resolveClimateTarget` snaps values within `0.1°` of a converted member or device bound before rounding to the device
  step (pulling back inside when rounding would cross a bound) and checks the exact rounded value sent to the source.
  Room devices sort stably by owner `position`, `name`, and `id` with a keyset cursor naming the last device, and every
  House read reply (`overview`, `room`, `device`) carries the server's `serverStartId` and monotonic per-house
  `liveVersion`.
- Contracts and session protocol (session minor 42): `packages/core/src/contracts/house.ts` (`api.house`:
  `house.status`, `house.overview`, `house.room` with cursor/limit paging, `house.device` with cursor/limit paging,
  `house.act`, `house.door`, `house.forYou.set`, `house.settings` including owner-only `excludedEntities`,
  `house.devices`, `house.setup`, `house.remove`, `house.rooms.set`, `house.devices.set`, `house.people.set`, plus
  declared `HOUSE_ERROR_CODES` returned in `details.code` on pre-commit refusals),
  `packages/core/src/contracts/realtime.ts` (ephemeral `house` topic carrying compact diffed `house.update` and
  `house.reset`, both with `serverStartId`), `packages/protocol/src/session/house.ts` (ephemeral `house.watch`),
  `operation-safety.ts` (`house.door` and `house.remove` never resent; `house.act` uses receipts; `house.watch` is
  ephemeral), and `assistant-settings/house.ts` (all House ops excluded from Dusty's settings tools).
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
    on `house.act`, and tags every thrown error with a structured `HouseActionErrorCode` (`houseActionErrorCodeOf`,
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
  - `why-on.ts`: pure "why it's on" resolver (Whombat action record matched by HA `last_changed` context id, else a
    context-filtered HA logbook entry within the 10-day recorder window naming an automation/script via
    `context_domain`/`context_entity_id`/`context_name` or a person via `context_user_id` through the owner-confirmed
    user mapping, else time only).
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
  - `snapshot.ts`, `reads.ts`, `commands.ts`, `commands-sync.ts`, `commands-actions.ts`, `routes.ts`, `watch.ts`,
    `access.ts`, `index.ts`.
- Database tables: `apps/server/src/db/schema/house.ts`, created by expand-only migration `0080_house` and extended by
  `0081_house_service` (`appliance_state.house_service_token_enc`, `house_sources.native_instance_id`, and
  `house_sources.native_integration`) and `0092_house_apple_home` (`houses.apple_home`): `houses`, `house_sources` (including `excluded_entities` with timestamps),
  `house_groups`, `house_rooms`, `house_devices` (including `name_number`), `house_capabilities` (including `phase`),
  `house_for_you`, `house_people_map`, `house_permissions`, and `house_actions`.
- Native house service (`apps/house`, package `@whombat/house`): standalone Node 24 TypeScript service bundled with
  esbuild to `apps/house/dist/main.js` (Node 24 built-ins including `node:sqlite` external) and started beside the
  server by `pnpm dev` (`scripts/dev.ts`) under `$WHOMBAT_HOME/house`.

## Native house service (`@whombat/house`)

- **Process, store, and sealing (`apps/house/src/`)**:
  - `main.ts` reads `WHOMBAT_HOUSE_STATE`, `WHOMBAT_HOUSE_SOCKET`, `WHOMBAT_HOUSE_BACKUP`, the 32-byte sealing key from
    `$CREDENTIALS_DIRECTORY/house.key` (or `WHOMBAT_HOUSE_KEY_FILE` in development), and `WHOMBAT_HOUSE_LISTEN_PORTS`,
    opens the SQLite store, binds the `0660` Unix socket, signals `sd_notify READY=1` via `systemd-notify` once both
    are open, starts the integration host, and stops gracefully on `SIGTERM`/`SIGINT` (`STOPPING=1`).
  - `store/store.ts`, `store/migrations.ts`, `store/seal.ts`: `node:sqlite` (`DatabaseSync`, WAL mode) with additive
    migrations and a stored compatibility floor (`store_version`, `store_floor`), `instances` with AES-256-GCM sealed
    config (fresh 12-byte random nonce per write and AAD binding instance id, integration, and config version),
    `cached_devices` and `cached_states` for immediate readings across restarts, `service_kv` (store version 2:
    sealed key-value entries per service scope, such as the Apple Home bridge's pairing data under `apple_home`), and
    the SHA-256 hash of the service token bound on the first `hello`.
  - `host/host.ts` and `net/` (`interfaces.ts`, `mdns.ts`, `ssdp.ts`, `fetch.ts`): runs every integration listed in
    `INTEGRATIONS` (`src/integrations/index.ts`), allocates stable per-instance `listenerPorts` from
    `WHOMBAT_HOUSE_LISTEN_PORTS` (persisted in `instance_ports`), supplies `localAddress` (restarting running instances
    when the box's address moves), calls optional `remove(ctx, config)` on permanent instance removal before forgetting
    config (`stop()` stays the restart path), runs shared mDNS (`UDP 5353`, `224.0.0.251`) and SSDP M-SEARCH
    (`UDP 44899`, `239.255.255.250`) discovery joined on every home-network IPv4 interface, and handles multi-step
    `HouseSetupTurn` sessions with expiry, config migrations (`migrateConfig`), per-instance restart backoff, action
    execution, camera stills, and live pushes (`devices_changed`, `state_changed`, `health_changed`, `event`).
- **Socket wire contract (`packages/core/src/house/service-contract.ts`)**: versioned Zod JSON lines accepting the
  current and previous protocol version (`hello`, `status`, `discover`, `setup.begin`/`continue`/`cancel`,
  `instance.remove`/`enable`/`disable`, `devices`, `act`, `still`, `export`, `quarantine`, `network`, the Apple Home
  methods `homekit.configure`/`update`/`status`/`unpair`/`reset`/`answer`, plus the push events, `homekit_act` and
  `homekit_status` among them). Line limits are 16 KiB before authentication and 96 MiB after.
- **Server native engine and setup ops (session minor `44`, owner only)**:
  - `NativeHouseEngine` (`apps/server/src/house/native-engine.ts`) implements `HouseEngine` over `WHOMBAT_HOUSE_SOCKET`
    using the sealed token in `appliance_state.house_service_token_enc` (or `WHOMBAT_HOUSE_TOKEN_FILE`), reconnects
    with exponential backoff, reports a socket outage once across its native sources in `sourcesNotAnswering` with a
    stable `downSince` and stale readings, maps devices and capabilities via `encodeNativeCapabilityId` /
    `nativeRoomAreaId`, and resolves climate targets via `resolveClimateTarget` into the source's unit before `act`.
  - `api.house` adds `house.native.found`, `house.native.setupBegin`, `house.native.setupContinue` (secret op),
    `house.native.setupCancel`, `house.native.instances`, and `house.native.instanceRemove` (destructive, never resent).
    Setup files up to 32 KiB travel inline in `house.native.setupContinue`; larger files (up to 64 MiB) use the chunked
    resumable session upload target `{ type: 'house-setup-file', burrow, setupId, name }` (`managed/resources.ts`),
    returning `{ turn, sha256 }` in `stream_done.output`.
  - Native instances join a house through the commit pipeline via `house.setup` (`nativeInstanceIds`) or
    `house.rooms.set` (`addNativeInstanceIds`), and detach via `house.native.instanceRemove` (`house.detach_native_source`)
    or `house.rooms.set` (`removeSourceIds`). `syncHouseNativeMarker` calls `POST /v1/house/native { enabled }` on the
    manager (writing or removing `/var/lib/whombat/house-native`; stood in under `$WHOMBAT_HOME/house-native` in
    development).
  - **Release gate**: `NewerAutomationsGate.houseServiceReady()` reads `0081_house_service` from `runtime_releases` and
    refuses `house.native.setupBegin`, `house.native.setupContinue`, `house-setup-file` uploads, and native source
    attachment with `release_gate_closed` while the rollback target predates it.
  - **Checkpoints and restore quarantine**: `AdminSocket` `POST /drain` (`reason: 'backup'` or full update drain) triggers
    an idempotent `export` per `requestId`, reporting a `backup` blocker (`house-export`) while in flight and writing
    `VACUUM INTO` (`house.db` with `paused = 'restore'` on the exported copy only), `house.key`, and `manifest.json`
    atomically into `WHOMBAT_HOUSE_BACKUP`. Restored house services start paused and control nothing until the server's
    `MaintenanceGate.quarantined` clears, which forwards `quarantine { paused: false }` over the socket.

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

## Commit-then-act and receipts

`house.act` (everyday controls) and `house.door` (locks, door/gate/garage covers, pulse door switches) run through the
commit pipeline in commit-then-act form:

1. The transaction validates fresh rows (ownership, missing/ambiguous status, classification, door/everyday separation,
   unit-safe climate limits, door action support, source health, Look-only limits, `callTarget`, and domain/service
   fit), inserts a `pending` row in `house_actions` keyed by the session request id, and calls `scope.deferResult()`.
2. After the transaction commits and releases the burrow lock, the `complete` continuation runs the same fresh-row
   classification, permission, door-action, and missing/ambiguous validation before executing the engine call via
   `externalEffect` (catching every error) and settling via `house.settle_action` (`done`, `failed`, or
   `not_confirmed`, plus HA's `context.id`).
3. Everyday taps emit signed `house.acted` events with `text: null` (out of chats and Done recently); door actions
   emit signed `house.door_acted` events with plain text.
4. The session command receipt holds only `{ actionId, outcome, errorCode?, detail? }` — never device state or Whombat
   prose — so a repeated `house.act` with the same request id answers from its receipt without calling the engine again.
5. On server startup, `recoverPendingHouseActions` captures `startedAt` and turns only open `pending` rows created
   before `startedAt` into `not_confirmed` (`errorCode: 'restarted'`) without resending. A daily housekeeping pass
   (`pruneOldHouseActions`) deletes action records older than 30 days.

## Access, older apps, and live updates

- Only the box owner accesses House today, enforced by one check (`houseViewerFor` verifying `thePerson`) across House
  reads, `house:` topic subscriptions, live frame delivery, and `house.watch`; apps below session minor 42
  (`HOUSE_MINOR`) receive `{ exists: false }` from `house.status`, `not_found` from other House ops, and `not_found`
  when subscribing to `house:<burrowId>`. Read cursors on `house.room`, `house.device`, and `house.devices` are
  validated before loading snapshots or device rows, and every pre-commit House refusal carries a declared
  `HouseErrorCode` in `details.code`.
- `house.update` and `house.reset` are listed in `EPHEMERAL_EVENTS` (`managed/events.ts`): they never write to
  `session_events` and carry no cursor. `SessionEventLog` resolves each subscription's House viewer once (invalidated
  only when people events arrive on the bus) and skips ephemeral House frames on transient DB errors rather than
  answering `snapshot_required`. `SessionEventLog.deliver` calls `HouseService.prepareLiveFrame` so all subscribed
  sessions share one snapshot load and each subscription receives a sequenced (`seq` starting at 1 only when `house:` is
  newly granted to that subscription, preserved across `setTopics` calls that keep `house:` and across superseded
  subscribes closed with `replacing: true`), compact diffed frame carrying `serverStartId` and the house's monotonic
  `liveVersion`. Re-subscribing while keeping `house:` schedules an update so changes during the handoff window arrive
  in the next frame. Starting `house.watch` clears the watched-room diff baseline and schedules an immediate update
  carrying every visible device of the room (over multiple frames if size-capped); watching a gone room or house clears
  only the watch (`clearWatch`) without resetting `seq`. Per-subscription sequence, throttle timestamp (measured from
  update start), and diff baselines advance only after `subscriber.send` accepts the frame; a frame made before the
  session's watch changed but sent after it starts no throttle window and sets no watched-room baseline, so the
  watch's own whole-room frame still goes out at once and whole; changes inside the throttle
  window go out on a trailing frame (rescheduled if cleared by a subscription reset or room switch), and size-capped
  overflow devices stay unrecorded for the next frame.
- On the client (`packages/client/src/query/house.ts` and `packages/client/src/session/house-watch.ts`), each house owns
  its own version bucket keyed by `houseId` (cleared whenever `serverStartId` changes). Live frames never cancel
  in-flight House reads: each patched part is stamped with `liveVersion`, arriving replies merge while keeping newer
  cached parts (for overview, room pages, infinite room pages, and device detail), frames arriving before a room's first
  page wait in a small per-room buffer (dropped on unwatch), and `house.update` with `revision > cachedOverview.revision`
  is treated as a reset instead of copied onto the cached overview. On `house.reset`, the house's version store clears,
  `minRevision` is set directly to the reset's revision, and House reads re-read with cancel (`cancelRefetch: true`,
  after silently cancelling pending initial fetches) so structural changes are never swallowed by an older read;
  sequence gaps and reconnects keep `cancelRefetch: false`. `HouseWatchReporter` flushes again whenever an in-flight
  watch ends unsent while the session is open and the wanted room differs from what the server was told, and every
  session ready (new or resumed) re-sends `house.watch` for an open room and re-reads House without cancelling.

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
  unclassified switches/covers, `button` action entities, hidden/gone/unplaced/technical/owner-only devices); doors,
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
  service's manager marker on, and the release gate that guards native setup guards turning it on.
- **Owner-only ops (session minor `56`)**: `house.appleHome` (on/off, picks, bridge status with the setup code, QR
  payload and paired controllers; a secret op), `house.appleHome.set` (on/off and picks, receipt),
  `house.appleHome.devices` (paged candidates with how each would show and what is picked),
  `house.appleHome.fromHa` (picks suggested from Home Assistant's HomeKit Bridge through a registered inventory
  reader; nothing is saved until the owner sets picks), `house.appleHome.unpair` (one controller or all) and
  `house.appleHome.reset` (a new bridge and setup code; a secret op). Unpair and reset are never resent. The apps read
  `house.appleHome` again for the bridge's status; no realtime event carries it.
