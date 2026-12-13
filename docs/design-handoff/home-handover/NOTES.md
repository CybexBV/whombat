# Who controls the room?

Open [Settings as the owner](index.html?as=owner&view=settings) from the checkout.
Choose **Control handover**. Compare the three groups. Pause the lights, check again,
review the return and cancel once. Return to the review, confirm, then check the result.
Try [the same room as a resident](index.html?as=member). No connection or account is needed.

This is an offline design for phone and web. Each link starts a new example. The example
buttons below the page, the URL choices and the fixed clock are drawing aids only.
Add `&theme=dark`, `&lang=nl`, `&long` or `&shot` for dark mode, Dutch, a long lamp name
or a clean capture. Use the paired words here in the English and Dutch app catalogs
when building the screens. The [household reference](../home-everywhere/NOTES.md)
supplies the rest of the shell. Its Settings and room pages keep their other controls.

## Scope of the frontend

- **Only in fixtures.** Keep the rehearsal separate from the [installed move](../home-migrate/NOTES.md),
  the owner's whole-home pause, Shadow and room choices. Home API 2.13 has no owner rehearsal
  report or action. Never infer support from a version, the old migration calls, a device
  list, `targets`, an assistant or an owner badge. No live entry, transfers, fallback calls,
  consent, credentials, persistent changes or discovery. Older apps and boxes keep their
  existing pages. A real transfer needs separate authority and independent proof. Even a
  perfect simulation offers no button for one.
- **Owner only.** Settings → Owner tools → Control handover opens the report. Show the
  scope before the action. Keep the simulation label visible in the review and confirmation.
  The group picker shows current control on desktop. Phone shows it in the selected card.
  The equipment section follows each original routine to its proposed replacement. For
  handback the arrow points back. A disabled timer stays off. A status-only dashboard
  cannot switch anything. A separate button or schedule that can send a command counts
  as another controller.
- **In the room.** A resident or admin with permission to see this room gets a separate
  status and a line about what still works. Never fetch the owner report to make that
  line. No names of other people, settings, comparisons, causes, times of choices or
  owner actions. Unknown status stays unknown. A guest, wall, widget, installer or voice
  request gets no report. A refused read or closed session clears the view, pending review
  and private data immediately. Lost contact makes actions unavailable. Read the current
  scope and permission again on reconnect. A link or role in a URL can only select a
  drawing, never grant access in the app.
- **Phone and keyboard.** Use the Home frame, fonts, tokens and icons. At 760 px and
  below stack the two columns in reading order and use a bottom sheet. Respect safe areas,
  text size and wrapping. Keep controls at least 48 px on phones and 44 px on desktop.
  Announce new status. Keep focus on the selected group, put it on Cancel in the dialog,
  trap it there and return it to the opener on Escape or Cancel. Back dismisses a review
  without acting. Never use colour alone for the result.

## What the simulation means

The source is the standalone Home repository's current `docs/runbooks/reversible-handover.md`,
`services/core/test/handover-rig.ts` and `services/core/src/handover.ts`. All values here
are invented test inputs. The rehearsal traces 12 paths to five targets. It compares
168 hourly cases per channel from 6 July 2026 at 10:00 UTC. The six channels include
both charging and current on the same charger. Current agrees throughout. The nine
differences appear with UTC times, grouped only for equal outcomes and reasons.

| Group | Prior routine | Home and the independent expected result |
| --- | --- | --- |
| Lights | Motion → Evening script → Reading scene. Twice the previous routine would turn the lamp on after a restart. | Keep the lamp off for the rest of the minute someone chose. |
| Blinds | Twice the sun controller wants 0%. | Keep the chosen 80% after both restarts. |
| Energy and climate | The garage timer keeps charging once. On two occasions Comfort asks for 20 °C and 100% valve opening. | Stop on a stale phase two reading. On stale humidity, restore 23 °C and close the valve. Return all three devices together. |

Use the report's current and recorded values separately. Original and rehearsed show the
original controller. Only verified active shows Home. Approved, stopped, settled, refreshed,
recorded and enabled confer no confirmed control. Treat a missing controller as unconfirmed.
Any interruption, including restart during handback, leaves both sides paused. An outside
timer could still be active. Never claim the simulation stopped it. Keep wall controls,
manual choices with their original deadlines or sessions, and independent protection.

The rehearsal checks the return path before a proposed switch. It takes lights first,
then blinds, then energy and climate. The **Home in control** example begins after that
simulated verification. Hand back the last eligible group first. On interruption, check
the cause and read fresh evidence. Only a fresh owner decision can start a return.
Bind it to this person, box, session, group, direction, inventory, report revision and
current evidence. Invalidate it on any change or expiry. Do not retry a write, skip
a group, start a second controller or treat a receipt as a result.

The return example condenses the rehearsal's stop, settle, refresh, record and enable
steps into a waiting state. **Check result** reads the independent verification.
Home must have stopped, outstanding commands must be resolved, and fresh measured
replies must match the request, equipment and time. The old controller must honour
current choices. Recheck permissions, pauses and protection. Confirm only the original
active routines. Otherwise stay paused. No sample establishes continuous real coverage,
safety on physical equipment or household consent.

## Repeat the checks

From the Whombat worktree root on The Dragon with Node 24, run in order. Chromium
opens only local files with the network disabled. The browser setup needs test dependencies.

```sh
pnpm install --frozen-lockfile
fast-test run -- pnpm exec vitest run packages/home-api/test/v2-targets.test.ts packages/home-api/test/v2-roundtrip.test.ts packages/home-api/test/v2-migration.test.ts packages/client/src/homeBox/fakeMigration.test.ts
fast-test run -- sh -ec 'export PLAYWRIGHT_BROWSERS_PATH="$FAST_TEST_CACHE_DIR/home-reference"; pnpm --dir tools/visual exec playwright install --with-deps --only-shell chromium; node docs/design-handoff/home-handover/journey.mjs'
node docs/design-handoff/home-handover/render.mjs
fast-test
```

[The walkthrough](journey.mjs) checks the following expectations. Use `?as=owner&state=`
with the example name except where a link specifies another reader. The [renderer](render.mjs)
makes six 1440 × 900 pictures per theme, including sheets of 390 × 844 phone views.

| Try | Expect |
| --- | --- |
| [Proposal](index.html?as=owner), then each group | Two, two and five differences. Inspecting the energy group stays in the review. No real transfer action. |
| Pause → Settings → reopen → Check again | Both stay paused. Cancel keeps the pause. Confirm waits for the separate result. |
| [Active](index.html?as=owner&state=active) | Lights cannot go back first. Review all three linked devices together, then blinds, then lights. |
| `interrupted`, `returning`, `recorded` | No automatic retry in either direction. A name on record grants nothing. Pause remains available during the proposed switch. |
| `outside`, `changed`, `uncertain`, `permission`, `hold`, `restore`, `protection` | Check again leaves the unresolved reason and no handback. No release of a manual choice or paused restore. |
| `gap`, `unsafe`, `proof` | Missing comparisons, unknown safety or an unverified return block the proposal. |
| `stale`, `revoking`, `lost` | Check again and confirm. A changed inventory refuses the old review. Lost access clears it. Missing feedback keeps the result unconfirmed. |
| `loading`, `empty`, `error`, `offline`, `unsupported`, `invalid`, [older box](index.html?as=owner&older) | No private results or actions. A retry reads once. Unavailable support offers only the usual pages. |
| [Ordinary room](index.html?as=member&state=normal), [paused room](index.html?as=member), admin and restricted readers | Ordinary status stays ordinary. Checking never resumes a routine. No owner report loads. |
| English and Dutch, both themes, keyboard and touch | Check focus, accessibility, wrapping at 320 px, long names and doubled text. |

The contract and existing migration checks above cover the negotiated minor, interrupted
holds, private fields, existing permissions and the older move. To repeat the underlying
rehearsal separately in the Home repository with dependencies installed, run
`HANDOVER_REPORT=1 pnpm exec vitest run services/core/test/handover.test.ts --silent=false --reporter=verbose`.
Expect `dryRun` true and the original five assignments after handback. Stop there.
No live agent command, household trial, migration or physical check belongs to this stage.
