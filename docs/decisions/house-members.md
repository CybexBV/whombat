# Whombat House — Members & Backup Files (HOU-100…)

Decisions for milestone 1b (members on the server, in core and in the client, plus the backup file's `house` category),
extending [house.md](house.md).

## Permissions, views and actions

| # | Decision | Why |
|---|---|---|
| HOU-100 | **Members reach House from session minor 44 (`HOUSE_MEMBERS_MINOR`).** Eight ops (`house.status`, `house.overview`, `house.room`, `house.device`, `house.watch`, `house.act`, `house.door`, `house.forYou.set`) join `MEMBER_SESSION_OPS`, none join `ADMIN_SESSION_OPS`, and `house.permissions.set` is strictly owner-only (never admins or Dusty). | Older member apps and older backup panels never see House or `house` categories they cannot parse, while box admins stay limited to channels and invitations. |
| HOU-101 | **Every member House op passes a dedicated input guard (`member-guard.ts`) backed by shared DB visibility rules (`house/visibility.ts`).** `house.status` checks only the member's own burrow; all other reads, `house.watch`, `house.forYou.set`, `house.act`, and `house.door` verify `see`, room existence, or capability visibility matching `projectDevice` and answer plain `"not found"` for anything hidden. | Keeps the two-layer member gate intact and prevents probing for hidden devices, rooms, cameras, doors, unplaced items, or owner-only controls. |
| HOU-102 | **`house.settings` lists active members with their Dusty access (`talk`/`ask`/`work`), role, House permissions, and `defaultForYou`.** Every permission in `house.permissions.set` normalizes to `false` when `see` is `false`, and `defaultForYou` validates tile existence without requiring the member to hold each permission yet. | One settings read lets the owner's House screen show Dusty access beside House permissions, and pre-picked For you tiles appear automatically once a permission is granted. |
| HOU-103 | **A member's For you falls back to `house_permissions.default_for_you` until they save their own `house_for_you` row.** Saving an empty list through `house.forYou.set` persists an empty row and stays empty; HA base subscriptions include devices from members' `defaultForYou` as well as saved `house_for_you` rows. | Members start with useful tiles picked by the owner, keep full ownership once they edit or clear their row, and get live state on default tiles right away. |
| HOU-104 | **Visibility runs before availability, read-only, or door-op separation in `house.act` and `house.door`, and continuation revocation settles as `not_allowed`.** Pre-commit checks answer plain `"not found"` when a member cannot see the target; if permissions are revoked between commit and continuation, the continuation settles the action as `failed` (`not_allowed`) without calling the engine. | Hides existence of unpermitted devices even when unavailable or read-only, while giving a clear settled outcome if revoked mid-flight. |

## Instant revocation and client sync

| # | Decision | Why |
|---|---|---|
| HOU-105 | **Granting or revoking permissions publishes content-free `house.changed` on only that member's `me:` topic, bumps their subscription's House epoch, drops queued `house.update` frames, and sends a targeted `house.reset` on their open `house:` subscription.** Dropping queued frames checks the epoch both before and after `prepareLiveFrame`, and targeted `house.reset` delivers even after `see` is revoked while subsequent updates drop. | Prevents pre-revocation live frames from slipping past a permission change without disturbing the owner or other members. |
| HOU-106 | **On `house.changed`, the client clears its House version store and re-reads `house.status`, `house.overview`, `house.room`, and `house.device` with `cancelRefetch: true`, and `createSessionRealtime` resolves `burrowId` from `house:` when a member holds no `burrow:` topic.** Apps below `HOUSE_MEMBERS_MINOR` drop `house.changed` at delivery. | Ensures revoked permissions replace higher-version live stamps immediately and member sessions track House sequences cleanly. |

## Backup files (`house` category)

| # | Decision | Why |
|---|---|---|
| HOU-107 | **Backup files gain a non-secret `house` category offered only where a house exists, raising `BACKUP_SCHEMA_VERSION` to 10 only for files that hold a house.** `house.jsonl` stores house settings, sources, groups, rooms, non-gone devices and capabilities (rooms, classes, limits, paired contacts), For you, user mappings, and active members' permissions — never `house_actions`, live state, removed members, or room screen credentials. | Files without a house stay readable on older boxes; action history and screen credentials never travel in backup files. |
| HOU-108 | **Restoring `house` runs after `connections` and `servers`, matches sources by catalog connection, matches people by active member, and links `insideSensorIds` and `pairedContactId` in a `later` pass.** Unmatched sources restore with `connectionId: null` and stamp `missingSince` on their devices and capabilities so they stay unavailable; unmatched or removed people receive no permissions, no For you, and unconfirmed mappings. | Preserves the household's layout even before sources reconnect while guaranteeing a backup file never grants a stranger or removed member access to the house. |
| HOU-109 | **Backup endpoints omit `house` for apps below `HOUSE_MEMBERS_MINOR` and refuse inspecting a `house`-bearing file on older apps with `newer_format`.** `BACKUP_OFFERED_ONLY` on the client holds both `servers` and `house`. | Older apps never encounter an unknown backup category id in defaults, estimates, lists, or previews. |
