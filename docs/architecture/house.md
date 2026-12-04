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
  `0083_house_service` (`appliance_state.house_service_token_enc`, `house_sources.native_instance_id`, and
  `house_sources.native_integration`) and `0082_house_inventory` (`house_inventories`, `house_inventory_decisions`):
  `houses`, `house_sources` (including `excluded_entities` with timestamps), `house_groups`, `house_rooms`,
  `house_devices` (including `name_number`), `house_capabilities` (including `phase`), `house_for_you`,
  `house_people_map`, `house_permissions`, `house_actions`, `house_inventories` (last read snapshot and sealed
  short-lived Home Assistant admin token), and `house_inventory_decisions` (owner decisions per inventory part).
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
    `cached_devices` and `cached_states` for immediate readings across restarts, and the SHA-256 hash of the service
    token bound on the first `hello`.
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
  `instance.remove`/`enable`/`disable`, `devices`, `act`, `still`, `export`, `quarantine`, `network`, plus the four
  push events). Line limits are 16 KiB before authentication and 96 MiB after.
- **Server native engine and setup ops (provisional session minor `46`, owner only)**:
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
  - **Release gate**: `NewerAutomationsGate.houseServiceReady()` reads `0083_house_service` from `runtime_releases` and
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
  update start), and diff baselines advance only after `subscriber.send` accepts the frame; changes inside the throttle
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

## Home Assistant inventory

The owner's inventory of what Home Assistant uses lives in `packages/core/src/domain/house-inventory.ts`,
`packages/core/src/house/inventory-map.ts`, `packages/core/src/house/inventory.ts`,
`apps/server/src/house/ha-inventory.ts`, `apps/server/src/house/commands-inventory.ts`,
`apps/server/src/house/inventory-reads.ts`, and `@whombat/client/house-inventory` (with React hooks in
`@whombat/client/house-inventory/react`). Decisions are recorded in [house-inventory.md](../decisions/house-inventory.md).

- **Ops and access (`HOUSE_INVENTORY_MINOR`, provisional minor 45)**: `house.inventory.read`,
  `house.inventory.refresh`, `house.inventory.token`, `house.inventory.decide`, and `house.inventory.related` are owner
  only, excluded from Dusty's settings tools (`NONE`) and members' allowlists, and answer `not_found` to apps below the
  minor. `house.inventory.token` is in `SECRET_API_OPS` with `retry: 'never'`, so its input stays out of receipts,
  digests, and logs.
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
  `moved` by itself; milestone 5's move step records those HA ids on the moved Whombat rows), integration decisions are
  inherited by undecided devices, and status rolls up across each integration's devices. `house.inventory.read` serves
  the stored last read immediately, returns top-level `summary` counts, and pages every section (`integrations`,
  `devices`, `automations`, `scripts`, `scenes`, `helpers`, `notifications`, `apple_home`) under a 48 KiB UTF-8 byte
  cap (truncating large integrations' inline device lists so they page via `section: 'devices'`).
  `house.inventory.related` calls `search/related` on demand for one opened device or entity, merges stored automations,
  scripts, and scenes whose `area_id`, `floor_id`, or `label_id` targets match the device's area, its entities' areas,
  those areas' floors, or labels on the device, its entities, or its areas (which HA's `_async_search_device` omits),
  resolves friendly names from the stored inventory, and merges dependent Whombat automations (`home_state` triggers
  and `run_action` steps) and exposing Apple Home bridges.

## History and energy

The house's history of its readings, its energy figures and the import of Home Assistant's long-term statistics live in
`packages/core/src/domain/house-history.ts`, `packages/core/src/house/history-units.ts`,
`packages/core/src/house/history-rollup.ts`, `packages/core/src/house/history-energy.ts`,
`apps/server/src/house/history-recorder.ts`, `apps/server/src/house/history-sql.ts`,
`apps/server/src/house/history-reads.ts`, `apps/server/src/house/history-import.ts`, and
`@whombat/client/house-history` (React hooks in `@whombat/client/house-history/react`); the apps' parts are
`apps/web/src/features/house/` and `apps/mobile/src/screens/house/` (`HouseCapabilityHistoryChart`,
`HouseEnergySection`). Decisions are recorded in [house-history.md](../decisions/house-history.md).

- **Tables (provisional migration `0090_house_history`)**: `house_history_hourly` (kept for good, with `origin`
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
- **Reading (`HOUSE_HISTORY_MINOR`, provisional minor 53)**: both reads take hourly rows with the hours not written yet
  made from their 5-minute rows (`hourlyWithLiveRows`), so they reach now. `house.history` returns one capability's
  points for a preset or custom range (5-minute, hourly, or daily rolled up by Postgres per local day; `auto` picks by
  span and what exists), converted to the house's temperature unit, paged by the last point's start and trimmed to
  48 KiB, with a summary Postgres computes over the whole range. `house.energy` takes the roles of `kWh` totals from
  Home Assistant's own energy setup (`energy/get_prefs`, read with each registry sync into
  `house_sources.energy_prefs`) and otherwise from names (`selectEnergyCapabilities`: grid in and out, solar, battery
  in and out, device use; an overall counter over phase and tariff counters, a lifetime counter over a daily one, an
  inverter never a device; Victron flow power times the time it covered when there is no counter), lets Postgres add
  up the hourly `change` per local hour, day or month of the house's time zone (`buildEnergyPeriodSpec`,
  `energyGroupFormat`), and returns totals, home use, self-sufficiency, buckets and paged devices
  (`aggregateHouseEnergy`). Both use House's own resolver (`houseViewerFor`): the owner sees everything, members get
  `not_found` like the rest of House. `house.history.import` and `house.history.imports` (paged under 48 KiB) are owner
  only and not member ops.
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
- **Apps**: `@whombat/client/house-history` holds the shared chart models, formatting, `houseHistoryImportStatus` and
  the hooks (`useHouseCapabilityHistory`, which reads every page of a range so the card ends at now;
  `useHouseEnergyInfinite`; `useHouseHistoryImport`, which follows a running import every three seconds and reads
  history again when it ends). The energy chart stacks what the home used by where it came from: grid in, the sun's
  energy used at home (solar less grid out and battery in), battery out. The history card and the Energy section are
  ready for device detail and Technical on web (`TimeChart`) and phone (`LineChart`, `ColumnChart`, `Meter`).
