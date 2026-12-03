# Whombat House

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today. Plan: [house/plan.md](../house/plan.md).
Decisions and their reasons: [house.md](../decisions/house.md), [house-scenes.md](../decisions/house-scenes.md), and [house-room-screens.md](../decisions/house-room-screens.md).

Whombat House lets a household view and control its home from Whombat. The server's database owns what people decide
(house, temperature unit, groups, rooms, devices, capability ids, classes, limits, source mappings, Whombat scenes,
For you tiles, confirmed user mappings, and the action record); each engine owns its devices' live state in memory.
Live device state never enters Postgres.

## Where it lives

- Model and pure projection: `packages/core/src/domain/house.ts` (Zod shapes, Fahrenheit/Celsius temperature units,
  structured `HouseStatus` discriminated union including `{ kind: 'pressed', at }` for buttons, typed
  `HouseActionErrorCode` + source-only `detail`, unambiguous `HouseNameKey` values plus optional `nameNumber` and
  `HousePhase` (`L1`–`L3`) for Whombat-named Victron devices and readings, int4-bounded `HousePosition`,
  `HouseLiveVersion`, `serverStartId`, door tile metadata, Whombat scene definitions and run outcomes, room-screen
  shapes `HouseRoomScreen*`, and ids) and `packages/core/src/house/` (`access.ts`, `classify.ts`, `doors.ts`,
  `scenes.ts`, `project.ts`, `room-screen.ts`). Every capability has its own id, availability, read-only flag,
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
- Contracts and session protocol (session minor 42 for House; minor 47 for scenes; minor 49 for room screens):
  `packages/core/src/contracts/house.ts` (`api.house`: `house.status`, `house.overview`, `house.room` with cursor/limit
  paging and room scenes on minor 47+, `house.device` with cursor/limit paging, `house.act`, `house.door`,
  `house.scenes`, `house.scene.set`, `house.scene.remove`, `house.scene.run`, `house.forYou.set`, `house.settings`
  including owner-only `excludedEntities`, `house.devices`, `house.setup`, `house.remove`, `house.rooms.set`,
  `house.devices.set`, `house.people.set`, plus declared `HOUSE_ERROR_CODES` returned in `details.code` on pre-commit
  refusals), `packages/core/src/contracts/mcp-house.ts` (Dusty's six House tools: `house_overview`, `house_room`,
  `house_device`, `house_act`, `house_scene_run`, `house_door`), `packages/core/src/contracts/realtime.ts` (ephemeral
  `house` topic carrying compact diffed `house.update` and `house.reset`, both with `serverStartId`),
  `packages/protocol/src/session/house.ts` (ephemeral `house.watch`, owner `house.roomScreens.{list,add,update,remove}`,
  and room-screen-only `screen.house.{state,act,image}`), `operation-safety.ts` (`house.door` and `house.remove` never
  resent; `house.act`, `house.scene.set`, `house.scene.run`, and `screen.house.act` use receipts; `house.scene.remove`
  and `house.roomScreens.remove` are destructive; `house.roomScreens.add` is `secret`; `house.watch` is ephemeral), and
  `assistant-settings/house.ts` (all House and room-screen ops excluded from Dusty's generic settings tools).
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
  - `snapshot.ts`, `reads.ts`, `commands.ts`, `commands-sync.ts`, `commands-actions.ts`, `commands-scenes.ts`,
    `commands-assistant.ts`, `room-screens.ts`, `tools.ts`, `routes.ts`, `watch.ts`, `access.ts`, `index.ts`.
- Desk widget bridge: `apps/server/src/desk/widgets/house-ha.ts` (wired through `desk/widgets/things.ts` and
  `things/kinds/home/ha-controls.ts`) overlays Home Assistant desk widgets (`controls`, `home-now`, `rooms`, `cameras`,
  and `forecast`'s current reading) from House's live snapshot and routes Home Assistant control actions (`ha-switch`,
  `ha-cover`, `ha-temp`, `ha-lock`, `ha-alarm`, `ha-press`) through `house.act` / `house.door` whenever the connection
  is an enabled House source.
- Screen and client data layer: `packages/screen/src/room-screen.ts` (dependency-free TypeScript mirror of room-screen
  shapes, `applyRoomScreenLiveUpdate`, `roomScreenWidgets`, and fixtures) and `packages/client/src/session/room-screen.ts`
  (`RoomScreenController` plus `sessionOps` wrappers for `house.roomScreens.*` and `screen.house.*`).
- Database tables: `apps/server/src/db/schema/house.ts`, created by expand-only migrations `0080_house`,
  `0084_house_scenes`, and `0086_house_room_screens`: `houses`, `house_sources` (including `excluded_entities` with
  timestamps), `house_groups`, `house_rooms`, `house_devices` (including `name_number`), `house_capabilities` (including
  `phase`), `house_scenes`, `house_for_you`, `house_people_map`, `house_permissions`, `house_actions` (with nullable
  `scene_id`), `house_room_screens` (with `ON DELETE SET NULL` on `room_id` and `camera_device_id`), and
  `principals.revoked_at`.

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
   (`pruneOldHouseActions`) deletes action records older than 30 days.

### Whombat scenes and built-in All off

- The owner creates, updates, and deletes Whombat scenes via `house.scene.set` and `house.scene.remove` (stored in
  `house_scenes`, up to 100 scenes with up to 60 actions each). Allowed targets are lights (on/off, brightness, colour
  temperature, colour), fans, media players, everyday covers (position, tilt, command), climate targets (stored with
  their temperature unit and checked against device bounds), and switches marked everyday. Doors, locks, alarms,
  unclassified controls, read-only devices, and Home Assistant scenes/scripts are refused. Removing a scene cleans
  matching `For you` scene pins across `house_for_you` and `house_permissions.default_for_you`. Capabilities referenced
  by saved scenes join Home Assistant's `baseEntities` subscription so their live state stays ready when rooms are
  closed.
- Every room with at least one controllable non-door light, fan, or media player automatically exposes a built-in
  **All off** scene (`hsc_alloff_<room>`, capped at 200 controls, settled in chunks of 200) that needs no setup and
  cannot be edited or removed. `house.room` carries compact `HouseRoomSceneSummary` entries on its first page only,
  budgeted inside the 48 KiB room reply cap; full scene actions are read from `house.scenes` (with `QueryBool`
  `includeBuiltIn`).
- Scene visibility and execution are computed dynamically from every action in the scene: a member sees and runs a
  stored scene only when they may see and perform every action in it (including current device classes and member
  climate limits). Controls on owner-marked door devices (`actedWith === 'doors'`) are treated as doors and excluded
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
  approval (including when execution fails before anything is sent, and saying "Part of the scene ran" in EN/NL on
  partial scene runs), and keep raw source details on the card/receipt, never in chat.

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

## Room screens and Home Assistant desk widgets

- **Room screens**: a room screen enrolls through the 6-letter display flow (`enroll.display.request`, which records the
  requesting app's `protocolMinor`, and `enroll.display.status`) and `house.roomScreens.add` (refusing apps below
  `HOUSE_ROOM_SCREENS_MINOR` with `screen_update_required`) as `enrolled_via = 'display'`. The session distinguishes room
  screens from personal desk displays by the presence of a `house_room_screens` vs `screens` row (`Welcome.screenKind`
  reports `'room'` vs `'desk'`; a `display` endpoint with neither row fails closed, as does an older release after
  rollback). Each screen gets its own `system: 'room_screen'` signing principal (with both `name` and `shortName` synced
  to the screen name) bound to a room and optional camera. Room-screen sessions resolve only
  `screen.house.{state,act,image}` (with export-stream fallback via `too_large` / `use_export_stream` for large camera
  stills), ignore `desk_screens.locked_view`, cannot unlock or lock desk screens, and subscribe only to a read-only,
  room-scoped `house:<burrowId>` stream whose room watch is managed automatically by the server. Only lights, everyday
  non-door blinds, and step-verified safe scenes from `house_scenes` in that room are shown or actionable; light causes
  are scrubbed on the screen while actions commit intent as the screen's own principal (so people see the screen in "Why
  it's on") and settle via `smart_home` (so removing a screen mid-tap never leaves `house_actions` stuck in `pending`).
  Removing a screen, revoking its endpoint, or removing the house atomically sets `principals.revoked_at` (blocked in
  `Pipeline.commit` and `Session.append`), revokes the endpoint, and drops the session. Room-screen credentials and keys
  never enter backup files.
- **Home Assistant desk widgets**: when a Home Assistant connection is an enabled House source, `desk/widgets/things.ts`
  decorates its `ThingPage` via `decorateHaThingPageFromHouse` using the viewer's House permissions
  (`houseViewerForPrincipal`, `viewerCanSeeCapability`, `viewerCanActCapability`) so `controls`, `home-now`, `rooms`,
  `cameras`, and `weather` reflect House's live snapshot, names, hidden/technical exclusions, outages, and locked-screen
  privacy flags (never showing Technical devices, and showing cameras only with `cameras` permission). Favourites
  (`controls`) keeps the person's pinned items rather than replacing them with the whole house, draws door-marked pulse
  switches/buttons as doors with a confirmed Open button, omits buttons on code-requiring locks, keeps unclassified
  controls owner-usable, and keeps climate steppers in the capability's own unit. On writable House sources, Home
  Assistant control buttons (`things.action` for `ha-switch`, `ha-cover`, `ha-temp`, `ha-lock`, `ha-alarm`, `ha-press`)
  route through `house.act` or `house.door` with command-verb titles and one signed audit line per door action (devices
  hidden in House fall back to Home Assistant's direct path from HA's own page, while gone devices are refused).
  Read-only House sources keep Home Assistant's own working buttons for the owner on desk widgets and keep their direct
  action path unchanged, as do non-House Home Assistant connections.
