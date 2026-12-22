# Whombat Home on each screen

Open [the interactive reference](index.html) directly in a browser from this checkout.
Scroll below the personal views for examples, Dutch and dark mode. Reload to reset.
All changes are simulated in memory. There is no storage, equipment connection, server,
account, outside service or permission change. Use the reviewed design commit for the
frontend. Keep the paired words in the owning English and Dutch catalogs when building it.

## What to try

Start as Teo, a member of Linden Lane. Open Energy to see why the car fell short.
In Rooms, check what kept the reading lamp on. Extend the pause, then resume routines.
The light stays on. Turn it off and check for the reply. In Activity, compare that reading
with the earlier Good night result. In Routines, preview a warmer room. Nothing is saved.

The bottom of the reference has separate owner and editing examples. For a direct link,
append a query to `index.html`. Use `&theme=dark`, `&lang=nl`, `&long` and `&shot` for the
dark palette, Dutch, a long lamp name and hiding the example links. These switches select
invented inputs only.

| Example | Look for |
| --- | --- |
| `?view=home` | One exception with a next action, then the room, next automatic change and last reply. A preview never appears in Up next. |
| `?view=rooms&state=another` | Another resident’s choice. Review the current end and proposed end. Cancel keeps the choice. Only a verified wall event gets the wall label. |
| `?view=rooms&state=lost` | Check again reads, keeps the old measurement and sends no second request. A blind can still have a separate reply. |
| `?view=routines&as=owner` | Private preference and household goals before the schedule and Advanced rules. Even the owner has no Save on a read-only connection. |
| `?view=routines&editing` | A member can review their own temperature. Try 23 °C. See the conflict with 20–22 °C. The thermostat stays unchanged. Shared edits are preview only. |
| `?view=routines&editing&as=owner&panel=routine` | A permitted review shows scope, skipped guests, excluded ceiling light, duration and competing rule. Save leaves it off. Undo removes the untouched edit. Turning on takes another confirmation and ends undo. |
| Same link with `&state=unverified`, `changed`, `timeout` or `superseded` | No review for an unverified endpoint. A competing edit or timeout blocks save. In the last case another edit wins while Undo is open. Refresh and review the current version. |
| `?view=energy` and `?view=energy&state=stale` | Charge delivered and missing, next choice, comfort, climate allowance, reserve request and estimated cost. Without evidence show unknown. Never report a battery response from a plan. |
| `?view=activity&state=waiting` | Check again adds the ceiling light’s reply 25 seconds later. The wall choice still wins. A separate heating decision retains its actual comparison, offset and failed alternative. Try `private`, `missing` or `clipped`. |
| `?view=settings` and `?view=settings&as=owner` | Withdraw your own sharing. Only an authorised account sees setup, impact and diagnostics. Inspect before replacing. No operation here performs a swap. |
| `?view=wall`, `?view=guest`, `?view=installer` | Dark shared screen. An active hold blocks the guest. Try `&state=free` for a single permitted light. Installer sees health and pause only. Leave ends the view without opening a private page. |
| `?view=widgets` | Android snapshot, expired state, iPhone guidance in the app and a separate design example after verification. Both themes. Taps open the app to check access. |
| `?view=rooms&state=offline` | A saved measurement keeps Home’s date and time. No writes. Try again reads once. Also try `loading`, `empty`, `error`, `paused`, `restore`, `denied` and `closed`. |
| `?older` | Pointer to the [existing controls](../home-controls/NOTES.md). Both directions of version negotiation stay on supported pages. No substitute write. |

## Layout and interaction

The 256 px Home sidebar becomes five labelled tabs with Settings in the header on narrow
screens. The phone drawings set the order, touch sizes, words and states for Android and
iOS. Use native safe areas, font scaling, back gestures, sheets and accessibility actions.
The desktop uses 40 px gutters and the existing 1120 px content width. At phone width,
use a single column and 16 px gutters. Labels and actions wrap. Drop the illustration
before losing text. Only the wall is dark by default in both themes. It keeps the clock
and leaves private navigation out. Preserve wake lock where available.

Use visible focus, real controls, headings, status text and a polite announcement for
each new result. Name an action with its target where ambiguous. Keep the focus inside
a confirmation and return it to the opener on Cancel or Escape. Allow at least 44 px
on desktop, 48 px on phones and 64 px on the wall. Keep the bottom bar clear of the
focused control and respect the system’s text size. The house illustration is decorative.
The reference uses the local app fonts, product tokens and Lucide paths from the web app.

## What Home supplies

- Keep [the room pilot](../home-room/NOTES.md), its detailed Good night flow, [the existing
  controls](../home-controls/NOTES.md) and [the rule editor](../home-automations/NOTES.md).
  The example has one room. Multiple rooms keep their chooser and their own policy.
  Keep existing routes, favourites, scenes, People, mode, owner pause, backups and recovery
  available under their existing permissions. A paused restore and a transfer with no writer
  allow no new control. Never change the operating policy, safety limits or writer from a view.
- Use [Home API 2.13](../../contracts/home-targets.md) on the existing sealed session.
  Use the lower negotiated minor. Personal reads, current goals, saved decision evidence,
  impact and diagnostics are separate. A missing capability offers no corresponding action.
  Keep the original room for existing policy. A denied read clears the protected view.
  A lost connection can keep a dated permitted snapshot until it expires. Reconnect reads
  current grants, Home time, target bindings and revisions before offering a new action.
  Close old reviews and reject late results from an earlier session. Never replay a write.
- The [shared examples](../../../packages/home-api/src/v2/target-examples.ts) supply the
  20–22 °C goal, the comparison of 21.1 °C against 21 + 0.2 °C and below 18 °C, the
  two channels and shared socket, and the diagnostic example in Shadow. The diagnostic
  example is a separate equipment scenario. Selection, billing, household load, controller
  fallback and each phase can disagree. Only show the reader’s own favourites in impact.
  An installer grant is limited to the assigned target’s health. It conveys no admin role.
- The charging example uses the standalone Home controller’s offline week
  (`services/core/test/offline-week.test.ts` in the Home repository). The 15-minute window
  includes 30 seconds for confirmation. At 7 A the replay delivered 1.16725 of 12 kWh.
  The remaining 10.83275 kWh and €0.36 estimate at €0.31/kWh are rounded for display.
  The live price was unknown. The low battery and climate examples illustrate other
  moments in that replay, brought into one sample day on Home’s clock. Only display
  these details when Home supplies them. The app cannot deduce a tariff, allocation,
  reserve, confirmation or a missed target from an absent reading.
- Local editing, guest and installer examples follow that controller’s
  `services/core/test/household.test.ts` and `docs/runbooks/home-choices.md`.
  The installed 2.13 app protocol has **no household editing call**. Neither an owner
  role nor a plan implies permission. The `editing` example simulates an additional
  shared capability. It does not expose local calls. An actual save needs the connected
  Home’s review, same person, access path and unchanged revision, within Home’s expiry.
  Home checks again on save and on undo. Never create a fresh review after an uncertain
  save. Read the result first. Undo is only for the author’s latest unchanged edit and
  sends no compensating device command. The sample’s clock advances by event.
- A wall or widget gets a separate, expiring, explicitly allowed view of the shown lights
  and blinds. Use neutral labels, no free text from personal favourites, identity, reason,
  movement history, diagnostics or command credentials. Clear on withdrawal, sign-out,
  box change, grant expiry or session closure, even mid-request. A guest has only the
  one current grant, never a personal session. Guest mode alone grants nothing.
  Without a safe projection show the unavailable state. Snapshot taps re-enter the app
  for a fresh read and review. Keep existing clients on their negotiated paths.

## Repeat the checks

From the Whombat worktree root on The Dragon, with Node 24, run in order.
The browser suite goes to The Beast. The setup downloads only test dependencies.
The browser opens local files with networking disabled. No box or credentials are needed.

```sh
pnpm install --frozen-lockfile
fast-test run -- pnpm exec vitest run packages/home-api/test/v2-targets.test.ts packages/home-api/test/v2-roundtrip.test.ts packages/client/src/homeBoxApp/roomPilotReact.test.tsx apps/web/src/features/homeBox/homeRoomPilot.test.tsx apps/mobile/src/screens/homeBox/RoomPilot.render.test.tsx apps/mobile/src/live/homeWidget.test.ts apps/mobile/src/live/homeWidgetSync.test.ts
fast-test run -- sh -ec 'export PLAYWRIGHT_BROWSERS_PATH="$FAST_TEST_CACHE_DIR/home-reference"; pnpm --dir tools/visual exec playwright install --with-deps --only-shell chromium; node docs/design-handoff/home-everywhere/journey.mjs'
node docs/design-handoff/home-everywhere/render.mjs
fast-test
```

[The offline walkthrough](journey.mjs) compares the observations above in English and
Dutch, light and dark, on keyboard and touch. It checks layouts at 1440, 390 and 320 px,
including doubled text and long names, and runs axe on each main view and a review.
[The renderer](render.mjs) makes twelve 1440 × 900 review sheets. Phones are captured
at 390 × 844 before grouping. The contract checks cover 2.12 clients with 2.13 boxes,
the reverse, access, private evidence and legacy totals. The app checks cover the
existing room and Android snapshot paths. These checks do not certify new app code,
signed devices, physical equipment, screen reader usability or household acceptance.

### Changed since these mocks (HOM-340 and HOM-343, 22 December 2026)

- The phone app has the same bar at the bottom as the web at phone width, also under a start dashboard. A tap switches in
  place. Back goes to Home first.
- Routines holds every routine by room, before the preferences and goals. There is no second list and no separate
  Automations page.
- Rooms opens on the rooms, with Devices as its other tab and the mode and Who's home after them. Floors fold, and rooms
  without devices are one line for whoever may manage them.
- The wall shows what is on first and folds the rest under one line. Its labels stay neutral.

### iPhone follow-up

Keep the iPhone app available and the widget disabled. The two iPhone drawings are
in-app guidance and a hypothetical signed configuration. Missing or mismatched App Group
entitlements, a disabled build or no signed-device check always use the app. No extension
is advertised on those builds. After separate Apple provisioning, verify the same group
on the app, share extension and widget, then test a signed build on a physical iPhone.
Check a saved time, refresh, sign-out, revoked access, an expired snapshot and VoiceOver
before enabling distribution. No live command, migration, production release or household
trial is needed for this design.
