# Home API 2.29: group actions and more kinds of helper

Two calls in `@whombat/home-api/v2`, with examples beside them:

- `groups.actions` (`v2/group-actions.ts`, examples in `v2/group-actions-examples.ts`): the owner's alone, reads
  included, in their own session on the home network or the box's own Link (`groupActionsRouteAllowed`, the routes of
  `groups`).
- `rules.helpers` (`v2/rules-helpers.ts`, examples in `v2/rules-helpers-examples.ts`): owners' and admins', on the
  routes of the routine workshop (`rulesHelpersRouteAllowed`).

A linked Whombat's screen or assistant never asks either. Below 2.29 both are `unknown_call` and no older answer
changes. Refusals are answers of the calls, so 2.29 adds no error code and no live message: changes reach people as
`changed` with `devices` and `rules`, and each member's own control messages.

## Group actions

### Preview

`preview` names the revision and the group's version the owner saw, and one of the group's actions with its exact value
(`GroupActionSet`): `power` true or false, `brightness`, `position` or `speed` from 0 to 100, `stop`, a `setpoint` in °C
or a charging `current` in A. Nothing else rides along.

The answer lists every member the command writes (up to 32) and up to 48 it leaves out, the rest counted:

- A write names the group's member, the value written for that action (the member's 2.13 target's own value, so a
  light's brightness goes to its brightness value), exactly what is sent, whether an inverting alias flips it, and what
  that value reads now. Presence is never shown.
- A member left out says why: `left` the group, `no_value`, `pending` (no owner reviewed it for the group), `reads`
  only, a writer `tie`, `no_action` of that kind, its device swapped and waiting (`target_changed`), `not_writable`
  now, `inverted` for an action other than on or off, `out_of_range` of its own range, reached `twice` (written once),
  or members that `contradicts` each other on one value (neither written).

`planGroupAction` is how both the Home box and the apps work this out from the members as the box holds them. A member
that joins a group writes nothing until an owner approved it in `groups`; a member that leaves stops at once.

The Home box checks a preview in the order `groupActionCheck` gives: `stale` revision, `unknown_ref`, `stale` version,
`not_written` (a group gone from its source or under an unreadable review record), `paused`, `nothing` to write, and
`too_many` over 32 writes.

### Run, once

The token holds for two minutes, once, for that owner, revision, group version, action, value and the exact writes in
order (`groupActionBound`). `run` names it and a request id of 8 to 56 characters. The Home box checks it as
`groupActionRunCheck` says: the same request again is answered as the first time (`again`) and sends nothing; another
token with that request id is `request_reused`; a used, foreign or unknown token `unknown_confirm`; a late one
`expired`; a changed revision or writes that differ from the bound ones `stale`; control paused since `paused`. Then
each write goes, in order, as the app's own `control` with its own request id (`groupActionMemberRequest`: the run's
and `-m<place>`), through every check a tap has. A member the gate refuses is reported and the others still go.

The answer (`ran`) gives each member's outcome in the preview's order: `confirmed`, `on_its_way`, `not_confirmed` (sent,
never reported back), or `failed` with a fixed code (`paused`, `out_of_range`, `not_controllable`, `unreachable`,
`busy`, `not_found`, `not_allowed`, `other`; `groupActionOutcomeOf` maps a control error). `result` reads a run of the
last ten minutes again, with each member's state now, which may also be `overridden` by something else.
`groupActionRunInput` gives the run to send for a held preview: to its own box only, for the group and the exact value
the owner sees, while it holds.

### A group as ordinary steps

`expand` turns an action into ordinary `set` steps, one per member it writes now, for a rule with `slots` steps free;
more writes than that are `no_room`, never cut. The owner puts them in a rule or a workshop template, which is saved off
and checked as ever. The steps name each member, so they never reach one that joins later: membership is what the owner
reviewed. `drift` compares such steps with the group now (`member`, `left`, `not_allowed`, `not_member`, and how many
members the group writes that the steps don't reach); it changes nothing, and a person expands again to follow the
group.

## Counters, numbers without a unit and imported helpers

- A counter (`CounterSpec`) is a whole number from `min` to `max` within a million either way, stepped by `step` and
  stopping at either end (`counterAfter`), reset to `initial`, or set; `restore` keeps its count across a restart. A
  number helper may have no unit (`unit: null`). They read `count` and `amount`, never 2.21's `number`.
- `rules.helpers` lists, saves, sets and removes helpers of every kind (`helpers`, `helper.save`, `helper.set`,
  `helper.remove`), with 2.21's revisions, refusals and undo tickets (`rules.workshop`'s `undo`).
- 2.21's `rules.workshop` never carries the new kinds, to any app: its pages leave them out (`workshopHelperRow`);
  saving there with such a word is `conflict`, setting or removing one there `not_found`. Older calls never carry
  their readings: where a reading may be absent it is, and an entry that must carry one is left out. The Home box keeps
  these helpers apart from 2.21's, so a Home box that goes back to an older version keeps its own helpers.
- `imported` pages (up to 50) what the last Bring in did with each helper it found, those that need a person first:
  `installed`, `updated`, `unchanged`, kept `with_rules`, `kept_owner_edit`, `kept_live`, `word_taken` or `refused`;
  whether the imported rules may use it (a kept helper they can't use is a conflict); a fixed code for a refusal and for
  what still keeps its rules from taking over; the rules that use it and the drafts left behind. A row carries the Home
  box's own reference (`ih_…`), a name and Home's helper word, never a Home Assistant id, a text helper's texts, a time
  zone or the words Bring in wrote down. While the record can't be read the page lists and counts nothing.

## Older apps and Home boxes

Below 2.29 both calls are unknown on either side, and older answers are unchanged. An older app keeps the groups page as
2.26 shows it and the workshop as 2.21 shows it; an older Home box never offers a group command, a counter or a number
without a unit.
