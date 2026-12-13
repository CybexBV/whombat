# Provider runtime bundles (pins, digests, packaging)

Whombat's manager installs Claude Code directly from Anthropic at the version and digest selected by the
signed client channel. The [latest tested job](../../appliance/docs/runbooks/client-latest-tested.md)
checks npm every six hours and publishes a release when the runtime and Digger tests pass. Digger runs
ChatGPT itself. The Codex entries below are historical.

The development and test baseline in `packages/agent-runtime/src/providers/bundles.ts` and the lockfile
is independent of the channel. The job updates that baseline only inside a temporary clone.

## Pins (Claude Code 2026-10-25; Codex 2026-09-25, retired 2026-10-25)

Digger drives the unmodified Claude Code executable through its DirectSDK implementation for subscriptions
and the Claude gateway. The table records the development dependencies.

| Runtime | Version (`--version`) | Artifact | Digest | Executable sha256 | Linkage |
|---|---|---|---|---|---|
| Claude Code, linux-x64 | `2.1.302 (Claude Code)` | release bucket `downloads.claude.ai/claude-code-releases/2.1.302/linux-x64/claude` (what `claude.ai/install.sh` fetches; the version's `manifest.json` checksum) | `sha256:60d7eb7f12fbb28a52533fe8be5884097403562aa02dc73991a021c7067e29a5` | same (the artifact is the executable) | glibc (`/lib64/ld-linux-x86-64.so.2`) |
| (same binary from npm) | | `@anthropic-ai/claude-code-linux-x64@2.1.302` (`package/claude`; also in `pnpm-lock.yaml`) | `sha512-+d4RUq3E3K+3/J4MysB3z4QXA4rkDNt70VYpTLE6kJCnUe/Z6SB8VJsVJG/NV4bECrvkxkLHjXk+vrgBstfZkw==` | identical (checked) | |
| Claude Code, linux-arm64 | same | release bucket `…/2.1.302/linux-arm64/claude` | `sha256:2bd4f4e5ed5cb09955b490098f745321cb5491e7ea8c752ba1e3bb010cdadb10` | same | glibc (`/lib/ld-linux-aarch64.so.1`) |
| (same binary from npm) | | `@anthropic-ai/claude-code-linux-arm64@2.1.302` | `sha512-eRgp1cK2oSC7vK1/Dha9EsfSxNb6b/LyduzBxRW02c0X+C6xtyAzeGMmRobQSNuTazRxsr/Cf2/l4Sf/LMgxCA==` | identical (checked) | |
| Codex CLI, linux-x64 | `codex-cli 0.157.0` | release `rust-v0.157.0/codex-package-x86_64-unknown-linux-musl.tar.gz` | `sha256:042f851ea3fc1083c45157520520944fc790632b53ebc580fc98eaca55862a25` | `bin/codex`: `1a822376d4634ac32dddc030e5117c63359f7f8cd4b1b64382c68190287d0258` | static-pie |
| (same binary from npm) | | `@openai/codex@0.157.0-linux-x64` | `sha512-3TEPslRaNmlgJST5xMJJ9ZWXW1hr4RlVEpF0tO4NULNGj4b5naWlHa6PlSRiDpnMz322aJkz0uvyyKqc37rLJQ==` | identical `bin/codex` (checked) | |
| Codex CLI, linux-arm64 | same | release `codex-package-aarch64-unknown-linux-musl.tar.gz` | `sha256:c1c36beab0b4f72779adf53ba9e9e494bf7cbfbe4f3506a08ff67a24f5f00d08` | not recorded | static-pie |
| GitHub CLI | `gh version 2.101.0` | release `v2.101.0` | to be recorded on the Nix side | — | static (Go) |

The Codex release asset digests were read from GitHub's release API (`assets[].digest`) and the x86_64 package was
downloaded and re-hashed; npm integrities from the registry. Codex 0.157.0 was one day old at pinning. Claude Code:
both npm platform tarballs were downloaded and their `claude` hashed; the hashes equal the release manifest's
`platforms[linux-x64|linux-arm64].checksum` (`https://downloads.claude.ai/claude-code-releases/2.1.302/manifest.json`,
build 2026-10-16).
`minimumReleaseAgeExclude` names exactly these two packages in `pnpm-workspace.yaml`.

## Installed clients

The runner uses the manager's installed executable and checks the signed digest
(`packages/agent-runtime/src/providers/clients.ts`). Digger sets `DISABLE_AUTOUPDATER=1` and
`DISABLE_UPDATES=1` so updates go through the channel. For development without a manager, the
runner looks for `WHOMBAT_CLAUDE_PATH`, the local npm package, then `claude` on PATH.

## Bumping a pin for local development

1. Install the new version where the tests run: `pnpm --filter @whombat/agent-runtime add -O -E
   @anthropic-ai/claude-code-linux-x64@<v> @anthropic-ai/claude-code-linux-arm64@<v>` and the same versions in
   `minimumReleaseAgeExclude`.
2. Run `pnpm --filter @whombat/digger test` with the new executable and confirm the real binary tests ran.
3. Update `bundles.ts` (versions, npm SRIs, release digests — for Claude Code the version's `manifest.json`
   checksums —, executable sha256) and this table.
4. `pnpm --filter @whombat/agent-runtime test`: the live tests (when the pinned CLI is installed and `unshare -rnm`
   works) check that the installed Claude Code is the pinned binary and its home-only sign-in offline.
5. Re-verify the self-updater switches (see the live tests) and record the date in `bundles.ts`.
