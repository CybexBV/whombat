# Home API 2.32: seasonal lighting

Home API 2.32 lets a rule say seasonal lighting exactly: a season, a whole day, a light's fade and floor, and a
template's manual override. It adds one call, `rules.lighting`, that reads a rule as a lighting routine, compares two,
repairs one into a draft and says what Bring in did with Home Assistant's occupancy lights. The code is in
`@whombat/home-api/v2`:

- Seasons, whole days and light options on rules (`v2/light-steps.ts`, `RuleIf` and `RuleDo` in `v2/rules.ts`).
- The manual override of a workshop template (`TemplateHold`, `instantiate`'s `hold` in `v2/rules-workshop.ts`).
- `rules.lighting` (`v2/lighting.ts`).
- What an older app hears and may send (`v2/lighting-for-minor.ts`).
- Examples in a made-up home are in `v2/lighting-examples.ts`.

The decision is HOM-293 in `docs/decisions/home.md`. 2.32 extends existing rule parts instead of adding new kinds, so
an app that reads rules keeps reading them. It adds no error code and no live message. Refusals of `rules.lighting`
are its answers.

## Seasons and whole days

A rule's `time` condition may hold only in some months: `months`, January = 1, each once and in order, in the home's
own time. It works with any window: “after 17:00 from November to February” is
`{ if: 'time', from: '17:00', to: '23:00', months: [1, 2, 11, 12] }`.

A whole day is `from: '00:00'`, `to: '24:00'`. It needs `months` or `days`, or the condition would always hold, so
“from October to February” is one condition: `{ if: 'time', from: '00:00', to: '24:00', months: [1, 2, 10, 11, 12] }`.
`24:00` is only ever an end. This is the rule engine's own time condition, so a season brought in from Home Assistant
reads and edits the same as one a person made.

## Light options

A `set` step may carry:

- `transitionMs`: a fade in whole milliseconds, 0 to 3,600,000. Only with on or off, a level, a colour temperature or
  a colour.
- `minLevel`: a floor in whole percent. Only with a level, which is 0 (still off) or at least the floor.

The Home box sends exactly that or refuses the step before anything is sent. It never rounds a duration, drops an
option or picks another light. `rules.lighting`'s `options` says which light takes which option now.

A review (`rules.operations`) names a refused option by its word, `transition_ms` or `min_level`, with one of two new
problems:

- `unsupported_option`: the light or its driver doesn't take it (a fade to a light that reported none or hasn't said
  yet, a floor to a driver that carries none).
- `conflicting_options`: two options that can't go together.

Both block a save or switch, which refuses as before with `operation` (`invalid_input` at the step's place).

## Manual override

A workshop template may offer one (`hold`): after a person changes a value the rule set, the rule leaves it alone for
a while. The template gives its name, its own length in seconds, the bounds a person may choose within (0 to a day)
and whether it holds per device or for the whole rule.

`instantiate` may name another length (`hold`). One outside the bounds is `out_of_range`, one for a template without an
override `unknown_param`, both with no `param`. The review (`instance`) says the override the save keeps (`hold`, null
for none at 0), and `instance.save` keeps exactly that. A template without an override answers as before.

## Lighting routines

`rules.lighting` is for owners and admins, who save and switch rules, in their own session by any route. A linked
Whombat's screen or assistant never asks it. Nothing it does runs a routine or sends anything to a device.

| Action | Answers |
|---|---|
| `options` | each light value and what it takes now: a fade (`yes`, `no`, `unknown`), in which steps and up to how long, its own lowest and highest level, whether it takes a floor. 64 a page. |
| `routine` | one rule read as a routine (`occupancy` or `button`), with its guards, writes, override and problems; or `not_lighting` with fixed codes. |
| `compare` | the fields two routines differ in, after renaming the first one's values (`mapping`). |
| `repair` | a draft of the rule with other values, one for one. |
| `imports` | what Bring in did with each of Home Assistant's occupancy lights. 50 a page. |

An occupancy routine starts on movement or an occupancy group, sets `onSteps`, and once every value of `quietOn` read
quiet for `quietSeconds`, sets `offSteps`. A button routine applies `steps` on one of its `presses`. Each write is a
value with its fade and floor (null for none) or a scene.

### Problems

Each value or scene a routine reads or sets is checked against the home now. A problem names the place (`slot`), the
value or scene, and why:

| Why | Meaning | Fixed by |
|---|---|---|
| `gone` | the value, device, helper or scene is gone | other equipment |
| `not_readable` | it reads something else than the place needs | other equipment |
| `stale` | it hasn't reported in time (movement in 25 hours, a light level in 2) | other equipment |
| `no_feedback` | Home can't measure the light after setting it | other equipment |
| `option` | the light doesn't take the fade or floor sent now (with `option`) | other equipment |
| `split_quiet` | one quiet per sensor ends the light while another still sees someone | `B2` |
| `presence_group` | an occupancy group of presence sensors | `R2` |
| `partial_scene` | a scene a rule would run only in part | `R5` |

Where other equipment fixes it, the problem lists the values in the routine's room that would pass now
(`candidates`), never the value itself. Where only new behaviour fixes it, the problem names the work package that owns
it (`route`) and lists none.

A rule that isn't a lighting routine answers `not_lighting` with fixed gap codes, each with its work package and its
place in the body. Among them: control flow inside (`flow_step`, `R4`), helper state (`helper_state`, `R2`), and more
writes in one go than a routine sends at once, each scene counted by its steps (`burst`, `R4`), which needs admission
or reviewed pacing first. The Home box never guesses a routine out of a rule that doesn't fit.

### Repair

`repair` names the rule, the `digest` of the routine it read (`seen`) and up to 16 replacements, one for one: each value
replaced once, by a value used once, never one that is replaced itself. The Home box checks each again now:

- the value must be one the routine uses (`not_in_routine` otherwise);
- the replacement must not be one the routine already uses (`in_use`);
- the replacement must be one the Home box would offer for that place now (`not_candidate`).

So a repair never makes a rule reach more than it did. When the routine or the home changed since `seen`, the answer
is `refused` `changed` with the digest now; a rule whose body can't say it in full is `not_editable`. Each refusal
changes nothing.

The answer is a draft (`rules.draft`'s own), the routine as the draft would make it, checked again, and the fields that
differ from the routine now. The draft is saved like any change: reviewed with `rules.operations`, then `rules.save`
naming that review. A repair never saves or switches anything by itself, and the rule keeps its switch.

### Bring in

`imports` lists each occupancy light the last Bring in read, by the migration ledger's own reference: made into one
rule (`joined`), left with Home Assistant for a work package (`routed`, `R3` or `R4`, with its code), or left for
another reason (`stays`, with its code). The page counts each outcome. No Home Assistant id crosses.

## Older apps and Home boxes

An app below 2.32 reads every rule, run, template and review cleanly, read only:

- A `time` condition without its `months`, and a whole day ending at `23:59`, the end older Home boxes gave a day. A
  run's `notMet` or a check's `condition` that is such a condition is left out (null) rather than named wrongly.
- A `set` step without `transitionMs` and `minLevel`.
- A template and its review without `hold`. The template's own length applies.
- `unsupported_option` and `conflicting_options` as `unknown_option`, with the same option, in reviews and errors.

The Home box keeps the rule whole. It answers such a rule `editable: false` to an older asker (`ruleEditableForMinor`)
and refuses an edit over it (`ruleEditRefusal`, `unsupported_version`). It refuses an older asker's `template.save`
over a template with an override the same way (`templateHoldEditRefusal`). An older asker can't send any of these parts
either: `readCall` answers `invalid_input` at the place (`body.onlyIf.1.months`, `body.do.0.transitionMs`, `hold`).
`rules.lighting` is `unknown_call` below 2.32.

A 2.32 app talking to an older Home box offers none of this (`lightingOffered`). The older box's strict schema refuses
such input; it never drops it silently.
