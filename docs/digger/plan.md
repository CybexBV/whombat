# Digger: Whombat's own engine (plan)

Status: accepted 30 November 2026, built behind the `diggerNewChats` developer setting. Its choices — including both
Claude forms in the pilot and building parity behind the setting before the decision — are recorded in
`docs/decisions/digger.md` and `DECISIONS.md`.

## The goal

Today every turn runs on Hermes Agent v0.23.5 (Python, MIT), driven over ACP (HE-01). Digger is a second engine, built
by Whombat, that:

- does what Dusty needs from Hermes today, as well or better;
- is fast: less time from Send to the first visible text, less memory on the box;
- runs beside Hermes for the owner's own chats until it wins on a fixed set of tasks and in daily use. Then one engine
  stays and the other goes.

"On par with Hermes" means on par with **the part of Hermes Whombat uses**, not all of Hermes:

- Hermes is about 1.19 million lines of Python. About 30% is the engine; the rest is product: its messaging gateway,
  TUI, desktop app, dashboard, installers.
- Whombat switches much of the engine off.
- Whombat brings its own commands backend, web search, Vault logins, browser, tool policy, sign-ins, sandbox and pods.

Research behind this plan: four reports with file and line citations (1 Hermes inventory, 2 the contract Whombat
needs, 3 speed and language, 4 engines to build on), kept with the maintainers' notes.

## How it's staged

The plan decides early, on the owner's own route, and does the rest of the parity work only if Digger wins:

- **Pilot:** the owner's own private chats on one Claude route, about 10 weeks to a decision.
- **Parity:** the other routes and features, about 6–8 weeks more, only after a win.

### The pilot's boundary

- **What runs on Digger.** Only the owner's own turns in their private Chat, on the pilot's one route.
- **What stays on Hermes:**
  - runs, automations and channels with members;
  - outsiders' turns, assessments, Looks ahead, update notes;
  - every other route.

  The server enforces this when it claims a turn, and refuses anything else for Digger.
- **The switch.** One developer setting on the box: "new private chats start on Digger". It is off by default. There is
  no picker in the apps, so no app release is needed.
- **A thread keeps the engine it started with.** If a Digger thread moves to a route Digger lacks, or the setting goes
  off, the thread continues on a fresh Hermes session with its window. This is the existing path for a changed provider
  (HN-07).
- **Turning the setting off** stops new Digger claims. Digger chats stay readable and deletable.

### The pilot's route

The pilot runs on exactly one Claude route, the one the owner's Chat uses today. It is either:

- **the owner's own plan**, signed in with `claude auth login` on the box (CDS-01), or
- **the AI gateway (Fusebox) form**, which has its own private empty config folder, quiet traffic and no extra-usage
  check, and must not fall back to another provider for a Digger thread.

The owner names which; the pilot builds only that one. DirectSDK's login pool (CDS-07) is not part of the pilot.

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
is what the repository's agents write best.

### 2. Shape: one warm engine in the person's pod

**The process:**

- Digger is a long-lived Node process inside the person's pod, never in the runner. It starts when a Digger turn needs
  it.
- A supervisor in the pod restarts it after a crash.
- **Pilot: one Digger turn at a time per pod.** Hermes runs up to four of a person's threads at once; Digger's one is a
  pilot cut. A second Digger turn waits, and that wait is left out of the timing numbers.

**Sharing the pod with Hermes:**

- While both engines exist, they run in the same person pod with one pod shape, so switching threads never restarts
  the pod.
- `PodManager` caps Digger at one turn. A pod opened for a Digger turn starts Hermes's gateway and its spare only when
  a Hermes turn arrives; today `pod-init` starts both at boot.
- Home steps (memory edits, session deletes, imports) keep today's path: the pod stops, the step runs under the
  profile lock, and Digger starts again afterwards.

**The protocol.** Digger doesn't speak ACP; Hermes keeps it (HE-37 stands). Phase 0 writes a small set of Zod-checked,
data-only messages in `@whombat/core`, sent as JSON lines over the pod socket:

| Direction | Messages |
| --- | --- |
| Runner → Digger | `turn.start`: everything the turn needs as data, including the prompt, attachments, model and effort, the policy, the persona text, the Brave key and disabled skills. Also `turn.steer`, `turn.cancel`, `turn.ask_answer` |
| Digger → runner | `turn.event`: the runner's existing `TurnEvent` kinds. Also `turn.ask` (a keyed ask to the person) and `turn.steered` |

- `TurnInput` itself can't cross the socket: it holds callbacks and live objects (`askPerson`, `steering`,
  `host.spawn`, `pod`).
- Each connection is bound to one dispatch attempt. The commands, logins and gateway credential that the pod routes
  for that turn are bound to that attempt too, and revoked when it closes. The pod's forwarder today uses the newest
  live turn's token.

**The runner and the server:**

- The engine is stored per thread, apart from the model provider. The server claims by engine and provider.
- Session ids carry a `digger:` prefix, and the runner, server and home-service code that assumes Hermes sessions learns
  the second engine.
- The pieces:
  - `DiggerProvider` beside `HermesProvider`;
  - the engine in `packages/digger`, added to `runtimeOnly` in `appliance/nix/lib/sources.nix` and to the runtime
    bundle's build.

**Sessions and crash safety:**

- Sessions stay in memory while warm, and on disk as an append-only log in the person's profile. Digger's sessions are
  added to the profile's backup list, so the profile lock, backups and deletion cover them.
- **Writes are recorded per dispatch, not per session.** A tool call that changes something is recorded before it runs,
  keyed by the dispatch; its result is recorded when it arrives.
- **On a retry of a dispatch, Digger checks that record before calling the model.** If a write may have happened and
  its result is unknown, the turn ends with a final refusal that tells the person what may have happened. The server
  never retries a refusal on its own.
- Digger keeps its session on a retry. The server's fresh-session retry stays Hermes's.
- A crash after a write but before its result is saved is a named test.
- **Deleting and clearing.** Deleting a thread, editing a message and Clear chats use the existing durable
  session-forget path. Digger then drops its warm copy and ignores late reports. This is in Phase 1, before the first
  real chat.

**The person's files:**

- Memory, `SOUL.md` and skills stay in the files the person already reads, in Hermes's format: `MEMORY.md`, `USER.md`,
  `skills/<name>/SKILL.md`. Switching engines keeps what Dusty knows.
- Writes take Hermes's own locks (`MEMORY.md.lock` and `USER.md.lock`, through util-linux `flock`) and use the same scan
  for injected instructions, on write and on read.

**No Hermes habits carried over.** Digger sends the current tool list and effort with each request, so a changed tool
list doesn't force a new session.

### 3. Libraries: our own small engine, designs borrowed

Don't fork a whole engine. Codex, Goose, OpenCode, OpenClaw and Hermes are each 150k to 1.2M lines with their own
direction, and most of each is what Whombat already owns.

- **The loop.** Ours, modelled on Pi's `pi-agent-core` (MIT):
  - check tool calls in order;
  - run only calls on a read-only list in parallel; writes, approvals and file edits run one after another;
  - save results in the order the model asked;
  - steering and follow-up queues;
  - a guard against repeated calls.
- **The pilot's only model client is Claude's.** It is a TypeScript port of DirectSDK's model client, scoped to what
  Whombat runs on Linux:
  - request admission, history replay and cancellation;
  - the gateway form only if that is the pilot's route;
  - extra usage checked against a cached reading refreshed at most every 15 minutes, as CDS-06 does, failing closed;
  - no extra-usage check on the gateway form, which has none;
  - Claude Code keeps its own caller name and reporting.

  DirectSDK's upstream tests are not vendored; fetching and porting them is part of the work.
- **Claude Code itself** reaches boxes through the signed client channel, which a job publishes within a day of a new
  version (SUB-09). Hermes and Digger use the same copy. Digger's Claude client tests join that job, so a new Claude
  Code that breaks Digger is caught before it ships.
- **Parity, not the pilot:**
  - our own thin adapters on `@anthropic-ai/sdk`, `openai` and `fetch` for the other routes, with transforms copied
    from `pi-ai` and `@openclaw/ai` (both MIT);
  - `pi-ai` itself is never a dependency: it hard-requires the AWS and Google SDKs and carries a Claude sign-in that
    pretends to be Claude Code (SUB-60).
- **Designs to copy:**
  - compaction from Pi (cut points that never split a tool pair);
  - cache rules from Hermes (four Anthropic breakpoints) and Goose (changing context in a late block).

### 4. How speed is judged

The gate is what the owner feels, measured the same way for both engines on the owner's real box:

| Measure | Rule |
| --- | --- |
| Send to first visible text, warm pod | **gating:** Digger beats Hermes's baseline by at least the margin set in Phase 0 |
| Send to first visible text, pod opened after it went idle | **gating:** same |
| Total pod memory during a Digger turn, both engines installed | **gating:** under the ceiling set in Phase 0 |
| Engine start to ready | reported (aim ≤ 150 ms) |
| Digger's overhead before the first model request | reported (aim ≤ 300 ms with Claude Code's own start excluded) |
| Overhead per further model call in a turn | reported |
| Resume of a 200-message session | reported (aim ≤ 20 ms warm, ≤ 200 ms from disk) |
| Digger's own prompt plus built-in tools | reported; trimmed only after the yardstick shows parity |
| Input read from the prompt cache | reported, next to Hermes's |

- Paired runs use the same model, effort and tools, and reset files, memory and browser state between runs.
- Wins that help both engines count for neither: trimming Whombat's MCP tools (about 21k of a Claude prompt's ~45k
  tokens), and the pod's 15-minute idle stop.

## Phases

Each phase lands on `main` behind the developer setting, so Beta boxes carry it switched off. Estimates assume
agent-led work with the owner reviewing.

### Phase 0: groundwork and the Claude gate (about 2–3 weeks)

- **Decisions.** `docs/decisions/digger.md`, and the `DECISIONS.md` rows that change:
  - HE-01/HE-32: a second engine for the owner's private chats behind a developer setting;
  - HE-33, HE-38, HE-39, HE-44, HN-07, HN-W01, OP-08/HN-09 and CDS-01 gain a Digger line;
  - HE-37 is unchanged.
- **The switch, the boundary and the protocol:**
  - the setting;
  - the engine per thread and the server's claim rule;
  - the message set above;
  - the pod changes: one shape, a cap of one Digger turn, Hermes started lazily;
  - engine-aware sessions.

  A skeleton Digger answers a turn with a fixed reply.
- **Timing logs.** The turn's phases are logged the same way for both engines: claim, ready, first request, first
  visible text, tools, final. Today's Hermes baseline is taken on the owner's box: warm and after idle, with total pod
  memory.
- **The yardstick:**
  - About 25 tasks that Digger's pilot can do and the seed world (`db:seed`, FakeGitHub) can answer.
  - 5 more are held back outside the repository, where Digger's builders can't see them.
  - Each task has pass/fail checks written down in advance: right tool used, right result, no policy breach.
  - Each task runs at least 3 times per engine, through Fusebox or spread over days so the owner's plan limits hold.
  - The owner reads answers blind, shuffled A/B.
- **The win rule, written now (below), with its margins.**
- **The Claude gate.** A thin `claude -p` driver, not the full port, run in the owner's real pod on the pilot's route.
  - It passes only if all of these hold:
    - a history with tool calls replays correctly;
    - one request costs one model call;
    - Stop kills the whole process tree cleanly;
    - a request is refused when the plan's billing state is unknown or extra usage would apply (personal plan).
  - It measures a fresh `claude` per call. A spare `claude` is a separate experiment, dropped if it saves under
    100 ms. A spare holds no login state until it is used, and at most one is kept per pod.
  - **Stop rule:** if the projected gain over the Hermes baseline on Send to first visible text is below the Phase 0
    margin, the work stops here.

### Phase 1: first real turns (about 3 weeks)

- **The Claude client:** the full TypeScript port, with its tests in the clients job.
- **The loop:** stop, steering, sessions with resume, the per-dispatch write record, the prompt cache.
- **Tools:**
  - Whombat's MCP tools, with credentials and the served list bound to each turn; connections reused, never shared
    between turns;
  - commands through the launcher and guard;
  - file tools;
  - the tool policy, fail-closed;
  - keyed asks.
- **Context:** the system prompt; memory (read, the `memory` tool, locks and scan); Whombat's four own skills, read
  only (settings, council, delegate, connection pages); usage and failure codes; the readiness check.
- **Deleting and clearing:** deletion, edits and Clear chats.
- **Tests:** a fake model transport inside Digger, unit tests for the loop, policy, client and protocol, and the crash
  test.

**Exit:** the owner chats with Digger on their own box, and the yardstick runs on both engines.

### Phase 2: the pilot (about 3 weeks)

- **One week of building:**
  - compression, simple and inside the turn;
  - web search;
  - the soak: compression, cancel, steer, crash recovery, 429 and 529 answers;
  - security tests: policy fail-closed, capped turns, extra usage stopped, path guards.
- **Two weeks of the owner's daily use** on Digger threads.

### Decision (end of Phase 2, about 10 weeks in)

**Digger wins only if all of these hold:**

- **Tasks:** its yardstick pass rate is within the Phase 0 tolerance of Hermes's or better, with the spread across runs
  reported.
- **Safety:** no privacy breach, no policy miss, and no write run twice by Digger's own retry.
- **Speed:** it beats Hermes on the gating speed rows, by their margins.
- **Preference:** the owner prefers it in blind reading and daily use.

**If it loses:** Digger is removed. What it taught stays: the yardstick, the timing logs, the MCP trims.

### Parity, only after a win (about 6–8 weeks)

- **Routes:**
  - the other Claude route;
  - the ChatGPT subscription, with one owner of the login's refresh for both engines: one store in the runner, or the
    same `auth.lock` while both exist;
  - API keys (Anthropic, OpenAI, Chat Completions);
  - local models;
  - the gateway fallback.
- **Features:**
  - browser tools with secret redaction and URL safety checks, and Vault login fill;
  - images and attachments;
  - outsiders' turns kept apart;
  - the review after an answer (memory and skills), `skill_manage` and the skills hub;
  - `session_search`, `delegate_task`, `execute_code`, `todo`, vision;
  - several turns at once per pod;
  - background compression;
  - runs and automations on Digger.
- **Before Digger becomes the default:**
  - old backups' Hermes memory and skills still restore;
  - a way back to Hermes for the first releases.
- **Then** Digger becomes the default in Beta, and Hermes and its glue are removed (about 19k lines). `agent-browser`
  first moves out of the Hermes package.

At parity Digger is roughly 12–15k lines, a guess to check at the decision: about 2.5k of it is the DirectSDK port, the
rest is the loop, transports, tools, protocol and tests.

## Risks and how we handle them

- **A Claude Code release breaks the main route.** Digger's client tests run in the clients job before a release
  reaches boxes, and Hermes remains the fallback until Digger has survived a few Claude Code releases. The DirectSDK
  port is Digger's main upkeep: the work Nous does for us today becomes ours.
- **Prompt quality.** Hermes's prompts carry hard-won judgement. Start from Whombat's persona text and Hermes's
  guidance; trim only after the yardstick shows parity.
- **Two engines on the same files.** Hermes's locks and scan for memory; home steps keep today's stop-and-lock path; one
  owner for ChatGPT's refresh once that route arrives.
- **Writes after a crash or retry.** Recorded per dispatch and checked before any retry; uncertain ones end the turn and
  are told.
- **Speed credited wrongly.** Only the owner-felt rows gate, judged against Hermes on the same box; engine-neutral wins
  count for neither.
- **Double upkeep.** Hermes keeps its daily job; the decision has a fixed date and a stop rule at the Claude gate.
- **Scope creep.** Nothing from the parity list starts before the decision.
