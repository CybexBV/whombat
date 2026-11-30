# Digger: Whombat's own engine (plan, reviewed draft)

Status: proposal, 30 November 2026, revised after one council round. Nothing here is decided until the owner accepts
it; then its choices become rows in `docs/decisions/digger.md` and `DECISIONS.md`.

## The goal

Today every turn runs on Hermes Agent v0.23.5 (Python, MIT), driven over ACP (HE-01). Digger is a second engine, built
by Whombat, that:

- does what Dusty needs from Hermes today, as well or better;
- is fast: little time between Send and the model starting, little memory on the box;
- runs beside Hermes, chosen per chat thread behind a developer switch, until it wins on a fixed set of tasks and in
  daily use. Then one engine stays and the other goes.

"On par with Hermes" means on par with **the part of Hermes Whombat uses**, not all of Hermes:

- Hermes is about 1.19 million lines of Python. About 30% is the engine; the rest is product: its messaging gateway,
  TUI, desktop app, dashboard, installers.
- Whombat switches much of the engine off.
- Whombat brings its own commands backend, web search, Vault logins, browser, tool policy, sign-ins, sandbox and pods.

Research behind this plan: four reports with file and line citations (1 Hermes inventory, 2 the contract Whombat
needs, 3 speed and language, 4 engines to build on), kept with the maintainers' notes.

## How it's staged

The plan decides early, on the owner's own route, and does the rest of the parity work only if Digger wins:

- A thread keeps the engine it started with, so threads on routes Digger doesn't have yet simply stay on Hermes.
- **Pilot:** the owner's daily Claude chats, about 10 weeks to a decision.
- **Parity:** the other routes and features, about 6–8 weeks more, only after a win.

## The main choices

### 1. Language: TypeScript on Node 24

The language is not what makes turns slow; the design is. Measured on The Beast:

- A turn's own CPU work is tens of milliseconds in any language: JSON for 2 MB in 2–5 ms, counting tokens in 24–62 ms,
  diffs in 1 ms.
- The seconds go to starting processes, cold pods, replaying history, starting `claude` for each model call, and large
  prompts.

What a faster language would and wouldn't change:

- Rust or Go would save about 40–60 MB of idle memory and about 100 ms of cold start. Neither matters for one warm
  engine, and neither touches the pod or Claude Code's time.
- OpenAI moved Codex to Rust for its installer, in-process sandboxing, memory and no garbage collection; it made no
  claim about turn speed.

TypeScript shares Whombat's Zod contracts, lint, tests and agent-runtime code, needs no new toolchain in Nix or CI, and
is what the repository's agents write best. Go is the fallback if Digger ever must be a separate small binary.

### 2. Shape: one warm engine in the person's pod, speaking Whombat's own protocol

**The process:**

- Digger is a long-lived Node process inside the person's pod. It is never in the runner, which keeps the pod's
  sandbox between the engine and the box.
- It starts only when a thread chooses it, not in every pod.
- A supervisor in the pod restarts it after a crash. CPU-heavy work (counting tokens over long histories, large diffs)
  runs off the main loop, so one slow task can't stall the engine.
- **Pilot: one Digger turn at a time per pod.** A second one waits, as a busy Hermes profile does today. Several at
  once comes with parity.

**The protocol:**

- Digger doesn't speak ACP. ACP's shape is a process per turn, and today's mapping drops what Digger needs to report:
  - Stop closes the turn's process;
  - steering is a `/steer` text trick;
  - cache reads and writes, rate limits, error codes and sign-in state have no ACP field.
- Instead, `TurnInput` goes in and `TurnEvent`s come out as Zod-checked JSON lines over the pod socket, keyed by turn
  id. These are the types the runner already uses (`packages/agent-runtime/src/contract.ts`).
- Hermes keeps ACP (HE-37 stands).

**Hermes and Digger in one pod:**

- While both engines exist, they run in the **same** person pod. They share its profile lock, its quiet moments for
  home steps, its commands holder and its Chromium. Switching between a Hermes thread and a Digger thread then never
  restarts the pod.
- `PodManager`, `TurnPod` (a `connect()` beside `spawnAcp`) and the Hermes-home service learn about the second engine.

**The runner and the server:**

- The engine is stored per thread, apart from the model provider.
- Claims, resume and retry know which engine a session belongs to; session ids are no longer assumed to be Hermes's.
- The pieces: `DiggerProvider` beside `HermesProvider` (the `AgentProvider` interface); the engine in
  `packages/digger`, added to the runtime's sources in `appliance/nix/lib/sources.nix` and shipped in the runtime
  bundle.

**Sessions and crash safety:**

- Sessions stay in memory while warm, and on disk as an append-only log per session. Each step is worked out from the
  saved log, so a cold pod resumes without a replay.
- Every tool call is written to the log before it runs and its result as soon as it finishes. After a crash, a write
  whose result never arrived is **not** run again: the turn stops and tells the person what may or may not have
  happened.
- Deleting a thread and Clear chats remove Digger's sessions from the pilot onward.

**The person's files:**

- Memory, `SOUL.md` and skills stay in the files the person already reads, in Hermes's format (`MEMORY.md`, `USER.md`,
  `skills/<name>/SKILL.md`), so switching engines keeps what Dusty knows.
- Writes use Hermes's own lock (`flock` on `MEMORY.md.lock`) and the same scan for injected instructions, when written
  and when read.
- Digger re-reads the files after a home step instead of needing the pod stopped.
- Digger's sessions are its own; Hermes's session database is not shared.

**No Hermes habits carried over:**

- Digger sends the current tool list and effort with each request, so a changed tool list doesn't force a new
  session.
- Hermes needed that only because it freezes a session's tools.

### 3. Libraries: our own small engine, designs borrowed

Don't fork a whole engine. Codex, Goose, OpenCode, OpenClaw and Hermes are each 150k to 1.2M lines with their own
direction, and most of each is what Whombat already owns.

- **The loop.** Ours, modelled on Pi's `pi-agent-core` (MIT):
  - check tool calls in order;
  - run read-only calls in parallel, but writes, approvals and conflicting file edits one after another (Hermes treats
    these as barriers too);
  - save results in the order the model asked;
  - steering and follow-up queues;
  - a guard against repeated calls.
- **Model transports.** Our own thin adapters on `@anthropic-ai/sdk`, `openai` and `fetch`, behind Digger's
  `Transport` interface. Specific transforms are copied from `pi-ai` and `@openclaw/ai` (both MIT). `pi-ai` itself is
  not a dependency: it hard-requires the AWS and Google SDKs and carries a Claude sign-in that pretends to be Claude
  Code (SUB-60).
- **The Claude subscription client.** A TypeScript port of DirectSDK's model client, scoped to what Whombat runs on
  Linux:
  - request admission, history replay, cancellation and the gateway client;
  - the check for extra usage before **every** billed request (CDS-06), failing closed;
  - Claude Code keeps its own caller name and reporting.

  DirectSDK's tests come along as fixtures. The Claude Code pin moves together with Digger, and a nightly run tests the
  newest Claude Code. This port is Digger's main upkeep cost: the work Nous does for us today becomes ours.
- **Designs to copy:**
  - compaction from Pi (cut points that never split a tool pair);
  - cache rules from Hermes (four Anthropic breakpoints) and Goose (changing context in a late block);
  - Codex's patch format;
  - Hermes's redaction and URL safety checks for the browser.

### 4. Speed targets

Targets cover what Digger controls. Wins that help both engines count for neither: trimming Whombat's MCP tools, which
are about 21k of a Claude prompt's ~45k tokens, and the pod's 15-minute idle stop.

| Measure | Digger target |
| --- | --- |
| Engine start to ready | ≤ 150 ms |
| Warm: turn received to model request sent (HTTP routes) | ≤ 50 ms p50, ≤ 150 ms p95 |
| Claude: first call of a turn, engine overhead on top of Claude Code's own start | ≤ 300 ms |
| Claude: each further call in a turn | ≤ 250 ms if the spike's spare `claude` holds up; otherwise Claude Code's own start time, measured |
| Resume a 200-message session | ≤ 20 ms warm, ≤ 200 ms from disk |
| Idle engine memory (without `claude` children) | ≤ 80 MB |
| Digger's own system prompt plus its built-in tools | ≤ 8k tokens |
| Input read from the prompt cache over a turn | at least Hermes's on the same route |

Phase 0 first measures today's Hermes on a real box, route by route: warm, and after the pod went idle. It reports the
time from claim to request and to first token, and total pod memory. Both engines are judged against that, not against
lab numbers.

## Phases

Each phase lands on `main` behind the developer switch, so Beta boxes carry it switched off. Estimates assume
agent-led work with the owner reviewing.

### Phase 0: groundwork and the Claude gate (about 2–3 weeks)

- **Decisions.** `docs/decisions/digger.md`, and the `DECISIONS.md` rows that change:
  - HE-01/HE-32 allow a second engine behind a developer switch;
  - HE-33, HE-38, HE-39, HN-07 and HN-W01 gain a Digger line;
  - HE-37 is unchanged.
- **The switch.**
  - A developer setting, off by default, and a per-thread engine choice in the contracts and the runner.
  - A thread keeps its engine.
  - Existing Hermes threads can't switch; Digger starts new threads.
- **The protocol and the pod.** The JSON-lines protocol, the supervisor, both engines in one pod, and the engine-aware
  claims and sessions. A skeleton Digger answers a turn with a fixed reply.
- **Timing logs.** The turn's phases are logged the same way for both engines: claim, ready, first request, first
  token, tools, final. Today's Hermes baseline is taken on a real box.
- **The yardstick:**
  - About 25 tasks from real Dusty use, plus 5 held back so the prompt isn't tuned to them.
  - Each task has pass/fail checks written down in advance: right tool used, right result, no policy breach.
  - Each runs at least 3 times per engine, on the same model, in a fixed test world (`db:seed`, FakeGitHub).
  - The owner reads answers blind, shuffled A/B.
  - The win rule is written now (below).
- **The Claude gate.** Before Phase 1 depends on it, measured with a real subscription, reporting on and a cold usage
  check:
  - the TypeScript client;
  - a fresh `claude` per call, as the baseline;
  - a spare `claude` as a separate experiment: at most one per pod, started only while a turn runs its tools, thrown
    away when the model, effort, tools or prompt change.

  If the spare saves less than 100 ms per call, it is dropped and the targets are set from the fresh baseline.

### Phase 1: first real turns on the owner's route (about 3 weeks)

- **The loop:** stop, steering, sessions with resume and crash safety, the prompt cache.
- **The route:** the Claude subscription, and its gateway form if the owner's Chat uses it (same client, another
  address).
- **Tools:**
  - Whombat's MCP tools, with credentials and the served list bound to each turn; connections reused, never shared
    between turns;
  - commands through the launcher and guard;
  - file tools;
  - the tool policy, fail-closed;
  - keyed asks.
- **Context:** the system prompt; memory (read, the `memory` tool, lock and scan); Whombat's four own skills, read
  only (settings, council, delegate, connection pages); usage and failure codes; the readiness check.
- **Tests:** a fake model transport inside Digger, not the Hermes stand-in; unit tests for the loop, policy,
  transports and protocol.

**Exit:** the owner chats with Digger on their own box on the Claude route, and the yardstick runs on both engines.

### Phase 2: the pilot (about 3 weeks)

- Compression, simple and in the turn first.
- Web search.
- Browser tools, with secret redaction and URL safety checks.
- Thread deletion and Clear chats.
- **The soak.** A reliability run (compression, cancel, steer, crash recovery, 429 and 529 answers) and security
  tests (policy fail-closed, capped turns, extra usage stopped, path and URL guards).
- Two weeks of the owner's daily use on Digger threads.

### Decision (end of Phase 2, about 10 weeks in)

**Digger wins only if all of these hold:**

- its yardstick pass rate is at least Hermes's, with the spread across runs reported;
- not one privacy breach, duplicated write or policy miss;
- it meets the speed targets on a real box;
- the owner prefers it in blind reading and daily use.

**If it loses:** Digger is removed. What it taught stays: the yardstick, the timing logs, the MCP trims.

### Parity, only after a win (about 6–8 weeks)

- **Routes:**
  - the ChatGPT subscription, with one owner of the login's refresh for both engines: one store in the runner, or the
    same `auth.lock` while both exist;
  - API keys (Anthropic, OpenAI, Chat Completions);
  - local models;
  - the gateway fallback.
- **Features:**
  - images and attachments;
  - outsiders' turns kept apart;
  - Vault login fill;
  - the review after an answer (memory and skills), `skill_manage` and the skills hub;
  - `session_search`, `delegate_task`, `execute_code`, `todo`, vision;
  - several turns at once per pod;
  - background compression.
- **Before Digger becomes the default:**
  - backup and restore of Digger's sessions;
  - old backups' Hermes memory and skills still restore;
  - a way back to Hermes for the first releases.
- **Then** Digger becomes the default in Beta, and Hermes and its glue are removed (about 19k lines). `agent-browser`
  first moves out of the Hermes package.

At parity Digger is roughly 12–15k lines, a guess to check at the decision: about 2.5k of it is the DirectSDK port, the
rest is the loop, transports, tools, protocol and tests.

## Risks and how we handle them

- **A Claude Code update breaks the main route on every box.** The pin moves with Digger, the nightly run tests the
  newest Claude Code, DirectSDK's fixtures stay, and Hermes remains the fallback until Digger has survived a few Claude
  Code releases.
- **Prompt quality.** Hermes's prompts carry hard-won judgement. Start from Whombat's persona text and Hermes's
  guidance, and trim only after the yardstick shows parity.
- **Two engines on the same files.** The same lock and scan for memory; one owner for ChatGPT's refresh once that route
  arrives.
- **Writes after a crash.** Logged before they run; never repeated blindly.
- **Speed credited wrongly.** Engine-neutral wins count for neither engine.
- **Double upkeep.** Hermes keeps its daily job; the decision has a fixed date.
- **Scope creep.** Nothing from the parity list starts before the decision.
