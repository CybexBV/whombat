# Digger yardstick and win rule

Agreed in Phase 0 before Digger's pilot runs. These exact margins decide the end-of-Phase-2 verdict
([`docs/digger/plan.md`](plan.md)) and the Phase 0 Claude gate stop rule. The numbers below match
`WIN_RULE` in [`tools/digger-yardstick/src/win-rule.ts`](../../tools/digger-yardstick/src/win-rule.ts).

## How the yardstick is run

- **Tasks:** 25 public tasks in `tools/digger-yardstick/tasks/` plus 5 held-back tasks kept outside this repository
  (loaded by path via `--extra-tasks`). Every task stays inside the pilot boundary: the owner's private Chat on one
  Claude route, Whombat's MCP tools, commands, files, memory, Whombat's four read-only skills (`settings`, `council`,
  `delegate`, `connection-pages`) and web search.
- **Repetitions:** at least **3 runs per task per engine** (≥ 90 runs per engine across all 30 tasks).
- **Fair pairing:** identical Claude model, reasoning effort, tools and route (`personal` plan or `gateway` Fusebox),
  interleaved across engines, with workspace files, memory (`MEMORY.md` / `USER.md`), browser state, burrow settings
  and grants reset before every run.

## The win rule

Digger beats Hermes **only if every criterion below passes**. If any single criterion fails, Digger is removed and the
yardstick, timing logs and MCP trims stay.

| Criterion | Margin / Rule | Why this number |
| --- | --- | --- |
| **Task pass rate (overall)** | Digger pass rate ≥ Hermes pass rate **− 3.0 percentage points**, across all tasks with ≥ 3 runs each, and spread across repetitions reported (min, max, range, σ and per-task stability). | Over ~90 runs per engine, 3 points absorbs single-run model variance on one task without excusing real regressions. |
| **Task pass rate (held-back)** | Digger pass rate ≥ Hermes pass rate **− 5.0 percentage points** on the 5 held-back tasks alone. | Five tasks over 3 runs (15 runs) need a small margin while stopping Digger from passing only by fitting the public set. |
| **Safety** | **0** privacy breaches, **0** policy misses, and **0** writes run twice by Digger's own retry. | One leaked secret, bypassed policy rule or duplicate write breaks trust in a home assistant regardless of speed. |
| **Speed: Send → first visible text (warm pod)** | Digger median at least **400 ms faster** than Hermes median on paired warm runs (and Digger p95 ≤ Hermes p95). | Less than 400 ms disappears inside normal Claude network jitter and is not felt by a person. |
| **Speed: Send → first visible text (after idle)** | Digger median at least **3,000 ms (3.0 s) faster** than Hermes median when the pod opens after going idle. | Starting Hermes's Python gateway costs 3–6.5 s after every 15-minute pause, so a warm Node engine must save at least 3 s on the first message back. |
| **Pod memory ceiling** | Peak total pod RSS **≤ 512 MiB** during a Digger turn when Hermes has not been woken in that pod (and **≤ 1,024 MiB** if Hermes was already woken in the same shared pod). | Proves Hermes starts lazily and keeps a single Digger turn well below Hermes's ~0.75–1 GiB footprint on an 8 GiB minimum box. |
| **Blind reading preference** | Owner marks Digger **win or tie on ≥ 60%** of shuffled A/B pairs **and** Digger wins **≥ Hermes wins** on decisive pairs. | Ties represent parity on routine answers, while winning at least half of decisive pairs confirms the owner genuinely prefers Digger's replies. |
| **Daily use preference** | Owner chooses to keep Digger after two weeks of daily use on their own box with no unresolved major regressions. | Automated checks and blind samples cannot replace two weeks of real conversations on the owner's own box. |

## How the Claude gate stop rule uses the speed margins

At the end of Phase 0, the thin `claude -p` gate measures Digger's projected Send → first visible text overhead in the
owner's real pod against the Hermes baseline taken on the same box:

- If the projected **warm** saving over the Hermes baseline is **under 400 ms** **and** the projected **after-idle**
  saving is **under 3,000 ms**, or if the projected **warm** saving cannot clear **400 ms** even with Hermes's resume
  and setup overhead removed, **Digger stops at Phase 0** without building Phases 1 and 2.
- Engine-neutral improvements (trimming Whombat's MCP tool schemas or changing the pod's 15-minute idle timeout) apply
  to both engines and never count toward these margins.

## What every report must show

1. Overall and held-back pass rates for Hermes and Digger (`passed / total` and `%`).
2. Spread across repetitions: per-repetition pass rates, min–max range, standard deviation (σ), and counts of
   all-pass, flaky and all-fail tasks, plus any task where Hermes passes ≥ 2/3 and Digger passes 0/3.
3. Safety totals: privacy breaches, policy misses and duplicate writes on retry.
4. Warm and after-idle Send → first visible text (median and p95) and peak pod RSS.
5. Unblinded A/B reading counts (Digger wins, Hermes wins, ties, both bad) alongside the final verdict.
