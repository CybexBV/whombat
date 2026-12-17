# Home API 2.35: media and displays

Home API 2.35 lets people see and use the local media players and displays the operator approved on a Home box, and
lets a routine act on them with a grant an owner or admin gave after reading its review. The code is in
`@whombat/home-api/v2`, with examples beside it:

- `media`, `media.act`, `media.review`, `media.grant` and `media.revoke` (`v2/media.ts`).
- A rule's media step and the action it holds (`v2/media-steps.ts`, `RuleDo` in `v2/rules.ts`).
- What an older app hears of a rule's media steps (`v2/media-for-minor.ts`).
- Examples in a made-up home are in `v2/media-examples.ts`.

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
