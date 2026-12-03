# Whombat House

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today. Plan: [house/plan.md](../house/plan.md).
Decisions and their reasons: [house.md](../decisions/house.md).

Whombat House lets a household view and control its home from Whombat. The server's database owns what people decide
(house, temperature unit, groups, rooms, devices, capability ids, classes, limits, source mappings, For you tiles,
confirmed user mappings, and the action record); each engine owns its devices' live state in memory. Live device state
never enters Postgres.

## Where it lives

- Model and pure projection: `packages/core/src/domain/house.ts` (Zod shapes, Fahrenheit/Celsius temperature units,
  structured `HouseStatus` discriminated union including `{ kind: 'pressed', at }` for buttons, typed
  `HouseActionErrorCode` + source-only `detail`, `HouseNameKey` for Whombat-named Victron devices and readings,
  int4-bounded `HousePosition`, `HouseLiveVersion`, door tile metadata, and ids) and `packages/core/src/house/`
  (`classify.ts`, `doors.ts`, `project.ts`). Every capability has its own id, availability, read-only flag,
  ranges/steps, `seenWith` (and optional `alsoSeenWith`) and `actedWith` rules, and door actions by kind. Door classes
  and `HA_SENSITIVE_WORDS` run before everyday defaults (including door contacts checking the room name); unmapped Home
  Assistant domains stay owner-only; an explicit owner device class applies to every capability of that device (readings
  included); inferred door devices without everyday controls stay hidden from viewers lacking `doors` (in rooms and
  Technical alike, and mixed devices omit `deviceClass`); and Technical placement only tightens visibility without
  loosening a capability's own gate. Counts, tiles, room summaries, structured statuses, sources not answering, and
  device details are computed after projecting for the viewer and converting temperatures into the house's unit (with no
  English prose built on the server or in core). House and device climate limits store their own `unit` (`C` or `F`) and
  convert only where used: `effectiveClimateLimits` never widens when ranges disagree (an empty intersection blocks
  members), owners see the device's own converted range while members see merged limits, and `resolveClimateTarget`
  snaps converted values within `0.1°` of a device bound, rounds to the device step (pulling back inside when rounding
  would cross a bound), and checks the exact rounded value sent to the source. Room devices sort stably by owner
  `position`, `name`, and `id` with a keyset cursor naming the last device, and every House read reply (`overview`,
  `room`, `device`) carries the server's monotonic per-house `liveVersion`.
- Contracts and session protocol (session minor 41): `packages/core/src/contracts/house.ts` (`api.house`:
  `house.status`, `house.overview`, `house.room` with cursor/limit paging, `house.device` with cursor/limit paging,
  `house.act`, `house.door`, `house.forYou.set`, `house.settings`, `house.devices`, `house.setup`, `house.remove`,
  `house.rooms.set`, `house.devices.set`, `house.people.set`), `packages/core/src/contracts/realtime.ts` (ephemeral
  `house` topic carrying compact diffed `house.update` and `house.reset`), `packages/protocol/src/session/house.ts`
  (ephemeral `house.watch`), `operation-safety.ts` (`house.door` and `house.remove` never resent; `house.act` uses
  receipts; `house.watch` is ephemeral), and `assistant-settings/house.ts` (all House ops excluded from Dusty's
  settings tools).
- Shared Home Assistant live socket and typed service planner:
  - `apps/server/src/things/kinds/ha-live.ts` (`HaLivePool`, built on `ha-socket.ts` with explicit `unsubscribe_events`
    handles, late-accept unsubscribe cleanup for timed-out subscriptions, `maxPayload` close detection, and synchronous
    close): keeps one 4 MiB live WebSocket per Home Assistant connection, shared by smart-home triggers
    (`automations/home-triggers.ts`) and Whombat House (`house/ha-bridge.ts`). Each consumer owns independent
    subscriptions (triggers, stable House base batches, stable watched-room batches, and registry updates); failed
    subscriptions retry with backoff while the socket stays up. Reconnects occur only when address or credentials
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
    on `house.act`, and tags every thrown error with a structured `HouseActionErrorCode` (`houseActionErrorCodeOf`).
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
    re-subscribes only its own batch without affecting source health, serial probing and half-splitting when a batch's
    first event hits `maxPayload` with permanent exclusion and warning logging for any single entity over 4 MiB,
    `call_service` returning HA's context id and structured `errorCode` + HA-only `detail`, and cached
    `logbook/get_events` ±5 s sending only `start_time`, `end_time`, and `context_id` while filtering `entity_id` in
    code and backing off ~1 minute per light after a failed read).
  - `victron-engine.ts`: read-only Victron engine wrapping `loadVictron` for Technical devices (carrying `nameKey` on
    Whombat-named devices and readings until renamed by the owner) and the status line's grid power figure.
  - `why-on.ts`: pure "why it's on" resolver (Whombat action record matched by HA `last_changed` context id, else a
    context-filtered HA logbook entry within the 10-day recorder window naming an automation/script via
    `context_domain`/`context_entity_id`/`context_name` or a person via `context_user_id` through the owner-confirmed
    user mapping, else time only).
  - `weather.ts`: outside weather from Whombat's configured place (raw MET symbol code), falling back to Home
    Assistant's persisted `weather.*` entity (raw HA state string).
  - `service.ts`: `HouseService` coordinating engines, monotonic per-house `liveVersion` (clock-seeded so restarts never
    move backwards), connection lifecycle outages (cancelling sync retries when a connection is removed or switched off,
    and syncing again when re-attached or re-enabled), per-session watched rooms (`house.watch`, seeding full unpaged
    room state only when switching room or when no baseline exists and guarding against mid-watch disconnects), shared
    per-trigger snapshot loading, per-subscription sequenced (`seq`) ~1 frame/sec compact diffed live updates (throttle
    measured from update start, trailing updates rescheduled on subscription reset or room switch, incremental size-cap
    trimming, and post-send state commits), and `house.reset` notifications.
  - `snapshot.ts`, `reads.ts`, `commands.ts`, `commands-sync.ts`, `commands-actions.ts`, `routes.ts`, `watch.ts`,
    `access.ts`, `index.ts`.
- Database tables: `apps/server/src/db/schema/house.ts`, created by expand-only migration `0079_house`: `houses`,
  `house_sources`, `house_groups`, `house_rooms`, `house_devices`, `house_capabilities`, `house_for_you`,
  `house_people_map`, `house_permissions`, and `house_actions`.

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
  when the house temperature unit changes (nothing is rewritten), and owner-renamed devices set `ownerSetName = true`
  with `nameKey = null` so subsequent syncs keep the owner's name.
- **Source not answering**: for Home Assistant, answering means the live socket is connected (re-subscribing an entity
  batch never marks the source not answering); removed or switched-off Home Assistant and Victron connections cancel
  sync retry timers immediately, mark their sources not answering, and trigger a fresh sync when re-attached or
  re-enabled. Outages appear once in `sourcesNotAnswering` (every down source for the owner including sources without
  devices yet; only sources behind visible devices for members; room sheets keep outages scoped strictly to that room's
  sources), keep last-heard readings marked `stale: true`, and refuse actions.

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
  reads, `house:` topic subscriptions, live frame delivery, and `house.watch`; apps below session minor 41
  (`HOUSE_MINOR`) receive `{ exists: false }` from `house.status`, `not_found` from other House ops, and `not_found`
  when subscribing to `house:<burrowId>`. Read cursors on `house.room`, `house.device`, and `house.devices` are
  validated before loading snapshots or device rows.
- `house.update` and `house.reset` are listed in `EPHEMERAL_EVENTS` (`managed/events.ts`): they never write to
  `session_events` and carry no cursor. `SessionEventLog.deliver` calls `HouseService.prepareLiveFrame` so all
  subscribed sessions share one snapshot load and each subscription receives a sequenced (`seq` starting at 1 only when
  `house:` is newly granted to that subscription, preserved across `setTopics` calls that keep `house:`), compact diffed
  frame carrying the house's monotonic `liveVersion` and covering every visible device of its watched room (unpaged,
  seeded when switching rooms or when no baseline exists; clients read `house.room` after `house.watch` answers).
  Per-subscription sequence, throttle timestamp (measured from update start), and diff baselines advance only after
  `subscriber.send` accepts the frame; changes inside the throttle window go out on a trailing frame (rescheduled if
  cleared by a subscription reset or room switch), and size-capped overflow devices stay unrecorded for the next frame.
- On the client (`packages/client/src/query/house.ts` and `packages/client/src/session/house-watch.ts`), live frames
  never cancel in-flight House reads: each patched part is stamped with `liveVersion`, arriving replies merge while
  keeping newer cached parts (for overview, room pages, infinite room pages, and device detail), frames arriving before
  a room's first page wait in a small per-room buffer (dropped on unwatch), sequence gaps re-read with
  `cancelRefetch: false`, expected `seq` resets only when `house:` is newly granted, and every session ready (new or
  resumed) re-sends `house.watch` for an open room and re-reads House without cancelling.
