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

- `import.preview` from `{kind: 'zip', …, combineLive: true}` reads the zip of Home Assistant's folder (from the
  person's Whombat over SSH, `ha-files.ts`) and the Home box's own connection, and makes one preview of both: the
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

- Connect tests each Home Assistant the person's Whombats reach (`ha.candidates`) and chooses the only one that works;
  an address and an administrator's token is the fallback, the same `homeAssistant.set`.
- Bring in is one page from `import.preview`, with Home Assistant's folder (`combineLive`) whenever a Whombat reaches
  it, else the connection alone. A preview that went stale is read again quietly and shown before `import.commit`; there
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
