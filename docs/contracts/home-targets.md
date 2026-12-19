# Home API 2.13

The contract lives in `@whombat/home-api/v2`. Home implements it in its existing controller.
It needs only the local Home session. This package defines messages and examples. It enables
no new policy, grant, equipment command or service by itself.

## Reading a room

Agree on the lower minor. Use `readCall` before dispatch, `askerRefusal` with the session's
identity, then the call's own output schema, `answerForMinor` and `liveForMinor`. At 2.12 and
below keep the existing room, device, widget and rule views. Do not invent a hold, confirmation
or new control. A 2.13 app that gets `unknown_call` can show the older view. After an invalid
answer, expiry or lost access, clear affected controls and refresh. Never retry a write through
an older call.

- `targets` gives a person a page of logical targets. A bulb's switch and dimmer share a target
  and revision. Other bulbs on that bridge have their own. Keep the identity through rediscovery.
  Home maps each action to its exact value in `channels` before offering any controls, including
  before the first choice. Bind the reported power to that switch, or to brightness on a dimmer-only bulb.
  Rebinding invalidates old reviews. Check the physical channel and kind again before dispatch.
- Show a measurement, an estimate or unknown as supplied. Keep the requested value, chosen action
  and subsequent feedback separate. Only a fresh matching reading can confirm a state. It cannot
  prove who caused it. Unknown origin stays unknown. Never infer wall input from a change alone.
- Use `targetView` with the agreed minor and trusted time. Its controls are candidates for review.
  Unknown kinds and actions, stale required sources, pauses, protection and incomplete transfers
  grant nothing. `ask` requires confirmation each time. The box decides permission for each caller.
- `targets.shared` returns only shown lights and blinds. A screen needs its screens job and the
  exact widget in its trusted `shows`. Check current scope and lock state on Home. Wall and widget
  clients keep only this projection, separately from personal caches. Drop it on expiry or revocation.
  Unknown power is distinct from off. Keep names, identity, presence, session keys, history and
  diagnostics out of this view. A guest mode switch grants nothing. Unsupported guest or installer
  grants confer no role. A restricted voice route cannot use the personal calls.

## Making a choice

1. Send `targets.review` with the target, revision, request ID and choice. Home resolves the saved
   duration, including zero, or the specialist's deadline, schedule change or session end.
   A session identifier stays inside Home. Show the current and proposed ends before replacing
   another choice. Ask again if the duration, target, binding or boundary changes.
2. On approval, `targets.choose` carries only Home's single-use review, the same request ID and
   confirmation. Bind the review to the caller, route, target, revision, choice, terms and expiry.
   Recheck permissions, consent, freshness, hold, pause, independent protection and the sole writer
   at acceptance and dispatch. Use the existing command queue and audit. Repeated IDs return the
   original outcome. A refused choice leaves the old hold intact. A stale review requires a new
   choice. Use the existing envelope errors for access, invalid input, busy, expired and oversized
   answers. A review or choice can also return `refused` with a specific `TargetProblem`.
3. Respect the order Home accepted, even when replies arrive out of order. An unsent second press
   cannot move the first hold. Resume and expiry only permit fresh planning. Preserve valid holds
   through restart and handover. During transfer or rollback, drain unresolved writes and check
   the next writer can honour the holds before enabling it. An interrupted transfer has no writer.
   Restores stay paused. Local physical controls and equipment protection remain independent.

## Reports and changes

- Send `lights.off` with a request ID. Its `switched` count includes pending writes and counts
  devices. Use the optional report to read `lights.results` by batch for the original caller only.
  Follow every page. Correlate batch, target, device, value and command. A new press after expiry
  gets a new batch. Keep refused and unconfirmed commands distinct from pending and confirmed ones.
  All four carry a command ID. Already off, unsupported and held bulbs have no command ID.
  Unreachable can happen before or after a command. Missing results stay unknown.
  Screens receive only their shared view. Never repeat a press to poll it.
- `rules.decisions` separates fixed decision-time evidence from later replies. Keep the original
  readings, comparisons, thresholds, offsets and failed alternatives for public decisions.
  If any part of the decision is private, send only `{trigger: 'private'}` as evidence, with null
  replies and no truncation flag set. This includes motion and personal presence in alternatives.
  Missing evidence is null. A clipped snapshot says so. Never reconstruct it from
  today's rule. `devices.impact` and `energy.diagnostics` require admin or owner. Return only the
  caller's favourites. Keep selected meter, billing, household load, controller inputs, fallback
  sources and each phase's freshness distinct.
- `plans` describes goals and specialist plans. Optional proposals confer no authority. Bind any
  shared suggestion to the approved share and person, recheck consent and expiry, then review
  the exact choice. With no suggestion or outside connection, local planning stands on its own.
- In the existing `changed` event use `targets`, `plans`, `light_results`, `decisions` and
  `diagnostics` only for authorised readers, including after late feedback. Invalidate affected
  caches on permission or consent changes and reconnect. Read the permitted view again.
  For 2.12 and earlier send each supported topic once, keeping the message within 20 entries.
  Keep each answer below 60,000 UTF-8 bytes. Stop before a row overflows and return `next` as
  the next request's `after`. Bind cursors to caller and scope. If a single answer cannot fit,
  return `too_big`.

## Native control (2.46)

From 2.46 Home's one engine runs every target. There is no policy and no mode to choose:
`targets` leaves `permissions.policy` out and answers for every room and target kind,
lights, blinds, plugs, heating and the rest. `HOME_NATIVE_CONTROL_MINOR` is 46.

- `control` on a value bound to a target is an unconfirmed `set` of that target, with the
  control's request ID. Home answers as before when it sends. When it sends nothing it answers
  the error `held`: `value`, `request`, `target`, `revision`, `name`, `intent`, Home's `at`,
  `clock` and one `problem`. `confirmation_required` means the change would replace someone's
  choice or the light, blind or plug is set to Ask me. The app asks `targets.review` with
  that target, revision and intent and a new request ID. It shows the exact change, the
  current end if there is a hold and the proposed end. Only Confirm sends `targets.choose`.
  `protection`, `changed`, `other_writer`, `waiting`, `stale` and `needs_plan` have no review.
  Paused and restored boxes still answer `paused`, an offline device `unreachable`, and a value
  nobody may set `not_controllable`. `held` is never resent by itself.
- For an Ask me connector setting outside the direct light, blind or plug actions, such as a
  lamp's colour temperature, the same engine asks the person to approve that one setting.
  `control` sends nothing and returns `confirm_control`. Match its original `request`, `value`
  and exact `set` against the press. Show the device, setting and value from that answer.
  Only after the person confirms in the same session, send `control` once with that value,
  `nextRequest` as its request and `review` as its `connectorReview`. The review lasts at most
  30 seconds. A new press, lost reply or changed session never sends it automatically. The
  engine checks the person, setting, permission and binding again. This approval never lets
  someone replace another person's hold. If a hold already blocks that setting, Home answers
  `not_controllable` with `why: held` and offers no review. Screens get no review. Below 2.46 either refusal reads
  as `unsupported_version` and the input cannot carry a connector review.
- Other values without a target, groups and scenes work as before. Their steps leave a held target
  alone; `lights.results` says `held` with no command ID. A Whombat's screens get `held` too,
  through their Whombat, and have no review. Physical wall switches stay independent.
- On a current personal page, Home can set `manualWithoutState: true` for a light, blind or plug.
  The device might report only changes, never report, or have a sample dated after a clock correction.
  Keep its state unknown or show the old reading as old. Offer explicit settings such as Turn on and
  Turn off. Never guess which way to toggle. The person may also review Resume or Extend when offered.
  Home must be the active writer, with an available channel, no pending delivery, no protection
  and no required state dependency. An expired sample in the app cannot grant this permission.
  A shared screen or routine cannot use it. Home checks each choice again before it sends.
- `clock` is `trusted` or `untrusted` on every page and on `held`. While it is `untrusted` the
  apps show ends as time left on Home's clock, never as a time of day. Relative timers keep
  running on Home's monotonic clock without internet or Link. Shared screens read a timed end
  as unknown when Home cannot vouch for the time.
- Feedback `no_feedback` means Home sent to a device that never reports back. It is neither a
  confirmation nor a failure.

For an asker at 2.13 to 2.45 use `answerForMinor` and `errorForMinor`. `targets` says
`policy: 'pilot'` and no `clock`. With an `untrusted` clock a timed end reads `unknown` and
extend is off. An older app's local check also hides Resume for a timed choice with an unknown
end. A current app can still offer Resume while the clock is untrusted. Omit `manualWithoutState`
and turn off controls, Resume and Extend for rows that need it. Keep the actual reading and its
freshness. `no_feedback` reads `unknown`. `held` becomes `unsupported_version` with
`whoMustUpdate: 'whombat'`, so an older app's control sends nothing and asks for an update.
Its pilot room still reviews through `targets.review`. Refuse that older asker's timed choice with
`untrusted_clock` while Home's clock is untrusted. Below 2.13 there is no review: a control Home
holds answers `unsupported_version` the same way, so no older app replaces a resident's hold.

## Offline verification

From the Whombat checkout with Node 24, run in order

```sh
pnpm install --frozen-lockfile
pnpm exec vitest run packages/home-api/test/v2-targets.test.ts packages/home-api/test/v2-roundtrip.test.ts \
  packages/home-api/test/v2-native-control.test.ts
```

Import `TARGET_CALL_EXAMPLES` and `TARGET_FIXTURES` from `@whombat/home-api/v2/examples`.
Check that the 2.12 answer has no report, a second bulb confirms 25 seconds later on the same
batch, an interrupted handover keeps the hold, and a private field fails the shared schema.
`TARGET_FIXTURES.blind`, `held` and `noFeedback` are the 2.46 examples.
No box, migration or physical trial is needed.
