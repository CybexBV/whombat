# Whombat House

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today. Plan: [house/plan.md](../house/plan.md).
Decisions and their reasons: [house.md](../decisions/house.md).

Whombat House lets a household view and control its home from Whombat. The server's database owns what people decide
(house, temperature unit, groups, rooms, devices, capability ids, classes, limits, source mappings, For you tiles,
confirmed user mappings, and the action record); each engine owns its devices' live state in memory. Live device state
never enters Postgres.

## Where it lives

- Model and pure projection: `packages/core/src/domain/house.ts` (Zod shapes, Fahrenheit/Celsius temperature units,
  status lines, door tile metadata, and ids) and `packages/core/src/house/` (`classify.ts`, `doors.ts`, `project.ts`).
  Every capability has its own id, availability, read-only flag, ranges/steps, `seenWith` (and optional `alsoSeenWith`)
  and `actedWith` rules, and door actions by kind. Door classes and `HA_SENSITIVE_WORDS` run before everyday defaults
  (including door contacts checking the room name); unmapped Home Assistant domains stay owner-only; an explicit owner
  device class applies to every capability of that device (readings included); and Technical placement only tightens
  visibility without loosening a capability's own gate. Counts, tiles, room summaries, sources not answering, and
  device details are always computed after projecting for the viewer and converting temperatures into the house's unit.
- Contracts and session protocol (session minor 37): `packages/core/src/contracts/house.ts` (`api.house`:
  `house.status`, `house.overview`, `house.room` with cursor/limit paging, `house.device` with cursor/limit paging,
  `house.act`, `house.door`, `house.forYou.set`, `house.settings`, `house.devices`, `house.setup`, `house.remove`,
  `house.rooms.set`, `house.devices.set`, `house.people.set`), `packages/core/src/contracts/realtime.ts` (ephemeral
  `house` topic carrying compact diffed `house.update` and `house.reset`), `packages/protocol/src/session/house.ts`
  (ephemeral `house.watch`), `operation-safety.ts` (`house.door` and `house.remove` never resent; `house.act` uses
  receipts; `house.watch` is ephemeral), and `assistant-settings/house.ts` (all House ops excluded from Dusty's
  settings tools).
- Shared Home Assistant live socket and typed service planner:
  - `apps/server/src/things/kinds/ha-live.ts` (`HaLivePool`, built on `ha-socket.ts` with explicit `unsubscribe_events`
    handles and synchronous close): keeps one 4 MiB live WebSocket per Home Assistant connection, shared by smart-home
    triggers (`automations/home-triggers.ts`) and Whombat House (`house/ha-bridge.ts`). Each consumer owns independent
    subscriptions (triggers, House base set, each watched room, and registry updates); failed subscriptions retry with
    backoff while the socket stays up. Reconnects occur only when address or credentials (`callTarget`) change (never
    on token refreshes or room watches), load the fresh connection row from Postgres, abandon outdated opens in flight,
    and verify the open socket's target before `call()` sends. Bulk registry/state reads open a short-lived 32 MiB
    socket of their own (`withReadSocket`) so large replies never stall or drop triggers.
  - `apps/server/src/things/kinds/home/ha-plan.ts`: shared typed service planner used by both Home Assistant's
    connection page Controls (`ha-controls.ts`) and House actions. Refuses Look-only connections, binds every call to
    the connection's `callTarget`, checks domain/service/feature bits (refusing missing `supported_features` on covers
    and alarms), guards climate ranges and Fahrenheit/Celsius defaults, refuses unknown states on doors and toggles,
    derives `toggle`'s outcome from HA's reported state, and blocks door-word matches on `house.act`.
- Server House module: `apps/server/src/house/`:
  - `engine.ts`: unified `HouseEngine` interface for sources.
  - `ha-mapper.ts`: pure Home Assistant mapper for the 4 registries (`area`, `floor`, `device`, short `entity`),
    extended entries (`config/entity_registry/get_entries`), full states (`get_states`, including state-only YAML
    entities), live state translation, and three-pass registry diffing (`diffSourceDiscovery`, matching each stored row
    at most once and applying the 7-day `gone` rule).
  - `ha-bridge.ts`: Home Assistant bridge engine on `HaLivePool` (short-lived 32 MiB discovery/sync reads, debounced
    registry sync events and post-reconnect syncs, targeted `subscribe_entities` for base and watched rooms that drop
    unwatched room entries from live state, `call_service` returning HA's context id, cached `logbook/get_events` ±5 s
    for lights in an open room keyed by `last_changed` context without caching failures).
  - `victron-engine.ts`: read-only Victron engine wrapping `loadVictron` for Technical devices and the status line's
    grid power figure.
  - `why-on.ts`: pure "why it's on" resolver (Whombat action record matched by HA `last_changed` context id, else a
    logbook entry linked by that exact context id within the 10-day recorder window, naming a person only through the
    owner-confirmed user mapping, else time only).
  - `weather.ts`: outside weather from Whombat's configured place, falling back to Home Assistant's persisted
    `weather.*` entity.
  - `service.ts`: `HouseService` coordinating engines, connection lifecycle outages (HA and Victron), per-session
    watched rooms (`house.watch`) guarded against mid-watch disconnects, shared per-trigger snapshot loading, ~1
    frame/sec compact diffed live updates, and `house.reset` notifications.
  - `snapshot.ts`, `reads.ts`, `commands.ts`, `commands-actions.ts`, `routes.ts`, `watch.ts`, `access.ts`, `index.ts`.
- Database tables: `apps/server/src/db/schema/house.ts`, created by expand-only migration `0077_house`: `houses`,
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
  registry events. Each sync loads the source's capabilities once, refreshes all mapped capability fields (`meta`,
  `readOnly`, `kind`, `matter`, names, ids) and commits as `smart_home` with `text: null`. An incomplete or timed-out
  read commits nothing, retries with backoff, and never marks an answering live socket down. A device missing from
  complete reads gets `missingSince` (unavailable) and after 7 days gets `goneAt` so the owner can remove it.
- **Source not answering**: for Home Assistant, answering means the live socket is connected and subscribed; removed or
  switched-off Home Assistant and Victron connections also mark their sources not answering immediately. Outages appear
  once in `sourcesNotAnswering` (projected to viewers who can see at least one device of that source, with
  `connectionId` for the owner only), keep last-heard readings marked `stale: true`, and refuse actions.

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
4. The session command receipt holds only `{ actionId, outcome, error? }` — never device state — so a repeated
   `house.act` with the same request id answers from its receipt without calling the engine again.
5. On server startup, `recoverPendingHouseActions` turns any open `pending` rows into `not_confirmed` without
   resending. A daily housekeeping pass (`pruneOldHouseActions`) deletes action records older than 30 days.

## Access, older apps, and live updates

- Only the box owner accesses House today; apps below session minor 37 (`HOUSE_MINOR`) receive `{ exists: false }`
  from `house.status`, `not_found` from other House ops, and `not_found` when subscribing to `house:<burrowId>`.
- `house.update` and `house.reset` are listed in `EPHEMERAL_EVENTS` (`managed/events.ts`): they never write to
  `session_events` and carry no cursor. `SessionEventLog.deliver` passes the shared trigger event into
  `HouseService.projectLiveFrame` so all subscribed sessions share one snapshot load and each receives a compact diffed
  frame tailored to its watched room (`house.watch`), keeping room pages (`house.room`), paged device details
  (`house.device`), and live frames well under the 64 KiB session message limit even on 6,000-entity houses.
