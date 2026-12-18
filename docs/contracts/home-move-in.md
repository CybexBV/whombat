# Home API 2.22: the familiar move-in

The contract lives in `@whombat/home-api/v2`: `v2/move-in.ts`, with examples of every call in
`v2/move-in-examples.ts`; 2.22's additions to older calls are in `v2/dashboards.ts` (`ha.dashboards`,
`dashboards.bringIn`), `v2/calls.ts` (`import.preview`'s `combineLive`) and `calls.ts` (the preview's `sources`). It
runs on the existing Home session. As with [2.14 to 2.16](home-dashboards.md), agree on the lower minor and use
`readCall`, `askerRefusal`, the call's own schemas and `answerForMinor`. Below 2.22 an app sees exactly 2.21. 2.22 adds
no error code and no live message: changes reach owners and admins as `changed` with `migration` (2.4's).

The aim: people keep what they know while Home takes over from Home Assistant, and see exactly what still needs Home
Assistant before they switch it off.

## Each person's start screen

- `ha.dashboards` answers `recommended` (null while the Home box knows nothing of it): `yours`, the Home Assistant
  dashboard the asker's own Home Assistant user opens first (by the Home Assistant person Bring in matched to them);
  `home`, the one Home Assistant opens first for everyone; `matched`, every one someone on the Home box opens first,
  each once and in path order. It never says whose. Each names a dashboard the answer lists; a page that isn't a
  dashboard (Energy, Map) is none. `files` says whether the choices came from Home Assistant's folder (everyone's) or only
  from the Home box's connection (Home Assistant's own and its user's).
- `recommended.copies` links a source path to its only visible, populated copy. The app can reuse that
  dashboard even after a rename. Duplicate titles never decide which dashboard opens. At 2.22, `broughtIn`
  only counts copies the person can still see.
- `dashboards.bringIn` takes `startFor`: `me` makes the copy the asker's start, as `dashboards.start.set` would;
  `matched` (a shared copy only, else `invalid_input`) makes it the start of everyone whose Home Assistant opens it
  first and who has chosen no start here, the asker among them. The answer's `start` is the asker's own start after the
  call; it never says whose else changed. At 2.22, omitting `startFor` leaves starts alone. Older apps keep their automatic selection for people without a start.
- Apps before 2.23's three-step move recreated the start screens in one pass: each `matched` path brought in as
  shared with `startFor: 'matched'`, then `yours` (personal or shared) with `startFor: 'me'` when it wasn't among them.
  The web's move from 2.23 copies no start screens (below).

## One Bring in from both sources

- `import.preview` from `{kind: 'zip', …, combineLive: true}` reads the zip of Home Assistant's folder (chosen on the
  device or read by the person's Whombat over SSH, `ha-files.ts`) and the Home box's own connection, and makes one preview of both: the
  connection's registries, states and automations, and the folder's YAML entities and start choices. Without a working
  connection that is `home_assistant` `not_connected`.
- The folder stays optional: `{kind: 'home_assistant'}` reads the connection alone, and a zip without `combineLive` the
  folder alone, as before.
- The preview's `sources` says what it read (`live`, `files`) and, with the folder, what it added that the connection
  doesn't show (`fromFiles.yamlEntities`, and `starts`: whether it found people's start choices).

## Where each thing stands: `migration.status`

- Owners and admins read it a page at a time: up to 50 rows (`MIGRATION_STATUS_PAGE_MAX`), fewer when more wouldn't
  fit one message, never fewer than 20 while more are left (`MIGRATION_STATUS_PAGE_MIN`); `next` reads on. Filter by
  `state` or `room`. Rows that need a look come first, then by room and name.
- A row is one thing of the house as Home Assistant knew it, by the Home box's own key (`mk_…`): made once, kept
  through Bring in again and when Home starts reaching the thing itself. It never names a Home Assistant entity id.
- Its `state`:
  - `native`: Home reaches it itself (its own driver or a connector). It keeps working without Home Assistant.
  - `connected`: Home saw it on the live import and can send an explicit tap through Home Assistant with compatibility on. It stops
    without Home Assistant.
  - `read_only`: Home knows it from the import and cannot control it from here (a sensor, a control
    compatibility doesn't do, a safety device). It stops without Home Assistant.
  - `attention`: Home can't use it yet (unavailable, nothing in Home stands for it, readings differ, a guess to check).
- Each row has 1 to 8 `reasons` (`MOVE_IN_REASONS`, for the apps' plain words), its Home device and values (`native`,
  the ids dashboards and routines name), its live `reading` and where it came from, its `controls` (power and
  brightness: by Home itself on a native value, or through Home Assistant with the key; `now` says whether a tap works
  now), its `verification` (reading against Home Assistant's, the last control confirmed or not), `withoutHomeAssistant`
  (`keeps_working`, `partly`, `stops`), what uses it (Home's routines, and the dashboards the asker may see), Bring
  in's open guesses about it, and a device found on the network that would let Home reach it itself (`replace`).
- `totals` are the whole house's whatever the filter: rows by state, what keeps working without Home Assistant,
  routines (`home + homeAssistant + stay = total`; `toCheck` of those Home Assistant still runs) and what is left to
  review (Bring in's guesses, the AI move's suggestions). `readiness.ready` is true only without `blockers`, each with
  its count: `not_brought_in`, `home_assistant_needed`, `attention`, `review_open`, `routines_in_home_assistant`,
  `routines_to_check`, `control_not_taken`. `broughtIn` says when the last Bring in was committed and what it read.
  An unreadable inventory blocks readiness with `not_brought_in` even if that date is still known.
- The rows are the evidence the assistant in the person's app explains decisions with, resolves gaps with (pointing at
  `import.review`, `discovery.add`, `rules.check`) and improves a brought-in dashboard with. No AI talks to the Home box
  for it, and nothing in a row is an instruction.
- Sizes: 50 rows as the examples have them make 28,660 bytes; the size test also keeps 20 rows with 80-character
  names of three-byte letters, long ids, 8 reasons, 4 native values, 2 dashboard references and both controls within
  the 60,000 bytes of `HOME_MESSAGE_MAX_BYTES`.

Home reads the last import and local evidence for this page. It never polls Home Assistant after Bring in. A missing
reading means the current state is unknown, even when the import saw a light on. A tap can supply evidence from the
response to that one command.

## Compatibility and its control

- `migration.compatibility` is the owner's: `{enabled}` switches it, and the answer (also in `migration.status`) says
  whether it is `enabled`, `available` now, `why` not (`not_brought_in`, `not_connected`, `unreachable`, `refused`,
  `paused`, `ended`), and
  who switched it last. It starts off.
- While it is on, Home may switch lights it can't reach itself through the Home box's own Home Assistant connection:
  power (on or off) and brightness (0 to 100 %), nothing else. Never a gate, door, lock, alarm or anything that opens or
  secures the home, whatever kind of switch it is. Shadow and every other pause stop compatibility commands. Each tap has one
  route. A failure never sends the command through another route.
- A general-purpose integration can present a relay as a light. For Shelly, ESPHome, ZHA, Matter and Z-Wave JS,
  Home requires dimming support. A light with on/off alone needs a model and a dedicated lighting integration
  (Hue, LIFX, WLED or Twinkly). All the other checks still apply.
- `migration.control` is the owner's: `{key, set: {control: 'power', on} | {control: 'brightness', percent},
  request}`. Strict: no entity, service or other field rides along. The request id works as `control`'s (the same one
  again is answered as the first time, `again: true`, and sends nothing). It answers `confirmed` (with the reading now),
  `unconfirmed` (sent, nothing reported back in time) or `refused` with why (`compatibility_off`, `unavailable`,
  `not_supported`, `native`, `safety`, `unknown_key`, `paused`, `home_assistant`), never an error for these.
- Dashboard taps: the owner's app asks `migration.status` with `values` (up to 50 native or dashboard value ids of the page, the
  owner's only, `migrationStatusNeed`) and routes each tap with `moveInTapRoute`: `control` on a native value Home
  switches itself, `migration.control` with the row's key, or nowhere (shown read only, with the row's reasons). A value
  no row names goes to Home only when it is a native value with a control.

When a light has no native value, its imported tile can name a dashboard-only reference in
`dashboardValues` (`move-<24 hex digits>.on` and optionally `.level`). The reference belongs to one physical identity.
It grants no control by itself. Treat it as unknown until the owner has a route from `migration.status`. Send only the
route's row key or native value. Never send a dashboard reference to `control` or include it in a group command.

## Replacing Home Assistant bit by bit

- A row's key and its native values stay the same when it moves from `connected` or `read_only` to `native` (after
  `discovery.add` of the device in `replace`, or a connector), so dashboards, favourites and routines keep working and
  only its `state`, `reasons`, `controls` and `withoutHomeAssistant` change.
- `totals.withoutHomeAssistant` and `readiness` show exactly what still stops without Home Assistant, until nothing
  does.

## Older apps

- `readCall` refuses `combineLive` and `startFor` below 2.22 (`invalid_input`); without them an older app reads as
  before.
- `answerForMinor` leaves out `recommended`, the preview's `sources` and Bring in's `start` below 2.22. The new calls
  are `unknown_call` below 2.22.

## The apps' move on Home API 2.23

The web and the phone app move a home over in the same three steps, Connect, Bring in and Take over
(`docs/design-handoff/home-migrate/`), with the same calls and words (`@whombat/client/home-box-app`'s `homeMove*`).
They need 2.23: below it the move says the Home box updates itself first and offers nothing else.

- Connect opens with the address and an administrator's token (`homeAssistant.set`). On request the website
  tests Home Assistants the person's Whombats reach (`ha.candidates`) and offers the working connections.
- Bring in shows one preview from `import.preview`. The app can include a configuration folder (`combineLive`)
  from a zip the person selects or from the Whombat they chose. Otherwise it reads the connection alone.
  A preview that went stale is read again quietly and shown before `import.commit`; there
  is no deadline. Home's guesses count as right, each with Change. The person's `favourites` are read before and after
  the commit for one line about them. Right after the commit the app sends `migration.set` `shadow` unless Take over
  has started, so Home only reads until Take over; the app never offers that pause as a choice.
- Take over sends `migration.set` `take_over` step by step: control (the owner's alone), each room group, then the
  energy manager. A failed step leaves the others as they are; `control_first` stops every later step and
  `rooms_first` keeps the energy manager waiting. The button then takes over the rest. Afterwards each room has Hand
  back, and Hand back everything (`hand_back` `everything`) asks once.
- What still needs Home Assistant lists what it still runs and what only it reaches, with Home's AI (`move.ai.*`) only
  where it is set up. Its Start over is `migration.clearImport` (below); on `hand_back` the app hands everything back
  first and asks for a new preview.
- Neither app's move calls `migration.compatibility` or `migration.control`.

## Clearing an import on Home API 2.23

Only the owner in a person session may call `migration.clearImport`. An empty input asks for counts of
devices, rooms, floors, dashboards, rules and scenes across the home. No names or private dashboard contents
are returned. Only `preview` carries a confirmation token. The apps show the consequences and require the
owner to acknowledge them before submitting `{ confirm }`. A token is single-use, valid for five minutes
on the same box for the same owner. Another preview replaces it. Expiry or a changed inventory requires
checking the counts again. Clients never confirm a new preview automatically.

The box returns `hand_back` while it holds control, `busy` during conflicting work, `in_use` for dependencies
in retained Home items, or `empty` when nothing was imported. None of these clears anything. On `cleared`
the import and move progress are gone, including edits to imported items, imported device history,
dashboard copies and their starts, reviews, AI move suggestions and temporary light permission. The box
keeps separate Home items, its Home Assistant connection, audit records and any pause. It sends nothing
to Home Assistant. The apps refresh Home data and return to the move's first step, Connect.

## The migration ledger on Home API 2.24

The contract is `migration.ledger` in `v2/migration-ledger.ts`, with examples in `v2/migration-ledger-examples.ts`.
Below 2.24 the call is `unknown_call`, and an app keeps showing `migration.status`. Owners and admins read it through
their own session by any route; `migrationLedgerView` says what an app shows. It answers a `summary`, pages of
`originals`, `groups` and `tasks`, and one `original`'s detail. The summary's `revision` changes with anything in the
ledger. A frozen baseline has a score; the score of the baseline before stays beside it.

Only the owner changes anything, on the home network or the box's own Link (`migrationLedgerRouteAllowed`). Each change
names the `revision` the owner saw and a `request` id:

- `essential.set` chooses which tasks are essential.
- `task.add` records an essential task Bring in couldn't find, such as a wall switch, an alert, a dashboard or a
  protection: a `name`, a `kind` and up to 16 `originals` it depends on (each once; none when the owner knows none).
  The Home box makes its reference. The task is always the owner's (`from: 'owner'`), essential and untested; no field
  can say otherwise, and `saved.task` is refused if it does. `essential.set` changes it later like any task. Bring in's
  own tasks say `from: 'import'`.
- `changes.accept` lets a changed source join the baseline and restarts that original's trials.

Once a baseline is frozen, each change starts the next baseline version. The Home box checks `task.add` in the order
`ledgerTaskAddCheck` gives. A request id that already made a change is answered as the first time (`again`) when it is
the same task at the same revision, so a lost answer can be asked again; any other use of that request id is
`request_reused`. Then the box checks for a ledger changed since (`stale`), an original it doesn't hold (`unknown_ref`)
and an owner who already added 100 tasks (`LEDGER_OWNER_TASKS_MAX`, `full`). A refusal changes nothing and carries only
why and the revision now. The app reads the ledger again and never sends a choice again by itself.

No change raises an original's stage, records a task's result, switches a rule, controls a device or hands control
over. An original counts as verified only with at least three pinned trials, all matched. A compatibility control
never shows as independent.

## Channels and local push setup on Home API 2.25

The contract is `devices.channels` in `v2/device-channels.ts` and `push.setup` in `v2/push-setup.ts`, with examples in
`v2/channel-setup-examples.ts`. Both are the owner's alone, reads included, in their own session on the home network or
the box's own Link (`channelSetupRouteAllowed`); a linked Whombat's screen or assistant never asks them. Below 2.25 they
are `unknown_call` and no older answer changes. Refusals are answers of the calls (`refused`, with why and the revision
now), so 2.25 adds no error code and no live message: changes reach the owner as `changed` with `devices`, `rules`,
`discovery` and `connectors`. `deviceChannelsView` and `pushSetupView` say what an app shows for one Home box.

### What stands behind each value: `devices.channels`

- `summary`, then pages of `channels` (up to 50, at least 20 while more are left; filter by writer state, device or
  `attention`), `ties` (up to 20, at least 12) and `approvals` (up to 32, at least 16), and one `channel`'s detail with its
  tie and the rules that write it.
- A row names the radio, the output and the gang by the Home box's own references (`pr_…`, `po_…`, a gang number of the
  device), never an address, a MAC, a node number, a topic or a bridge's resource. `identity.match` is `exact` or only
  `inferred`; a guess never writes. The terms a rule pins (direction, value type, unit, step, range, states, feedback)
  are listed; freshness (`available`, `stale`, `unknown`, `unavailable` and when the last reading came) never pins.
- `writer` says who writes it: this record (`writes`), nobody (`read_only`: it reads only, is a guess or sends nothing),
  a more native route (`secondary`: Zigbee, then Hue, then Matter, then a connector or a push device), or a `tie` of
  equal routes to one radio or of records claiming one gang, which nobody writes until the owner chooses (`chosen`,
  `not_chosen`). KNX group addresses and Modbus registers never tie.
- The owner's only change: `writer.preview` for a tie, with `choose` `{kind: 'confirm', device}` (one of its claimants)
  or `{kind: 'revoke'}` (when one is chosen), at the revision seen. The preview lists every value and gang before and
  after, and every enabled rule that writes them: `held` when it writes through the record that will write (it stays
  held until a person checks it and switches it off and on with `rules.switch`) and `refused` otherwise. Its token holds
  for five minutes, once, for that owner, change and revision. `writer.confirm` names the token and a request id.
  The Home box checks a preview in the order `writerPreviewCheck` gives and a confirmation in the order
  `setupConfirmCheck` gives: the same request again is answered as the first time (`again`); another token with that
  request id is `request_reused`; a used, foreign or unknown token `unknown_confirm`; a late one `expired`; a changed
  revision `stale`. The app reads again and the owner previews again; nothing is sent again by itself.
- `approvals` lists each enabled rule whose pin no longer holds, with each value, the scene it comes through and why
  (`device_removed`, `device_replaced`, `channel_changed`, `writer_changed`, `another_writer`, `writer_unconfirmed`), and
  up to three next steps that open existing calls (`choose_writer` first while its tie waits).

### Local MQTT and ESPHome: `push.setup`

- The box's operator provisions broker connections and ESPHome keys outside the app. The owner sees each by reference
  and the operator's name (`pc_…`, `pk_…`), never a socket, a path, an address, a login or a key. Nodes (`pn_…`) say
  whether their encrypted session is up and with which key.
- `candidates` are exactly what MQTT discovery or an encrypted node's entity list showed (`pd_…`): name, type, unit,
  whether it can be written, `status` (`ready`, `unsupported` with each field Home can't use, `ambiguous`, `native_route`,
  `unavailable`, `stale`, `added`, `changed`) and freshness; never a topic, unique id, object id, address or MAC.
  `endpoints` (`pe_…`) are what the owner added, with their Home device and values, write permission, status and the
  retained, stale, early or unreadable messages Home ignored this session.
- Capacity is each family's budget of endpoints (MQTT and ESPHome apart), ESPHome's budget of nodes and each node's
  budget of entities, as the Home box says them. `pushCapacityAfter` and `pushCapacityFits` work out a change.
- Changes go as `preview` then `confirm`, as above: `add` candidates read-only or with writes at Ask me (never allowed),
  `remove` endpoints, `key.set` (a node's first key, or another to rotate to; its endpoints wait for it, keeping their
  device, history and permissions), `key.revoke`, and `connection.revoke`. A preview gives the capacity after it and
  `fits`; one that doesn't fit has no token, so the owner can't save it and what is set up keeps working. The Home box
  checks a preview in the order `pushPreviewCheck` gives: `stale`, `unknown_ref`, then `already_added`, `unsupported`,
  `ambiguous`, `native_route`, `not_ready` for each candidate, or `same_key`, `key_in_use`, `not_ready`, or
  `nothing_to_revoke`.
- Commands to push devices are never queued, retried or replayed after a reconnect, and a retained or stale message is
  never a report.

The app keeps a preview's token for its own Home box and call only: `setupConfirmInput` gives the confirmation to send
while it holds, or nothing.

## Entity coverage and app sensors on Home API 2.27

The contracts are `migration.entities` in `v2/entity-coverage.ts` and `app.sensors` in `v2/app-sensors.ts`, with
examples in `v2/entity-coverage-examples.ts` and `v2/app-sensors-examples.ts`. Below 2.27 both are `unknown_call` and no
older answer changes; `migration.ledger` and `migration.status` stay as they are. A linked Whombat's screen or assistant
never asks them. Refusals are answers of the calls (`refused`), so 2.27 adds no error code and no live message.

### What each Home Assistant entry needs: `migration.entities`

- Owners and admins read the `summary` and the `queue` by any route. The Home box's own coverage service works them
  out; the call only carries them. Both are counts: the frozen baseline's `score` (with `earlier`, the baseline before,
  beside it), `current` (the entries as they are now, with how many changed or aren't in the baseline), seven `tracks`
  (essential, telemetry, settings, app sensors, templates, broker fields, cloud fields), `unsupported` and the queue's
  buckets. `unsupported` keeps hardware, accounts, field types and services only Home Assistant has apart, each by
  platform or field type and why (a unit, a device class, a domain, a helper). The queue puts essential dependencies
  first, then safety, then the routines still waiting, then what dashboards and independent routines use.
- An entry is independent only when every read, event, write and freshness check it needs passed against the Home
  box's own signed, version-bound independent observation. A compatibility control, a stale reading, an unavailable
  API or an empty widget earns nothing. Needed is `entityIndependentNeeded` (95%, rounded up). `entityPercentBp` gives
  a percentage only when the inventory and the baseline were read whole; the schemas refuse a percentage, a credit or a
  count that doesn't add up otherwise. `migrationEntitiesView` says what an app shows, and `percentBp` there is null
  until it is whole.
- Only the owner, on the home network or the box's own Link (`migrationEntitiesRouteAllowed`), reads `entries` (pages
  of up to 40, at least 12 while more are left; filter by stage, tier, track, family, gap, unsupported, changed or
  essential) and one `entry`'s detail. A row names the entry by the Home box's random reference (`ec_…`) and a name a
  person gave it, never a Home Assistant entity, unique or device id, an address, a topic, a formula or a raw unit.
- Only the owner moves the baseline: `baseline.preview` with `accept` `{kind: 'freeze'}` (the whole inventory) or
  `{kind: 'changes', entries}` (up to 32 changed entries, each at the version seen), at the revision seen. The preview
  says what the baseline gains, loses and restarts, and whether the inventory was whole; its token holds for five
  minutes, once, for that owner, change and revision. `baseline.confirm` names the token and a request id. The Home box
  checks a preview in the order `entityBaselinePreviewCheck` gives (`stale`, `no_inventory`, `empty`, `not_changed`,
  `no_baseline`, `unknown_ref`, `version_changed`) and a confirmation in the order `entityBaselineConfirmCheck` gives
  (the same request again is `again`; then `request_reused`, `unknown_confirm`, `expired`, `stale`).
  `entityBaselineConfirmInput` gives the confirmation to send while the app's preview holds, or nothing.
- No action records evidence, raises a stage, binds a value or hands control over. Changes reach owners and admins as
  `changed` with `migration`.

### A person's own phone: `app.sensors`

- Each person, in their own session, binds only the phone they ask from (a way in of kind `phone`; anything else is
  `not_phone`): `bind` with a request id, the `sensors` they pick (`battery_level`, `battery_charging`), the `audience`
  (`self` or `household`) and the term in `days` (1, 7, 30 or 90), all chosen explicitly. A binding names no person and
  no phone, so nobody binds for someone else and consent never carries to another phone. Binding again replaces that
  phone's binding with no readings. `appSensorBindCheck` gives the order.
- `report` comes only from the phone that made the binding (any other is `unknown_ref`), while it holds (`ended`), of the
  sensors it grants (`not_granted`). A reading from the future, older than 30 minutes, not newer than the one kept, or
  the same value within a minute is ignored (`appSensorReportCheck`, `appSensorReadingCheck`). `appSensorReportInput`
  builds what a phone sends.
- `mine` lists the person's own bindings, one per phone; `household` lists what people share with everyone, active
  bindings only, with no way in or binding reference. `revoke` ends one of the person's bindings at once
  (`appSensorRevokeCheck`). Revoking, the term running out, or removing the phone or the person clears its readings.
- No coordinates, zones, network names, addresses, carriers or names a phone makes up: the strict schemas refuse them.
  Presence stays `presence.report`'s, and rules don't read app sensors in 2.27. A binding made, replaced, revoked or
  ended reaches the person's own sessions as `changed` with `you`, and when shared, everyone as `changed` with `people`.
