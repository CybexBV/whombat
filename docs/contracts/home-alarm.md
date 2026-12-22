# Home API 2.34: the local alarm, rehearsed

Home API 2.34 lets people on a Home box see its local alarm and ask what their own grants allow, and lets the owner set
it up and rehearse it. The alarm's outputs stay disconnected: no siren sounds, no lock or gate moves. The code is in
`@whombat/home-api/v2`, with examples beside it:

- `alarm`, `alarm.arm`, `alarm.disarm`, `alarm.acknowledge`, `alarm.reset`, `alarm.access.release` and
  `alarm.access.secure` (`v2/alarm.ts`).
- `alarm.setup`, `alarm.setup.preview`, `alarm.setup.save` and `alarm.operation` (`v2/alarm-setup.ts`).
- The setup and the alarm's words (`v2/alarm-model.ts`).
- Examples in a made-up home are in `v2/alarm-examples.ts`.

Refusals are answers of the calls with fixed words, so 2.34 adds no error code and no live message. Below 2.34 the
eleven calls are `unknown_call`. No call carries a code, a PIN, a credential, a device's address or free text from the
Home box.

From 2.59 the alarm has what a live one needs, still behind the release: a status may say `live`, `alarm.disarm` and
`alarm.arm` may carry a proof (a passkey's touch, or a person and their code on a shared device), and there are nine more
calls in `v2/alarm-live.ts`: `alarm.proof`, `alarm.panic`, `alarm.codes`, `alarm.codes.set`, `alarm.checks`,
`alarm.evidence`, `alarm.live`, `alarm.log` and `alarm.sensors`. A code goes in and never comes out. Rules may use the alarm as
`v2/alarm-steps.ts` says. What an older app hears is in `v2/alarm-for-minor.ts`. The safety sensors, which send messages
only, are their own five calls in `v2/safety.ts`. [From 2.59](#from-259) below says more; the rest of this page is about
2.34.

## Who may ask what

| Call | Who | Routes | Changes |
|---|---|---|---|
| `alarm` | everyone | any | nothing |
| `alarm.arm` | a person with the arm grant | any | devices |
| `alarm.disarm` | a person with the disarm grant | any; home network unless the partition allows remote | devices |
| `alarm.acknowledge` | a person with the disarm grant | any | devices |
| `alarm.reset` | an owner or admin with the disarm grant | any | devices |
| `alarm.access.release` | a person with that lock's or gate's grant | any; home network unless it allows remote | devices |
| `alarm.access.secure` | everyone | any | devices |
| `alarm.setup` | the owner | home network, own Link | nothing |
| `alarm.setup.preview` | the owner | home network, own Link | nothing |
| `alarm.setup.save` | the owner | home network, own Link | devices |
| `alarm.operation` | the owner | home network, own Link | devices |

- Only people ask. A linked Whombat's screen and assistant ask none of these calls.
- The box's root socket, which support uses, answers `alarm` alone (`ALARM_SUPPORT_CALLS`). Support never arms,
  disarms, acknowledges, resets, releases, secures, sets up or switches the alarm.
- No call takes an alert, an answer to one, or a role. Answering an alarm notification acknowledges the notification
  and nothing else.
- A setup call by another route is answered `refused` with `route`. `ALARM_CALL_ROUTES` and `alarmView` say the same
  for apps.

## Grants

Every power is its own grant to a named person in the owner's setup. No role implies one, not even the owner's.

- **Arm** a partition.
- **Disarm** a partition. This also lets the person bypass its zones when arming and acknowledge its incidents.
- **Release** one lock or gate (unlock, open). Anyone may secure one.

Resetting a partition needs the disarm grant and the owner or admin role. So does taking a partition out of fault.
From 2.59 five wrong codes in ten minutes lock codes on that one device (`lockedUntil`), longer each time. Nobody else is
locked out, and refused attempts only warn people. Below 2.59 three refused attempts in ten minutes lock that partition or
access point for five minutes.

## Status

`alarm` answers `none` before there is an alarm. Otherwise it answers one view:

- each partition's modes, phase, mode, delay and siren deadlines, bypassed zones, and what keeps it from arming now
  (`blocking`: a zone open, stale, unknown or tampered; a lock or gate not secured or not fresh);
- the zones, sirens, locks and gates by id and name, and each lock's or gate's state (`secured`);
- the latched incidents, with when each was opened, updated and acknowledged, never by whom;
- `operation` (`off` or `shadow`), `outputs: 'disconnected'`, `fault`, `fenced` and when Home `checked`.

Each person also hears their own grants (`you`) and what needs doing (`needed`), each need marked `you` when they can
do it. The owner alone hears `gaps`: what stands between the setup and driving equipment (the transfer gate's missing
items, the walk test's zones left, and grants that name people who left). In 2.34 `release_not_cleared` and
`outputs_disconnected` are always missing.

`alarmStatusFor` makes each person's copy from the Home box's one view, field by field. A field Home adds to its view
never reaches a person by accident. `alarmControls` says what an app may offer: nothing on an answer older than 30
seconds, from the future, switched off or fenced, and nothing for a locked-out target.

## Requests

Every request names the `revision` that `alarm` answered. If the alarm moved since, it answers `stale` and the app
reads again before the person asks again. Nothing is retried by itself.

- `alarm.arm` names the partition, the mode and the zones to bypass.
- `alarm.disarm`, `alarm.acknowledge` and `alarm.reset` name the partition.
- `alarm.access.release` and `alarm.access.secure` name the lock or gate; from 2.59 a release on a shared device carries
  the person's code.

Arming, disarming, acknowledging and resetting answer `done` when they change the alarm's own state. Releasing and
securing never answer `done`: when every check passes, Home records it and answers `withheld`, and nothing moves.

| Refusal | Meaning |
|---|---|
| `stale` | The alarm moved since the revision named. |
| `not_granted` | No grant of theirs allows this. |
| `remote_not_allowed` | Disarming or releasing this one only from the home network. |
| `locked_out` | Refused three times in ten minutes; locked for five. |
| `owner_only` | Only an owner or admin takes a partition out of fault. |
| `unknown_target` | No such partition, mode, lock or gate. |
| `not_ready` | Something keeps it from arming, a zone can't be bypassed, too many bypasses, or a reset's cause is still there (`items`). |
| `unacknowledged` | Acknowledge the incident first (`items`). |
| `disarm_first` | Acknowledging doesn't stop the alarm, a reset needs it disarmed, and a lock or gate of an armed partition stays shut. |
| `nothing_to_do` | Already so, or nothing to acknowledge or reset. |
| `feedback_stale` | Home doesn't know the lock's or gate's state now. |
| `obstructed` | The gate's obstruction input is active or not fresh. |
| `grant_changed` | The output's terms or channel changed since the setup was saved. |
| `fault` | The alarm lost its state. |
| `off` | No alarm, or it is switched off. |
| `fenced`, `not_saved`, `busy` | Another Core runs the alarm, it couldn't record this, or too much at once. |

`items` names zones and locks or gates by id with their problem, and latches by number and kind. `alarmRefusal` and
`alarmRefusalItems` turn the alarm's own reasons into these. A reason the contract doesn't name is `not_granted`.

## The setup

A setup has up to 4 partitions, 64 zones, 8 sirens, 16 locks or gates, and 32 people's grants. Its fields are the Home
box's alarm's own: each input and output is a device's value (`deviceId`, `valueId`), delays are seconds
(`exitS`, `entryS` up to 300; `sirenS` 0 or 30 to 900). The whole setup is at most `ALARM_SETUP_MAX_BYTES` as JSON, so
every answer that carries it fits one message. A bigger one is refused whole, never cut.

The schema checks every rule it can without the Home box:

- ids are lower-case words, unique across partitions, zones, sirens and locks or gates, so an id in the status or a
  refusal names one thing;
- each partition has delays for exactly its modes, at least one zone, and no more bypasses than bypassable zones;
- a zone's modes are its partition's; a 24-hour zone has none and is never bypassed; a tamper input is on the same
  device;
- a lock's or gate's release and secure differ; a gate has its obstruction input; arming that needs it secured names a
  partition;
- one physical value has one role (a lock may report on the value it is told by);
- each person has one grant, naming partitions and locks or gates the setup has.

In 2.34 no shared screen, rule or alert operates the alarm, so the setup says so: `screenMayArm` is `false`,
`automationMayArm` is empty and `automationMaySecure` is `false`. A setup never holds a permission nobody can see.

A setup the schema accepts also passes the Home box's own configuration check; its preview then checks the equipment
and people. The schema is stricter than that check in three ways only: no id shared across kinds, these fixed values,
and the size bound.

The web and phone editors offer switch pairs and, for blinds and contacts with the full percentage range,
0% open and 100% closed. A valve uses the opposite direction. The editors preserve an existing command pair
when editing other settings. A new gate requires a safety beam. Adding a lock or gate gives nobody a grant.

## Preview, save and undo

1. `alarm.setup` answers the saved setup, its `revision` and `digest`, how it runs, when it was saved, and what an undo
   would do (`previous` or `none`).
2. `alarm.setup.preview` takes a draft (`from: 'draft'`) or an undo (`from: 'undo'`) at the revision seen. Home reviews
   it as a save will and answers:
   - the problems, each by path (`zones[3].input`) and fixed code (`ALARM_SETUP_ISSUES`), never text;
   - notes that don't stand in the way (a sensor with no reading yet);
   - the outputs the alarm would own and those it would free;
   - each person's grants gained and lost (`alarmGrantChanges`);
   - what a save clears (latches, lockouts, transfer evidence) and the partitions to disarm first;
   - when nothing stands in the way, a single-use `confirm` token for that owner, that change and that revision, for
     five minutes.
3. `alarm.setup.save` names the token and the revision. Home reviews again and saves only when nothing differs. A save
   is always `off`. A new setup, a restore and a removal are one save each, and nothing physical is replayed.

Home keeps the setup saved before the last one, once. After an undo there is nothing to undo.

| Refusal | Preview | Save | Meaning |
|---|---|---|---|
| `route` | yes | yes | Not on the home network or the box's own Link. |
| `stale` | yes | yes | The setup changed since `revision`. |
| `nothing_to_undo` | yes | no | Nothing to go back to. |
| `expired` | no | yes | The token is older than five minutes. |
| `unknown_confirm` | no | yes | The token is used, another owner's or unknown. |
| `changed` | no | yes | Home's review now differs from the preview. |
| `disarm_first` | no | yes | A partition is armed. |
| `not_saved`, `fenced`, `busy` | no | yes | It couldn't write it, another Core runs the alarm, or too much at once. |

In every case nothing changed, and the owner previews again.

## Rehearsal

`alarm.operation` switches the saved setup between `off` and `shadow`, naming the revision and digest seen. In shadow
the alarm computes and records what it would do (arming, delays, triggers, latches, the walk test) and withholds every
siren, lock, gate and alert. Refusals: `route`, `stale`, `no_setup`, `disarm_first` (switching off while armed),
`not_saved`, `fenced` and `busy`.

2.34 has no way to drive equipment: no `live` operation, no call that records transfer evidence, no output connected.

## Older apps

- Below 2.34 the eleven calls are `unknown_call`, and `alarmView` answers `older`: an app shows nothing of the alarm.
- From 2.34 an app shows the status and the person's own requests, and the setup only to the owner on the home network
  or the box's own Link.

## From 2.59

**A touch.** `alarm.proof` says what the touch is `for`: disarming one partition, or going live with one setup, at the
revision the next call names. The challenge is the SHA-256, as base64url without padding, of `alarmProofText`: a JSON
array of `whombat-home-alarm/1`, the Home box's PeerId, the app's own PeerId, the `nonce` of this session's `app_ready`,
the person, the answer's `nonce`, and what it is for. The app makes that text from what it knows itself, and asks for no
touch when `options.challenge` or `options.rpId` is anything else. It then sends the same revision in `alarm.disarm` or
`alarm.live`. A challenge holds for two minutes and one try. While a delay runs or the alarm goes off, a revision that
moved meanwhile doesn't stop a disarm.

**Steps.** `alarmStepsLeft` lists the home's own steps: the setup check, the walk, the test alert, the handback, the
sirens and the independent review. The `steps` need in `alarm` counts exactly those. The release and the owner's
approval are neither: `checks.release` and `checks.enable` say how they stand.

**Choosing sensors.** `alarm.sensors` answers, in pages, every reading a zone may watch, with how far Home would trust it
(`fit`), why no further, its own tamper switch and the silence limit Home proposes. A `fit` of null is a sensor anyone on
the home network can write to: no zone may watch it, and a setup that does is refused with `open_network`.

**Messages.** What the alarm and the safety sensors send reaches a phone as push kind `security` and `urgent`
(`homeGuardPush`). Nothing else from a Home box is both. The opened alert says what it is `about`.

**What disarming needs, leaving a zone out needs.** `alarm.arm` with a `bypass` takes the disarm grant, the home network
unless the partition has `remoteDisarm`, and what the partition's `proof` says: the touch for disarming that partition, or
on a shared device the person's own code. A code never replaces a touch on anyone's own phone, nor on a shared device
that asks from outside the home network: there the partition's `proof` says `passkey` too. On a shared device
acknowledging, resetting and releasing a lock or gate take the code too; securing one never does.

**Only a person switches it off.** `afterTrigger: 'disarm'` from an older setup is read as `rearm`. A zone that keeps
setting the alarm off is left out for the rest of the armed period only when a person may leave it out too.

**A rehearsal moves nothing.** A routine that starts from an alarm phase, or looks at one, doesn't run while the alarm
rehearses. Its history says `rehearsal`: it would have run. Rows of `alarm.log` made in a rehearsal say so in `why`.

**Live, but not as checked.** The alarm goes on guarding when something it was checked with changes, such as a replaced
sensor or a phone that is gone. The owner then hears the `steps` need again, also while it is live.
