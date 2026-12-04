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
  `house_sources.native_integration`): `houses`, `house_sources` (including `excluded_entities` with timestamps),
  `house_groups`, `house_rooms`, `house_devices` (including `name_number`), `house_capabilities` (including `phase`),
  `house_for_you`, `house_people_map`, `house_permissions`, and `house_actions`; `0087_house_automations` adds
  `house_automations`, `house_helpers`, `house_sequences`, `house_automation_deadlines`, `house_automation_state` and
  `house_automation_alerts`.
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
    An instance's timer that throws restarts only that instance; devices, readings and found things that don't fit
    the contract are cut or left out one by one; `start()` gets 60 s, a still 10 s, a search its `timeoutMs`. An
    action gets `notAfter` and a signal aborted then or when its instance stops, and is `not_confirmed` if still busy
    1 s later. `events.config` is the instance's whole config, checked by its schema, latest wins within a minute.
  - `host/setups.ts`: setup sessions. A definition's setup makes a new instance; a `single` integration's later setups
    go to its running instance (`beginSetup`/`continueSetup` with a signal). Every turn has its step's limit (a turn
    past it ends the setup as `timed_out`), nothing a cancelled turn answers takes effect, setups end with a pause and
    15 minutes after their last turn, setup files arrive in pieces (one file held at a time, sha256 checked), and a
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
- **Server native engine and setup ops (provisional session minor `46`, owner only)**:
  - `NativeHouseEngine` (`apps/server/src/house/native-engine.ts`) implements `HouseEngine` over `WHOMBAT_HOUSE_SOCKET`
    using the sealed token in `appliance_state.house_service_token_enc` (or `WHOMBAT_HOUSE_TOKEN_FILE`), reconnects
    with exponential backoff, reports a socket outage once across its native sources in `sourcesNotAnswering` with a
    stable `downSince` and stale readings (a paused house service keeps one paused-since time), maps devices and
    capabilities via `encodeNativeCapabilityId` / `nativeRoomAreaId`, and resolves climate targets via
    `resolveClimateTarget` into the source's unit before `act`. It waits for an action's answer until `notAfter` + 2 s;
    a request written and then cut off by a dropped connection is `not_confirmed`, one never sent `not_answering`.
  - `api.house` adds `house.native.found`, `house.native.setupBegin`, `house.native.setupContinue` (secret op),
    `house.native.setupCancel`, `house.native.instances` (with each instance's down `reason`),
    `house.native.instanceRemove` and `house.native.deviceRemove` (both destructive, never resent).
    `house.native.deviceRemove` asks the house service first and removes the device from the house only after
    `unpaired` or `forgotten`; `house.devices.set`'s `remove` only hides a device.
  - A setup belongs to the session that began it: closing that session, or 15 minutes without a turn, cancels it in the
    house service (a housekeeping round each minute). Each turn waits as long as its step lets the person take.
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
    goes off only when an instance removal leaves the house service with no instance and no house with a native source.
  - **Release gate**: `NewerAutomationsGate.houseServiceReady()` reads `0083_house_service` from `runtime_releases` and
    refuses `house.native.setupBegin`, `house.native.setupContinue`, `house-setup-file` uploads, and native source
    attachment with `release_gate_closed` while the rollback target predates it.
  - **Checkpoints and restore quarantine**: `AdminSocket` `POST /drain` (`reason: 'backup'` or full update drain) triggers
    an idempotent `export` per `requestId`, reporting a `backup` blocker (`house-export`) while in flight and writing
    a new folder `<exportId>/` in `WHOMBAT_HOUSE_BACKUP` (`house.db` from `VACUUM INTO` with `paused = 'restore'` on the
    copy only, `house.key`, `data.tar` when instances keep files), then swaps `manifest.json` in to name it (with its
    sums, `writtenAt` and the drain's `requestId` as `checkpointId`) and only then deletes older folders. Restored
    house services start paused and control nothing (and begin no setup) until the server's
    `MaintenanceGate.quarantined` clears, which forwards `quarantine { paused: false }` over the socket.

## House automations

- **One list, one owner.** A house automation is a row of the Automations list whose definition carries a
  `HouseAutomationProgram` in `definition.house` (outer `triggers` and `steps` empty). Saving runs the allowlist and
  `decideHouseAutomationPlacement` (`apps/server/src/house/automations-lookup.ts`); `house_automations` keeps who runs
  it (`owner`: `house`, `server` or nobody), where placement wants it (`target_runner`), the program's `revision`, the
  revision the house service confirmed, and the state the screens show (`running_in_house`, `running_in_server`,
  `turning_off`, `moving_to_house`, `moving_to_server`, `off`). The state machine is `automations-state.ts`; every
  change goes through the commit pipeline (`automations-commands.ts`, signed by the smart-home principal for the
  engines' own events). A move or a turn-off waits until the old engine said it stopped.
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
- **Runs, notices and helpers.** A run is recorded once, when it ends (`automation_runs` with trigger kind `house`,
  steps of kind `house`, kept once per `house:<runId>`), with `house.automation.ran` or `house.automation.refused` in
  the audit log. Notices are posted by the automation's principal in its room or the owner's chat; one made while the
  server was away says the local time it happened, and only each automation's latest is posted after an outage.
  Helpers keep the newest value by `changedAt` (`house_helpers`); sequences live in `house_sequences`; presence in
  `house_automation_state`. The house's spot is the box's place and time zone.
- **Watching** (`automations-watch.ts`): `house.automation_failed` and `house.automation_refused` start off,
  `house.automation_deadline_failed` starts on; open problems are `house_automation_alerts` rows shown in Needs You
  (source `house-automations`). A valve or siren left on is logged once, when its alert opens, and the alert settles
  when its switch-off time clears in any way (switched off at its time, by someone else, replaced).
- **Ops (provisional session minor 50, owner only):** `house.automations.helpers`, `helperSet`, `sequences`,
  `sequenceSet`, `presenceSet`, `watch` and `setWatch`. `Automation.house` carries the ownership view for the list and
  the automation's page on web and phone, which show Waiting for the house while the house hasn't taken the
  newest revision and offer no Try it. Dusty's `automation_read` carries the house (`AgentHouseContext`) once
  `NewerAutomationsGate.houseAutomationsReady()` reads `0087_house_automations` from `runtime_releases`; apps below
  minor 50 get house automations without their program (`automations/older-apps.ts`).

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
