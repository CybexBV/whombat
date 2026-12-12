# Claude subscription DirectSDK

**DGR-81 supersedes the Hermes plugin and pin in CDS-01 through CDS-05.** Digger implements the client protocol. Claude Code comes from the signed client channel.

## CDS-01 — Hermes owns Claude subscription turns (2026-10-24)

John asked to fully replace the custom Claude runtime with Nous’s DirectSDK method while preserving onboarding and
authentication. This supersedes the whole-turn Claude runtime and its source patch in the Hermes engine decisions.
Codex, API-key, gateway and local-model transports retain their existing choices.

**Superseded in part by CDS-05 and CDS-06**: the version follows the pinned Hermes's plugin catalog, and Claude Code's
reporting is on for the person's own sign-in.
**Superseded in part by digger.md DGR-21 and DGR-22**: behind `diggerNewChats`, Digger runs the owner's private Claude
chats on its own TypeScript port of DirectSDK's model client for both Claude forms (personal plan and AI gateway),
sharing the signed Claude Code binary and CDS-06's extra-usage rules; Hermes keeps DirectSDK for every other Claude turn.

Bundle the official `claude-subscription-directsdk` plugin 0.3.3 from
`NousResearch/hermes-official-plugins@54afaf5014db23346148436c4883eb64095e8060`, with licence and file checksums,
inside the existing `hermes-whombat` distribution. It runs on pinned, unpatched Hermes 0.22.5. No plugin downloads occur
on the appliance. The upstream runtime files remain unmodified; a small provider subclass preserves Whombat’s native
CLI environment allowlist and executable selection, and TO-05’s omission of `browser_cdp`.

Claude Code is a request-scoped subscription model client. Hermes owns history, tool execution, Whombat’s policy and
approval hooks, computer and browser access, compaction, memory and skills. Compression uses the same subscription
provider/model; review uses the turn’s model. Telemetry is disabled. Feedback assessments do not learn and expose no
native tools. A bounded post-answer wait recognizes DirectSDK model clients rather than the removed native review
fork. Follow-ups and Stop use Hermes’s existing ACP lifecycle.

## CDS-02 — Preserve sign-in and profile data

Keep `claude auth login --claudeai`, staged private homes, status verification, activation and sign-out unchanged.
Pass the existing `CLAUDE_CONFIG_DIR` to DirectSDK. No OAuth extraction, copied credentials or new onboarding screen.
Existing Hermes profiles, history, memory and skills remain in place; DirectSDK replays Hermes’s persisted history
rather than depending on a native Claude session id. API-key and gateway turns never enable this provider.

## CDS-03 — Move saved Claude routes through Hermes

**Superseded by HN-07 (hermes-native.md)**: a session saved on `claude-cli` is neither resumed nor moved; the turn starts a new session with the window (HN-L08).

Hermes persists the provider with each session; rewriting config alone does not change it. When ACP resume reports
`claude-cli:<model>`, the runner uses ACP `session/set_model` to select DirectSDK and the turn’s model before its
prompt. Hermes owns the policy mutation; no direct session-database edits and no conversation reset. A failed
migration follows the existing failed-resume recovery rather than silently running a retired transport.

## CDS-04 — Claude Code through the chosen gateway (2026-10-26)

John explicitly asked to keep Fusebox routing his multiple Claude subscriptions and use DirectSDK as its client.
This supersedes CDS-02's exclusion of gateway turns from the bundled plugin. The personal subscription provider
remains unchanged; a distinct `whombat-claude-gateway` provider uses the same unmodified upstream DirectSDK client
with Claude Code's documented gateway environment. Hermes still owns history, tools, policy, compression and review.

The native child receives only the Whombat relay endpoint and its credential: the turn token outside a pod, the pod
forwarder's placeholder inside one. Its private temporary Claude home contains no personal sign-in. No Fusebox key
or subscription credential enters the sandbox; the relay still substitutes Whombat's Fusebox client key and Fusebox
chooses the upstream account. Missing configuration/token fails closed. No identity spoofing, account selection,
paid-usage enablement or billing-error suppression is added. Account entitlement remains the provider's decision.

The provider name differs from both the personal subscription route and the old API gateway route, so saved sessions
start on the new route with their existing conversation window. Every pod keeps the native gateway setting available
beside its other sessions, including their background reviews. Details: [native Claude gateway](claude-native-gateway.md).

## Verification (2026-10-24)

`pnpm check` and `pnpm test:server` pass. The Python suite drives the packaged provider on unpatched Hermes,
including real tool execution on the computer wrapper, persisted memory and denied calls; Nous’s core client tests
also pass. The ACP harness answers, resumes and migrates a saved `claude-cli` route using an offline native stand-in,
with the same session id. The Python wheel contains both entry points, the complete provider runtime and licence.

A live host subscription trial reached the native client but could not authenticate: its stored OAuth session is
expired. The ordinary host `claude -p` uses `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_BASE_URL` from user settings; with
`--setting-sources ''` it reports the same expired OAuth session as DirectSDK. No credential contents were read or
copied, and that gateway configuration was not imported into subscription turns. A live subscription answer therefore
remains unverified on this host; existing valid Whombat sign-ins use their unchanged private config directories.

## CDS-05 — DirectSDK follows the pinned Hermes release (2026-11-30)

John asked for a way to keep DirectSDK up to date. Every Hermes release carries a plugin catalog
(`plugin-catalog/claude-subscription-directsdk.yaml`) naming the DirectSDK commit Nous reviewed for it. Whombat vendors
exactly that one: `pnpm hermes:directsdk` reads the catalog of the Hermes tag in `pin.ts` and copies the provider's
runtime files unchanged, with `UPSTREAM.json` recording the Hermes tag, commit, version and checksums
(`packages/hermes-whombat/scripts/vendor_directsdk.py`; `--check` is the offline test). The latest-tested Hermes job
runs it when it moves the Hermes pin, so both are tested and shipped in one commit (HU-11), and the review of a new
Hermes reads the DirectSDK changelog too. Hermes 0.23.5 names DirectSDK 0.4.1.

## CDS-06 — Claude as on anyone's computer, never paid extra usage (2026-11-30)

Matching how OpenClaw and Hermes run Claude Code (SUB-60):

- Claude Code names its own caller (`sdk-cli` under `-p`), as OpenClaw leaves it. DirectSDK's `hermes-agent` name drew
  Anthropic's “third-party apps draw from extra usage” refusal on Team and Enterprise plans
  (hermes-official-plugins#296), so Whombat's plugin removes it at load; nothing pretends to be Claude Code.
- Claude Code's reporting to Anthropic stays on for the person's own sign-in (`claude_code_telemetry: true`), as on
  anyone's computer; the runner, the sign-in and the turn's credential environment no longer set
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`. Updates stay off (`DISABLE_AUTOUPDATER`, `DISABLE_UPDATES`). It also lets
  Claude Code read the plan's usage, which the next point needs.
- `extra_usage: stop`: a request that would be billed as paid extra usage is never sent; the turn ends as a usage
  limit until the plan resets. The plugin checks the plan's usage before a request (at most every 15 minutes).
- The AI gateway route keeps its own rules: no extra-usage check (the gateway's accounts and billing are its own) and
  Claude Code's reporting off (no Anthropic account behind the relay).

## CDS-07 — Several Claude plans go into DirectSDK's own login pool (2026-11-30)

One person's several Claude plans belong in DirectSDK's login pool (0.5.0: Claude Code keeps each login, Hermes moves
to the next when one reaches its limit), not behind a gateway: OpenClaw and Hermes never send subscription logins
through another server. The pool needs a Hermes that serves pools to plugins (after 0.23.5); when the job brings that
Hermes and DirectSDK 0.5.0, Settings gets more than one Claude sign-in and the Fusebox route is for API keys only.
