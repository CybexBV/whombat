# Whombat House

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today. Plan: [house/plan.md](../house/plan.md).
Decisions and their reasons: [house.md](../decisions/house.md) and
[house-presence-alerts.md](../decisions/house-presence-alerts.md).

Whombat House lets a household view and control its home from Whombat. The server's database owns what people decide
(house, temperature unit, spot and geofence radius, groups, rooms, devices, capability ids, classes, limits, cold
watches, source mappings, For you tiles, confirmed user mappings, member permissions, presence sharing/state, alert
episodes, and the action record); each engine owns its devices' live state in memory. Live device state and people's
coordinates never enter Postgres.

## Where it lives

- Model and pure projection: `packages/core/src/domain/house.ts` (Zod shapes, Fahrenheit/Celsius temperature units,
  structured `HouseStatus` discriminated union including `{ kind: 'pressed', at }` for buttons, typed
  `HouseActionErrorCode` + source-only `detail`, unambiguous `HouseNameKey` values plus optional `nameNumber` and
  `HousePhase` (`L1`–`L3`) for Whombat-named Victron devices and readings, int4-bounded `HousePosition`,
  `HouseLiveVersion`, `serverStartId`, door tile metadata, `HouseSpot`, `HouseColdWatch`, presence and alert shapes, and
  ids) and `packages/core/src/house/` (`classify.ts`, `doors.ts`, `project.ts`, `presence.ts`, `alerts.ts`) plus EN/NL
  copy in `packages/core/src/i18n/messages/house.ts`. Every capability has its own id, availability, read-only flag,
  ranges/steps, `seenWith`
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
- Contracts and session protocol (session minor 42 for core House, minor 48 for presence, alerts, and stills):
  `packages/core/src/contracts/house.ts` (`api.house`: `house.status`, `house.overview`, `house.room` with cursor/limit
  paging, `house.device` with cursor/limit paging, `house.act`, `house.door`, `house.forYou.set`, `house.settings`
  including owner-only `excludedEntities`, `spot`, and `houseThingId`, `house.devices`, `house.setup`, `house.remove`,
  `house.rooms.set`, `house.devices.set` including `coldWatch`, `house.people.set`, `house.presence`,
  `house.presence.set`, and `house.image` listed in `EXPORT_READ_OPS`, plus declared `HOUSE_ERROR_CODES` returned in
  `details.code` on pre-commit refusals), `packages/core/src/contracts/realtime.ts` (ephemeral `house` topic carrying
  compact diffed `house.update` and `house.reset`, both with `serverStartId`), `packages/protocol/src/session/house.ts`
  (ephemeral `house.watch`), `operation-safety.ts` (`house.door` and `house.remove` never resent; `house.act` uses
  receipts; `house.watch` is ephemeral; `house.presence.set` is in `SECRET_API_OPS` with `retry: 'never'` so command
  receipts keep no presence history), `packages/client/src/paths.ts` (`/house` in `BURROW_ROUTES`), and
  `assistant-settings/house.ts` (all House ops excluded from Dusty's settings tools).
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
  - `protect-engine.ts`: read-only UniFi Protect engine wrapping the Protect integration for cameras (with still
    snapshots via `/v1/cameras/<id>/snapshot?highQuality=false`) and door/temperature/humidity/light/battery sensors
    (reporting `lastChanged: null` from polls and skipping `mountType === 'leak'` sensors until Protect's leak flag is
    read).
  - `presence.ts`: per-person opt-in Home/Away reporting (`house.presence`, `house.presence.set` in `SECRET_API_OPS`
    with `retry: 'never'` and a strict schema rejecting coordinates, deleting the row when a person without `see`
    turns sharing off or keeping a cleared `sharing: false` row for people with `see`, recording only sharing on/off
    without state in `events`, deleting rows on member removal, and checking 12-hour `unknown` transitions every 30
    seconds).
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
- Database tables: `apps/server/src/db/schema/house.ts`, created by expand-only migrations `0080_house` and
  `0085_house_presence_alerts`: `houses` (including `spot`), `house_sources` (including `excluded_entities` with
  timestamps), `house_groups`, `house_rooms`, `house_devices` (including `name_number`), `house_capabilities`
  (including `phase` and `cold_watch`), `house_for_you`, `house_people_map`, `house_permissions`, `house_actions`,
  `house_presence`, and `house_alert_events`.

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
  first report; the 30-second housekeeping tick broadcasts a live `house.update` when a person turns `unknown`.
  `HouseOverview.people` is shown to viewers with `see` and always omitted on room screens (`HouseViewer.roomScreen`).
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
  42–47 and `/inbox` for owner sessions below minor 42) and web/device push in each recipient's EN/NL locale and time
  zone, with life-safety alerts (`leak`, `smoke`, `carbon_monoxide`, `gas_heat`) bypassing quiet hours and held
  non-urgent alerts pushing on the first pass after quiet hours or Do Not Disturb end. `push.resolve` and
  `memberPushTarget` re-check `see && alerts` at tap time.
- **Camera stills**: `house.image` runs on the session export-read path (`EXPORT_READ_OPS`), keeping members'
  `openDownload` closed. It enforces `cameras` permission and capability/device visibility before checking the 5 s /
  16 MiB LRU single-flight cache, fetches from Home Assistant `camera_proxy`, UniFi Protect, or a native engine's
  `still()`, sniffs JPEG/PNG/WebP bytes, and resizes to at most 480 px (or 1280 px when requested).

## Access, older apps, and live updates

- Viewer access is enforced by one check (`houseViewerFor` verifying `thePerson` or active `house_permissions`, with
  `roomScreen: true` for room-screen sessions so People is always omitted) across House reads, `house:` topic
  subscriptions, live frame delivery, `house.watch`, `house.presence`, and `house.image`; apps below session minor 42
  (`HOUSE_MINOR`) receive `{ exists: false }` from `house.status`, `not_found` from other House ops, `not_found` when
  subscribing to `house:<burrowId>`, and `{ type: 'external', url: '/inbox' }` on `push.resolve` for a `HouseLink`
  (member sessions receive `not_found`); apps at minors 42–47 receive no `people` or `alerts` fields, receive
  `{ type: 'external', url: houseRoomHref(roomId) }` on `push.resolve`, and cannot call `house.presence`,
  `house.presence.set`, or `house.image`. Read cursors on `house.room`, `house.device`, and `house.devices` are validated before loading snapshots or device rows, and every pre-commit House refusal carries a
  declared `HouseErrorCode` in `details.code`.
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
