# Optional help for one light

Open [Routines](index.html?view=routines&as=owner) from the checkout. Choose **Optional help**.
Read what Home would use. Choose **No thanks** and try the room controls or make a routine
yourself. To try the other path, reopen Optional help and allow it. A new permission starts
with no observations. Open the separate [two evenings later](index.html?as=owner&state=proposal)
example to review, edit or decline the suggestion.

These are offline drawings for the browser and the phone app. The examples below each page
start independent simulations. Refresh resets them. There is no storage, account, network,
device, permission change or real household activity. No one needs to try this on equipment.

## What the app can offer

Use the [household reference](../home-everywhere/NOTES.md) for the rest of Routines,
room controls and shared surfaces. The entry drawing shows only the relevant rows. Keep
existing preferences, goals, rules, scenes and physical controls available without help.
A person can make the same schedule by hand without supplying any choices. Normal access,
owner pause, protection and control checks still apply.

The standalone Home source of truth is `docs/runbooks/optional-assistance.md`,
`services/core/src/home-api/handlers/assistance.ts` and the local home-choices schemas.
Home API 2.13 exposes neither the local assistance operation nor the separate local choice
editor. **Use an explicit demo source only.** An installed box, an older app, a link, an
assistant, an owner role or a version number alone cannot offer either feature. Keep the
existing pages. Never tunnel a local operation, send activity to Chat, copy private data
into the app’s logs or turn a failed review into a different write. Never call a live
routine from the demo. This design adds no call or equipment permission.

| Person or place | Available in the examples |
| --- | --- |
| [Member](index.html?as=member&state=waiting) | Permit or stop help for your own switch. See the last explanation and use ordinary room controls. |
| [Owner or admin](index.html?as=admin&state=proposal) | The same personal scope. Also review, decline or edit a routine where Home permits it. |
| [Wall](index.html?view=wall), [widgets](index.html?view=widgets), guest or installer | Existing separate views only. No private report, suggestion, reason, action, permission status or entry point. The iPhone widget remains off. |
| No longer permitted, closed session or unknown person | Clear the screen, dialog, review, pending responses and private state immediately. Never fetch the report. |

### Permission and evidence

- Show the room and the exact power switch first. The example has one eligible reading lamp.
  Home needs a commissioned, nonessential light with permitted control and fresh measured
  feedback. No brightness, blind, heat, charging, scene, program, arbitrary action or
  replacement rule can come from help. Only the authenticated person on the home network
  can agree. Use Home’s current 30-second status revision. No default consent or renewal.
- One switch at a time for up to seven days. The local example starts on 12 December at
  20:45. The expiry shown comes from Home. Permission, a review and a saved routine are
  separate. Changing the switch takes withdrawal and fresh consent. A restart, restore,
  removal or clock reversal invalidates the old review. Discard delayed responses on
  navigation, withdrawal, sign-out or any change of person, session, role, access method,
  box, switch or review. Clear private data on access loss. A lost connection allows no
  writes. On reconnect read current status and permissions first.
- Show the **original** trigger, hold, intended state and matching result for this switch
  alone. A time trigger that requested On may still be waiting. Only a matching measured
  reply can confirm it. A historical result says nothing about the current light. A missing,
  private, incomplete or unrecognised explanation stays unknown. Never infer a reason from
  today’s settings or disclose the existence of a private event.
- Home uses at most the latest 128 confirmed on/off choices by this resident since permission.
  The example has two different local dates with Off in the 21:00–21:15 slot, ending before
  21:15. Suggest the start of that slot. Show the reported count, never invent individual
  timestamps. A reversal or another active writer blocks the proposal. Guest mode skips
  this daily schedule. A manual change takes priority for ten minutes. Keep owner pauses,
  longer existing holds and independent safety checks intact.

### Actions and results

- **Decline** cancels only this suggestion. **Stop using my choices** ends permission,
  clears the displayed evidence and discards the review. Home has no separate sample
  archive. Ordinary audit records and saved routines stay. On a missing answer hide
  the report immediately and read status before claiming withdrawal.
- **Save turned off** accepts the exact suggestion once, sending only the review reference
  and the decision. Home checks permission, time, target, original choices and other
  writers again. Acceptance ends permission. **Edit** cancels the offered review and
  copies only the schedule into a manual draft. Change the time, days or on/off action,
  keeping the same light, guest exception and manual priority. A fresh manual preview
  and separate permission to save are required. Manual editing leaves help as the person
  set it. Without a supported editor, keep the ordinary manual route.
- Both reviews last at most 30 seconds. On expiry leave the explanation readable while
  permission lasts. Replace Save with **Check again**. Never auto-refresh a decision.
  Recheck after a change. Never retry a write on a lost answer. Read the ordinary list
  and show only a verified result. An ambiguous match stays unknown.
- **Turn on routine** opens another confirmation for the saved rule. Recheck the current
  role, saved rule, equipment, writer, owner pause and restore state. Use only a separately
  authorised routine switch. Enabling schedules future work. It says nothing about a lamp
  reply. Turn it off again before removing it. Stopping help never changes saved rules.
  No action bypasses an existing writer.

### Layout and access

Use the shared Home frame, fonts, icons and tokens. The wide view shows the explanation
beside the choice. At 760 px or below put the explanation before the decision and stack
the cards. Let text and actions wrap. Keep safe areas, scroll clearance above the tabs,
48 px phone targets and 44 px desktop targets. The illustration carries no state.
Use labelled native fields, visible focus, a status announcement and a heading on each
change. Cancel takes focus in the confirmation. Escape or Back closes it without acting
and returns focus. If a focused review expires, move focus to Check again. Allow as many
fresh reviews as needed. Use the paired English and Dutch words in the app catalogs
when implementing the reviewed design.

## Repeat the checks

From the Whombat worktree root with Node 24 and the repository’s pnpm, run in order.
The browser walkthrough and captures open local files with the network disabled.

```sh
pnpm install --frozen-lockfile
fast-test run -- pnpm exec vitest run packages/home-api/test/v2-targets.test.ts packages/home-api/test/v2-roundtrip.test.ts packages/home-api/test/v2-rules.test.ts packages/client/src/homeBoxApp/household.test.tsx packages/client/src/homeBoxApp/roomPilot.test.ts packages/client/src/homeBoxApp/homeQuestion.test.ts
fast-test run -- sh -ec 'export PLAYWRIGHT_BROWSERS_PATH="$FAST_TEST_CACHE_DIR/home-reference"; pnpm --dir tools/visual exec playwright install --with-deps --only-shell chromium; node docs/design-handoff/home-assistance/journey.mjs'
node docs/design-handoff/home-assistance/render.mjs
fast-test
```

[Walkthrough](journey.mjs) and [pictures](render.mjs) use the following examples.
Use `?as=owner&state=` and the name below. Append `&theme=dark`, `&lang=nl`,
`&long` or `&shot` to change the theme, language, label length or hide the example links.

| Scenario | Expected observation |
| --- | --- |
| Routines → Optional help → No thanks | No grant. Use Rooms to switch and check a reply or make a manual routine, save off, enable, stop and remove. |
| Allow, `empty`, `private`, `held`, `waiting` | No prior activity on consent. Unknown reason, manual hold or pending reply as supplied. Check again can confirm only the matching result. |
| `proposal`, `inconsistent`, `conflict` | Two matching evenings produce a daily suggestion. Neither conflicting case offers Save. |
| Edit → 21:30 → Review routine | No original approval or evidence reused. Save off, stop help and find the edited schedule unchanged. |
| Decline → Stop using my choices, `late`, `expiredGrant` | Decline leaves consent intact. Withdrawal clears evidence. A missed response needs a status read. An expired grant cannot save. |
| `refused`, `revoking`, closed session | Access lost during save or activation clears private content, dialog and actions. |
| `changed`, 30-second expiry, `lost`, `unknown` | A changed review is unusable. Expiry needs a fresh review. Lost save or activation reads the list without repeating the action. |
| `paused`, `restore`, `competing` | No activation, including after navigating away and changing consent. |
| `loading`, `error`, `offline`, `unverified`, `unsupported`, `remote`, `invalid`, `&older` | No write action. Retry reads only. An unreachable box differs from a reachable Home without internet. |
| Member, guest, wall, widget, installer, agent | No proposal for a member. No private script loaded for shared or unsupported views. Ordinary room controls stay usable. |
| Both themes, English and Dutch | Keyboard, touch, dialog dismissal, expiry focus, accessibility scans and wrapping at 320 px with long names and doubled text. |

The companion checks cover the negotiated API, shared view, decision evidence, routine
permissions, room feedback and the independent private Chat path. The drawings exercise
the interactions. They do not establish an app connection to Home.

## Candidate and Beta verification

This is a verification checklist. A design commit produces no candidate. Do not start a
delivery from here. A combined release can also deploy the hosted app to production.

1. For the reviewed frontend candidate, record the exact Whombat and Home revisions with
   `git rev-parse HEAD` in each worktree. Match them to the proposed builds. Repeat the
   companion checks above and compare the web and phone demo screens with this design
   commit, including the refusal, pause and lost reply cases. Try an older box and the
   ordinary non-demo path. Neither should offer local help through Home API 2.13.
2. From the corresponding **standalone Home** worktree with its dependencies installed,
   run the following in order. The first two use simulated equipment. The third uses a
   disposable signed file, test keys and a recording installer. Expect the same lamp,
   charging and protective stop with help absent, refusal of unsupported actions, then
   `RESULT PASS` with the test root. This verifies the check itself only.

   ```sh
   pnpm exec vitest run services/core/test/assistance.test.ts
   pnpm exec vitest run services/core/test/assistance-offline.test.ts
   scripts/release-proof.sh --channel beta --self-test-mb 1
   ```

3. Require a separate Beta-only build record for each product being verified. Check its
   source revision, version, destination and digest against the reviewed candidate.
   A path that also publishes a production site, app or channel is out of scope. If there
   is no isolated companion build, report that gap and stop there. A Home release cannot
   establish which companion app was built.
4. Only after the matching signed Home Beta has been published separately, use the
   standalone Home checkout in the build environment with room for twice the download.
   Run `env -u RELEASE_PROOF_BASE_URL -u RELEASE_PROOF_ROOT scripts/release-proof.sh --channel beta`.
   Confirm Beta, the expected version and SHA-256, signatures against the pinned production
   root, a recorded pending boot and `RESULT PASS`. Reject test mode or a different latest
   release. The recording installer neither installs nor reboots a real Home.
5. Record the companion build identity and verify its own Beta distribution separately.
   Compare the private demo on a phone or simulator with these drawings. Keep signed-device
   checks, physical feedback and household observations separate from browser evidence.
   Leave the iPhone widget disabled. This checklist never authorises live control, a move,
   an update to a household or a production publish.
