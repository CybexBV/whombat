# Home API 2.30: incident alerts and consent to presence inputs

Home API 2.30 adds incident alerts to rules, each person's quiet hours, and each person's consent to the local presence
inputs bound to them. The code is in `@whombat/home-api/v2`, with examples beside it:

- Rule parts (`v2/incident-steps.ts`): a `notify` step's `incident` part and the `alert_answer` trigger.
- `notify.alert.open` and `notify.alert.reply` (`v2/incident-alerts.ts`): the recipient's own alert. Quiet hours are
  in `notify.settings` and `notify.settings.set` (`quiet`, `v2/notify.ts`).
- `presence.inputs` and `presence.inputs.set` (`v2/presence-inputs.ts`): the person's own inputs.
- What an older app hears and may send (`v2/incident-for-minor.ts`). Examples are in
  `v2/incident-alerts-examples.ts`.

Every new call is the person's own, in their own session, and needs only `member`. A linked Whombat's screen or
assistant never asks one. Below 2.30 the four calls are `unknown_call`. Refusals are answers of the calls, so 2.30
adds no error code and no live message. Changes reach people as `changed` with `notify`, `presence` and `rules`.

## An incident alert in a rule

An incident is one situation a rule reports, such as a wet cellar or a warm freezer. It opens, may change and is
resolved. A `notify` step keeps 2.8's `to`, `title`, `says` and `urgent` and adds `incident`:

| Field | Meaning |
|---|---|
| `key` | The incident within the rule (`garage_freezer`). The same key opens, updates and resolves it. |
| `change` | `open`, `update` or `resolved`. |
| `quiet` | `respect` waits for each recipient's quiet hours to end. `break_through` goes at once, and only an urgent step may say it. |
| `roles` | Optional. Narrows `to: {everyone: true}` to people with one of these roles. A step that names people can't have it. |
| `minRole` | Nobody below this role receives it, even when named. |
| `actions` | Up to three answers besides `acknowledge`, which every open revision offers. Each has an id, a label of one line up to 32 characters and an optional least role. A resolution offers none. |
| `expiresInS` | 60 to 86,400 whole seconds. After this, answers are `expired` and a held copy is not sent. |

Every field except `roles` and an answer's least role is explicit, so no default stands in for what a person saw. A step that doesn't fit is
`invalid_input` at the field (`do.0.incident.quiet`). The Home box sends an incident step only as an incident alert.
Without the means to keep its roles, quiet hours and answers, it fails the step unsent. It never falls back to a plain
message.

The Home box binds the recipients itself each time a revision goes, and again before each held copy and each answer.
It checks the audience, the role, the person's own `rules` setting, and only the phones and browsers they registered.
An ordinary update of an unanswered urgent incident stays urgent. The same revision again while the incident is open
and unexpired sends nothing. A resolution goes only to people who were told of an earlier revision.

### The answer trigger

`{on: 'alert_answer', incident, action}` starts a rule, or its `until`, when someone gives that answer to one of the
rule's own incidents. `incident` must be the key of one of the rule's own incident steps that opens or updates it.
`action` must be `acknowledge` or an answer that step offers. Anything else is `invalid_input` at `when.<i>` or
`until.when`, so a trigger can never wait for an answer nobody is offered or hear another rule's incident.

The trigger fires once for each answer the Home box authorised. The answerer must still be bound, the answer must be
offered to their role, the revision must be current and unexpired, and the answer must be the first for that revision.
A refused, late or repeated answer starts nothing. The run's `because` names the trigger, and `reading` is null.

### What a run records

`RunNotified.reached` counts the devices control accepted the push for. That is acceptance, never delivery. For an
incident step that reached nobody, `why` says one of these:

| `why` | Meaning | Heard below 2.30 as |
|---|---|---|
| `held` | It waits on the box for its own Link and goes when Link is back, if still allowed and unexpired. | `link_off` |
| `quiet_hours` | It waits for the recipients' quiet hours to end. | `muted` |
| `not_in_role` | The people it named are below its least role. | `no_devices` |
| `duplicate` | The same revision again. Nothing was sent. | Not listed |

## Opening and answering

The notification hands the app the push's `ref`. This is the Home box's keyed hash of the revision, 22 base64url
characters, and it means nothing outside that Home box.

`notify.alert.open {ref}` answers what the app may show. It gives the incident's opaque id, the revision now, its
state and urgency, the title and text the recipient was sent, the expiry, whether someone answered, and the answers
this person may give (`acknowledge` first). Answers are left out once the revision was answered, superseded, resolved
or expired. `late` says the opened revision is no longer current or is past its expiry. The first opening on the device
the revision was accepted for is its delivery there. A later opening changes nothing. A late opening is kept as
evidence and acted on never.

From 2.59 the alarm and the safety sensors use the same two calls. `about` says whose alert it is (`rule`, `alarm` or
`safety`), so a tap opens the right page. Older apps hear it without `about`.

`notify.alert.reply {ref, action}` answers `answered` with the revision, or `refused` with one of these:

- `unknown`: nothing for this person on this device.
- `not_allowed`: their role or own consent no longer covers it, or the answer needs a higher role.
- `superseded`, `resolved`, `expired`: too late. This is kept as evidence that it arrived.
- `unknown_action`: not an answer it offers.
- `already_answered`: another device or person answered first.

The first answer starts the rule's matching triggers once and clears the notification from the person's other devices.
The same answer from the same device again (`again: true`) is answered as the first time and starts nothing. This
covers an app that asks again after losing the answer.

Both calls answer only on the device a revision was accepted for, in that person's session, while they are still bound
to it. Anything else gets `unknown`, the same answer as for a ref that never existed. So a call never tells anyone
whether an alert exists. No answer carries a rule id, the incident's key, a push handle, a token, a device's name or
another person. `alertReplyInput` gives the answer an app may send. It must be an answer the opened alert offered, for
that ref, before it expires.

## Quiet hours

`notify.settings` and `notify.settings.set` carry `quiet: {from, to, timeZone} | null`. The window is a daily local
window in the person's own time zone. When `to` comes before `from`, it runs through midnight. The two times are never
equal, and daylight saving moves the window with the wall clock. A zone the Home box doesn't know is `invalid_input` at
`quiet.timeZone`. Only the person reads or sets their own window.

## Presence inputs

The operator may bind a router, a door keypad or a tracker to one person. From 2.30 its reports count only after that
person says yes in their own app, and only while they share presence.

`presence.inputs` lists only the caller's own inputs, at most 8. Each row has:

- an opaque ref (`pi_` and 22 characters, keyed by the box with the person and the input's topic or webhook id);
- its kind (`mqtt`, `webhook`) and how it notices (`wifi`, `geofence`);
- the operator's name for it, or null;
- how long a report holds (`freshSeconds`);
- `pending`, `given` or `revoked`, and since when;
- whether it counts now.

A row never shows a topic, path, payload, secret, event id or another person.

`presence.inputs.set {revision, ref, consent}` checks in the order of `presenceInputsSetCheck`:

1. Another revision is `stale`. A repeat after a lost answer is stale too, so nothing changes twice.
2. A ref that isn't one of theirs is `unknown_ref`. This is the same answer for a ref that is gone, never existed or
   is someone else's.
3. A yes while they don't share presence is `not_sharing`.
4. A request that changes nothing keeps the revision.

A no ends the input's reports at once. If their presence rests on that input's last report, they read `unknown` at
once. Turning sharing off revokes every input. An input moved to another person, topic or id is a new input and starts
`pending`. A rotated secret keeps its consent. `pending`, `revoked`, stale and silent inputs never count as away.

## Older apps and Home boxes

An asker below 2.30 still reads every rule, run and template cleanly (`withoutIncidentParts`):

- An incident step is its plain message.
- An `alert_answer` trigger is left out. A rule with no other trigger reads as starting with the Home box, and an
  `until` on an answer reads as none.
- A run an answer started is a program's run (`alert_answered`), live too.
- Run reasons are the older ones in the table above.
- Quiet hours are left out.

The Home box keeps the rule whole. It answers such a rule `editable: false` to an older asker (`ruleEditableForMinor`)
and refuses its draft over the rule (`ruleEditRefusal`, `unsupported_version`). So an older app can never save over a
rule and drop its roles, quiet hours, answers, expiry or trigger. A workshop template's steps may be incident alerts
too, but a template holds no answer trigger, so its parameters keep their places for an older asker. The Home box
answers an older asker's `template.save` over a template with incident parts the same way (`ruleEditRefusal` of the
stored body). An older asker can't send an incident part, an answer trigger or quiet hours either (`readCall`:
`invalid_input` at the place).

A 2.30 app talking to an older Home box offers none of this (`incidentAlertsOffered`). The older box's strict schema
refuses such input; it never drops it silently.
