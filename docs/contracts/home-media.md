# Home API 2.35: media and displays

Home API 2.35 lets people see and use the local media players and displays the operator approved on a Home box, and
lets a routine act on them with a grant an owner or admin gave after reading its review. The code is in
`@whombat/home-api/v2`, with examples beside it:

- `media`, `media.act`, `media.review`, `media.grant` and `media.revoke` (`v2/media.ts`).
- A rule's media step and the action it holds (`v2/media-steps.ts`, `RuleDo` in `v2/rules.ts`).
- What an older app hears of a rule's media steps (`v2/media-for-minor.ts`).
- From 2.40, a scene's media steps, a press's outcomes and what an older app hears of them (`v2/media-scene.ts`,
  `v2/media-scene-for-minor.ts`, “Media in scenes” below).
- Examples in a made-up home are in `v2/media-examples.ts` and `v2/media-scene-examples.ts`.

Refusals are answers of the calls, so 2.35 adds no error code and no live message: a player's state also reaches its
device's values, so an app reads `media` again on `changed` with `devices`. Below 2.35 the five calls are
`unknown_call`. No call carries an address, a port, a credential, a hardware identity, a stream address or a
protocol's own code: players, groups, sources and presets are the operator's keys.

## Who may ask what

| Call | Who | Routes | Changes |
|---|---|---|---|
| `media` | everyone; a linked Whombat's screen with the `screens` job | any | nothing |
| `media.act` | everyone, for themselves | any | devices |
| `media.review` | owners and admins | any | nothing |
| `media.grant` | owners and admins | home network, own Link | rules |
| `media.revoke` | owners and admins | any | rules |

A linked Whombat's assistant asks none of them. `media.grant` by another route is answered `refused` with `route` and
stores nothing. `MEDIA_CALL_ROUTES` and `mediaView` say the same for apps.

## Players and groups

`media` pages through the players (16 a page, `after` and `next`); the player groups come whole with the first page
and are `null` after it. A Home box keeps at most 32 players and 16 groups.

A player row has the operator's key, its device, name, room and kind (`media_player`, `tv`, `projector`,
`projection_screen`, `av_receiver`, `radio_tuner`, `media_appliance`), how the Home box reaches it (`via`: `heos`,
`pjlink`, `avr_ip` or `home_device`), whether it is `private`, and its state as last observed: availability, power,
playback, the appliance's own status (lamp, temperature, fan, cover, filter), volume, mute, source, radio preset, a
projection screen's state and position, its group, lamp hours, faults and when someone last changed it by hand. A
field the player doesn't report is `null`. `fresh` says whether that observation stands for now; one that doesn't is
shown as it was, never as now. `last` is the last action on it through the Home box: which kind of asker, which
action, how it went and, if it didn't, why.

For a person, `may` says what they may ask of it now: `allowed`, or `ask` (they say yes before each action), the
actions, the sources, presets and remote keys it lists, and its volume ceiling. A source, preset or key is listed only
with the action that uses it. `may` is `null` when the player's permission is Off or the operator's approval ended.

A group row names its leader, members, rooms, volume, mute, playback and availability. A member that isn't connected
is listed in `disconnected` and the group is never `online` then.

A linked Whombat's screen hears only players that aren't private, copied field by field with `may: null`, and only
groups without a private member (`mediaAnswerFor`). An assistant hears nothing.

## One action, once

`media.act` names one player, one action, a request id, whether the person said yes (`confirmed`) and, optionally,
the room they act from. The actions are `set_volume`, `step_volume` (1 to 10 percent), `set_mute`, `select_source`,
`tune_radio`, `group_join` (a leader, the members that join and `crossRoom`), `group_leave`, `group_volume`,
`display_power`, `screen_power` (`deploy`, `retract` or `stop`, a position only with a move) and `remote_action` (one
of sixteen fixed keys).

The Home box checks the action as it checks a routine's step, before anything is sent: control isn't paused and no
backup is being restored; the player exists and the operator's approval holds; the room fits; the person's role now
allows it (joining players of other rooms is an owner's or admin's, and only with `crossRoom`); the permission is
Allowed, or Ask me with `confirmed`; the action, source, preset or key is one the player lists; the volume is within
its ceiling; and at most 16 players are reached. A refused action answers `refused` with its reason and sent nothing.

An action that was sent answers `confirmed` (the player read back what was asked), `sent` (it only took it) or
`failed` with its reason and `uncertain` (it may have acted). The same request id answers the first answer again with
`again: true` and sends nothing. Nothing is queued: an offline player refuses now, and nothing is sent when it comes
back. `mediaRefusal` maps the media runtime's codes to the contract's words; anything else is `failed`.

## Routines and their grants

From 2.35 a rule's step may be `{ do: 'media', player, act, room? }`. `room` pins the room the step expects the player
in: a player that moved refuses rather than act in another room. A media step acts only with the rule's media grant.
Without one that covers it, it refuses at its run (`no_grant`), and the rule's other steps run as usual.

`media.review` reads a rule's or scene's media steps now, in order, each with its place among the saved steps, its
player and room, its action, whether it reaches other rooms, every player it reaches and its problem. `fanOut` is the
players all steps reach together. `blocks` is true exactly when a step has a problem or `fanOut` is over 16. `review`
is a digest of all of it with the players' rooms, identities and ceilings and the media operations' version
(`family`), so it changes whenever any of those does. `grant` is the grant there is now: `active`, `stale` (given for
another version of the media operations), `expired`, `revoked` or `unreadable`, by `owner` or `admin`, from when and
until when, its operations and players each pinned to its room and ceiling, and whether it `covers` every step now.

`media.grant` names the review seen and how many days (1 to 365, or `null` until revoked). It refuses `stale` when the
review changed since, `blocked` when it blocks, `no_media` without media steps and `unknown_subject` for a rule or
scene that isn't there; it stores nothing then. A grant given replaces any grant there was and covers what was
reviewed. A grant holds operations and players, not values: a later step on another player or operation, a player that
moved or was replaced, or a volume above the pinned ceiling refuses at its run until the steps are reviewed and granted
again. `media.revoke` ends a grant at once, by any route.

## Older apps

Below 2.35 the five calls are unknown. An older app reads a rule's steps without its media steps; a list left empty
reads as one wait of a second, and an until whose steps were all media as no until. Such a rule says `editable: false`
and an edit is refused (`ruleEditRefusal`), so an older app never saves over a media step. An older app can't send one
(`readCall` answers `invalid_input` at its place), and a 2.35 app offers none to an older Home box.

## Media in scenes (2.40)

From Home API 2.40 (`HOME_MEDIA_SCENE_MINOR`) a scene may hold up to eight media steps besides its values, or media
steps only. Film night sets the attic lights, then turns the projector on, lowers the screen and picks HDMI 1. 2.40 adds
no call, error code or live message; it adds fields to the scene calls' inputs and answers.

### The steps

A scene's step is `{ player, act, room }`: the operator's player, one `media.act` action and the room it expects the
player in. `room` is required. Steps run in their order and name at most 16 players together. A room's scene acts only
in that room. Every step pins the scene's room, and a group join never sets `crossRoom`. Only a whole home's scene
(`room: null`) reaches several rooms. A scene sets a value or has a media step; `sets` may be empty only with `media`.

- `scenes.draft` takes `media` (the steps); its answer and `scenes.save`'s carry them back.
- A `scenes` row carries `media`: the steps, `digest` (32 hex), `asks` (the steps whose player is Ask me for the person
  reading) and `granted` (the scene's grant covers every step now). A plain scene has no `media` field. Its other
  fields are unchanged.
- `scenes.apply` takes `confirm`: the `digest` the person saw and said yes to. Its answer adds `media`: each step's
  `index`, `player`, `status` (`confirmed`, `sent`, `refused`, `failed`), `why` and `uncertain`, as `media.act` says
  them. `values` may be empty for a scene of media steps only. `outcome` is `partly` when a step was refused or failed,
  and never `confirmed` while a step was only sent (`sceneApplyOutcome`).

### Who runs them

A scene's media steps act only under the scene's media grant (`media.review` and `media.grant` with `{ scene }`), as a
rule's do. Without a grant that covers a step, that step refuses `no_grant` and everything else goes on.

| Who presses | Values | Media steps |
|---|---|---|
| A person, app at 2.40 or later | sent | within the grant and what they may do now: role, Off, Ask me with `confirm` |
| A rule that applies the scene | sent | within the grant; an Ask me player refuses `needs_confirm` |
| A linked Whombat's screen | sent | never run, never in its answer |
| A person, app below 2.40 | sent | never run, never in its answer |

`sceneMediaRunsFor` says which. A scene of media steps only is refused where its steps don't run
(`sceneApplyRefusal`): `unsupported_version` for an older app, `not_controllable` (`not_on_this_screen`) for a screen.
`confirm` counts only when it equals the scene's `digest` now. A missing or other digest is no yes, so the steps that
ask refuse `needs_confirm` and the rest go on.

### Older apps

Below 2.40 an app hears a scene without `media`, never a scene of media steps only (`scenes` leaves it out of the page
and its `total`), and a press without media outcomes (`withoutSceneMedia`, through `answerForMinor`). It can't send
`media` or `confirm` (`sceneMediaInputAt`). The Home box refuses its edit of a scene with media steps and its save of a
draft that has them (`sceneEditRefusal` with the stored or drafted steps). It also refuses its rule, flow or template
draft that newly applies a scene with media steps (`sceneMediaDraftRefusal`); a scene the stored body already applied
may stay. Rooms, dashboards and favourites omit buttons for scenes with only player steps. When an older app saves
its favourites, the box keeps those hidden entries in place.

### What the Home box must do

1. Keep a scene's media steps in order with the scene, each with its pinned room, and answer them exactly as stored.
   Check a draft's steps as a rule's (the player is configured, offers the action, lists the source, preset or key,
   the volume is within its ceiling, the pinned room is the player's room now). Refuse a step that doesn't fit with
   `invalid_input` at `media.<index>`.
2. Compute `digest` from the scene, its room, its steps in order and each affected player's room and identity.
   For group volume, include the current members of each group. Recheck before dispatch. Set `asks` from the
   players' permissions for this person and `granted` when the scene's grant is `active` and `covers`.
3. Review a scene's steps in `media.review` as a rule's, at their places among its steps, no longer as
   `not_supported`. Ask me isn't a problem of a scene's review, since a press may bring a yes. In a room's scene a step
   that reaches a player of another room (a group's members) has the problem `wrong_room`.
4. On `scenes.apply`, before anything is sent, answer `sceneApplyRefusal` when it refuses. Send the values first, as
   now. Then run each media step once, in order, through the same checks as `media.act`, with the scene's grant as the
   grant to check: as the person for a person's press (live role, Off, Ask me with a `confirm` equal to the digest now,
   joining rooms only for an owner or admin), as the scene for a rule's run. Skip the media steps entirely where
   `sceneMediaRunsFor` is false, and answer no `media` there.
5. A step after one that turned a player on or moved a screen waits for that player's fresh readback, at most
   `SCENE_MEDIA_READY_SECONDS` (30), else refuses `busy`. A step on a player whose earlier step was refused or failed
   refuses `cancelled`. The whole press answers within `SCENE_MEDIA_RUN_SECONDS` (60); a step not started by then
   refuses `cancelled`. Nothing is retried, queued or sent later; an offline player refuses now.
6. Answer each step's outcome through `mediaRefusal`, and `outcome` through `sceneApplyOutcome`. Record the action on
   the player's `last` with `by: 'scene'`. Answer the same request id again with the first answer and `again: true`,
   waiting for the first press if it still runs, and never send twice.
7. Leave a scene of media steps only out of a screen's Room widget. List each media step of a scene in its operation
   review (`rules.operations`) at its place after the values, as a rule's media step is.
8. Drop a scene's media grant when the scene is deleted. Changing the steps keeps the grant, which never widens: a step
   it doesn't cover refuses until the scene is reviewed and granted again.
9. Below 2.40, refuse what “Older apps” lists: `sceneMediaInputAt` in `readCall`, `sceneEditRefusal` on `scenes.draft`
   and `scenes.save`, and `sceneMediaDraftRefusal` on every draft that names scenes.

### What a 2.40 app must do

1. Offer scenes' media steps only to a Home box of 2.40 or later (`sceneMediaView`). Never send `media` or `confirm` to
   an older one.
2. In the scene editor (owners and admins, `edit`), offer each player's actions, sources, presets and keys from its
   `may` in `media`, within its ceiling. Pin each step to its player's room. In a room's scene offer only that room's
   players and no joining of other rooms. Allow at most eight steps, in an order the person sets.
3. After saving a scene with media steps, offer an owner or admin its review and grant (`media.review`, `media.grant`
   with `{ scene }`, granting on the home network or the box's own Link). Say which rules apply the scene (`usedBy`):
   they run its steps too. While `granted` is false, say that the media steps wait for that approval.
4. Wherever a scene button is (room page, dashboard, favourites, quick access), know from `scenes` whether the scene
   has media steps. When `asks` isn't empty, show those steps and ask first. Send `confirm` with the `digest` shown only
   after a yes, and only for that press. Without a yes, press without `confirm`. A phone's home-screen widget never
   sends `confirm`.
5. Show each step's outcome: done, on its way, not done with its reason, or failed (and “may have acted” when
   `uncertain`). Never repeat a step by itself; a new press is a new request.
6. Give `scenes.apply` a call timeout above `SCENE_MEDIA_RUN_SECONDS`. Repeat a lost answer with the same request id.
7. Write every new word in English and Dutch.
