# The “latest tested” client job (SUB-09, CT-74, MG-33)

> Commands written `dev/<name>` are the maintainers' (`bin/<name>` in their private whombat-ops). Anyone can run
> the same code: `node harness/src/dev/<name>.ts` (`dev/prune` is `prune-copies.ts`), after
> `pnpm install --frozen-lockfile` in `harness/`.

Every six hours the job checks Anthropic's latest Claude Code release. It publishes the version and
digest in the signed client channel only after Whombat's runtime and Digger tests pass. Boxes with Claude Code
enabled check the channel at startup and hourly by default, download the selected executable from Anthropic
and verify its digest. ChatGPT runs in Digger without a separate client.

The exact dependency in Whombat's lockfile keeps local builds and tests reproducible. It stays unchanged
when the channel advances. There is no manual version bump to make for a channel update.

Script: `release-tools/clients/latest-tested` (with `bump-pins.mjs` and the Go publisher
`release-tools/cmd/clientchannel`).

## What one run does

1. **Detect.** Read the `latest` tag of `@anthropic-ai/claude-code` from npm. Test it if it is newer than
   the channel's newest version for this architecture, or the channel has none. A failed candidate waits
   24 hours before another attempt. A newer release can be tested immediately. Use `--retry-failed` to
   try again sooner or `--version claude=X` to select a version explicitly. Both run the same checks.
2. **Fetch.** The official artifact, checked against the vendor's own digest: Claude Code from
   `downloads.claude.ai/claude-code-releases/<v>/linux-<x64|arm64>/claude` against that version's `manifest.json`
   checksum (the npm platform packages `@anthropic-ai/claude-code-linux-*` carry the byte-identical binary; their
   integrity is recorded too). The scratch clone uses the digests and npm integrities for both platforms.
3. **Test in a scratch clone.** Clone Whombat's main branch. `bump-pins.mjs` substitutes the candidate's
   version and digests in the clone and `pnpm install` installs the matching platform package. Run both
   `@whombat/agent-runtime` and `@whombat/digger` test suites with the host's Claude path override removed.
   The runtime checks the binary's version and digest, sign-in and disabled self-update. Digger exercises
   conversation history, tools, prewarming, usage and cancellation with the real executable. Require passing
   results for every check in `providers/bundles.test.ts` and `claude/real-binary.test.ts`. Failed suites,
   missing results or skipped checks in either file stop publication. The previous channel stays available.
4. **Bundle.** `clientchannel bundle`: the unmodified executable in a reproducible tar.gz, unpacked with the manager's
   own code to hash the executable; `fixturesDigest` = sha256 of the regenerated fixture, or, for a Whombat without
   one, the executable's own sha256 (what the tests ran against, IN-432); `adapter` = Whombat's
   `CLIENT_ADAPTER_LEVELS.claude` (`providers/clients.ts`); `testedAt` = now.
5. **Publish.** `clientchannel publish`: a new channel (sequence + 1, valid 7 days) with the new bundles first, the
   previous ones kept (4 per provider and architecture, for rollback and older runtimes), signed with the clients key,
   as the `clients` role's targets with snapshot and timestamp, plus the plain `clients/channel.json` for self-hosted
   servers. Without anything new it only re-signs when the channel expires within 5½ days (`refresh --within 132h`;
   every 6 h, so it keeps more than the 5 days below which control's `client_channel_expiring` opens, IN-224).

Only this host's architecture is tested and published (the tests must run on the executable they certify): x86_64
here. aarch64 needs an arm64 runner (below).

## Install the timer (an operator's step; don't enable it from a work session)

The job publishes into the GitHub repository's clone (`WHOMBAT_RELEASES_DIR`, ONE-01: one environment), which has the
clients role from `gh-continue`. It runs from its own clone of Whombat, `~/Services/whombat-jobs`
(`appliance/release-tools/clients/latest-tested`), pulled before each run; the maintainers' `instance/install-jobs
--yes` makes it and installs the units (their `retire-dev.md` “The jobs”):

```sh
cp "$(git config whombat.ops)"/instance/clients-latest-tested.env ~/.config/whombat/clients-latest-tested.env   # defaults are fine
"$(git config whombat.ops)"/instance/install-jobs --yes
systemctl --user start whombat-clients-latest-tested.service      # a first run now (journal below)
```

The unit is a oneshot (3 h limit, nice 10, idle I/O), every 6 h (00/6:17 + up to 20 min). It needs `node` 24, `pnpm`,
`go`, `git`, `jq`, `curl`, `unshare` (the offline sign-in checks), and `gh` logged in or `GITHUB_TOKEN` (GitHub API
rate limit). State: `~/.local/state/whombat-clients/` (`logs/` one log per tested version, `bundles/`, `artifacts/`,
`markers/<provider>-<version>-<arch>.{ok,failed}`, `work/` a failed run's clone, `job.lock`).

```sh
journalctl --user -u whombat-clients-latest-tested -n 100
release-tools/clients/latest-tested --dry-run                     # test what's new, publish nothing
release-tools/clients/latest-tested --retry-failed                # test a failed version again
release-tools/clients/latest-tested --version claude=2.1.283      # test (and publish) a given version
go run ./release-tools/cmd/clientchannel show --repo "$WHOMBAT_RELEASES_DIR"
go run ./release-tools/cmd/clientchannel publish --repo … --withdraw claude/2.1.290   # pull a bad version
```

If a version fails, the journal shows the last 40 lines of `logs/claude-<version>-*.log`. The timer retries
while it remains the latest release. When a change to Whombat is needed, land the fix on main before retrying.

## The GitHub repository (Whombat LNK-24, LNK-50, ONE-01)

Every box reads the client channel from the GitHub repository. The job signs it in the publisher's clone (`publish`
with new bundles, else `refresh` within 5½ days of its expiry: the role lasts 7 days), then `tufrepo gh-clients --dir
<clone>` uploads its files and pushes its role. The clone and the token come from `~/.config/whombat/releases.env`
(`WHOMBAT_RELEASES_DIR`, `WHOMBAT_RELEASES_TOKEN`, as for `candidate`; `WB_CLIENTS_GITHUB` and `WB_CLIENTS_RELEASES_ENV`
override them). When the upload fails (a release publish holds the clone, GitHub is down) the run ends with exit 1 and
the next run finishes it; by hand: `tufrepo gh-clients --dir <clone>`. A `WB_CLIENTS_REPO` that isn't the clone is published into and
mirrored into the clone byte for byte (`clientchannel mirror`). After `tufrepo gh-clients-env --env prod` (ONE-05) the channel is signed for production boxes.

## Moving it to CI for production

The same script runs in CI; what changes is where the keys and the repository live.

- **Runners:** one x86_64 and one arm64 Linux runner (each publishes only its own architecture's bundle; the two
  bundles of a version go in one channel: run both, then one publish step with both `--bundle` files). Each needs the
  tools above and unprivileged user namespaces (`unshare -rn`) for the offline fixtures.
- **Schedule:** every 6 hours plus a manual dispatch with `--version provider=version` and `--retry-failed`.
- **Whombat:** a clean checkout of this repository’s `main` instead of `file://~/Code/Whombat`
  (`WB_CLIENTS_WHOMBAT`), read-only token.
- **Signing:** the production clients key lives in the CI job's signer (KMS/HSM, usable by this job only; custody in
  `docs/runbooks/updates-release-signing.md`). The job does not hold snapshot/timestamp keys: instead of
  `clientchannel publish --repo`, it produces the signed channel, the new `N.clients.json` role version and the
  artifacts, and hands them to the release publishing service, which checks the role signature and the delegation
  paths, uploads the targets and signs snapshot and timestamp (the publishing service's existing online keys). That
  handoff is the one piece still to build (a `clientchannel` mode that signs a role version against a fetched
  repository and writes an upload bundle); the channel format, bundle building and tests are unchanged.
- **Gate:** the job's test step is the gate — CI must never skip it, and a manual publish of an untested version is
  not a supported path. Release officers can pull a version at any time (a channel without it).
- **Plain channel:** publish `clients/channel.json` to the updates CDN root too (self-hosted servers, SUB-26:
  `https://updates.whombat.com/clients/channel.json`), with production keys in their `WHOMBAT_CLIENT_CHANNEL_KEYS`.
