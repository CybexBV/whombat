# Whombat House: presence, house alerts, and camera stills (HOU-320…)

Design decisions for milestone 3 Part B of Whombat House ([docs/house/plan.md](../house/plan.md), [house.md](house.md)):
Home/Away/Unknown presence, house alerts in What Whombat watches with pushes, and camera stills (`house.image`).

## Presence

| # | Decision | Why |
|---|---|---|
| HOU-320 | **The house's spot and radius (`50–2,000 m`, default `150 m`) live on `house.rooms.set` (`spot`), separate from the burrow's weather place.** | Keeps house-wide settings behind one revision guard while keeping the exact house circle separate from the rounded weather town and off overview and room screens. |
| HOU-321 | **Each person controls their own sharing and reports only Home or Away via `house.presence.set` (`SECRET_API_OPS`, `retry: 'never'`), keeping coordinates out of the wire and movement history out of `events` and `command_receipts`.** | Enforces HOU-17 at every boundary so phones cannot upload GPS fixes and neither audit events, backups, nor 7-day command receipts accumulate a movement timeline. |
| HOU-322 | **Effective presence turns `unknown` after 12 hours without a report, when background location is denied, or before a first report, and never appears on room screens.** | Ensures a silent phone never stays stuck on “Home” while keeping People strictly opt-in, local to Whombat, and off shared room screens. |
| HOU-323 | **Phone-side geofencing (`decidePresenceFromFix` in `@whombat/core`) uses Haversine distance with `20–100 m` outward exit hysteresis and fix-accuracy gating.** | Gives mobile one pure, unit-tested boundary rule that avoids flipping on edge jitter or coarse indoor fixes. |

### Presence details and reasoning

- **House circle (`HOU-320`)**: `spot: { lat, lon, radiusM, label? } | null` is saved under the same revision guard as other house-wide settings on `house.rooms.set`, returned to the owner in `house.settings` and to any viewer with `see` in `house.presence`, and omitted from `house.overview` and room screens.
- **Sharing, opt-out, and privacy (`HOU-321`)**: `house.presence.set` takes `{ sharing?, state?: 'home' | 'away', seenAt?, backgroundAllowed? }` with a strict schema that rejects coordinate keys. Turning sharing off deletes the `house_presence` row for someone without `see` (always allowed even after `see` is revoked), while people with `see` keep a `sharing: false` row with `reported_state`, `reported_at`, and `state_changed_at` cleared to `null`; removing a member deletes their `house_presence` row. Reporting state with sharing off is refused (`not_sharing`), reports older than `reportedAt` are ignored (making a resent report harmless under `retry: 'never'`), and `seenAt` more than 5 minutes in the future is refused (`invalid_timestamp`). Only toggling sharing on or off emits `house.presence_updated` (`{ houseId, sharing }`, no state); `house.presence.set` is in `SECRET_API_OPS` so `command_receipts` stores neither an input digest nor presence output.
- **Staleness and room screens (`HOU-322`)**: `HOUSE_PRESENCE_STALE_MS` is 12 hours; people with sharing off show `not_sharing` (“Not sharing where they are”). Every 30 seconds, housekeeping checks effective status transitions and schedules a live `house.update` when someone flips to `unknown`. `HouseOverview.people` and live updates obey `see`, omit People whenever `HouseViewer.roomScreen` is set (automatically true for room-screen sessions), and never read Find My or Home Assistant `person` / `device_tracker` entities.
- **Geofence math (`HOU-323`)**: outward hysteresis is `Math.round(Math.min(100, Math.max(20, radiusM * 0.2)))`. Leaving Home requires `distanceM >= enterRadiusM + hysteresisM` and `distanceM - accuracyM >= enterRadiusM`; entering Home requires `distanceM <= enterRadiusM` and `distanceM + accuracyM <= exitRadiusM`; a first decision (`current === null`) decides around `enterRadiusM` and ignores fixes whose accuracy spans the hysteresis band.

## House alerts and pushes

| # | Decision | Why |
|---|---|---|
| HOU-324 | **Ten house checks register in What Whombat watches under `house:<houseId>` with calm defaults (6 ON, 4 OFF), 30-second alert checks, 5-minute quiet pass writes, and anti-flapping thresholds.** | Reuses What Whombat watches with no duplicate tables, keeps life-safety checks on by default, preserves 60-minute Ignore duration, and avoids startup or reconnect flaps. |
| HOU-325 | **Freezer and fridge temperature watches (`house.cold_warm`) live on `house_capabilities.cold_watch` via `house.devices.set`, keeping their own `C`/`F` unit and validating between `−40 °C` and `40 °C`.** | Keeps per-sensor configuration inside `house.devices.set`, allows Fahrenheit fridge limits such as `46 °F`, and avoids threshold drift across unit changes. |
| HOU-326 | **House alerts are language-neutral `HouseAlert` records filtered by What Whombat watches and viewer permissions, keeping open alerts visible as “sensor not answering” while their sensor is unavailable.** | Keeps server and core prose-free for EN/NL catalogs, hides unauthorized door/technical alerts, and prevents a dead leak sensor or server restart from clearing the alert line. |
| HOU-327 | **House alert pushes use `kind: 'house_alert'` (mapped to Control's `'generic'`) with `HouseLink`, sent via both Control and web/device push per person's locale and time zone, with resolved episodes pruned after 30 days.** | Delivers localized alerts without changing Control, respects each recipient's own quiet hours with post-quiet catch-up, enforces tap-time permission re-checks, and bounds table growth. |
| HOU-330 | **Urgent life-safety alerts (`house.leak`, `house.smoke`, `house.carbon_monoxide`, `house.gas_heat`) ignore House quiet windows and always push; a quiet window quiets only non-urgent alerts and never resolves an open alert.** | Silencing a house during maintenance must never suppress a fire, leak, CO, or gas emergency or falsely clear an already-open alert from phones. |

### House alerts and pushes details and reasoning

- **Checks, cadence, and anti-flapping (`HOU-324`)**: six checks start ON (`house.leak`, `house.smoke`, `house.carbon_monoxide`, `house.gas_heat`, `house.cold_warm`, `house.source_down`) and four start OFF (`house.low_battery`, `house.device_offline`, `house.door_open`, `house.warning`). Alert checks run every 30 seconds while What Whombat watches quiet pass state (`applyQuiet(..., pass: true)` / `writePass`) writes on its 5-minute rhythm so `FIXED_PASSES = 12` keeps Ignore lasting ~60 minutes. `house.source_down` waits 3 minutes and never fires before a source's first connect after startup; `house.cold_warm` waits 30 minutes of continuous over-limit readings via `notice_states.firstSeen`; open alerts close only on a clearly fine reading, device/source removal, or explicit quiet/off change.
- **Cold watches (`HOU-325`)**: `coldWatch: { capabilityId, watch: { kind: 'freezer' | 'fridge', maxTemp, unit } | null }` validates `maxTemp` after converting to °C (`−40 °C..40 °C`) and converts at evaluation time.
- **Projection and unavailable sensors (`HOU-326`)**: viewers without `alerts` receive `alerts: null`, `needsLookCount: null`, and no tile alert notes; viewers with `alerts` see only alerts on visible capabilities, devices, or sources. When an open episode in `house_alert_events` has an unavailable sensor or source (not clearly resolved, not explicitly quieted or turned off, and not held by a non-urgent quiet window), `filterHouseAlertsByWatch` re-attaches it to `snapshot.alerts` with `sensorUnavailable: true` (“Sensor not answering” / “Sensor reageert niet”) so the overview, rooms, tiles, and `needsLookCount` keep showing it.
- **Push delivery, links, and retention (`HOU-327`)**: alert episodes persist through the commit pipeline (`house_alert_events`) with plain-text signed `house.alert` audit events. Delivery sends both Control push and web/device push per person inside `try / catch`, evaluates quiet hours and clock formatting in each recipient's own time zone (falling back to the burrow's), records `lastPushedAt` and `pushedPrincipalIds` only when a push actually went out, pushes still-open non-urgent alerts on the first pass after quiet hours or Do Not Disturb end, and sends `clear: true` on resolve only to recipients who were pushed. Life-safety alerts bypass quiet hours; `push.resolve` and `memberPushTarget` re-check `see && alerts` at tap time. Resolved `house_alert_events` older than 30 days are deleted in the daily house prune job (`house.prune_actions`).
- **Quiet windows (`HOU-330`)**: `applyHouseWatchQuiet` splits urgent life-safety alerts from non-urgent alerts before calling `applyQuiet`, passing empty `windows` and `cause: null` for urgent checks so House quiet windows set via `keepThingQuiet` never silence or clear life-safety alerts. Non-urgent checks obey quiet windows for new alerts and display, while `syncHouseAlertsPass` resolves open episodes only on explicit per-item Ignores/snoozes, offs, or clearly fine readings — never because a quiet window holds.

## Camera stills

| # | Decision | Why |
|---|---|---|
| HOU-328 | **Camera stills use `house.image` (`EXPORT_READ_OPS`), enforcing `cameras` permission and visibility before a 5 s / 16 MiB LRU single-flight cache and resizing JPEG/PNG/WebP bytes to at most 480 px (or 1280 px).** | Keeps stills within session limits on the export-read stream while keeping members' `openDownload` closed for everything except attachments. |

### Camera stills details and reasoning

- **Sources (`HOU-328`)**: fetches from Home Assistant `/api/camera_proxy/<entityId>`, UniFi Protect `/v1/cameras/<id>/snapshot?highQuality=false` (through the read-only `ProtectHouseEngine`, which skips `mountType === 'leak'` sensors until Protect's leak flag is read and reports `lastChanged: null` on polls), or a registered native engine's `still()`. Unauthorized, hidden, unplaced, or Technical cameras without `technical` answer `not_found` before touching the cache.

## Protocol and schema

| # | Decision | Why |
|---|---|---|
| HOU-329 | **Provisional session protocol minor 48 (`HOUSE_PRESENCE_ALERTS_MINOR`), `/house` in `BURROW_ROUTES`, and expand-only migration `0085_house_presence_alerts` keep older apps compatible and rollbacks safe.** | Lets older apps open fallback links cleanly without misreading `/house` as a burrow slug while additive columns and new tables allow rollback-safe expand migrations. |

### Protocol and schema details and reasoning

- **Older-app fallbacks (`HOU-329`)**: sessions below minor 48 receive no `people` or `alerts` fields on House reads and cannot call `house.presence`, `house.presence.set`, or `house.image`. On `push.resolve` for a `HouseLink`, sessions at `HOUSE_MINOR`..47 receive `{ type: 'external', url: houseRoomHref(roomId) }` (with `/house` registered in `BURROW_ROUTES`), while owner sessions below `HOUSE_MINOR` receive `{ type: 'external', url: '/inbox' }` and member sessions below `HOUSE_MINOR` receive `not_found`. Both minor 48 and migration 0085 are renumbered by the coordinator at landing.
