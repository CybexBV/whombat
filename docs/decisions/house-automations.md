# Whombat House Automations (HOU-360…HOU-399, HOU-550…HOU-569)

Milestone 6 part 1 builds the pure house automation model, safety allowlist, runner placement decider, evaluator,
solar helpers, and runtime engine in `@whombat/core` (`packages/core/src/house/automations/`), shared by both the
house service (`apps/house`) and the server's direct-automation path. Accepted house-wide rules live in
[house.md](house.md) (HOU-39, HOU-40, HOU-50, HOU-51).

| # | Decision | Why |
|---|---|---|
| HOU-360 | The house automation model and engine live pure in `@whombat/core` with injected clock, timers, host effects, and random `randomIdBody` ids (`hdl_`, `hrun_`, `hctx_`). | Both `whombat-house` and the server run identical rules with zero Node I/O, deterministic tests, and restart-safe ids. |
| HOU-361 | House automations join Whombat's one Automations list: the row owns `id`, `name`, `enabled`, and outer version, while `HouseAutomationProgram` holds `revision`, triggers, conditions, and `steps`. | One unified list avoids parallel registries and keeps edits, toggles, and ownership in a single place. |
| HOU-362 | The engine accepts `HouseForeignStep` steps and executes them via `host.runForeignStep`, refusing them with `foreign_step_unsupported` when the host omits that hook. | Mixed server automations (such as a house trigger followed by `post_message`) run in the server through the same engine. |
| HOU-363 | Helpers sync between server and house service with last-writer-wins (`changedAt`) via `host.onHelperChanged(id, state, changedAt)` for local writes and `engine.applyHelper(remote)` for peer updates. | Both copies converge cleanly without echo loops, and untouched default states (`changedAt: 0`) yield to real persisted state. |
| HOU-364 | Sequence validation, allowlist, and placement memoise each sequence in O(V+E), cap expanded steps at 500 at save time, and enforce a 500-step per-run budget at runtime. | Prevents exponential blowup from nested sequence fan-out both when saving definitions and while executing runs. |
| HOU-365 | Solar math and schedules reuse `sunTimes`, `localParts`, and `nextFireAfter`, with saved interval anchors (`anchor` / `scheduleAnchors`) rebuilt only when revision, enabled state, or triggers change. | Periodic re-syncs and restarts never drift interval schedules, and DST policies and polar days stay consistent with core schedules. |
| HOU-366 | Presence treats `unknown` conservatively, `unavailable -> X` is ignored unless `from` says `unavailable`, events older than 2 min are ignored, and one change starts at most one run per automation. | Eliminates false runs on reconnects, silent phones, stale events, or overlapping triggers within one automation. |
| HOU-367 | Held triggers (`forSeconds`) rebuild on `start()` from state `lastChanged` and helper `changedAt`, firing overdue stretches once only when `lastActiveAt < dueAt <= now`. | In-progress holds survive restarts and downtime gaps while already-fired stretches and cold starts never double-fire. |
| HOU-368 | Allowlist checks run at save time and synchronously right before `executeCapabilityAction` after deadline and pending-action writes, re-checking revision and availability with zero awaits in between. | Closes race windows where an alarm disarms, a device changes class, or an automation is edited during persistence writes. |
| HOU-369 | Sirens require alarm-only triggers at save and run time, agreed host and live alarm firing status, a 5-min total cap per firing, and disarm turns off every siren including hardware-timed ones. | Bounds siren sound across repeated starts or restarts and guarantees hardware-timed sirens also silence on disarm. |
| HOU-370 | Watering deadlines save the new deadline before clearing a replaced one, treat thrown execution errors as `not_confirmed`, and clear on observed `off` only after start was confirmed. | A crash during replacement, a transport timeout, or an in-flight `off` poll can never drop a valve's shutoff deadline. |
| HOU-371 | `decideHouseAutomationPlacement` routes bridges, foreign steps, Dusty, mail, and approval to `server` (`ok: true`), returning `ok: false` only for broken, missing, cyclic, or oversized rules. | Keeps server-only features on the server with structured reasons while rejecting genuinely invalid programs. |
| HOU-372 | Rate limiting enforces both a sliding 10-runs-per-10s burst cap and `maxRunsPerHour`, drops history when automations or sequences are removed, and catches throwing host callbacks as `step_error`. | Stops rapid sensor loops quickly, prevents memory growth after deletions, and keeps `ignore`-mode runs from wedging on host failures. |
| HOU-373 | Startup recovery replays interrupted idempotent actions only within 60 s (`stale` if older or superseded) and restores persisted offline notices (`onPendingNoticeSet` / `onPendingNoticeCleared`). | Stops hours-old commands from replaying unexpectedly after downtime while preserving latest offline alerts across restarts. |

## Wired into Whombat (HOU-550…HOU-569)

House automations as rows of the Automations list, run by the house service or the server engine, one at a time
(`apps/server/src/house/automations-*.ts`, `apps/house/src/automations/`). Provisional session minor 50, migration
`0087_house_automations`.

| # | Decision | Why |
|---|---|---|
| HOU-550 | **A house automation keeps its triggers and steps only in its program.** The outer `triggers` and `steps` stay empty; saving refuses anything there. | One place says what it starts on and does, so the engines and the list never disagree. |
| HOU-551 | **One owner at a time.** `house_automations` keeps owner, target, revision and state; a move waits until the old engine said it stopped. | Two engines never switch the same light, even across a restart or an outage. |
| HOU-552 | **Placement is decided at save and again every 30 s.** All native parts run in the house service; anything else runs in the server. | A device that changes engine moves its automations without the owner doing anything. |
| HOU-553 | **The house service holds only copies it should run.** A copy to stop goes through `automations.remove`, whose answer says whether a run was still going. | The server learns the house stopped before it moves or turns one off, with no second message. |
| HOU-554 | **Turning off raises the revision and shows Turning off… until the house answers.** After two minutes with the house unreachable, the automation tells the owner once. | The owner knows a light may still switch, without a notice each time the house is briefly slow. |
| HOU-555 | **Deleting a house-run automation waits for the house.** Its row stays as turning off and goes once the house confirmed. | A deleted automation can't keep running unseen in the house. |
| HOU-556 | **A run is recorded once, when it ends.** House runs get trigger kind `house` and steps of kind `house`, kept once per `house:<runId>`. | Runs made while the server was down arrive later without duplicates, and history reads the same for both engines. |
| HOU-557 | **The server checks every foreign step again right before it runs and never acts on a house device through one.** A refusal is a refused step and the run fails. | Foreign steps skip the device allowlist by design, so one must never unlock or open anything. |
| HOU-558 | **Foreign steps run as the automation.** `post_message` posts, `dispatch_agent` posts a mention that wakes the agent, `request_approval` makes an approval card the engine waits on. | They behave like the same steps in other automations, with the same keys and audit. |
| HOU-559 | **Notices are said by the automation in its room or the owner's chat.** One made while the server was away says the local time; after an outage only each automation's latest is posted. | The owner hears what matters without a flood of old notices. |
| HOU-560 | **Helpers keep the newest value by `changedAt`.** An owner's change moves `changedAt` past the stored one; the house's value wins only when newer. | Both copies converge after an outage without echo loops. |
| HOU-561 | **The server keeps each person's Home, Away or Unknown; the owner changes it with `house.automations.presenceSet`.** The house gets each change at once. | One place keeps presence so both engines see the same people; phones can feed it later. |
| HOU-562 | **The house's spot is the box's place and time zone, sent again when it changes.** There is no op of its own. | The person sets the place once, and sunsets match the rest of Whombat. |
| HOU-563 | **The server engine keeps deadlines, schedule anchors, the alarm's firing start and its last-active time in Postgres.** Its pending actions aren't replayed after a restart. | An overdue valve or siren is switched off first after a restart, and an old command never surprises anyone. |
| HOU-564 | **A failed run and a refused run are watch checks that start off; a siren or valve not switched off at its deadline starts on.** | Only something wrong now that the owner can act on interrupts them by default. |
| HOU-565 | **House automations wait for the release gate (`0087_house_automations`).** Apps below minor 50 get them without the program, as automations they know. | A rollback never leaves an automation running that the older release can't stop. |
| HOU-566 | **A house automation has no Run now or test run yet.** Both engines can start one (`automations.runNow`, `triggerAutomation`), but no op asks them to. | A test run would switch real devices, and automations that start on their own aren't run by hand; it needs its own design. |
| HOU-567 | **One house per box: the engine serves the burrow whose house has native sources.** | The house service serves one house, so the wired house is the one it runs for. |
| HOU-568 | **Dusty reads the house in `automation_read` (devices with ids, helpers, sequences, spot, people) once the gate is open.** It drafts with `draft_automation` and the same checks. | Dusty never guesses ids, and a refused device comes back as a problem before any card. |
| HOU-569 | **The helper, sequence, presence and watch ops are owner-only, need minor 50, and stay out of Dusty's settings tools.** | They change what runs in the house, so they stay on the owner's own screens. |
