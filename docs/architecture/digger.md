# Digger

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

Digger (`packages/digger`, `@whombat/digger`, TypeScript on Node 24) is Whombat's own agent engine. It runs beside
Hermes Agent for the owner's private Claude chats behind a developer setting, while Hermes continues to run every
other turn. Reasons and rules: [digger.md](../decisions/digger.md), [plan](../digger/plan.md).

## The switch, the boundary and thread engines

- **Developer setting**: one burrow setting, `diggerNewChats` (boolean, default `false`), starts new owner private Chat
  threads on Digger. There is no engine picker in the web or phone apps. Turning the setting off stops new Digger
  claims while keeping existing Digger chats readable and deletable.
- **Pilot boundary**: Digger runs only the owner's own turns in their private Chat on the Claude routes (both the
  owner's own plan and the AI gateway / Fusebox form). Runs, automations, channels with members, outsiders' turns,
  Feedback assessments, Looks ahead, update notes and every other provider route stay on Hermes. The server enforces
  this boundary at claim time and refuses any out-of-scope dispatch for Digger.
- **Engine per thread**: `AgentEngine` (`hermes` | `digger`, default `hermes`, in
  `packages/core/src/domain/engine.ts`) is stored per thread and carried on dispatches (`Dispatch.engine`) apart from
  the model provider. Runners advertise the engines they handle (`ClaimBody.engines`), and the server claims by both
  engine and provider.
- **Fallback**: a thread keeps the engine it started with. If a Digger thread moves to a route Digger does not support,
  or `diggerNewChats` turns off, the thread continues on a fresh Hermes session seeded with its conversation window
  ([hermes-native.md](../decisions/hermes-native.md)).

## Pod shape, process and wire protocol

- **One warm process in the person's pod**: Digger runs as a long-lived Node process inside the person's pod (never in
  the runner), started on demand by the first Digger turn and restarted after a crash by the pod supervisor
  (`pod-init`).
- **Shared pod with Hermes**: Digger and Hermes share the same person pod and pod shape (`apps/runner/src/pods.ts`), so
  switching threads between engines never restarts the pod. A pod opened for a Digger turn leaves Hermes's gateway and
  spare `hermes acp` unstarted until a Hermes turn arrives. `PodManager` caps Digger at one running turn at a time per
  pod in the pilot (Hermes keeps up to four); a second Digger turn waits for a slot.
- **Home steps**: profile-level steps from the runner's Hermes-home service (memory edits, session deletes, backups,
  restores) keep the stop-and-lock path — the pod quiesces and stops, the step runs under the profile lock, and Digger
  starts again on the next turn.
- **Wire protocol**: `DiggerProvider` (in `packages/agent-runtime`, beside `HermesProvider`) talks to Digger over the
  pod socket with Zod-checked, data-only JSON lines defined in `@whombat/core` (Hermes keeps ACP). `TurnInput` itself
  never crosses the socket:
  - Runner → Digger: `turn.start` (prompt, attachments, model, effort, policy, persona text, Brave search key, disabled
    skills), `turn.steer`, `turn.cancel`, `turn.ask_answer`.
  - Digger → runner: `turn.event` (the runner's existing `TurnEvent` kinds), `turn.ask` (a keyed ask to the person),
    `turn.steered`.
- **Attempt-bound routing**: each pod connection to Digger binds to one dispatch attempt. The commands, logins and
  gateway credential the pod routes for that turn bind to that attempt and are revoked when it closes.
- **Packaging**: `packages/digger` is listed in `runtimeOnly` in `appliance/nix/lib/sources.nix` and bundled into the
  runtime release.

## The loop, tools and context

- **Loop**: Digger runs a small Whombat-owned agent loop modelled on `pi-agent-core`. It validates tool calls in order,
  runs only explicitly read-only calls in parallel while writes, approvals and file edits run one after another, saves
  results in the order the model requested, supports steering and follow-up queues, and guards against repeated calls.
- **Per-request configuration**: Digger sends the current tool list and reasoning effort with every model request
  rather than freezing them at session start, so a changed tool list or effort never forces a new session.
- **Caching and compaction**: prompt caching uses four Anthropic breakpoints with changing context placed in a late
  block. In-turn compaction chooses cut points that never split a tool call from its tool result.
- **Tools**:
  - Whombat's MCP tools, with credentials and the served tool list bound to each turn; connections are reused within a
    turn and never shared between turns;
  - commands through the existing command launcher and guard (`packages/commands`, `apps/runner/src/commands/`);
  - file tools respecting the profile path guards;
  - web search on the person's Brave Search key;
  - the `memory` tool;
  - fail-closed tool policy and keyed asks (`turn.ask` / `turn.ask_answer`).
- **Memory and skills**: Digger reads and writes `SOUL.md`, `MEMORY.md` and `USER.md` in the person's profile in
  Hermes's format, taking Hermes's locks (`MEMORY.md.lock` and `USER.md.lock` via util-linux `flock`) and running the
  same scan for injected instructions on both write and read. Skills are read-only from the profile's
  `skills/<name>/SKILL.md` layout (honouring `skills.disabled`), plus Whombat's four own skills (`settings`, `council`,
  `delegate`, `connection pages`).

## Sessions, crash safety and deletion

- **Session storage**: session ids carry the `digger:` prefix (`DIGGER_SESSION_PREFIX`). Warm sessions stay in Digger's
  memory and persist as append-only logs under the person's Hermes profile at `digger/sessions/<id>.jsonl` (`<id>`
  without `digger:`). The `digger/` folder is included in profile backups and restores (`HERMES_HOME_ENTRIES`).
- **Per-dispatch write records**: write-capable tool calls are recorded per dispatch (not per session) in
  `digger/writes/<dispatchId>.jsonl` before the tool runs, and updated with their result when it returns. On a retry of
  a dispatch, Digger resumes its existing session and checks that record before calling the model; if a write may have
  happened with an unknown result, the turn ends with a final refusal telling the person what may have happened, and
  the server never retries a refusal automatically.
- **Deleting and clearing**: deleting a thread, editing a message and Clear chats forget Digger sessions through the
  durable session-forget path (`hermes_session_drops` and the runner's `sessions.delete`). Digger drops its warm copy
  and ignores late reports for forgotten ids.

## The Claude model client

- **DirectSDK port**: `packages/digger/src/claude/` and `packages/digger/src/model/` implement Digger's TypeScript port
  of Nous's DirectSDK model client scoped to Linux, driving the unmodified Claude Code binary from the signed client
  channel shared with Hermes. It handles request admission, tool-call history replay and clean process-tree
  cancellation on Stop.
- **Both Claude forms**:
  - **Owner's own plan** (`claude auth login`, [claude-directsdk.md](../decisions/claude-directsdk.md)): keeps Claude
    Code's own caller name (`sdk-cli`) and reporting on, and checks an extra-usage guard against a cached reading
    refreshed at most every 15 minutes, failing closed when billing state is unknown or extra usage would apply.
  - **AI gateway (Fusebox)** ([claude-native-gateway.md](../decisions/claude-native-gateway.md)): uses a private empty
    config directory with quiet traffic, no extra-usage check, and no automatic fallback to another provider inside a
    Digger thread.
- **Tests and client updates**: Digger's Claude client tests run in the signed clients job so a Claude Code release that
  breaks Digger is caught before shipping. Unit tests and local development run against an in-process fake model
  transport inside Digger, which live boxes never use.

## Timing, yardstick and parity

- **Turn phase timing**: both Hermes and Digger log the same turn phases (`claim`, `ready`, `first request`, `first
  visible text`, `tools`, `final`) alongside total pod memory, comparing warm and post-idle Send to first visible text
  on the same box.
- **Yardstick**: task quality is tested against a fixed set of public seed-world tasks plus held-back tasks
  ([yardstick.md](../digger/yardstick.md)), scored with pre-written pass/fail checks over repeated runs and blind A/B
  reading by the owner.
- **Parity**: routes and features beyond the pilot (other providers via thin Whombat adapters without `pi-ai`, browser
  and Vault fill, attachments, outsiders' turns, post-answer review, skills management, concurrent Digger turns, runs
  and automations) are built behind `diggerNewChats`; switching Digger to default and removing Hermes wait for the
  owner's decision.
