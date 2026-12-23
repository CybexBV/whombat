# Digger

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

Digger (`packages/digger`, TypeScript on Node 24) runs every turn on the appliance. See [the decisions](../decisions/digger.md).

## Engine selection, outsider isolation and thread engines

- **Default engine and allowlists**: every turn matching Digger's explicit trigger, mode and provider allowlists (`DIGGER_PARITY_TRIGGERS`, `DIGGER_PARITY_MODES`, `DIGGER_PARITY_PROVIDERS` in `apps/server/src/runtime/engine-claim.ts`) runs on Digger in `parity` stage — chats, channels, runs, automations, assessments, Looks ahead, update notes, outsiders' turns, and all supported model routes (Claude, ChatGPT, Anthropic/OpenAI API keys, AI gateway including cross-provider fallback, and local models). There is no engine switch in Settings; legacy `diggerNewChats` and `diggerAllTurns` burrow columns and endpoints remain readable and valid for older apps.
- **Outsider isolation**: outsiders' turns never enter the person's pod. `DiggerProvider` launches an ephemeral Digger inside the turn's task sandbox with only `profiles/_feedback` mounted, and `DiggerTurnRunner` resolves each turn through `resolveTurnProfile` / `createTurnStores` (`packages/digger/src/profile.ts`), failing closed if an outsider turn points at the owner's profile and turning off memory, user profile, owner skills, session search, post-answer review and Vault.
- **Engine per thread**: `AgentEngine` (`hermes` | `digger` in `packages/core/src/domain/engine.ts`) is stored per thread in `chat_thread_engines` (recording `'digger'` by default) and carried on dispatches (`Dispatch.engine`) apart from the model provider. Runners advertise the engines they handle (`ClaimBody.engines`), and the server claims by both engine and provider.
- **Continuity**. A thread with a `hermes:` session opens a `digger:` session with its conversation window. The protocol still understands older runners during upgrades. Recovery uses the manager’s previous release.

## Pod shape, process, readiness and wire protocol

- **One warm process in the person's pod**: Digger (`packages/digger/src/main.ts`) runs as a long-lived Node process
  inside the person's pod (never in the runner), started on demand by the first Digger turn and restarted after a crash
  by the pod supervisor (`pod-init`). `DiggerServer` (`packages/digger/src/server.ts`) serves the pod Unix socket and
  delegates turns and `session.forget` to `DiggerTurnRunner` (`packages/digger/src/turn-runner.ts`).
- **Readiness and independent engine claims**: `apps/runner/src/registry.ts` runs `checkDiggerReadiness`
  (`packages/digger/src/readiness.ts`) at startup and on `recheck`, checking engine files (in a release the bundle and
  Whombat's own skills beside it), Node 24+ and profile storage writability (without requiring Claude Code globally,
  while reporting Claude Code's version when available so ChatGPT, API-key and local-model boxes stay on Digger).
  The runner advertises Digger alone when ready. Local models need no client. Personal ChatGPT needs
  `flock` for the profile lock. A Claude subscription or the Claude gateway needs Claude Code. When the
  gateway is enabled the server asks the manager for its signed client and lets work wait during installation.
  The server checks availability again before assignment. A route that disappears costs no attempt.
- **Activation**. The host calls `bin/whombat-hermes-check` from the active release. That stable name lets
  each release check its own engine, including on rollback. Digger's `--check` verifies its bundled skills,
  temporary storage and a real socket handshake without an account or anyone's profile.
- **Concurrency**. The person's pod runs one supervised engine. Up to `WHOMBAT_POD_TURNS`
  (default 4, configurable up to 16 via `WHOMBAT_POD_DIGGER_TURNS`)
  Digger turns run concurrently in one pod. `CdpBrowserDriver` (`packages/digger/src/browser/cdp.ts`) isolates
  concurrent browser turns inside a pod by serializing target selection per `cdpUrl`, claiming each turn's active tab,
  skipping other turns' claimed tabs in `focusOrigin`, and closing tabs it created when the turn ends.
- **Home steps**: profile-level steps from the runner's Hermes-home service (memory edits, session deletes, backups,
  restores) keep the stop-and-lock path — the pod quiesces and stops, the step runs under the profile lock, and Digger
  starts again on the next turn.
- **Wire protocol**: `DiggerProvider` (in `packages/agent-runtime`, beside `HermesProvider`) talks to Digger over the
  pod socket with Zod-checked, data-only JSON lines defined in `@whombat/core` (Hermes keeps ACP). `TurnInput` itself
  never crosses the socket:
  - Runner → Digger: `turn.start` (prompt, attachments, model, catalog context window, fast compaction summary model,
    effort, policy, persona text, Brave search key, disabled skills, browser access, outside/assessment flags,
    disabled toolsets, route), `turn.steer`, `turn.cancel`, `turn.ask_answer`, `session.forget`.
  - Digger → runner: `turn.event` (the runner's existing `TurnEvent` kinds), `turn.ask` (a keyed ask to the person),
    `turn.steered`, `turn.done`, `session.forgotten`.
  - Routes cross the socket as credential homes, 0600 key-file paths or attempt-bound gateway references, never raw API
    keys.
- **Attempt-bound routing**: each pod connection to Digger binds to one dispatch attempt. The commands, logins and
  gateway credential the pod routes for that turn bind to that attempt and are revoked when it closes.
- **Packaging**: `packages/digger` is listed in `runtimeOnly` in `appliance/nix/lib/sources.nix` and bundled into the
  runtime release (`app/digger.mjs`).

## The loop, tools and context

- **Loop**: `runDiggerLoop` (`packages/digger/src/loop/`) runs a small Whombat-owned agent loop modelled on
  `pi-agent-core`. It validates tool calls in order, runs only explicitly read-only allowlisted calls in parallel while
  writes, approvals and file edits run one after another (identical calls in one parallel run share one result), saves
  results in the order the model requested, supports
  steering (`turn.steer` → `turn.steered`) and follow-up queues, and cancels cleanly on Stop (`turn.cancel`).
- **A question added while it works** (`answerSteersAtOnce`, set by the turn runner): follow-ups that join between
  tool calls get one request of their own first, with a note to answer now in a sentence or two or reply `NO_REPLY`
  (tools offered, none run). A reply goes out as a `final` just before their `turn.steered`, which the runner posts
  at once; then the work carries on, told not to repeat it. Only when that request and one more fit the turn
  ([steering.md](../decisions/steering.md) SX-19).
- **Keeping the job going** (`packages/digger/src/loop/retry.ts`, `answers.ts`, `repeat-guard.ts`):
  - a failed model call is retried twice with backoff, then waited out in rounds of 15–60 s (five at most) while the
    provider is overloaded, down, timing out or cut the stream short; never after text streamed, nor for sign-in,
    quota, billing or a usage limit that resets later (the runner carries that turn over). Waiting emits `thinking`,
    and Stop ends the wait at once;
  - a turn may send 250 model requests, retries included; then one last request, told not to use tools and never
    retried, sums up what was done and what is left, and the turn ends answered (with no summary, the turn's last words
    and a plain sentence that it stopped). A passing failure on the last allowed request sums up the same way. Summary
    calls of a compaction count against the same budget, and the summing-up request's compaction runs without the
    model.
    That request still offers the tools, because the history's tool calls need them and the cached prompt stays the
    same; a reply that reaches for one is ignored for what the turn already said. An explicit `maxModelCalls`, as
    delegated helpers have, stays a hard cap that counts retries too and is never passed, not even to sum up. Near
    either limit no new nudge, retry or continuation starts, and the turn answers with what it already said, cut-off
    pieces included;
  - a short reply that ends by announcing it will act now (Hermes's narrow form for visible text: “let me now…”, “I'll
    now…”, “next, I…”, Dutch “ik ga nu…”) gets a runtime note to act (twice at most); a promise for later is an
    answer. An empty reply is asked again (three times at most), and a reply cut off at the output limit is asked to
    carry on (four times) with the pieces joined. These notes go to the model, never into the reply, and are saved
    only together with the reply they asked for, so a turn never ends on one. A nudged reply stays part of the answer,
    unless the answer is only `NO_REPLY`, which stays silent. With still no text, the turn's earlier text, joined with
    blank lines, is the answer. Three tool calls in a row cut off at the output limit end the turn as stuck. The loop's
    own words to the person (out of steps, stuck, too long) follow the turn's reply language (`turn.*` in
    `@whombat/core`'s status catalog);
  - the repeat guard catches the same call made again within 30 s, and short cycles (A-B-A-B): a reading call repeats
    only with the same result, a call that changes something on its arguments alone. It warns the model at three
    repeats and from the fifth blocks every call of the repeating round, also when they come in one batch, until
    something new runs; the block says to wait or try another way. The 30 s count from a changing call's finish and
    from a reading call's start (a check that waits inside itself isn't blocked). After three replies in a row whose
    calls were all blocked the turn sums up;
  - a request refused as too long or too large to send (`context_overflow`, from every route, HTTP 413 included, with
    the limit when the provider names it)
    calls `beforeModelCall` again with `forceCompaction` and `overflowAttempt`, and is retried, twice at most (the
    second aims at half the size); then the turn ends with `provider.context_overflow`, a final refusal whose plain
    sentence says a fresh chat helps;
  - a failed model call closes its stream at once, so the Claude route's slot is free for the retry;
  - the output limit isn't raised for a tool call cut off at it: Digger sets no `maxTokens` of its own, so
    `boostedOutputLimit` (`answers.ts`) waits for a route that does, and it is never raised once the reply's words
    streamed.
- **Per-request configuration**: Digger sends the current tool list and reasoning effort with every model request
  rather than freezing them at session start, so a changed tool list or effort never forces a new session.
- **Caching, usage and failures**: `packages/digger/src/context/cache.ts` is the single prompt-cache planner
  (`planModelRequestCache` for model requests and `planAnthropicCache` for Anthropic payloads), placing up to four
  breakpoints with changing per-turn context (`<turn-context>`, including working directory, reply language when the
  turn's prompt doesn't carry it, and any change to the skills) attached as a late block before the turn's prompt, so
  the system prompt stays byte-stable across turns and the reply-length line stays the last thing the model reads.
- **Prompt order** (`packages/digger/src/context/prompt.ts`), as Hermes's: the runner's soul text and Digger's
  operational guidance, which names Digger's own tools, form the stable prefix; the skills index, the memory snapshot,
  Whombat's persona text (`whombat.md`) and the person's notes follow as the session's tier, so the reply rules sit
  late as in Hermes. Claude Code's
  admission relay (`packages/digger/src/claude/admission-transforms.ts`) stabilizes only the raw wire body emitted by
  `claude -p` and honours `oneShot`. `packages/digger/src/usage/` owns all token/cost accumulation
  (`TurnUsageAccumulator`) and model failure mapping (`mapModelFailure`, `mapModelErrorInfo`).
- **Tools**: `DiggerTurnRunner` assembles each turn's toolset in `packages/digger/src/turn-tools.ts`, filters it
  through a per-turn `ToolRegistry` (`createTurnRegistry`) and adapts it to the loop over `executeToolCall`
  (`packages/digger/src/tool-adapter.ts`, forwarding multimodal image blocks and delegated child usage):
  - Whombat's MCP tools (`connectTurnMcp` / `mcpToolsFromClient`) and (on non-outsider turns) turn-scoped Vault MCP
    servers, with credentials and served tool lists bound to each turn, closed in `finally` and never shared between
    turns;
  - commands (`Bash`) and programmatic tool calling (`execute_code`, when a commands launcher is present) through the
    existing command launcher and guard (`packages/commands`, `apps/runner/src/commands/`), routed by `attemptRef`;
  - built-in file tools (`Read`, `Write`, `Edit`, `Glob`, `Grep`) respecting profile and credential path guards;
    `Glob` and `Grep` compile the static path-guard policy once per call while checking every walked entry and its
    ancestors, and `Grep` reads each regular file through a single non-following, non-blocking handle with bounded
    reads and matches in a worker thread (reusing a lazily spawned, idle-evicted pool on the owner's profile, never
    shared across profiles or with outsider turns), cut off after 30 s of matching or at once on Stop;
  - browser tools (`browser_*`) via a per-turn `BrowserSession` (`packages/digger/src/browser/`) over direct CDP when
    `turn.start.browser` is granted, with URL safety on every page the browser loads (a click, the page's own script and
    every new tab or window the turn's pages open included, checked before the request is sent; new windows are held
    at their start by a browser-wide watch until their check is in place), secret redaction, Vault login fill and
    immediate abort on Stop;
  - Brave web search (`web_search`) when `turn.start.braveApiKey` is valid and the turn is not an outsider or
    assessment turn, at the pace the key allows (`SearchPace`), a refusal for too many a second tried again;
  - `vision_analyze`, `todo_list` (persisted per session and re-injected after compaction), `session_search` (reading
    both Digger JSONL logs and Hermes `state.db` read-only, off for outsiders, and refused by the turn's policy when
    the member who asked doesn't see every channel), and `delegate_task` (isolated child loops at max depth 1 sharing
    the parent policy, write store, Stop signal and usage totals, with each tool's own safety settings; the children of
    one run take turns on the browser);
  - `memory`, `skills_list`, `skill_view` and `skill_manage` (off for outsiders and assessments), all gated by
    `disabledToolsets`, `outside`/`assessment` flags, sandbox posture and the fail-closed tool policy;
  - keyed asks (`createTurnAsker` bridged to `turn.ask` / `turn.ask_answer`), policy refusals on unadvertised tool
    calls, a tool error naming Digger's own tool for a call by a Hermes tool name (`terminal` → `Bash`, `read_file` →
    `Read`, `patch` → `Edit`, …; `skills/hermes-names.ts`), and write recording bridged to `WriteRecordStore`.
- **Attachments**: `packages/digger/src/attachments/` converts `turn.start` and `turn.steer` attachments into
  provider-neutral blocks (sniffed and bounded images, fenced text excerpts, native PDF document blocks on Claude routes
  with text-extraction fallback on other routes, and honest file references) and feeds native image paths into
  `vision_analyze` deduplication.
- **Context compression**: `packages/digger/src/turn-compression.ts` wires `compactIfNeeded` into the loop's
  `beforeModelCall` seam to summarize older history when context nears the model's window (using the catalog's reported
  `contextWindow` from the provider or AI gateway when present, else Digger's own table and 200k fallback) without
  splitting tool call/result pairs, sends what it keeps without Claude's signed thinking (`compress/thinking.ts`; text,
  tool calls and OpenAI reasoning stay), preserves active `todo_list` items in the compaction summary, writes an append-only
  compaction checkpoint to the session log, counts summary tokens in turn usage, and cancels cleanly on Stop. Summary
  calls run on the provider's fast small model (`haiku`, `gpt-6-luna`/nano/mini, or the agent's `backgroundModel`,
  omitted on local and custom OpenAI-compatible endpoints) with `maxTokens` capped at `DEFAULT_SUMMARY_MAX_TOKENS`
  (8,192; omitted on direct ChatGPT Codex requests, which reject `max_output_tokens`) and automatically fall back to the
  turn's main model if the fast model is rejected or rate-limited. The first three
  messages stay as they are (unless they are large), oversized history is sampled evenly, and each summary adds, built
  without the model (`compress/extras.ts`): the person's own words from the summarised part, an index of exact ids,
  paths, errors and links, reload markers for skills loaded there and, when `session_search` is on, a pointer to it.
  Every message is cleaned before anything is taken from it or cut: links of any scheme and length keep their shape
  but lose any login and the values of secret-looking parameters and path tokens (webhooks, reset and invite links),
  and `Authorization`, `Cookie`, `Bearer`/`Basic` values, known key shapes (GitHub, AWS, Google, Slack, `sk-…`), private
  key blocks and stated passwords or tokens are removed; tool arguments lose secret-named fields before they are
  written out or shortened. Links also lose `session` parameters, routes after `#`, generic webhook tokens and short
  codes after reset, verify or invite. Summary calls never go past the turn's request budget; with none left the
  summary is written without the model. The engine's own
  `[System note: …]` notes are never quoted as the person's words. In a turn the summary is tried three times with a
  shorter prompt each time, then written without the model (`compress/fallback.ts`); an outage (overloaded, server
  error, timeout, dropped connection) during a routine compaction skips it and keeps the messages, so the summary
  written without the model is only for an overflow or an unusable summary; a forced compaction after an overflow aims at 70% of the named limit (half that, with half
  the recent part kept, the second time) and also cuts huge old tool output (`compress/trim.ts`), after
  which the history goes out without Claude's signed thinking too. Between turns,
  `BackgroundCompressor` compacts idle sessions at a lower threshold with optimistic revision commits and aborts
  immediately whenever a live turn starts on that session.
- **Post-answer review**: `DiggerTurnRunner` runs `createPostTurnReviewer` (`packages/digger/src/review/`) after the
  loop emits `final` and `answered` without delaying the answer. The review offers the chat's own tool list (so it
  reuses the chat's prompt cache) and refuses any tool outside its own when called. It may ask the model for two
  minutes after the turn ended, through the AI gateway too (`TURN_REVIEW_WINDOW_MS`: the runner keeps the credential
  and the server's relay takes it that long). Schedule and automation turns have none (`review: false`); its token budget is 75% of the
  model's known window, at most 600k (120k when unknown), and counts only input the model hadn't cached, so replaying
  a long chat from the cache leaves it room to save. `beginTurn` cancels any running review for the same
  session, `forgetSession` and engine `close` stop active reviews, and review usage is logged and recorded as session
  auxiliary usage (`aux_usage`).
- **Memory and skills**: Digger takes its voice from `turn.start`'s persona (`SOUL.md` on disk only when the runner
  sent none) and reads/writes `memories/MEMORY.md` and `memories/USER.md` in the person's profile in Hermes's format,
  keeping a frozen memory snapshot and skills index per warm session so writes and skill changes never bust the prompt
  cache (a skill change reaches the model once as a note in `<turn-context>`; a cold start or a compaction rebuilds
  both), taking Hermes's locks (`MEMORY.md.lock` and
  `USER.md.lock` via util-linux `flock`) and scanning for injected instructions on both write and read. Skills read from
  the profile's `skills/<name>/SKILL.md` layout (honouring `disabledSkills`) plus Whombat's three own skills
  (`settings`, `connection-pages`, `expert`; in a release a copy beside `digger.mjs` in
  `app/whombat-skills`, in source `packages/agent-runtime/whombat-skills`), and `SkillManager` handles atomic, scanned, locked
  skill updates in `<profile>/skills/`, built-in skills included (never deleted; Settings → Skills restores the
  original), while keeping Whombat's own read-only. The engine's view of that folder is writable; the commands it runs
  get it read-only.
  Settings uses the runner for catalog sync, comparisons, restore and the skill hub. Digger's scanner
  checks edits and installs. The runner reads the release's pinned skill files from `WHOMBAT_SKILL_CATALOG`.
  Skill headers are read as
  YAML, and the index shows a skill only where Hermes would (its `platforms`, `environments`, `requires_*` and
  `fallback_for_*` conditions, Hermes's toolset names read through what Digger's tools stand for), one row per
  top-level skill, with one line translating Hermes's tool names; `skill_view` fills in `${HERMES_SKILL_DIR}` and
  `${HERMES_SESSION_ID}`. The index tells the model to fix or save skills only when `skill_manage` is on.
- **Extension seams**: `DiggerTurnRunner` keeps `resolveTransport`, `extraTools`, `beforeModelCall` and test driver
  overrides so unit and pod tests exercise turns deterministically without external APIs.

## Sessions, crash safety and deletion

- **Session storage**: session ids carry the `digger:` prefix (`DIGGER_SESSION_PREFIX`). Warm sessions stay in
  `SessionStore` (`packages/digger/src/session/`) and persist as append-only logs under the person's Hermes profile at
  `digger/sessions/<id>.jsonl` (`<id>` without `digger:`). The `digger/` folder is included in profile backups and
  restores (`HERMES_HOME_ENTRIES`).
- **Per-dispatch write records**: write-capable tool calls are recorded per dispatch (not per session) in
  `digger/writes/<dispatchId>.jsonl` via `WriteRecordStore` before the tool runs (only after policy and keyed-ask checks
  succeed), and updated with their result when it returns (left open on in-flight abort or crash). A `Bash` command made
  only of known reading commands, with no redirection, substitution, shell expansion in a checked command or unknown
  command, and not continued over lines, isn't recorded (`writes/effects.ts` `writeEffectOf`). Options that write or run a program (`sort -o`,
  `rg --pre`/`--hostname-bin`, `find -exec`, `journalctl --vacuum…`, any GNU abbreviation of them) make it a write, and
  `git` always counts as one: its settings can run programs (diff and text-conversion helpers, a file monitor) that no
  option check can see. Server reading commands count as reading: `systemctl status|show|is-…|list-…|cat`,
  `journalctl`, `docker ps|logs|inspect|images|version|info`, `sleep`, `uptime`, `free`, `id`. On a retry of a dispatch (`attempt > 1`), Digger resumes its existing session
  and inspects that record before calling the model. A cut-off `Write` or `Edit` on the person's files doesn't stop the
  turn: its tool result tells the model the file may or may not have changed and to look before redoing it. If any
  other write may have happened with an unknown result, the loop emits `provider.uncertain_write` (`retryable: false`),
  `TurnVerdict` records it as a final refusal, `packages/agent-runtime/src/failures.ts` classifies it as `refused`, and
  `apps/server/src/runtime/failure.ts` posts its short plain-English message without automatic retry
  (`provider.context_overflow` takes the same path).
- **Deleting and clearing**: deleting a thread, editing a message and Clear chats forget Digger sessions through the
  durable session-forget path (`hermes_session_drops` and the runner's `sessions.delete`). `DiggerServer` routes
  `session.forget` to `DiggerTurnRunner.forgetSession` → `SessionStore.forget`, dropping the warm copy and memory
  snapshot, deleting `<id>.jsonl` and ignoring late appends for forgotten ids. The delete also takes the write records
  of the turns that ran in the session, so the server hands it to the runner only once every one of those turns ended
  for good. A turn that moved off the session and waits to try again still reads its record.
  The runner lists old sessions from the profile’s SQLite database in read-only mode without stopping the pod.
  Deleting them takes the profile lock. A busy store is retried. Unsupported stores stay intact.
  Forgotten sessions and their descendants remain hidden from Digger’s search.
  Listing and deleting a session require no engine or provider account.

## Model routes and development stand-in

- **Route chooser**: `packages/digger/src/transport.ts` converts `turn.start.route` via `turnRouteDataFromDiggerRoute`
  and selects the concrete transport through `chooseRouteTransport` (`packages/digger/src/routes/gateway/chooser.ts`)
  for every provider route Hermes supports, enforcing the `pilot` vs `parity` stage boundary and failing closed with a
  plain-English refusal on any route it cannot run:
  - **Claude DirectSDK** (`packages/digger/src/claude/` and `packages/digger/src/model/`): TypeScript port of Nous's
    DirectSDK model client scoped to Linux, driving the unmodified Claude Code binary from the signed client channel
    shared with Hermes, with request admission, tool-call replay and process-tree cancellation on Stop. A turn that
    names no model sends `--model default`, as Hermes does, so the plan's own default answers (a route that must name a
    model ends such a turn with `model_not_named` before any call); the model that answered (Claude Code's, or the
    provider's on the API, Responses and Chat Completions routes) rides on `final.model`, and the runner reports it as
    what the turn ran on when it sent none:
    - **Owner's own plan** (`claude auth login`, [claude-directsdk.md](../decisions/claude-directsdk.md)): keeps Claude
      Code's own caller name (`sdk-cli`) and reporting on, and checks an extra-usage guard against a cached reading
      refreshed at most every 15 minutes, failing closed when billing state is unknown or extra usage would apply.
    - **AI gateway (Fusebox)** ([claude-native-gateway.md](../decisions/claude-native-gateway.md)): uses a private empty
      config directory with quiet traffic and no extra-usage check.
    - **Prewarmed spare** (`packages/digger/src/claude/spare.ts`, `ClaudeSparePool`): after a clean non-one-shot Claude
      call finishes, `DiggerTurnRunner` keeps at most one prewarmed `claude` process for the owner's pod (never shared
      across people or profiles), keyed on everything fixed at spawn (`--model`, `--effort`, `--system-prompt-file`,
      `--settings`, `--mcp-config`, `--session-id`, command, cwd, route identity and non-credential env). While waiting
      idle it holds no login state — an empty 0700 idle directory (pointed to by an owned `CLAUDE_CONFIG_DIR` symlink on
      own-plan routes), an unbound loopback `AdmissionRelay` that refuses requests until bound, and on gateway routes a
      placeholder auth token only. Credentials are bound only at use (after the fail-closed extra-usage check succeeds
      on own-plan routes): the real turn token is substituted onto the relay on gateway routes, and on own-plan routes
      the `CLAUDE_CONFIG_DIR` symlink is atomically replaced (sibling symlink + rename) to point at the person's real
      config directory, without symlinking, copying or hard-linking individual credential files, so Claude Code's reads,
      atomic `.credentials.json` writes and `.storage-write.lock` land directly in the real folder and cleanup removes
      only the owned symlink and idle directory. As a second line of defence, an own-plan spare is used (and warmed)
      only when `claudeAiOauth.expiresAt` in the real `.credentials.json` is more than 30 minutes away; otherwise any
      waiting spare is killed and the call spawns fresh so renewal runs in an ordinary process. Any spawn-flag mismatch,
      route or credential change, Stop/cancel, session forget, engine shutdown, or 5-minute idle timeout kills the
      spare's entire process tree; a spare that dies on its own falls back transparently to a fresh spawn. On by
      default; `WHOMBAT_DIGGER_CLAUDE_SPARE=0` (wired through the runner's `PodManager` via `--no-claude-spare`)
      disables it.
  - **ChatGPT subscription** (`packages/digger/src/routes/chatgpt/`): calls `chatgpt.com/backend-api/codex` using the
    profile's `auth.json`. Whombat handles sign-in, plan usage and refresh under the same `auth.lock`
    and supplies the model and effort list from `chatgpt-models.json`.
  - **AI gateway (ChatGPT form)** (`packages/digger/src/routes/gateway/`): sends Responses API requests through the
    burrow's loopback relay (`/ai-gateway/codex/v1`) authenticated by the turn's attempt reference.
  - **Anthropic and OpenAI API keys** (`packages/digger/src/routes/anthropic/`, `packages/digger/src/routes/openai/`):
    read keys per request from their 0600 key files inside the credential home, never from raw wire fields.
  - **Local / custom OpenAI-compatible models** (`packages/digger/src/routes/chat-completions/`): call Chat Completions
    over `fetch` using the turn's base URL and optional 0600 `local-model.key` file.
- **Development box and tests**: `pnpm dev` runs Digger turns by default on the machine's local sign-in when present,
  or falls back to an in-process scripted fake model transport (`packages/digger/src/scripted.ts`) when explicitly
  enabled outside production (double-gated against `NODE_ENV=production` and live runners). Every six hours the
  [client job](../../appliance/docs/runbooks/client-latest-tested.md) checks Anthropic's latest Claude Code.
  It updates the signed channel only when the runtime and Digger suites pass, including the real executable
  checks in both. The development dependency stays fixed. Boxes with Claude Code enabled check the channel
  hourly by default and verify the download from Anthropic against its signed digest.

## Timing and yardstick

- **Turn phase timing**: both Hermes and Digger log the same turn phases (`claim`, `ready`, `first request`, `first
  visible text`, `tools`, `final`) alongside total pod memory, comparing warm and post-idle Send to first visible text
  on the same box. Digger's Claude calls also carry an optional `usedSpare` flag on `model_response` timing events
  (`ModelCallTiming.usedSpare` in `turn.timing` and `scripts/digger/timing-report.ts`) so the report distinguishes
  prewarmed spare calls from fresh spawns while keeping Hermes logs unchanged.
- **Yardstick**: task quality is tested against a fixed set of public seed-world tasks plus held-back tasks
  ([yardstick.md](../digger/yardstick.md)), scored with pre-written pass/fail checks over repeated runs and blind A/B
  reading by the owner.
