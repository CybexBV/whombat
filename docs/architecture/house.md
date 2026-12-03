# Whombat House

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today. Plan: [house/plan.md](../house/plan.md).
Decisions and their reasons: [house.md](../decisions/house.md).

Whombat House lets a household view and control its home from Whombat. The server's database owns what people decide
(house, groups, rooms, devices, capability ids, classes, limits, source mappings, For you tiles, confirmed user
mappings, and the action record); each engine owns its devices' live state in memory. Live device state never enters
Postgres.

## Where it lives

- Model and pure projection: `packages/core/src/domain/house.ts` (Zod shapes and ids) and
  `packages/core/src/house/` (`classify.ts`, `doors.ts`, `project.ts`). Every capability has its own id, availability,
  read-only flag, ranges/steps, `seenWith` and `actedWith` rules, and door actions by kind. Door classes and
  `HA_SENSITIVE_WORDS` run before everyday defaults. Counts, tiles, room summaries, and device details are always
  computed after projecting for the viewer.
- Contracts and session protocol (session minor 37): `packages/core/src/contracts/house.ts` (`api.house`:
  `house.status`, `house.overview`, `house.room`, `house.device`, `house.act`, `house.door`, `house.forYou.set`,
  `house.settings`, `house.devices`, `house.setup`, `house.remove`, `house.rooms.set`, `house.devices.set`,
  `house.people.set`), `packages/core/src/contracts/realtime.ts` (ephemeral `house` topic carrying `house.update` and
  `house.reset`), `packages/protocol/src/session/house.ts` (ephemeral `house.watch`), `operation-safety.ts`
  (`house.door` and `house.remove` never resent; `house.act` uses receipts; `house.watch` is ephemeral), and
  `assistant-settings/house.ts` (all House ops excluded from Dusty's settings tools).
- Shared Home Assistant live socket and typed service planner:
  - `apps/server/src/things/kinds/ha-live.ts` (`HaLivePool`, built on `ha-socket.ts` with a 32 MiB reply limit and
    explicit `unsubscribe_events` handles): keeps one live WebSocket per Home Assistant connection, shared by
    smart-home triggers (`automations/home-triggers.ts`) and Whombat House (`house/ha-bridge.ts`). Each consumer owns
    independent subscriptions (triggers, House base set, each watched room, and registry updates) so opening or
    closing a room never disturbs triggers or other rooms.
  - `apps/server/src/things/kinds/home/ha-plan.ts`: shared typed service planner used by both Home Assistant's
    connection page Controls (`ha-controls.ts`) and House actions. Refuses Look-only connections, binds every call to
    the connection's `callTarget`, and checks domain/service/feature fit.
- Server House module: `apps/server/src/house/`:
  - `engine.ts`: unified `HouseEngine` interface for sources.
  - `ha-mapper.ts`: pure Home Assistant 4-registry mapper (`area`, `floor`, `device`, `entity`), live state
    translator, and registry diffing (`diffSourceDiscovery`, 7-day `gone` rule).
  - `ha-bridge.ts`: Home Assistant bridge engine on `HaLivePool` (non-admin reads up to 32 MiB, debounced registry
    sync events, targeted `subscribe_entities` for base and watched rooms, `call_service` returning HA's context id,
    cached `logbook/get_events` ±5 s for lights in an open room).
  - `victron-engine.ts`: read-only Victron engine wrapping `loadVictron` for Technical devices and the status line's
    grid power figure.
  - `why-on.ts`: pure "why it's on" resolver (Whombat action record matched by HA context id, else linked HA logbook
    automation or owner-confirmed user mapping within the 10-day recorder window, else time only).
  - `weather.ts`: outside weather from Whombat's configured place, falling back to Home Assistant's `weather.*`.
  - `service.ts`: `HouseService` coordinating engines, per-session watched rooms (`house.watch`), ~1 frame/sec
    throttled live updates, and `house.reset` notifications.
  - `snapshot.ts`, `reads.ts`, `commands.ts`, `routes.ts`, `watch.ts`, `access.ts`, `index.ts`.
- Database tables: `apps/server/src/db/schema/house.ts`, created by expand-only migration `0077_house`: `houses`,
  `house_sources`, `house_groups`, `house_rooms`, `house_devices`, `house_capabilities`, `house_for_you`,
  `house_people_map`, `house_permissions`, and `house_actions`.

## Discovery, mapping, and outages

- **Initial setup (`house.setup`)**: reads each selected source outside the burrow write lock, then commits the house,
  `Technical` and `Unplaced` groups, initial room groups and rooms from Home Assistant floors and areas, devices,
  capabilities, and `person.*` labels for user mapping. After setup, Whombat owns rooms and groups; new HA areas are
  offered in House settings (`newAreas`) and never overwrite the owner's layout.
- **Device identity**: a Home Assistant device's entities in the same area form one Whombat device; an entity placed
  in a different area than its device, or without a device, becomes a device of its own. Capabilities store HA's
  entity registry `id` so renames keep the same Whombat capability id; entities without a registry entry fall back to
  `entity_id` with `unregistered: true`; ambiguous matches are marked `ambiguous` (unavailable until placed).
- **Registry updates and missing devices**: debounced registry update events re-read the source outside the burrow
  lock and commit differences as the `smart_home` signer with `text: null`. A device missing from a complete read gets
  `missingSince` (unavailable) and after 7 days of complete reads gets `goneAt` so the owner can remove it. An
  incomplete or non-answering read proves nothing.
- **Source not answering**: when a source stops answering, House records `downSince`, surfaces it once in
  `sourcesNotAnswering`, keeps the last readings marked `stale: true`, and refuses actions to that source.

## Commit-then-act and receipts

`house.act` (everyday controls) and `house.door` (locks, door/gate/garage covers, pulse door switches) run through the
commit pipeline in commit-then-act form:

1. The transaction checks ownership, capability classification, door/everyday separation, source health, Look-only
   limits, `callTarget`, and domain/service fit, inserts a `pending` row in `house_actions` keyed by the session
   request id, and calls `scope.deferResult()`.
2. After the transaction commits and releases the burrow lock, the `complete` continuation re-checks permission,
   device state, and `callTarget`, executes the engine call via `externalEffect` (catching every error), and settles
   the row via `house.settle_action` (`done`, `failed`, or `not_confirmed`, plus HA's `context.id`).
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
  `session_events` and carry no cursor. `SessionEventLog.deliver` projects each `house.update` per receiving session
  at send time using that session's watched room (`house.watch`), keeping room lists, paged device details
  (`house.device`), and live frames under the 64 KiB session message limit even on 6,000-entity houses.
