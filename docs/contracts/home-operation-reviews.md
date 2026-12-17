# Home API 2.28: operation reviews

The contract is `rules.operations` in `@whombat/home-api/v2` (`v2/operation-reviews.ts`), with examples in
`v2/operation-reviews-examples.ts`, and three additions to older calls: `reviewed` on `rules.save`, `scenes.save` and
`rules.switch`, `accepted` in their answers, and `operations` counts on Bring in's preview and commit. The decision is
HOM-292 in `docs/decisions/home.md`.

The call is for owners and admins, who save and switch rules, in their own session by any route, as they save and
switch. A linked Whombat's screen or assistant never asks it. Below 2.28 it is `unknown_call`. Refusals of the call are
answers (`refused`, with why); refusals of a save or switch are the errors older apps already know, with the reason
beside them. 2.28 adds no error code and no live message.

## What a review lists

`{ view: 'review', of }` reviews a saved rule (`rule`), a saved scene (`scene`) or a draft of either (`draft`), before
`rules.switch`, `rules.save` or `scenes.save`. The answer is one page of the review's complete ordered effects, at
most 64 (32 when the app names no `limit`), and fewer when more would not fit one message. `next` names the review's
`digest` and the order to go on from; when the review changed meanwhile, the next page is `refused` `changed` with
the digest now, and the app starts again.

Each effect has its `order`, its `path` among the saved steps (only step words and numbers, at most 256 characters)
and `when`: the guards it depends on, outermost first (`branch` with its index, `otherwise`, `parallel` with its
index, `waited_script`, `started_script`, `repeat`, `until`). Kinds:

- `write`: a device step, the rule's own or a scene's (`inScene` with the step's place in it). Its catalogue
  `operation` and `terms` (privilege, retry, feedback, unit), the `device` and the `value` the command gate would write
  now. Never what it would set. An operation the catalogue doesn't have is `null`, with `unknown_operation`.
- `scene`: a scene the rule runs, just before all of its steps, those a run leaves out too.
- `quiet`: a branch, otherwise, repeat or sequence that does nothing. It stays in the list, so filling it later is a
  different review.
- `wait`: a delay (`time`) or a wait for something to hold (`condition`), with its longest time.
- `other`: a step that isn't an equipment operation (a flag, helper, mode, message or program), by its kind only.
  From 2.35 a media step is `other` with action `media_action`; the players it reaches and its grant are read in
  `media.review` (`home-media.md`).

An effect Home can't send as written keeps its place with `issue`: the problem, the option and the catalogue's range
where they are the reason, and `blocks`, whether a save or switch refuses it. Only `stale_grant` (an approval the save
or switch gives anew) and `unapproved_destination` for a native KNX or Shelly channel the owner hasn't set up yet may
pass; the command gate still refuses every send until it is set up. Everything else blocks. From 2.32 a light's fade
or floor it doesn't take is `unsupported_option` or `conflicting_options`, with the option (`home-lighting.md`).

The review also says:

- `counts`: effects by kind, those with a problem and those that block.
- `complete`: false when Home had to stop at 8 levels or 4,160 effects. Such a list is never accepted.
- `partialScenes`: each scene a rule may not run whole (Bring in made only part of it, steps that can't be read or
  run, nothing in it, gone, more steps than one run sends), with its saved `steps` and those left out (`leftOut`),
  at most 64 and the rest counted.
- `held`: the grant the rule or scene holds now (`reviewed` after a save or switch, `pinned` by the first sends of a
  rule from before reviews, or `unreadable`), with the operations whose terms changed since (`changed`), which it
  won't send until approved again. A draft holds none.
- `accepts` and `grant`: whether a save or switch would accept it now, and the grant it would store.

The schema refuses an accepted review with a blocking problem, a partial scene or a cut list, a grant without
acceptance, and pages out of order or bound to another review.

## Accepting

`digest` is the acceptance's own digest of the whole list: each effect's place, guards, operation terms, destination as
the hardware sees it and problem, under catalogue `catalogue`. A 2.28 app that showed a review sends its digest as
`reviewed` with `rules.switch` (switching on), `rules.save` or `scenes.save`. The Home box runs the acceptance again;
a different digest refuses with nothing changed. Without `reviewed` the Home box checks the effects as they are now,
as before 2.28.

A save or switch that stores an operation grant answers `accepted`: the review it accepted, whether the asker named it
(`named`), and the grant: its catalogue version, its digest and each operation with its catalogue entry's digest, in
order. The grant's digest is SHA-256 over `operationGrantCanonical(operations)`, its first 32 hex digits; the
catalogue's version is left out, so a new catalogue that leaves an entry as it was keeps the digest. For a saved rule that switches with other rules, the review
lists their ids in `together`. The app reviews each of them and sends `together` on the switch as one
`{ rule, reviewed }` per other member. Core refuses a named review when membership differs, any member's digest
changed, or the group exceeds 256 rules. An oversized group gets an incomplete review. `accepted` describes
the requested rule. Each companion rule passes its own acceptance and holds its own grant.

## Refusals

A save or switch whose effects can't run as written answers what Home answered before 2.28, now with `operation`
(`operationError`):

| Problem | Error |
| --- | --- |
| `review_changed`, `stale_grant` | `expired` |
| `unapproved_destination` with a value | `not_controllable` (`read_only`) |
| every other one | `invalid_input`, the effect's place in `paths` (`actions` for `incomplete`) |

`operation` names the problem, the effect's place (null for `incomplete` and `review_changed`), the operation (null when
the catalogue doesn't have it), the option and its range where they are the reason, the scene it comes from, and the
review's digest now. Never the value. `errorForMinor` leaves `operation` out below 2.28, which gives exactly the
error those apps always heard. Whombat's session request keeps carrying the error, and drops `operation`.

## Bring in's gaps

`import.preview` and `import.commit` answer `operations`: the calls Home has no exact operation for (`gaps`), those
past Bring in's bounds (`skipped`), and the scenes Bring in made only in part (`partialScenes`). `{ view: 'gaps' }`
pages through the list the last commit kept, up to 100 at a time (50 when the app names no `limit`), bound to when it
was kept (`at`); a newer Bring in makes the next page `refused` `changed`. `gaps: null` when no Bring in kept one.

Each gap names its source (`automation` or `script`), the ledger's own reference for it (`original` for an automation,
`part` for a script, null when the ledger has none), where the call is among the steps (only Home Assistant's step
words and numbers), its `family`, its `domain`, its `service` only for families whose services are Home Assistant's own
words (a message, a shell command or a script may be named after the household's own definition), the reason code and
the option. A templated service has no domain. The page counts every gap by reason and by family. No Home Assistant id,
file, template or value crosses.

## Older apps and Home boxes

- An app at 2.27 or below can't call `rules.operations`, can't send `reviewed` (`invalid_input` at `reviewed`), and
  hears no `accepted`, no `operations` counts and no `operation` on an error.
- A Home box at 2.27 or below refuses `reviewed`: an app sends it only when `homeBoxTakesReviews(homeBox)`.
- A rule or scene approved before reviews keeps working: its first sends pin their operations (`pinned`), and its next
  switch or save after a review gives it a reviewed grant.
