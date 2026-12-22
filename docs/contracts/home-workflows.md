# Home API 2.33: Home workflows

Home API 2.33 lets people set up, review, repair and control the Home box's own climate, water and charging workflows
from the apps, without Home Assistant. Every workflow rehearses on simulated equipment until a release of the Home box
allows more and the owner goes live (“Real equipment” below); nothing here moves money. The code is in
`@whombat/home-api/v2`, with examples beside it:

- The shared words: setup states, issues, gaps and their repairs, input freshness and feed grants, live effects
  (`v2/workflows.ts`).
- Each family's setup items and status rows (`v2/workflows-climate.ts`, `v2/workflows-water.ts`,
  `v2/workflows-charging.ts`).
- `workflows` (`v2/workflows-status.ts`), `workflows.setup` (`v2/workflows-setup.ts`), `workflows.control` and
  `workflows.grants` (`v2/workflows-controls.ts`), `workflows.payments` (`v2/workflows-payments.ts`).
- Roles, routes and what an app offers (`v2/workflows-calls.ts`), and examples in a made-up home
  (`v2/workflows-examples.ts`).
- From 2.43, a water zone whose feedback is a flow switch and what an older app may do with it
  (`v2/workflows-water-flow.ts`, “Flow switches” below).
- From 2.57 climate and from 2.58 water made ready for real equipment (`v2/workflows-climate-ready.ts`,
  `v2/workflows-water-ready.ts`, `v2/workflows-live.ts`, `v2/workflows-checks.ts`, “Real equipment” below).

Refusals are answers of the calls, so 2.33 adds no error code and no live message. Below 2.33 the five calls are
`unknown_call`. No call carries a secret, an address, a payment detail, the Home box's own text or a free document.

## Who may ask what

| Call | Who | Routes | Changes |
|---|---|---|---|
| `workflows` | everyone on the box | any of their own session | nothing |
| `workflows.setup` | the owner | home network, own Link | devices |
| `workflows.control` | by control, below | home network, own Link; `water.stop_all` any | devices |
| `workflows.grants` | the owner | home network, own Link | people |
| `workflows.payments` | the owner | home network, own Link | home records |
| `workflows.candidates` (2.57) | the owner | home network, own Link | nothing |
| `workflows.checks` (2.57) | `list` everyone, the rest admins | `list` any, the rest home network, own Link | home records |
| `workflows.live` (2.57) | `read` everyone, `rehearse` admins, `go_live` the owner | `read` any, the rest home network, own Link | devices |

A linked Whombat's screen or assistant asks none of them. A call by a route not listed is answered `refused` with
`route`, and nothing changes. `workflowRouteAllowed` and `workflowsView` say the same for apps.

## Status

`workflows` names a family (`climate`, `water`, `charging`) and one part, and answers one page (64 rows, `after` and
`next`) within the Home answer limit.

- `summary`: the setup state (`none`, `off`, `on`, `invalid`, `unreadable`), the saved setup's digest, that effects are
  simulated and what is outstanding before live effects (`independent_safety_review`, `physical_validation`; from 2.57 a
  released box lists none, and says `real` once its owner went live), the last step, each feed the family reads (weather, or a tariff for charging) with whether it is
  granted to that family and fresh, counts, the first 8 gaps, and `controlItems`: every configured item a grant can
  open, idle or not, with what the asker holds of it now (Grants, below).
- `gaps`: every gap, each with its fixed repair and who makes it (`WORKFLOW_GAP_REPAIR`). While something is outstanding, `live_blocked` is
  one of them, repaired only by a reviewed code change (`code_release`, nobody in an app). An input feed not granted is the
  operator's repair at the box's console (`grant_input`).
- `inputs`: every input with its freshness (`fresh`, `stale`, `missing`, `future`, `wrong_kind`, `contradictory`,
  `not_granted`). A reading comes only while fresh, and never a presence reading.
- `interlocks`, `holds`, `rehearsal`: each interlock clear, active or failing safe; every override, hold, pause,
  change by hand or takeover and until when; what a step would have sent on simulated equipment, or what the gate
  refused.
- The family's own: climate `zones` and `equipment`; water `queue`, `runs`, `faults` and `history`; charging
  `chargers` and `supplies`.

## Setting up

The owner edits a draft the Home box holds, one typed item at a time, so no request carries a whole setup.

1. `open` starts a draft from the saved setup or empty. `put` adds or replaces one item of a section; `remove` takes one
   out; each names the draft version it saw. `read` pages a section (32 items a page). Items are bounded as the Home
   box's own checks bound them (`CLIMATE_SETUP_LIMITS`, `WATER_SETUP_LIMITS`, `CHARGING_SETUP_LIMITS`).
2. `preview` is the dry run. It checks the whole draft against this box and lists every issue by path and fixed code,
   the outputs it would write and what measures each, and what a step would decide now on simulated equipment. It
   changes and sends nothing. Without blocking issues it gives a token for 5 minutes, for that owner, revision, draft
   version and digest.
3. `save` names the token and a request id. The Home box checks again and saves the setup switched off, whatever was
   on before, with an undo ticket for 30 minutes. The same request again is answered as the first time.
4. `enable` names the saved digest the owner reviewed. Switched on, the workflow rehearses on simulated equipment.
5. `undo` puts back what the save replaced, switched off, only for the owner who saved, while nothing changed and the
   setup is still off. It sends nothing. `discard` throws the draft away.

There is no field or action for live effects: a charger's `effects` is always `simulated` and water's settings have no
mode. `workflowSaveCheck`, `workflowEnableCheck` and `workflowUndoCheck` give the Home box's order of checks;
`workflowSaveInput` gives an app's save for a preview it holds.

| Refusal | Meaning |
|---|---|
| `route` | Not on the home network or the box's own Link. |
| `stale` | The revision or draft changed since. |
| `no_draft`, `full`, `unknown_item` | No draft open, a section full, an item the draft hasn't. |
| `unreadable` | The saved setup can't be read to start from. |
| `blocking` | The preview has blocking issues. |
| `expired`, `unknown_confirm`, `request_reused` | A token past its time, not this owner's or used, or a request id used for another. |
| `not_saved`, `review_changed`, `invalid` | Nothing saved, another digest saved than reviewed, or the box's checks fail now. |
| `unknown_undo`, `switched_on`, `changed_since` | An undo not this owner's or past its time, a setup on since, or a change since. |

## Controls

Each control names a request id and, except stopping, the revision it saw. The Home box takes the asker from the
session. The same control from the same person again is answered as the first time; another control with that id is
`request_reused` (`workflowRequestCheck`, `workflowControlBound`).

| Control | Least role | A member with a grant |
|---|---|---|
| `climate.override` (one piece of equipment, up to a day; `null` ends it) | admin | `override` of that equipment |
| `climate.switch_off` | admin | no |
| `water.run` (one zone, 30 seconds to 2 hours) | admin | `run` of that zone |
| `water.hold` (a zone, a supply or the system, up to a week) | admin | `hold` of that zone |
| `water.release`, `water.clear_fault` | admin | no |
| `water.stop_all` | everyone, by any route | — |
| `water.switch_off`, `charging.switch_off` | owner | no |
| `charging.override` (`pause` or `charge_now`, up to a day; `null` ends it) | admin | that operation of that charger; either ends it |
| `charging.resume` | admin | no |

No control lifts an interlock, a hard limit or the live block, names a value or a command, or touches a payment
request. Refusals: `route`, `no_grant`, `not_set_up`, `off`, `unknown_item`, `stale`, `request_reused`,
`invalid_time`, `over_limit`, `already_queued`, `queue_full`, `fault`, `not_yielded`. `workflowControlRefusal` turns
the runtimes' own reasons into these; anything else is `stale`.

## Grants

The owner gives a member one item's operations (climate `override`; water `run`, `hold`; charging `pause`,
`charge_now`) for 1 to 90 days. The input names the person, never a role: the Home box records the member's role from
its own people list. A grant opens a control only while both roles are `member` and it hasn't ended
(`workflowGrantOpens`); any role change voids it and leaving removes it. Owners and admins have these controls by role,
so they get no grants. Every change names the revision seen. Refusals: `route`, `stale`, `unknown_person`,
`not_member`, `unknown_item`, `too_many` (128), `unknown_grant`.

Only the owner reads the grants. Everyone else learns their own from the summary's `controlItems`: each configured
item a grant can open (climate's equipment, at most 48; water's zones with their saved names, at most 24; charging's
chargers, at most 8; only water's have names), each id once, with `mine`: the asker's own grant (its operations, from
and until) only while it opens a control at the summary's `checked`, else null, and always null for owners and admins.
It never carries a grant's id, who gave it, or anyone else's grant. A setup that isn't there or can't be read lists no
items. Saving or undoing a setup voids the family's grants, so an item replaced under the same id inherits none.

An app offers a member an item's control only when `mine` opens that operation now, by the app's clock too, and only
on the home network or the box's own Link: `run` or `hold` of that zone, `override` of that equipment (and handing it
back), `pause` or `charge_now` of that charger, and ending either with either. Handing a charger back, a hold of a
supply or the whole system, releasing, clearing and switching off stay their roles'. Without `controlItems` (a Home box
that doesn't list them) a member gets no item's controls; stopping all watering stays everyone's, by any route.
`controlItems` is optional, so it adds no minor.

## Payment requests

The Home box writes one request per closed, measured charging session: the energy from the charger's own counter times
the price the owner set, in whole minor units. A session it couldn't measure gets a `withheld` request with no energy
and no amount. Home has no payment connection (`connection: 'none'`). The owner marks a request
`settled_outside_home` or `cancelled`; a withheld one can only be cancelled (`paymentCloseCheck`). Closing sends
nothing anywhere. Refusals: `route`, `stale`, `unknown_request`, `already_closed`, `withheld`, `ledger_unreadable`.

## Flow switches (2.43)

From Home API 2.43 (`HOME_WATER_FLOW_MINOR`) a water zone's own feedback says what it measures. Left out, it is the
valve's position, as before. `feedback.measures: 'flow'` says it is a flow switch, which sees water only once it flows.
2.43 adds no call, error code or live message; it adds this one optional word to a zone's `feedback`.

- Only `flow` is written. A position is said by leaving `measures` out, so a setup that never names it keeps its digest
  (`measures: 'position'` is refused).
- On a supply with a pump, the Home box proves the opening by the valve's own reading, then starts the pump and counts
  the run only once the pump and the flow switch confirm it. No water in time latches the zone (`feedback_lost`). A stop
  needs the flow switch and the valve's own reading off. On mains water a flow switch shows water as the valve opens,
  so it proves the start as a position does.
- Interlocks, hard limits, measured stops and the live block are the same either way. Every run still rehearses on
  simulated equipment, and the choice adds no grant or permission.

An app offers the choice in the zone's feedback, each option with a line on what Home does with it
(`WATER_ZONE_MEASURES`; `homeWorkflowFields` with the box's minor in `@whombat/client`).

### Older apps

An app below 2.43 would show a flow switch as a position switch and could save it back as one, which never proves a
start with a pump. So it may not edit a water setup that holds one:

- It can't send `measures` (`waterFlowInputAt`): `readCall` answers `invalid_input` at `put.item.feedback.measures`.
- While the saved water setup holds a zone measured by flow, it may only `discard` its draft. While only the draft
  does, it may also `open` a new draft in its place, `enable` and `undo`. Everything else is `unsupported_version`,
  Whombat to update (`waterFlowSetupRefusal`, with `waterItemsUseFlow` of the saved setup and of the draft).
- No `read` page that holds such a zone reaches it (`waterFlowAnswerRefusal`, the last check of an answer).
- Status, inputs, controls, grants and stopping all watering carry no `measures` and work as before.

An app at 2.43 talking to an older Home box offers no choice and edits no zone that holds the word
(`homeWorkflowItemEditable`).

## Real equipment (2.57, 2.58)

What a home that heats, cools or waters for real needs, on top of the calls above. Water uses the same three calls from
2.58.

- **Choosing instead of typing.** `workflows.candidates` lists what each value on the box could be in a setup (a valve, a
  source, a room's temperature), and `open` takes `found`: a draft of the rooms, valves and sensors the box knows. It
  fills in no limit it can't read and decides nothing.
- **Climate.** A circuit may heat and cool the same floor with a changeover in a fixed order (source off, run-on, valves
  closed, wait, new mode). Set temperatures come from the room's thermostat or a schedule. New status parts: `circuits`,
  `comfort`, `owners` (who writes each valve) and `compare` (how often a rehearsal agrees with what happened). New
  controls: `climate.target` (everyone, any route, at most a day) and `climate.changeover` (admins).
- **Water.** A limit the valve keeps by itself, a main valve, a season and rain by amount; new parts `garden` and `plan`.
- **Checks** (`workflows.checks`). A person moves the equipment by hand, step by step; the box only watches and times.
  No step makes Home open, close or start anything. A pass is measured, bound to the setup's digest and the hardware, and
  no longer counts once either changes. Checks that need Home to send a start are only listed (`where: 'bench'`): they
  are made on instrumented equipment outside a household.
- **Going live** (`workflows.live`). `release.outstanding` is what the box's own code still asks. While it lists anything,
  `go_live` is refused `live_blocked`, whoever asks. A release alone switches nothing on: the owner goes live, for the
  digest they reviewed. A new setup, a restore or a new owner puts the home back in rehearsal, and `rehearse` always works.

No answer says that a review, a bench check or a release happened.

## Older apps

- Below 2.33 the five calls are `unknown_call`, and `workflowsView` offers nothing (`older`).
- An older Home box answers none of them, whatever the app's minor, so an app shows nothing it can't change.
- Below 2.43 an app can't edit a water setup that holds a flow switch (“Flow switches” above).
- Below 2.57 (climate) or 2.58 (water) the three calls are `unknown_call`. An app can't edit a setup that uses the new
  words, and hears `unsupported_version` for a family whose box was released, never a wrong `simulated`.
  `water.stop_all` works for every app that knows it.
