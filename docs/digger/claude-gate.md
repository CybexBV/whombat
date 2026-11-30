# Digger Claude gate

The Claude gate checks whether Digger's Claude Code model client satisfies the Phase 0 gate conditions in a real pod
and measures how fast a fresh `claude -p` call runs compared with one prewarmed spare process.

## What it checks

The gate passes (exit `0`) only when all four conditions hold on the active route:

1. **History replay (`historyReplay`)** — sends a multi-turn history containing a prior assistant `tool_use` and a
   `tool_result` holding a fresh random nonce, and verifies the model replays it and answers with that exact nonce.
2. **One call per request (`oneCallPerRequest`)** — verifies the live turn made exactly one upstream `/v1/messages` call
   with zero blocked retries, and verifies the local admission relay denies a second call on the same gate with HTTP 400.
3. **Clean process-tree stop (`stopKillsTree`)** — aborts an in-flight call (with an inert MCP helper attached) via
   `AbortSignal` and verifies that zero child or grandchild processes remain in `/proc`.
4. **Fail-closed billing guard (`extraUsageRefusal`)** —
   - On the **own-plan (`subscription`) route**: refuses before spawning `claude` when billing state is unknown or when
     paid extra usage would apply (preserving the plan reset timestamp), and verifies a live zero-inference `get_usage`
     probe against the signed-in account.
   - On the **AI gateway (`gateway`) route**: verifies personal extra-usage probes are skipped and invalid or mixed
     gateway configurations fail closed without falling back to a personal login or another provider.

## What it measures

- **Fresh `claude` per call (`fresh`)** — spawns a new `claude -p` process for each sample (default 3) and records
  milliseconds from spawn to:
  - `toFirstRequestMs`: the admission relay receives `/v1/messages`
  - `toFirstTokenMs`: first non-ping SSE stream event
  - `toFirstTextMs`: first non-empty `text_delta`
  - `totalMs`: completion
- **Spare `claude` experiment (`spare`)** — starts at most one prewarmed `claude -p` holding no login state while idle
  (an empty private `CLAUDE_CONFIG_DIR`, and on the gateway route a placeholder auth token until the turn binds the real
  token on the relay; on the own-plan route symlinking the sign-in entries only when the turn starts). Reports the
  median saving against fresh runs and recommends `keep` only when the saving on `toFirstTextMs` is at least `100` ms
  (`drop` otherwise).

## How to run it

Inside the owner's pod (or a shell with the route's environment):

```sh
# Own-plan route (signed in via `claude auth login`)
pnpm --filter @whombat/digger gate -- --route subscription --model sonnet --runs 3

# AI gateway route (through Whombat's loopback relay)
pnpm --filter @whombat/digger gate -- --route gateway \
  --gateway-url http://127.0.0.1:47104/ai-gateway/claude \
  --gateway-token whombat-pod \
  --model sonnet --runs 3
```

Key options:

- `--route <subscription|gateway>` — pilot route to test.
- `--model <id>` — Claude model or alias (default `sonnet`).
- `--effort <level>` — `none`, `low`, `medium`, `high`, `xhigh`, `max` (default `low`).
- `--runs <n>` — samples per timing suite (default `3`).
- `--prewarm-ms <ms>` — time the spare sits idle before use (default `500`).
- `--claude-bin <path>` — override the Claude Code executable (defaults to Whombat's pinned binary or `PATH`).
- `--claude-config-dir <dir>` — explicit personal `CLAUDE_CONFIG_DIR` on the subscription route.
- `--skip-spare` — run only the four conditions and fresh measurements.
- `--out <file>` — write the JSON report to a file instead of stdout.

## Reading the JSON report

```json
{
  "passed": true,
  "route": "subscription",
  "model": "sonnet",
  "resolvedModel": "claude-sonnet-5-5[1m]",
  "conditions": {
    "historyReplay": { "passed": true, "detail": "..." },
    "oneCallPerRequest": { "passed": true, "detail": "..." },
    "stopKillsTree": { "passed": true, "detail": "..." },
    "extraUsageRefusal": { "passed": true, "detail": "..." }
  },
  "fresh": {
    "runs": [],
    "summary": { "toFirstRequestMs": {}, "toFirstTokenMs": {}, "toFirstTextMs": {}, "totalMs": {} }
  },
  "spare": {
    "compatible": true,
    "heldNoLoginUntilUsed": true,
    "savingFirstTextMs": 142.5,
    "dropThresholdMs": 100,
    "keepSpare": true,
    "recommendation": "keep"
  }
}
```

Exit codes: `0` when all four conditions pass, `1` when any condition fails, `2` on invalid arguments or missing binary.
