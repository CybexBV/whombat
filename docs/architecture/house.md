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
  `house_sources.native_integration`), `0082_house_alarm` (`house_alarms`) and `0083_house_inventory`
  (`house_inventories`, `house_inventory_decisions`): `houses`, `house_sources` (including `excluded_entities` with
  timestamps), `house_groups`, `house_rooms`, `house_devices` (including `name_number`, and from `0085_house_moving`
  the Home Assistant registry ids `ha_identifiers`, `ha_connections`, `ha_serial_number` and a moved device's
  `origin_ha_*` columns), `house_capabilities` (including `phase` and a moved capability's `origin_ha_entity_id`),
  `house_for_you`, `house_people_map`, `house_permissions`, `house_actions`, `house_alarms` (one alarm mode per house:
  settings, state, deadlines and siren deadlines), `house_inventories` (last read snapshot and sealed short-lived Home
  Assistant admin token), `house_inventory_decisions` (owner decisions per inventory part), from
  `0084_house_ha_automations` (`apps/server/src/db/schema/house-ha-automations.ts`) `house_ha_automation_snapshots`
  and `house_ha_automation_imports` (see “Home Assistant automations” below), and from `0085_house_moving`
  `house_moves`, `house_bridge_hidden` and `house_ha_automation_handoffs` (see “Moving a device off Home Assistant”).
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
    (`crash-guard.ts`). The bundle build (`scripts/build.mjs`) fails on any native addon.
  - `store/store.ts`, `store/migrations.ts`, `store/seal.ts`: `node:sqlite` (`DatabaseSync`, WAL mode) with additive
    migrations and a stored compatibility floor (`store_version`, `store_floor`), `instances` with AES-256-GCM sealed
    config (fresh 12-byte random nonce per write, AAD binding instance id and integration), `instance_kv` for each
    instance's sealed keys (`ctx.store`), `integration_ports`, `cached_devices` and `cached_states` for immediate
    readings across restarts, and the SHA-256 hash of the service token bound on the first `hello`. The cache is
    written with `synchronous = NORMAL`; config, keys, the token, ports and the pause flag with `FULL`.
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
    was sent). A device removal asked again for a device the instance no longer lists answers `forgotten` at once.
    `events.config` is the instance's whole config, checked by its schema, latest wins within a minute.
  - `host/setups.ts`: setup sessions. A definition's setup makes a new instance; a `single` integration's later setups
    go to its running instance (`beginSetup`/`continueSetup` with a signal). Every turn has its step's limit (a step
    waits at most 270 s, so a turn fits one session request; a turn past it ends the setup as `timed_out`), nothing a cancelled turn answers takes effect, setups end with a pause, when the socket peer that began them goes,
    and by themselves an hour after their last turn or file piece (the server ends them sooner); staging an earlier run
    left is cleared at start; setup files arrive in pieces (one file held at a time, sha256 checked), and a
    setup that finishes with an existing instance's `uniqueKey` asks to set it up again (repair: new config, same id,
    devices, data folder and stored keys).
  - `socket/server.ts`: answers signed-in requests side by side and never waits for an instance to start; stops
    reading a peer that doesn't read its answers, drops it past 64 MiB unread, and destroys a refused peer.
- **Socket wire contract (`packages/core/src/house/service-contract.ts`)**: versioned Zod JSON lines accepting the
  current and previous protocol version (`hello`, `status`, `discover`, `setup.begin`/`continue`/`cancel`,
  `setup.file`/`fileDone`, `instance.remove`/`enable`/`disable`, `device.remove`, `devices`, `act`, `still`, `export`,
  `quarantine`, `network`, plus the four push events). Line limits are 16 KiB before authentication and 16 MiB after;
  setup files cross in 1 MiB pieces. Every `act` carries `notAfter` (the box's clock + 10 s for a door, + 20 s
  otherwise): the house service starts it only before then and otherwise answers `not_reached`.
- **Server native engine and setup ops (session minor `44`, owner only)**:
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
    and `house.native.setupBegin` answer `paused_for_restore` at once.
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
  - **Release gate**: `NewerAutomationsGate.houseServiceReady()` reads `0081_house_service` from `runtime_releases` and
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
- The owner's screens (`apps/web/src/features/house/`, `apps/mobile/src/screens/house/`) subscribe to the `house`
  topic only while a House screen is open and re-read on opening. `packages/client/src/house/sheet.ts` decides for
  both what a room sheet shows (lights, blinds and windows, temperature, controls, then each reading device under its
  own name), how a reading reads, and what “Add to For you” offers (paged from `house.devices`, searched once the
  house doesn't fit one page); `page.ts` words the Technical row and tile from the house's own Technical devices,
  says what a pinned device tile looks like and does by its capability, and which door buttons show (kept, switched
  off, while a source is down); `useHouseTapState().runOnce` sends a door's or a blind's command once until the box
  answers. `format.ts` words every status in English and Dutch. Setting up reads `house.preview` once (a `GET`, every eligible source) and filters rooms and switches in the
  app as sources are toggled. Once a house exists, the Home Assistant page drops what House covers (Rooms, and the
  lights, switches, covers, climate and locks in Controls and Home now) and keeps the rest
  (`filterHaHousePanels`).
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
  (`HOUSE_ALARM_MINOR`, owner only, out of Dusty's settings tools). House automations may only arm it. Dusty has
  `house_alarm_status` and `house_alarm_arm` (`alarm-tools.ts`) for someone who may arm; no tool disarms it.
- **Sirens and alerts**: sirens sound through the automation engine's siren deadlines (`soundAlarmSiren`,
  `silenceAlarmSirens`, at most five minutes, switched off after a restart that passed the deadline). Entering
  `triggered` sends one breakthrough push to the people with `alerts` (`alarm-notify.ts`); a camera in the sensor's room
  is handed to the still follow-up hook (`setStillFollowUp`).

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

## Home Assistant inventory

The owner's inventory of what Home Assistant uses lives in `packages/core/src/domain/house-inventory.ts`,
`packages/core/src/house/inventory-map.ts`, `packages/core/src/house/inventory.ts`,
`apps/server/src/house/ha-inventory.ts`, `apps/server/src/house/commands-inventory.ts`,
`apps/server/src/house/inventory-reads.ts`, and `@whombat/client/house-inventory` (with React hooks in
`@whombat/client/house-inventory/react`). Decisions are recorded in [house-inventory.md](../decisions/house-inventory.md).

- **Ops and access (`HOUSE_INVENTORY_MINOR`, minor 46)**: `house.inventory.read`,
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
  `moved` by itself; a move records those HA ids on the moved Whombat rows, as “Moving a device off Home Assistant” says), integration decisions are
  inherited by undecided devices, and status rolls up across each integration's devices. `house.inventory.read` serves
  the stored last read immediately, returns top-level `summary` counts, and pages every section (`integrations`,
  `devices`, `automations`, `scripts`, `scenes`, `helpers`, `notifications`, `apple_home`) under a 48 KiB UTF-8 byte
  cap (truncating large integrations' inline device lists so they page via `section: 'devices'`).
  `house.inventory.related` calls `search/related` on demand for one opened device or entity, merges stored automations,
  scripts, and scenes whose `area_id`, `floor_id`, or `label_id` targets match the device's area, its entities' areas,
  those areas' floors, or labels on the device, its entities, or its areas (which HA's `_async_search_device` omits),
  resolves friendly names from the stored inventory, and merges dependent Whombat automations (`home_state` triggers
  and `run_action` steps) and exposing Apple Home bridges.

## Home Assistant automations

Home Assistant's automations, scripts, scenes and helpers become Whombat's in four layers; decisions are in
[house-ha-automations.md](../decisions/house-ha-automations.md).

- **Translator (pure, `packages/core/src/house/ha-automations/`)**: turns one stored read
  (`HouseHaMigrationSnapshot`) and the house's mapping (`HouseHaTranslationContext`: live capabilities with their
  safety classification, rooms and floors by Home Assistant area and floor id, confirmed people, climate limits, time
  zone) into `HouseHelperDefinition`s with their current state, `HouseSceneDefinition`s, `HouseSequenceDefinition`s
  and `HouseAutomationProgram`s, in that order so references resolve. Each item is `can_move`,
  `can_move_with_changes` (with `HouseHaChange` codes) or `stays_in_ha` (with `HouseHaReason` codes, an allowlist
  refusal carrying its exact code). Parts switched off in Home Assistant are skipped. What can't be expressed exactly
  is refused or named as a change, never dropped: device triggers, conditions and actions resolve their entity through
  the read's registry-id map (`entityRegistryIds`); each service call may carry only the settings listed for it
  (`SERVICE_DATA_KEYS`); button presses stay in Home Assistant; an overnight time window on weekdays becomes two
  one-sided windows on the same days; a check is lifted into the conditions only where it would end the whole run in
  Home Assistant too. Translated steps stop at a failure unless the original had `continue_on_error: true`, and skip
  an unavailable target (`skipUnavailable`) the way Home Assistant does; a `script.turn_on` runs in line, refused when
  steps follow and the script waits or has a step that stops. Light settings go through `light-values.ts`: brightness
  in whole percent (any above zero at least 1 %, the same function the readings use), a brightness limit split the
  way Home Assistant's 0–255 one is, and values Home Assistant refuses refused. A notification keeps only its words;
  phone settings that change what the person gets are refused, looks-only ones named. A zero `for` or `delay` is
  none. `projectHouseHaProposal` pages the list under 48 KiB with counts;
  `projectHouseHaProposalDetail` gives one item in full. Summaries are structured nodes, never prose.
- **Server (`apps/server/src/house/`)**: `ha-automations-reader.ts` reads the configs over a short-lived 32 MiB socket
  with the held admin token (scene configs over REST) and calls `automation.turn_off`; `ha-automations-context.ts`
  loads the translation context; `commands-ha-automations.ts` holds the commit-pipeline commands (`save_snapshot`,
  `import`, `set_enabled`, `ha_switched_off`, `remove`), which translate again inside the transaction;
  `ha-automations-reads.ts` orchestrates the seven owner-only ops behind `HOUSE_HA_AUTOMATIONS_MINOR` (47).
  Brought-over items live in `house_ha_automation_imports` (automations off at first, named as in Home Assistant, with
  their Home Assistant entity and config ids, last-seen state there, both-on time and switched-off time); the last
  read lives in `house_ha_automation_snapshots`. `ha_switched_off` decides inside its transaction whether the Whombat
  copy is still on, and the switch-off and turn-off answers carry `nothingRunsIt` when neither runs the automation.
  `house.haAutomations.switchOffHa` is the only op that switches Home Assistant's original off; while a move holds the
  automation it goes through the move (“Moving a device off Home Assistant”), so both record the same.
  A Home Assistant source with brought-over items can't be removed (`has_house_automations`), like the house itself.
- **Hooks (`ha-automations-hook.ts`)**: the house automation runtime registers with `setHouseHaAutomationRuntime` and
  hears every change to brought-over items; until one does, turning one on is refused. Listeners registered with
  `registerHouseHaReplacementListener` hear each turn-on and turn-off after its signed
  `house.ha_automation_replacement_on` / `_off` event; the moving flow uses it to offer switching the original off.
- **Apps (`@whombat/client/house-ha-automations`)**: availability, refusal codes, cache invalidation and every code
  phrased in English and Dutch (`houseHaAutomationsText`, including `describeSummary`), with React hooks in
  `@whombat/client/house-ha-automations/react`. The inventory marks brought-over helpers, scripts and scenes `moved`,
  and an automation once its Whombat copy is on and Home Assistant's is off.

## Moving a device off Home Assistant

`apps/server/src/house/moving.ts` (reads and the steps' server side), `commands-moving.ts` (the commits),
`move-plan.ts` (what the preview and the switch share) and `house-triggers.ts`; decisions in
`docs/decisions/house-moving.md`.

- **Matching and preview**: `house.move.matches` pairs Home Assistant devices with devices a running native integration
  reports, by registry identifiers, connections and serial number only (`ha_identifiers`, `ha_connections` and
  `ha_serial_number` on `house_devices`, kept by the Home Assistant sync). `house.move.preview` gives the plan for one
  device (`scope: 'device'`) or a whole take-over integration (`scope: 'integration'`, blocked while a device of that
  integration in Home Assistant has no match), and the blocks that stop it. Capabilities pair in
  `matchDeviceCapabilities`: readings by kind, class and unit; controls of one kind only when one fits on each side or
  on proof, Home Assistant's unique id (`haUniqueId` in the capability meta, never sent to the apps) against the
  `haUniqueIds` or `channel` the native integration gives; several controls of a kind left without proof block the
  move, a reading left over doesn't. The switch drops what has no native partner, except that leftover controls and
  used readings block a move (`leftoverBlocks`): a door, lock, gate, alarm or climate control
  (`move_unmatched_control`, named), and any part a For you door tile (`unmatched_capability_in_use`) or a Whombat
  automation (`unmatched_entity`) uses. What depends on the device: Home Assistant automations, scripts, scenes, groups and Apple Home bridges from the inventory; Whombat
  automations (those that can't be rewritten, including ones made on the native integration's own copy of the device),
  For you pins and screens. Whombat scenes aren't part of House yet, so the preview lists none. Device detail carries a
  `moveOffer` for the owner when one clear match exists.
- **The proof fields** a native integration gives a capability (`HouseServiceNativeCapability`, read by
  `matchDeviceCapabilities`): `haUniqueIds` is the exact list of `unique_id`s Home Assistant's own integration gives
  that entity, compared whole (case aside); `channel` is compared only with the number that ends Home Assistant's
  `unique_id`, so it proves a channel's control and nothing for an id that ends otherwise, such as a channel's reading,
  which needs `haUniqueIds`. Home Assistant's shapes:

  | Integration | `unique_id` | Example | Proof to give |
  |---|---|---|---|
  | Shelly, a relay | `{mac}-switch:N` | `a8032ab12345-switch:0` | `channel: 0`, or the id |
  | Shelly, its reading | `{mac}-switch:N-power` | `a8032ab12345-switch:0-power` | `haUniqueIds` |
  | HomeWizard | `{serial}_{key}` | `5c2faf123456_total_power_import_kwh` | `haUniqueIds` |
  | Z-Wave JS | `{homeId}.{nodeId}.{valueId}` | `3967834534.5.5-37-0-currentValue` | `haUniqueIds` |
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
  matched capabilities onto the native source in place with the Home Assistant ids on the `origin_ha_*` columns, and
  writes `house_bridge_hidden` rows for the moved entities (entity id and registry id) and for the device's Home
  Assistant grouping. A matched capability keeps House's strictness in its meta (`doorKind`, `needsClass`), and the
  native source's later syncs keep it (`keepMovedStrictness`); the device's class stays the owner's only when they set
  it. `house.move.check` asks the native device for its states; `house.move.confirm` needs a check taken after the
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
  automation using a moved device. `followHaAutomationReplacements` (started with the house service) hears a
  brought-over automation turned on or off and calls `notifyHaAutomationReplacementOn`/`Off`, which move it to
  `offer_turn_off` and back. The owner switches the original off with `house.haAutomations.switchOffHa`; while a move
  holds it, that goes through `switchOffHaAutomationForMove`: it commits the intent (`turning_off`, only while the
  replacement is on), calls `automation.turn_off` the way every switch-off does (`switchOffHaAutomationInHa`: the held
  admin token, else the connection's own), then commits `turned_off` or `manual_required`; the owner's
  `confirmManual` records `manual_done`.
- **House triggers and steps**: `HouseTriggers` follows the capabilities live automations' `house` triggers name and
  the states they name (`houseListenedOf`), hears the house service's `onStateChanged`, and signs a change into or out
  of a named state (`houseStateKey`: numbers compare as numbers) as `house.state_changed` (`house.noted`, Smart home
  system principal) for the trigger scan. A `house` step acts through `house.act` as the automation's publisher
  (`automations/house-step.ts`); one found running after a restart is marked not confirmed and never sent again. Both,
  and the switch, wait for `houseMovingReady` on the release gate.
- **Gates**: take-over integrations need `registerHouseAutomationsReady` and devices in Home Assistant's Apple Home
  bridge need `registerHouseAppleHomeBridgeReady`; both start closed until the part that provides them registers.
- **Access**: every `house.move.*` op is the owner's, at session minor 49 (`HOUSE_MOVING_MINOR`), never an MCP tool;
  `switch`, `confirm` and `rollback` are never resent. The apps use
  `@whombat/client/house-moving` and its React hooks.
