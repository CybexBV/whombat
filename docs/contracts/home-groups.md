# Home API 2.26: groups

The contract is `groups` in `@whombat/home-api/v2` (`v2/groups.ts`), with examples in `v2/groups-examples.ts`. It is
the owner's alone, reads included, in their own session on the home network or the box's own Link
(`groupsRouteAllowed`, the same routes as channel review). A linked Whombat's screen or assistant never asks it. Below
2.26 it is `unknown_call` and no older answer changes. Refusals are answers of the call (`refused`, with why and the
revision now), so 2.26 adds no error code and no live message: changes reach the owner as `changed` with `rules` and
`devices`. `groupsView` says what an app shows for one Home box.

## What a group is

- One row per Home Assistant on/off or open/closed group (`group`, mode `any` or `all`), sensor group or `min_max`
  aggregate (`aggregate`, its type), area selection a Bring in step used (`area`, mode `members`), and local group the
  owner made (`local`, mode `members`). Each is known by the Home box's own reference (`hg_…`).
- Members are Home values (`kitchen-ceiling.on`) with their device, their 2.13 target, room and kind. A member Home has
  no value for stays listed by name with `no_value`; it is never dropped. Nested groups and aliases are followed by
  Bring in; a member says how deep it sat (`depth`) and whether an alias inverts it, never through which entities.
- `reads` is the helper rules read the group through: the workshop's derived helper (`helper.<word>`, `any_on`,
  `all_on`, `any_open`, `all_open`, `min`, `max`, `mean`, `sum`). `helper` says whose it is (`installed`,
  `kept_owner_edit`, `kept_live`) or why there is none (`word_taken`, `refused` with `blocked` codes, `none`). An area
  never has one: it is written, not read.
- Rows carry names to show, Home's own ids and fixed codes, never Home Assistant's entity, area or configuration ids,
  YAML, templates, services, addresses or credentials. Every output schema refuses a stray field.

## What may be written through a group

- `write` says what Home does with a member through the group: `allowed` (reviewed), `pending` (Home could write it,
  no owner reviewed it for this group: nothing writes it through the group, by a rule, a scene or a control), `reads`
  (a sensor, a guess or a tie from `devices.channels`) or `none` (it left, or has no value).
- `review` says where the group stands against the last review: `reviewed`, `new`, `changed` (members `added`,
  `removed` or `moved` from a room), `gone` from the source (nothing writes through it) or `unreadable` (the review
  record can't be read: every write through it waits). A member that leaves narrows the writes at once. A device that
  reports nothing now (`unavailable`) keeps what was reviewed; a stale motion sensor never makes a room read empty.
- Readers that join need no permission, but a helper a switched-on rule reads keeps its reviewed definition
  (`kept_live`) until the owner approves the change.

## Reading

- `summary`: the revision, when it was worked out, whether the review record reads, groups by source, groups waiting
  for review, pending writes, members without a value, and enabled rules held by a group's change.
- `groups`: pages of up to 40 rows (at least 32 while more are left), waiting ones first; filter by `source`, `room`
  or `attention`.
- `group`: one row, up to 32 members (the rest counted and paged with `members`), what Home sends through it by action
  (`power`, `brightness`, `position`…: members reached now and pending, rules and scenes that send it), up to 16 rules
  that read or write through it (`covered`, `held` or `off`), and up to three next steps that open existing calls
  (`approve` first while a write waits).
- `members`: pages of up to 64 members (at least 48), changes first, then pending writes, then by name.

## Changes: preview, then confirm

Every change goes as `preview` then `confirm`, as channel review's do:

- `approve` an imported or local group's change at its `version`: its members and writes are recorded exactly as
  shown. `create` a local group from scratch: a name, a room, 1 to 32 members Home may write now, and optionally an
  `any_on` or `all_on` reading under the owner's helper word. `edit` a local group's name, room, members (`add`,
  `remove`) or reading. `remove` a local group no enabled rule or scene uses.
- The preview lists the members the change touches first (up to 48, the rest counted) with what Home does with each
  before and after, the writes gained and lost, the helper (`unchanged`, `installed`, `updated`, `removed`), and every
  rule it touches (up to 16): `held` when the rule writes through the group and would reach a new member, `narrowed`
  when it loses members, `reads_changed` when it reads the redefined helper. No change lets a rule write more by
  itself: a held rule writes nothing new until a person checks it (`rules.check`) and switches it off and on
  (`rules.switch`). `groupPreviewHolds` is the schema's own check of all this.
- The token holds for five minutes, once, for that owner, change, revision, and the group's exact version and
  membership. `confirm` names the token and a request id.
- The Home box checks a preview in the order `groupPreviewCheck` gives: `stale`, `unreadable` (approvals only),
  `unknown_ref`, `stale` version, `nothing_to_review`, `not_local`, `in_use`, then for members `unknown_ref`,
  `not_writable`, `already_member`, `not_member`, `empty`, `full`, `no_reading`, `in_use` for a reading rules read,
  `name_taken`, `word_taken` and `full` for a box with 64 local groups.
- It checks a confirmation in the order `groupConfirmCheck` gives: the same request again is answered as the first
  time (`again`, with the group as it is now); another token with that request id is `request_reused`; a used, foreign
  or unknown token `unknown_confirm`; a late one `expired`; a changed revision `stale`; and a group whose version,
  members, rooms or writes differ from what the preview was bound to `stale`. The app reads again and the owner
  previews again; nothing is sent again by itself. `groupsConfirmInput` gives the confirmation to send while a held
  preview holds, to its own Home box only.

## Controlling a group

From 2.29 the owner previews and runs one of a group's actions, and turns it into ordinary steps for a rule, through
`groups.actions` ([Home API 2.29](home-group-actions.md)); `groups` itself is unchanged.

## Older apps and Home boxes

Below 2.26 the call is unknown on either side, and older answers are unchanged. An older app keeps showing Bring in's
preview and the migration views; an older Home box keeps every write through a group or area as Bring in expanded it.
