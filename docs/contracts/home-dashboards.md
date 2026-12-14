# Home API 2.14 and 2.15

The contract lives in `@whombat/home-api/v2`: `v2/dashboards.ts`, `v2/move-ai.ts` and `v2/rule-checks.ts`, with an
example of every call, error and live message in their `*-examples.ts`; 2.15 is `v2/dashboard-pages.ts`. It runs on
the existing Home session. As with [2.13](home-targets.md), agree on the lower minor and use `readCall`,
`askerRefusal`, the call's own schemas, `answerForMinor`, `liveForMinor` and, for a refusal, `errorForMinor`. Below
2.14 an app sees exactly 2.13; below 2.15, exactly 2.14.

## Dashboards

- A dashboard (`hb_…`) is pages (1 to 40, up to 5 in the bar) of sections of 15 kinds. Sections name Home's own
  values, rooms, scenes and the dashboard's own pages, never Home Assistant's entities or any code.
- `dashboards` lists what this person may see and their own start. `dashboard` answers the dashboard with its
  values, rooms, lights on now and scenes resolved, and `missing` for references that are gone (the apps skip
  those). A light's switch brings its dimmer and the other way round. Readings then follow the live readings the app
  already gets. `dashboardRefs` counts what a dashboard names.
- From 2.15 `dashboard` takes `{id, page}` and answers the whole dashboard unresolved (every page and section) with
  what that one page names resolved (`dashboardPageRefs`: its values, scenes and items, and its own rooms, its tiles'
  and those of the pages it opens), and `page` says which page that is. Without `page`, or for a key the dashboard
  doesn't have, it is the first page. An app reads a page when it opens it, keeps the pages it read, and reads them
  again on `changed: dashboards`.
- Limits: a dashboard within 2.14's limits on a whole dashboard (`dashboardFitsWhole`: 32 pages, 64 sections, 128
  items, 80 values, 24 rooms, 24 scenes) is always valid. A larger one keeps each page to 128 items, 64 values, 24
  rooms and 24 scenes (`DASHBOARD_PAGE_*`; the answer lists up to 48 lights) and its pages to 25,000 bytes of JSON
  together (`DASHBOARD_PAGES_MAX_BYTES`). At those limits, with ids and names longer than most, the structure
  (24,770 bytes) and the largest page's answer (32,592 bytes) make 57,613 bytes, under the 60,000 of
  `HOME_MESSAGE_MAX_BYTES`; a house of 30 pages and 263 values takes 22,750 bytes of pages.
- An app at 2.14 opens a dashboard whole, as before: the Home box answers it every page resolved, or `too_big` for a
  dashboard past 2.14's whole limits. It saves only within those limits (`readCall` answers `invalid_input` past
  them), sees at most 32 pages in a summary, and doesn't see a dashboard the AI move suggests past them
  (`answerForMinor`). Bring in for it stays within 2.14's limits and lists the rest as `too_many`.
- `dashboards.save` creates (no id) or replaces a whole dashboard. Pass the `revision` the person edited; a newer
  one answers `conflict` with the current revision, and the app reopens it. A member saves only their own personal
  dashboards (`dashboardsSaveNeed`); shared ones need an admin. Unknown references are `not_found`, too many
  `invalid_input` or, when a page's answer still wouldn't fit one message with the lights' other halves, `too_big`.
- `ha.dashboards` and `dashboards.bringIn` are the owner's and admins': Home reads one Home Assistant dashboard,
  translates it by fixed rules, saves it and says in `notCopied` what it left out and why.
- Live: `changed` with `dashboards`.

## The AI move

- `move.ai` says whether a run may start, what goes to the AI and what never does, the run with its fixed step and
  counts, and the last problem. The apps show only these, never text the AI wrote.
- `move.ai.start` needs the parts and `consent: true` after the person saw the disclosure. `move.ai.cancel` stops the
  named run (`canCancel` says who may).
- `move.ai.proposals` pages the run's suggestions (`answer`, `dashboard`, `rule`, `stays`), each with 1 to 8 pieces
  of evidence, a confidence and its payload. `counts.safe` is what Accept all would take now.
- `move.ai.decide` accepts and declines by id, and `acceptAllSafe` adds every suggestion `proposalSafeForBulk` takes.
  Safety suggestions are the owner's. Each applies on its own or goes `stale`; a rule is saved off.
- Live: `move_ai` with the run's step and state, and `changed` with `move_ai`.

## Rule checks

- From 2.14 a rule row may carry `editable`, `check` and `group`. `rules.check` lists the latest comparisons
  between what Home would have done and what Home Assistant did.
- `rules.switch` on a rule whose check hasn't matched answers `check_needed`; the owner may pass `anyway: true`
  (`rulesSwitchNeed`). Saving a rule with `editable: false` answers `rule_not_editable`.
