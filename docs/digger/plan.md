# Digger: Whombat's own engine (plan, draft for review)

Status: proposal, 30 November 2026. Nothing here is decided until the owner accepts it; then its choices become rows in
`docs/decisions/digger.md` and `DECISIONS.md`.

## The goal

Today every turn runs on Hermes Agent v0.23.5 (Python, MIT), driven over ACP (HE-01). Digger is a second engine, built
by Whombat, that:

- does what Dusty needs from Hermes today, as well or better;
- is fast: little time between the person pressing Send and the model starting, and little memory on the box;
- runs beside Hermes, chosen per chat thread behind a developer switch, until it wins on a fixed set of tasks and in
  daily use. Then one engine stays and the other goes.

"On par with Hermes" means on par with **the part of Hermes Whombat uses**, not all of Hermes:

- Hermes is about 1.19 million lines of Python. About 30% is the engine; the rest is product: its messaging gateway,
  TUI, desktop app, dashboard, installers.
- Whombat switches much of the engine off: the curator, titles, tool search, cron, kanban, connectors, LSP, telemetry,
  `browser_exec`.
- Whombat brings its own commands backend, web search, Vault logins, browser, tool policy, sign-ins, sandbox and pods.

Research behind this plan: four reports with file and line citations (1 Hermes inventory, 2 the contract Whombat
needs, 3 speed and language, 4 engines to build on), kept with the maintainers' notes.

## What Digger must do

The full table is report 2, §10.

**For a good everyday turn (Digger v1):**

- **Turns:**
  - The runner's event stream (session, thinking, text, tool call and result, final, error with retryable and sign-in
    state).
  - Stop and cancel.
  - One session per thread that resumes with only the new messages.
  - A fresh session when the route or the served tools change.
  - Steering: follow-ups go into a running turn.
- **Tools:**
  - Whombat's MCP tools, with the per-turn token and served list.
  - Commands through Whombat's launcher and guard.
  - File tools: read, write, patch and search, with `~` mapped and the profile kept out.
  - The tool policy, enforced fail-closed: keys, capped, outsiders, assessment, ahead, update note, reply only.
  - Keyed asks to the person.
- **Model routes:**
  - Claude subscription, with Claude Code as the model client and extra usage stopped (CDS-06).
  - ChatGPT subscription: Codex Responses, OAuth with refresh, and fast replies.
  - The person's API key: Anthropic Messages, OpenAI Responses, Chat Completions.
  - The AI gateway, with its fallback to the subscription.
  - A local model.
  - Model and effort per turn.
- **Context:**
  - Images and attachments.
  - Context compression on the same route.
  - The system prompt: `SOUL.md`, `whombat.md`, notes and base guidance.
  - Memory in `MEMORY.md` and `USER.md` (same format and limits), with the `memory` tool.
- **Reporting:** usage and rate-limit windows, failure codes.
- **Web:** web search on the Brave key, browser tools on Whombat's Chromium, Vault login fill.
- **Running:**
  - Outsiders' turns kept apart.
  - Running in the managed sandbox and the pod.
  - A readiness check.
  - The scripted test path.

**For parity (later):**

- The memory and skill review after an answer.
- Skills (`skill_manage`, Whombat's own skills) and the skills hub.
- Tools: `session_search`, `delegate_task`, `execute_code`, `todo`, `vision_analyze`, keeping site logins.
- Archive, backup and restore of sessions; the sessions list and prune.
- Lending ChatGPT to outsiders.
- Several turns at once per pod.

**Not needed:**

- Cron, kanban, connectors, TTS, image generation.
- Hermes's gateway and multiplexer.
- The Hermes quirks Whombat works around today.
- The plugin's 50 Hermes modules (22 private names, 5 runtime patches). None of that carries over.

## The main choices

### 1. Language: TypeScript on Node 24

The language is not what makes turns slow; the design is. Measured on The Beast:

- A turn's own CPU work is tens of milliseconds in any language: JSON for 2 MB in 2–5 ms, counting tokens in 24–62 ms,
  diffs in 1 ms.
- The seconds go to starting processes, cold pods, replaying history, and prompts of about 45k tokens (78% tool
  definitions).

TypeScript because:

- it shares Whombat's Zod contracts, lint, tests and agent-runtime code;
- official SDKs exist for ACP (the runner already uses its client side), MCP, Anthropic and OpenAI;
- no new toolchain in Nix or CI;
- the repository's agents write it best;
- Pi, a Node engine, uses about the CPU of Codex (Rust) per task and less memory.

Other languages:

- **Rust** gains nothing measurable here. Codex moved to Rust for its installer and in-process sandboxing, not speed.
  The best Rust base, Goose's `oi-kit`, is still alpha.
- **Go** is the fallback if Digger ever has to be a separate small binary.
- **C++** isn't considered.

### 2. Shape: one warm engine per pod, speaking ACP

- **The process.** Digger is a long-lived Node process in the person's pod: one per pod, serving all of that person's
  threads. No process per turn and none per model call.
  - It talks to the runner over ACP, agent side (`@agentclientprotocol/sdk`, the v1 subset the runner uses today), so
    the runner's ACP client, event mapping and scripted stand-in are reused.
  - The runner gets a `DiggerProvider` beside `HermesProvider` (`AgentProvider`, `packages/agent-runtime/src/contract.ts`).
- **The code:**
  - The engine: `packages/digger`.
  - The provider: `packages/agent-runtime/src/digger/`.
  - Digger ships inside the runtime bundle like the rest of the workspace, with no separate Nix package. Phase 0
    checks this.
- **MCP.** Whombat's tools are reached with the official MCP SDK over one persistent connection per session, not a
  bridge process per turn.
- **Sessions:**
  - Kept in memory while warm, and on disk as an append-only log per session.
  - Each step is worked out from the saved conversation (Goose's rule), so a crash or a cold pod resumes without a
    replay.
  - A thread keeps the engine it started with (HN-07).
- **The person's files.** Memory, `SOUL.md` and skills stay in the files the person already reads, in Hermes's format:
  `MEMORY.md`, `USER.md`, `skills/<name>/SKILL.md`. Switching engines keeps what Dusty knows. Digger's sessions are its
  own; Hermes's session database is not shared.

### 3. Libraries: build our own, borrow designs

Don't fork a whole engine. Codex, Goose, OpenCode, OpenClaw and Hermes are each 150k to 1.2M lines with their own
direction, and most of each is what Whombat already owns. Codex speaks only OpenAI's Responses API.

- **The loop.** Written by us, modelled on Pi's `pi-agent-core` (MIT, about 2,500 lines), which we may copy in:
  - check tool calls in order;
  - run the allowed ones in parallel;
  - save results in the order the model asked;
  - steering and follow-up queues;
  - a guard against repeated calls.
- **Model transports.** Behind Digger's own `Transport` interface:
  - Start with `pi-ai` (MIT) pinned for Anthropic Messages, OpenAI Responses, Chat Completions and the ChatGPT Codex
    route.
  - Replace it with our own adapters on the official SDKs wherever we need control: caching, reasoning replay, the
    gateway.
  - Pi's Claude sign-in pretends to be Claude Code: never configured (SUB-60).
- **Claude subscription.** A TypeScript port of DirectSDK's model client (MIT): `claude` runs per request with its own
  tools off, Claude Code keeps its own caller name, telemetry is on, and extra usage is stopped. A spare `claude` is
  started ahead of the next call to hide its 0.5–1.3 s start. The Phase 0 spike decides how far this goes.
- **Designs to copy:**
  - compaction from Pi (cut points that never split a tool pair) and OpenCode (summarise in the background);
  - cache rules from Hermes (four Anthropic breakpoints) and Goose (the turn's changing context in a late block, so the
    cached prefix stays byte-identical);
  - Codex's patch format and command-policy rules;
  - memory upkeep from OpenCode and OpenClaw.
- **Whombat's plugin logic.** Moves from Python into TypeScript next to the runner code that drives it: the policy, the
  commands backend, the browser and Vault tools, web search.

### 4. Speed targets

| Measure | Hermes today | Digger target |
| --- | --- | --- |
| Engine cold start to ready | 3–7 s (6.1–6.5 s turn start in a new pod, HN-W19) | ≤ 150 ms |
| Warm: prompt received to model request sent | 0.6–1.5 s | ≤ 50 ms p50, ≤ 150 ms p95 (≤ 300 ms through Claude Code) |
| Runner claim to first model request, warm / after an idle hour | about 1–2 s / 6–7.5 s | ≤ 300 ms p50 / ≤ 600 ms p95 |
| Overhead per extra model call in a turn | 0.5–1.3 s on Claude (process per call) | ≤ 30 ms over HTTP, ≤ 250 ms through Claude Code |
| Resume a 200-message session | 0.3–0.6 s (history replayed) | ≤ 20 ms warm, ≤ 200 ms from disk |
| Idle engine memory | 350–400 MB | ≤ 80 MB |
| Static prompt | about 44.7k tokens | ≤ 25k tokens |
| Input read from the prompt cache | not measured | ≥ 90% |

These are lab numbers from The Beast. A laptop-class box is 1.2 to 4 times slower, so Phase 0 adds the same timing logs
to both engines and measures on a real box.

## Phases

Each phase ends with something to try, and lands on `main` behind the developer switch, so Beta boxes carry it switched
off. Estimates assume agent-led work with the owner reviewing.

### Phase 0: groundwork (about 1 week)

- **Decisions.** `docs/decisions/digger.md` and the `DECISIONS.md` rows: HE-01/HE-32 allow a second engine behind a
  developer switch; HE-33, HE-38, HE-39, HN-07 and others gain a Digger line (report 2, §8).
- **The switch.**
  - A developer setting, off by default and shown only when turned on for a box.
  - A per-thread engine choice in the Chat picker, in the contracts (Zod) and the runner.
  - A thread keeps its engine.
- **The yardstick.**
  - About 25 fixed tasks from real Dusty use: answer a question, check a server, draft an email, an automation step, a
    file edit, a repository change, a browser lookup, a follow-up mid-turn, a long chat that needs compression.
  - Run on a test box against both engines and scored automatically: tool use, outcome checks, failures, tokens and
    time. The owner reads the answers side by side.
  - It also checks each new Hermes release.
- **Timing logs.** The turn's phases are logged the same way for both engines (claim, ready, first request, first
  token, tools, final), so every target above is measured, not estimated.
- **The skeleton.** `packages/digger` answers ACP `initialize`, `session/new` and `session/prompt` with a fixed reply.
  `DiggerProvider` runs it in a pod.
- **The spike.** The Claude subscription model client in TypeScript, measured against DirectSDK, including the spare
  `claude`.

**Exit:** the switch picks Digger for a thread on a development box; the yardstick runs on Hermes; the spike's numbers
are known.

### Phase 1: first real turns (about 3 weeks)

- **The loop:** parallel tools, steering, stop; sessions with resume; the per-provider prompt cache.
- **Tools:** Whombat's MCP tools; commands through the launcher and guard; file tools; the policy, fail-closed; keyed
  asks.
- **Routes:** Claude subscription, API key (all three wire formats) and local.
- **Context:** the system prompt, memory (read, and the `memory` tool), usage and failure codes, the readiness check.
- **Tests:** the scripted path; unit tests for the loop, policy, transports and reducers.

**Exit:** the owner chats with Digger on their own box on the Claude subscription. The yardstick runs on both engines,
and Digger meets the warm targets.

### Phase 2: everyday use (about 3 weeks)

- **Routes:** the ChatGPT subscription (Codex OAuth with refresh, fast replies, honest `originator`); the AI gateway
  with its fallback.
- **Context:** compression in the background, images and attachments, effort fitted to the model.
- **Web:** web search, browser tools and Vault login fill.
- **Outsiders:** their turns kept apart, with no memory.

**Exit:** Digger handles the owner's daily use, and its yardstick score is at least Hermes's on the v1 tasks.

### Phase 3: parity (about 3–4 weeks)

- **Learning:** the review after an answer (memory and skills), skills and `skill_manage`, Whombat's own skills, and
  the skills hub. The hub may stay Hermes-backed for a while.
- **Tools:** `session_search`, `delegate_task`, `execute_code`, `todo`, vision, keeping site logins.
- **Sessions:** archive, backup and restore; the sessions list and prune.
- **Other:** ChatGPT lending, several turns at once per pod.

**Exit:** every "v1" and "later" row in report 2, §10 is done or consciously dropped.

### Phase 4: decide (about 2 weeks, on a fixed date)

- **Evidence:**
  - the yardstick on both engines, with each release;
  - the speed targets on a real box;
  - two weeks of the owner's daily use;
  - failure and retry counts from the timing logs.
- **If Digger wins:**
  - it becomes the default in Beta first;
  - Hermes and its glue are removed: about 7,000 lines of Hermes-only TypeScript, the 3,800-line plugin, the vendored
    DirectSDK, the latest-tested Hermes job and the Nix package;
  - the decisions are updated.
- **If it doesn't:** Digger is removed, and what we learned (the yardstick, the timing logs, the prompt trims) stays.

**Total:** about 12–13 weeks to the decision.

## Risks and how we handle them

- **Provider quirks are the hardest part.** Examples: thinking signatures, Responses reasoning items, Chat Completions
  dialects, error handling and retries. Use pi-ai's tested transforms, follow Hermes's error classification, and put
  every live failure into a test.
- **Prompt quality.** Hermes's prompt builder and review prompts carry hard-won judgement. Start from Whombat's own
  persona text, and compare on the yardstick before trimming.
- **The Claude route runs through the CLI.** It is Whombat's main route and the slowest part. The Phase 0 spike decides
  the design before Phase 1 depends on it, and DirectSDK's upstream changes are followed by hand.
- **Double upkeep for about three months.** Hermes keeps its daily job, Digger lands behind the switch, and Phase 4 has
  a fixed date.
- **Scope creep.** Product features stay out of Digger until Phase 4: cron, connectors, a TUI. Anything Whombat
  already owns stays Whombat's.

## Questions for the reviewers

1. Is TypeScript on Node the right call, given the speed evidence (report 3)? Would Rust or Go change any target that
   matters?
2. pi-ai behind our own interface, or our own adapters from the start?
3. Is the Claude subscription route through a TypeScript port of DirectSDK sound? Is a spare `claude` a safe way to
   hide its start time?
4. Is the v1 list right? What's missing, and what could move later?
5. Are the phases and estimates realistic? Is the yardstick enough to decide on?
