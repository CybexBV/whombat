# Home API 2.14

The contract lives in `@whombat/home-api/v2`: `v2/dashboards.ts`, `v2/move-ai.ts` and `v2/rule-checks.ts`, with an
example of every call, error and live message in their `*-examples.ts`. It runs on the existing Home session. As
with [2.13](home-targets.md), agree on the lower minor and use `readCall`, `askerRefusal`, the call's own schemas,
`answerForMinor`, `liveForMinor` and, for a refusal, `errorForMinor`. Below 2.14 an app sees exactly 2.13.

## Dashboards

- A dashboard (`hb_…`) is pages (1 to 32, up to 5 in the bar) of sections of 15 kinds. Sections name Home's own
  values, rooms, scenes and the dashboard's own pages, never Home Assistant's entities or any code.
- `dashboards` lists what this person may see and their own start. `dashboard` answers the dashboard with its
  values, rooms, lights on now and scenes resolved, and `missing` for references that are gone (the apps skip
  those). A light's switch brings its dimmer and the other way round. Readings then follow the live readings the app
  already gets. The whole-dashboard caps (`DASHBOARD_SECTIONS_MAX`, `DASHBOARD_ITEMS_MAX`, `DASHBOARD_VALUES_MAX`, …)
  keep that answer within one message; `dashboardRefs` counts what a dashboard names.
- `dashboards.save` creates (no id) or replaces a whole dashboard. Pass the `revision` the person edited; a newer
  one answers `conflict` with the current revision, and the app reopens it. A member saves only their own personal
  dashboards (`dashboardsSaveNeed`); shared ones need an admin. Unknown references are `not_found`, too many `too_big`.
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
