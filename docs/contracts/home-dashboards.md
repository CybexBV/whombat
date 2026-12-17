# Home API dashboards · 2.14 to 2.16 and 2.38

The contract lives in `@whombat/home-api/v2`: `v2/dashboards.ts`, `v2/move-ai.ts` and `v2/rule-checks.ts`, with an
example of every call, error and live message in their `*-examples.ts`; 2.15 is `v2/dashboard-pages.ts`, and 2.16 is
`v2/personal-dashboards.ts`, `v2/dashboard-lights.ts` and `v2/move-ai-outcomes.ts`. It runs on the existing Home
session. As with [2.13](home-targets.md), agree on the lower minor and use `readCall`, `askerRefusal`, the call's own
schemas, `answerForMinor`, `liveForMinor` and, for a refusal, `errorForMinor`. Below 2.14 an app sees exactly 2.13;
below 2.15, exactly 2.14; below 2.16, exactly 2.15.

## Widgets in 2.38

The optional `showWhen` on any section is `lights_on`, `playing`, `contact` or `health`. Without it the section
always shows. The editor keeps every section visible. A condition hides a section only on a definite negative.
The contact condition uses the Open now selections on the page. A missing or stale observation cannot establish
that all the contacts are closed.

| Section | Saved references |
| --- | --- |
| `open_now` | `contacts` holds 1–24 distinct open/closed readings. |
| `compare` | `values` holds 2–4 distinct numbers with one unit. |
| `gauge` | One numeric `value`, with finite `min` below `max`. |
| `air` | `temperature` in °C, `humidity` in % and optional `fan`. |
| `colour_light` | A light's switch or brightness as `light`. |
| `favourites`, `health`, `media`, `camera`, `activity`, `holds`, `weather`, `garden`, `alarm`, `usage` | The kind alone. The viewer's session supplies the data. |

All these sections can have a title. Value references count against the existing page budgets. The answer's
values can include `observed` (when Home last heard the value) and `fresh`. A weather page can include
`forecast`, null if unavailable. Its source is at most 80 characters, `updated` is an ISO timestamp, and one
to six hourly entries each give `at`, `temperature` in °C, `rain` as a probability in percent and `sky`.
The operator grants a separate local forecast for residents. The presence of a workflow feed grants nothing.

Below 2.38 the box omits these answer fields and filters incompatible move proposals. A dashboard using
a new kind or a condition remains in the list. Opening it or replacing it returns `unsupported_version`.
An older session cannot submit a layout it cannot represent. Layouts contain no pictures, grants, actions,
personal favourites or copies of a device's readings.

## Dashboards

- A dashboard (`hb_…`) is pages (1 to 40, up to 5 in the bar) of sections of 30 kinds. Sections name Home's own
  values, rooms, scenes and the dashboard's own pages, never Home Assistant's entities or any code.
- The Home box keeps up to 16 shared dashboards (`HOME_DASHBOARDS_MAX`) and up to 8 personal ones for each person
  (`HOME_PERSONAL_DASHBOARDS_MAX`). `dashboards` lists every one this person may see, up to 24
  (`HOME_DASHBOARDS_LIST_MAX`), and their own start. `dashboard` answers the dashboard with its values, rooms, lights
  on now and scenes resolved, and `missing` for references that are gone (the apps skip those). Readings then follow
  the live readings the app already gets. `dashboardRefs` counts what a dashboard names.
- From 2.16 each light a page's `lights` sections name is one row of `lights`, with whether it is switched here
  (`control`) and its level (`level`: the value, its percent now and whether it is set here; null for a light that
  only switches). `values` hold only what the page names outside its `lights` sections. After the named lights,
  `lights` lists those of the rooms the page shows, of the floors its chips name and, with `all_lights`, of the whole
  home, on first, while the answer fits, up to 96. The apps find a light by the exact switch or level its row names.
  Below 2.16 a light's switch brings its dimmer as a value and the other way round, without saying which goes with
  which: the apps take them as one light only on a device that shows the answer one light of one channel.
- From 2.16 an “All off” chip (`{kind: 'lights_off', where?: {floor} | {room}}`) stands for the lights of the whole
  home, or of the floor or room it names. The apps show it while any light there is on; a tap asks first, saying how
  many are on in that whole place (without a number while the apps don't know the home's), then calls `lights.off`
  (`dashboardLightsOffWhere`). The answer carries what it needs: a room in
  `rooms`, a floor in `floors` (its rooms and lights on now; up to 8 floors on a page), the whole home from the
  overview's lights tile. A floor that is gone is `missing`.
- From 2.15 `dashboard` takes `{id, page}` and answers the whole dashboard unresolved (every page and section) with
  what that one page names resolved (`dashboardPageRefs`: its values, scenes and items, and its own rooms, its tiles'
  and those of the pages it opens), and `page` says which page that is. Without `page`, or for a key the dashboard
  doesn't have, it is the first page. An app reads a page when it opens it, keeps the pages it read, and reads them
  again on `changed: dashboards`.
- Limits: a dashboard within 2.14's limits on a whole dashboard (`dashboardFitsWhole`: 32 pages, 64 sections, 128
  items, 80 values, 24 rooms, 24 scenes, 48 lights in a `lights` section) is always valid. A larger one keeps each
  page to 128 items, 64 values besides its lights, 96 lights in its `lights` sections together, 24 rooms and 24
  scenes (`DASHBOARD_PAGE_*`) and its pages to 25,000 bytes of JSON together (`DASHBOARD_PAGES_MAX_BYTES`). Within
  2.15's limits (a `lights` section's lights counted among the 64 values, 48 to a section), with ids and names longer
  than most, the structure (24,770 bytes) and the largest page's answer make 57,613 bytes, under the 60,000 of
  `HOME_MESSAGE_MAX_BYTES`; a house of 30 pages and 263 values takes 22,750 bytes of pages. A page of 96 lights, each
  with its level, beside 24 rooms, 24 scenes, 8 values and 8 floors makes 57,336 bytes with the largest structure.
  Past 2.15's limits a page can't fit at every limit at once, so the save's `too_big` check below decides.
- An app at 2.14 opens a dashboard whole, as before: the Home box answers it every page resolved, or `too_big` for a
  dashboard past 2.14's whole limits. It saves only within those limits (`readCall` answers `invalid_input` past
  them), sees at most 32 pages in a summary, and doesn't see a dashboard the AI move suggests past them
  (`answerForMinor`). Bring in for it stays within 2.14's limits and lists the rest as `too_many`.
- An app at 2.15 hears dashboards as 2.15 said them. Its list holds 16: its own personal ones and its start stay, and
  the last shared ones are left out. It never hears an “All off” chip (a chips section left without one drops out),
  a row's `control` or `level`, `floors` or a missing floor, and at most 48 lights. It opens a dashboard only while
  that keeps within 2.15's rules once its chips are left out (`dashboardFitsBefore216`), resolved as 2.15 resolved
  it, else `too_big`. It saves within 2.15's rules (`readCall` answers `invalid_input` past them), Bring in for it
  stays within them and lists the rest as `too_many`, and replacing a
  dashboard that holds what 2.15 can't say answers `unsupported_version` (`dashboardSaveRefusalForMinor`), so its app
  says to update instead of saving without what it never saw. It doesn't see an AI suggestion past those rules.
- `dashboards.save` creates (no id) or replaces a whole dashboard. Pass the `revision` the person edited; a newer
  one answers `conflict` with the current revision, and the app reopens it. A member saves only their own personal
  dashboards (`dashboardsSaveNeed`); shared ones need an admin. Unknown references are `not_found`, too many
  `invalid_input` or, when a page's answer wouldn't fit one message (to an app at 2.15 too, with the lights' other
  halves), `too_big`.
- `ha.dashboards` and `dashboards.bringIn` are the owner's and admins': Home reads one Home Assistant dashboard,
  translates it by fixed rules, saves it and says in `notCopied` what it left out and why. The apps no longer offer
  them (HOM-287): Home's dashboards are its own, and an old link to Bring in a dashboard opens Manage dashboards.
- Live: `changed` with `dashboards`.

## How the apps draw a dashboard

- The apps draw every dashboard in Whombat Home's own look (HOM-287, `docs/design-handoff/home-dashboards/`), as
  Home's Rooms and room pages are drawn: the dashboard's name is the title, and a `greeting` section is the quiet
  line under it (the date, outside and wind, and the mode as a button), never a greeting phrase. The pages with
  `bar` are tabs: underlined at desktop width, a segmented row on a phone, with a page of lights carrying how many
  are on. Every other page opens pushed, with Back to the first page.
- Section titles are drawn as written, in sentence case. Chips are a band of Home's tiles, each All off an outline
  button above them; rooms are Home's room cards (the name, the temperature and up to five of Rooms' facts) or rows;
  people are compact rows; the other kinds are a room page's cards of rows, each with its value and its control.
  A light that is on shows only in the chart orange; there is no glow, gradient or colour per page.
- A page's `accent`, `icon` and `subtitle` stay stored and are saved as they came, but aren't drawn, and the editors
  no longer offer them.
- A light named by a placeholder an earlier copy from Home Assistant left (`move-<hex>`) counts as missing and isn't
  drawn. The apps ask no “more familiar” question on a dashboard.

## The AI move

- `move.ai` says whether a run may start, what goes to the AI and what never does, the run with its fixed step and
  counts, and the last problem. The apps show only these, never text the AI wrote.
- `move.ai.start` needs the parts and `consent: true` after the person saw the disclosure. `move.ai.cancel` stops the
  named run (`canCancel` says who may).
- `move.ai.proposals` pages the run's suggestions (`answer`, `dashboard`, `rule`, `stays`), each with 1 to 8 pieces
  of evidence, a confidence and its payload. `counts.safe` is what Accept all would take now.
- `move.ai.decide` accepts and declines by id, and `acceptAllSafe` adds every suggestion `proposalSafeForBulk` takes.
  Safety suggestions are the owner's, accepted on a call of their own. Each applies on its own or goes `stale`; a
  rule is saved off. From 2.16 the answer gives the dashboard each applied dashboard suggestion saved (`dashboards`,
  while the person may open it), and lists in `safety` each suggestion the call named or took for Accept all that is
  a safety item now and that this call may not accept; those stay proposed. Nothing is decided when one named in
  `accept` was a safety item from the start; otherwise the rest is. Below 2.16 the call fails instead, `not_allowed`
  (`owner`) to an admin and `invalid_input` at `accept` to the owner (`moveAiDecideRefusalForMinor`).
- Live: `move_ai` with the run's step and state, and `changed` with `move_ai`.

## Rule checks

- From 2.14 a rule row may carry `editable`, `check` and `group`. `rules.check` lists the latest comparisons
  between what Home would have done and what Home Assistant did.
- `rules.switch` on a rule whose check hasn't matched answers `check_needed`; the owner may pass `anyway: true`
  (`rulesSwitchNeed`). Saving a rule with `editable: false` answers `rule_not_editable`.
