# Home API 2.36: flows and reusable scripts

Home API 2.36 lets owners and admins make routines on the Home box that a rule of steps can't say, without Home
Assistant: guarded choices, bounded repeats, parallel branches, waits for a value with a timeout, typed number
variables and calls of reusable scripts with typed parameters, each with a run mode. It adds one call, `rules.flows`.
The code is in `@whombat/home-api/v2`:

- The parts, their limits and the pure checks the apps and the Home box share (`v2/flows.ts`).
- `rules.flows`, its answers and the order the Home box checks a save, an undo and a script change in
  (`v2/flows-call.ts`).
- Examples in a made-up home are in `v2/flows-examples.ts`.

The decision is HOM-297 in `docs/decisions/home.md`. A flow is an ordinary rule: it is reviewed by `rules.operations`,
switched on by `rules.switch` and removed by `rules.delete`, as any rule. 2.36 adds no error code and no live message.
Refusals of `rules.flows` are its answers.

## What a flow is

A flow (`FlowBody`) has:

- `when`: one to eight of a rule's own triggers (`RuleWhen`), never an alert's answer.
- `onlyIf`: up to eight of a rule's own conditions (`RuleIf`).
- `runs`: how it takes another start while it runs (below).
- `vars`: up to eight number variables.
- `do`: its steps.

Its steps are a rule's own `set`, `scene` and `wait`, exactly as a rule of steps writes them, and these:

| Step | What it does |
|---|---|
| `choose` | Up to eight branches, each with one to eight guards; the first whose guards all hold runs, else `otherwise` (which may be empty). |
| `repeat` | `times` turns, a fixed whole number from 1 to 16 or a number worked out when it starts (the engine stops at 16); ends early when `while` stops holding before a turn or `until` holds after one, never both. |
| `parallel` | Two to eight branches at once; the next step waits until each has ended. |
| `wait_until` | Waits until a value passes a test (`ValueTest`, one state at most), at most `timeout` seconds (1 to 3600); `already` ends it at once when the reading passes now. On a timeout it goes on or stops (`onTimeout`). `as` names how it ended for later guards. |
| `delay` | Waits a number of seconds worked out when the step is reached (a fixed delay is a `wait`). |
| `let` | Puts a number into a variable. |
| `stop` | Ends the run, or fails it (`error`). In a script, the script ends and its caller goes on. |
| `call` | Calls a script at the revision the person saw, waiting for it or only starting it. |

A guard (`FlowIf`) is a rule's own condition, a variable or number parameter `above`, `below` or `equal` to a fixed
number, or how a named wait ended (`waited`, `came`: the value passed in time).

A number (`FlowNumber`) is a fixed number, a variable or number parameter, what a value reads now (`read`), or one of
`add`, `subtract`, `multiply`, `min` and `max` on two of those. There is no division, no nesting, no text, no template,
no code and no service name. A variable stays within its `min` and `max`, and whole when it says so, every time it is
set; it starts from a fixed number or from earlier variables and parameters.

Names are scoped as the engine scopes its run slots. A variable or parameter is in scope everywhere. A named wait is in
scope for the rest of its block and the blocks inside it, never before it, after its block or in another branch. A
`let` or `stop` never goes in a parallel branch, and no step sets a helper: the engine sets a helper only in a rule of
steps. `flowShapeIssues` and `scriptShapeIssues` say what doesn't hold, by path, with these words: `name_twice`,
`name_unknown`, `not_a_var`, `not_a_wait`, `too_many_names`, `let_in_parallel`, `stop_in_parallel`, `helper_step`,
`too_many_steps`, `too_big`, and for scripts `slot_gone`, `slot_field`, `slot_twice` and `slot_value`.

## Scripts

A script (`FlowScript`) is kept by the Home box with a name, a line about it, a run mode, up to eight parameters, up
to eight variables and its steps, and a revision every save raises. A parameter is one of:

- `number`: worked out at each call in the caller's scope, held within its bounds for that run (a queued call too),
  and read in the script as a variable.
- `target`: the device and value of the script's `set` steps at the places it names (`at`).
- `value`: what those steps set: a number on a step, on or off, or one of a few state words.
- `scene`: the scene of the script's `scene` steps at those places.

A target, value or scene is written into that call's copy of the script's steps when the flow is saved (`scriptCopy`),
as a workshop template's slots are, so every value a flow can set is a fixed target the review lists. A step a
parameter fills must have its own value of the parameter's kind, so a call without an optional argument still sets
something the parameter allows.

The same script serves unrelated flows: the examples' “Run a fan” serves the bathroom after a shower, and “Water a bed”
serves both garden beds and the pots.

## Run modes

A flow and a script each have `runs`, `{mode, max}`:

| Mode | A start while it runs | `max` |
|---|---|---|
| `restart` | stops the run going and starts again | 1 |
| `single` | is turned away | 1 |
| `queued` | waits its turn while fewer than `max` go and wait, else is turned away | 1 to 10 |
| `parallel` | starts while fewer than `max` go, else is turned away | 1 to 10 |

A script keeps one table of runs across every routine that calls it, so every caller agrees on its mode: a script's
mode or `max` changes only while no saved flow calls it (`in_use`). `flowAdmission` says what a start does for a
table; the dry run uses it.

## Limits

| Limit | Value | Engine limit it keeps |
|---|---|---|
| Steps in a block | 16 | a rule's steps |
| Levels of choices, repeats, parallels and calls | 3 (the schema has no fourth) | control depth |
| Steps in all, each variable and each call's copy counted | 64 | action nodes |
| Branches of a choice / of a parallel step | 8 / 2 to 8 | branches |
| Guards in one branch, `onlyIf`, `while` or `until` | 8 | conditions |
| Turns of a repeat | 16 | iterations |
| Names in one scope (variables, parameters, named waits) | 16 | run slots |
| Variables / parameters | 8 / 8 | locals / script parameters |
| Calls, each copy counted / scripts calling scripts | 16 / 3 deep | script calls / script depth |
| Wait, delay, timeout | 1 to 3600 seconds | waits |
| Runs going and waiting | 10 | runs |
| A flow's body or a script as JSON | 16,384 bytes | one Home message with its checks |
| Scripts on a Home box | 64 | — |

Every answer fits one Home message: each list is bounded, and a page that could grow past it is checked against it.

## `rules.flows`

Owners and admins, by any route of their own session; a member, a linked Whombat's screen and its assistant never.
`changes: 'rules'`. Each action:

| `action` | Answer | What it does |
|---|---|---|
| `flows` | `flows` | Flows, 50 a page: name, on or off, revision, run mode, scripts called, `behind` when one names a script changed since. |
| `flow` | `flow` | One flow in full, with the scripts it calls at the revisions it names and its size. |
| `draft` | `draft` | A draft of a new flow or of a flow's edit (naming its `rule` and `revision`), checked with the scripts it calls and the home. |
| `dry_run` | `dry_run` | What a saved flow or a draft would do if it started now. Sends nothing. |
| `save` | `saved` | Saves a draft, naming the review the person saw, switched off, with an undo. |
| `scripts` | `scripts` | Scripts, 32 a page, with how many saved flows call each. |
| `script` | `script` | One script in full, and the flows that call it (32, then a count). |
| `script.save` | `saved` | Saves a new script, or a script's edit naming the revision seen, with an undo. |
| `script.remove` | `saved` | Removes a script no saved flow calls, naming the revision seen. |
| `undo` | `undone` | Puts back what a save replaced (or removes what it made), switched off, naming the revision the save answered. |

Any of them may be `refused`, with nothing changed.

### Draft, review, save

Core keeps a draft for 24 hours. Use the expiry in the answer. Only its author can review, try or save it.
For `read` and `wait_until`, choose a device value. A helper, event or sun time is refused as `not_readable`.

A draft is checked by `flowExpand`: each call's copy is put in place and checked against the scripts the Home box
keeps and the engine's limits. Its problems (`FlowProblem`) name the call's place and, inside a copy, the script and
parameter:

- calls: `script_gone`, `script_changed` (the call names an earlier revision), `calls_itself`, `param_unknown`,
  `param_kind`, `param_range`, `param_missing`;
- size: `too_deep`, `too_many_steps`, `too_many_calls`;
- a flow a rule of steps says (`plain_rule`): it is drafted with `rules.draft` instead;
- the home now, the Home box's own: `not_found`, `not_controllable`, `not_readable`, `unsupported_option`, `budget`
  (its loops may visit more than 256 steps in a run) and `burst` (more commands at once than routines may send).

With any problem there is no draft. Without one the answer has the draft's id, when it runs out, and every value any
path may set and every scene, each call's copy included.

The draft is reviewed as any draft: `rules.operations` with `{of: 'draft', draft}` lists every effect in order, with
the branch, parallel branch, waited or started script, repeat or until each depends on. `save` names that review's
digest (`reviewed`): it is required. The Home box checks a save in this order (`flowSaveCheck`): the same request again
answers as the first time (`again`); a request id used for something else is `request_reused`; then `not_found`,
`not_flow`, `stale` (the flow changed since the draft), `problems` (the home or a script changed since), a different
review (`review_changed`) or one with a problem (`not_accepted`), both with the review's refusal (`operation`), and an
edit of a flow that is on (`rule_on`: switch it off first). A save is always switched off. It is switched on by
`rules.switch` naming the review the person saw; switching a flow on without one is `invalid_input` at `reviewed`
(`flowRulesCallError`), and `rules.save` saves no flow's draft (`invalid_input` at `draft`).

### Undo

A save answers an undo for the person who saved, for 30 minutes. It holds while the flow or script is still at the
revision the save made, and the undo names that revision (`flowUndoCheck`): another person's, used or late ticket is
`unknown_undo`; a revision changed since is `changed_since`; another revision named is `stale`; a flow switched on
since is `rule_on`; a script that a flow saved since calls is `in_use`. An undo puts back what the save replaced as a
new revision, or removes what it made, switched off, and sends nothing.

For `script.remove`, keep the revision sent with the removal. The undo names that last revision while the
script remains absent. It puts the script back at the next revision.

### Scripts change, flows keep their copy

A script save checks nested calls against the proposed script and the current revisions of the other
scripts. A simple list of steps is allowed. Missing or changed dependencies, recursion and excessive
expansion block the save. The stored script must fit 16 KiB including its revision and author. Exceeding
that limit or the count of 64 saved scripts returns `full`.

A saved flow keeps the copy of each script it was reviewed with: a script's later edit never changes what a saved flow
does. Such a flow shows `behind` until someone edits it, takes the script's new revision and has it reviewed again. A
script a saved flow calls can't be removed or change its run mode (`in_use`, with the flows).

### Dry run

The Home box's own, by today's readings and run tables: whether the flow would act, restart a run, wait its turn, be
turned away or find a condition failing (each `onlyIf` with whether it holds, someone's presence the asker may not
see as `null`), then each step in the order the run reaches it (64, then a count): it runs now, is skipped, comes after
a wait (`later`: worked out when it is reached) or ends the run. A choice says its branch, a repeat its turns, a wait
its seconds, a set what it would set, what the value reads now and what would refuse it, a scene how many values it
would change, and a call whether the script's run table takes it. `sent` is always 0.

## Older apps

A flow reads in `rules`, `rule` and an app below 2.36 as a rule its body can't say (`flowStepsView`): its triggers,
its conditions, its plain steps at the top in order, and the Home box's one-second wait where it has none, with
`editable: false`. `rules.draft` on it answers `rule_not_editable` (`flowRuleEditError`), which an app below 2.14 hears
as `unsupported_version`, so no app overwrites branches it can't see. An app below 2.36 never sees `rules.flows`
(`unknown_call`); one at 2.36 offers it only to owners and admins (`flowsView`).

## How the Home box runs it

No second engine: the Home box compiles a flow into the rule engine's own parts.

| Flow | Engine |
|---|---|
| `runs` `restart` | no run wrapper (the engine's default restarts) |
| `runs` `single`, `queued`, `parallel` | `sequence` with that mode and `max` |
| `vars` | `let_number` at the top, each in its own slot, clamped and rounded as it says |
| `let` | `let_number` into the variable's slot, clamped and rounded |
| `delay` | `wait_number` |
| `wait_until` | `wait_for` on a device change with its test, `current` for `already`, `continueOnTimeout` for `go_on`, and a result slot for `as` |
| `choose`, `repeat`, `parallel`, `stop` | the same |
| `call` | `script`, with the script's mode, its number arguments as formulas and a copy of its steps with the fixed arguments written in |
| a number | a formula of numbers, slots, value reads and those five operators |
| a `var` or `waited` guard | a condition on that slot |

## Examples

`v2/flows-examples.ts` has “Run a fan” (`restart`) and “Water a bed” (`queued`, four at most), the bathroom flow (a
night branch, the fan, a wait for dry air with a timeout and a guard on how it ended) and the evening watering flow
(two beds in parallel, which take turns, then the pots until the soil is moist), with a draft, a draft with problems,
a dry run, a save, an undo, script pages and refusals.
