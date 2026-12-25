# Development, tests and production

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

## Local environment (development)

- Node 24, pnpm 12, Postgres 17 on port 55432 and Mailpit (SMTP 51025, UI 58025); exact steps and the rules for
  shared services are in [docs/development.md](../development.md).
- **`pnpm dev`** (`scripts/dev.ts`) runs the server, the runner and agent-net as one development box, with stand-ins
  for what production gets from outside (`managed/dev-standins.ts`): the box's identity made at the first
  start under `$WHOMBAT_HOME/identity/`; a stand-in manager on `$WHOMBAT_HOME/manager.sock` that pushes nothing (no
  relay), FakeGitHub, a scripted assistant and
  the boot migrating the database. It has no `device.json`, so `WHOMBAT_EDITION=community pnpm dev` plays a box claimed on
  its own page (without it, one control registered); its stand-in manager has no Link.
- The direct listener is on `PORT + 80`; a browser on the same machine opens `http://localhost:<PORT + 80>/` and is
  let in by development enrolment (`enroll.dev`). `pnpm db:seed` loads the mock world (Mara and Dusty);
  `pnpm dev:ask "<text>"` asks the agent in the person's Chat and prints the answer.
- The runner always sandboxes; on a development host its cgroups come from a transient systemd user scope
  (`WHOMBAT_SANDBOX_CGROUP=systemd-user`; the appliance sets `delegated`). Commands use the host's tools unless
  `WHOMBAT_AGENT_TOOLS` is set, and have no Docker without `WHOMBAT_CONTAINERS_SOCKET`.
- The demo: on your own database, `pnpm db:reset && pnpm db:seed` loads the mock world as of Wednesday 23 September
  2026 11:22 (Europe/Amsterdam), `--relative` shifts it to today; `WHOMBAT_DEMO=1` makes the scripted Hermes play
  the storyline. The full environment (relay, control, the manager) is the maintainers': the appliance's harness
  runs it with them.
- Delivery runs through the maintainers' `candidate` (the appliance's `harness/src/dev/candidate.ts`): it builds the
  release from one commit of `main`, deploys what production hosts when it changed and publishes the release to Beta;
  `summary.json` records the time of each step ([build-deployment-speed.md](../decisions/build-deployment-speed.md)).

## Tests and quality gates

- A change is tested with `fast-test`, a tool outside this repository that reads a recipe (`.fast-test.json`) and
  tests only what changed since `main`: quick tests on the development machine, heavy ones on the project's own build
  server. The full suite runs there every night and with `fast-test --full` when someone asks ([fast-testing.md](../decisions/fast-testing.md)).
  A change to a shared package's source (`packages/*/src/**`) runs the types of everything that depends on the package
  and every unit test that imports the changed files, on the build server; other shared files run the full check there.
  The checks a slip fails most often (format and lint, decision ids, the catalogs) go first and take seconds; nothing
  else starts when one fails, and what Biome can repair in the changed files it repairs.
  Tests that read the repository's files from disk instead of importing them (audits of every screen's source, the art)
  run for a change in their own app or package or one they name (`scripts/ci/tests-that-read-files.mjs`).
  A failing test runs once more by itself (every Vitest config, through `scripts/vitest-project.ts`), not the step
  around it, and a test that passed only on that retry is named at the end of the run as likely flaky
  (`scripts/vitest-retried/`). `appliance/` and `hosts/` have steps of their own, which run inside their folder
  (`scripts/ci/in-folder.sh`); the full check is `scripts/ci/full.sh`: `pnpm check`, the appliance's Go tests, harness
  and console page, the hosts service's Go tests and the server's integration tests, side by side, and for a wide
  change only the parts that changed. The integration steps use the shared development Postgres when it answers and a throwaway one of the
  run's own otherwise; the whole integration suite always runs in its own.
- `pnpm check` = Biome + the third-party notices check (`pnpm notices --check`,
  [licence-notices.md](../decisions/licence-notices.md)) + typecheck + unit tests for every workspace, among them
  the decision-id check (`scripts/decision-ids/`, [decision-ids.md](../decisions/decision-ids.md)). The four run
  side by side, and the first to fail stops the others. Its lint part, like `pnpm lint` and fast-test's lint step, also
  refuses a code file over 1,500 lines that isn't listed, or a listed one that grew (`scripts/file-size/`,
  [tidy-split.md](../decisions/tidy-split.md)), and a `DECISIONS.md` row over 200 characters (`scripts/decision-rows/`,
  [docs.md](../decisions/docs.md)).
  `pnpm test:server` runs the integration tests (`*.int.test.ts`) against a throwaway database per file; they boot as
  `pnpm dev` does (`useTestServer`) and call operations in-process as the person, through the dispatcher's allowlist,
  guards, parsing and contract checks. Each automation test world (`useAutomationWorld`) keeps its attachments in
  its own temporary directory across simulated restarts.
  `pnpm test:cli` runs `schema-check` and `migrate`. Run one repository's checks at a time.
- Unit-test logic; check the facts a prompt or message carries, not its sentences; wait on events instead of
  sleeping ([test-speed.md](../decisions/test-speed.md)).
- The apps' fakes answer through the real contract: the client checks every answer against its schema in tests, and a
  web or phone test fails when the app had to leave part of a fake's answer out
  ([fake-contracts.md](../decisions/fake-contracts.md)).
- Tests can replace a single HTTP operation with a scoped spy that is restored before the next test or file.
  Child processes such as the scripted Hermes use one bundle per worker, entry and set of replacements in the run’s temporary folder.
  The workspace i18n tests check all catalogs together. The same validator runs on catalog edits.
- Workspace Vitest configs share workers across files (`withSharedWorkers` in `scripts/vitest-project.ts`: `isolate: false` with `scripts/vitest-shared-cleanup.ts`, while files that call `vi.mock`/`vi.doMock`/`vi.unmock`/`vi.resetModules` run in an `isolated` sibling project under the same parent name). On a developer's machine and cached build-server runs, Vitest also keeps the modules it transformed between runs (`withModuleCache`, keyed by the packages' `exports`, tsconfigs and files a config loads) and starts the files that took longest last time first; pure CI (`CI=true` without `FAST_TEST_CACHE_DIR`) does neither, so a check there depends on no earlier run. Everywhere the root run keeps together what can share a worker: a project's files, and in it those of one test environment (`scripts/vitest-sequencer.ts`).
- The browser journeys (`pnpm e2e:managed`, `e2e:box`) use fake boxes; the managed ones run on a bundled development
  build of the page served by `vite preview`, not the dev server
  ([ci-app-journeys.md](../decisions/ci-app-journeys.md)). `pnpm e2e:runtime` uses a disposable real runtime and
  private home: development enrollment, a message through the direct encrypted session, the actual runner’s scripted
  Hermes reply and a browser reload from Postgres. Its processes and database are removed on exit.
  These suites, the visual comparison and the Android build are outside `pnpm check`.
- CI runs on the project's own build server through `ci-platform` (`pnpm ci:check`, `scripts/ci/check.py`: the
  notices check, lint, types, affected or full unit tests, the complete Postgres suite, the CLI's `schema-check` and
  `migrate` tests and soak, then the contracts' generated files, Go and CI execution-contract tests). Unit selection is conservative and recorded
  ([ci-selection.md](../decisions/ci-selection.md)); local `pnpm check` runs every unit test. The package job builds the
  runtime bundle twice and compares.
  `ci/platform/ci.yml` also defines an `app` job (the web builds, the fake-world journeys and `e2e:runtime` on the job's
  own Postgres) and `extended.yml` the daily visual and Android jobs; `appliance.yml` and
  `appliance-virtual-machines.yml` hold the appliance's jobs (its Go checks, the Nix builds, the VM tests), whose steps
  run in `appliance/`. ci-platform's installed configuration decides which of them run. One VM test, `update-migration`,
  updates a box from the earlier public release `appliance/vm-tests/common/migration-baseline.json` names
  (`WHOMBAT_MIGRATION_BASELINE` names another, for an `--impure` evaluation). `ci/platform/` is outside `.github/workflows` because GitHub would run self-hosted jobs there; public CI
  (`.github/workflows/public-ci.yml`) runs on GitHub's runners: `pnpm check`, the server's Postgres tests and the
  CLI's against a throwaway Postgres, the server's suites against the real hosts service (the hub and the
  simulator built from `hosts/`), the contracts' checks, the
  appliance's and the hosts service's checks, the job selector's own tests and a secret scan. A pull request runs the
  jobs of the parts it changes (a change of words only runs just the text checks), a push to `main` all of them, and
  its last job, `public-ci`, is the one a pull request must pass ([tidy-ci.md](../decisions/tidy-ci.md)).
- Private values stay out of the repository ([public-copy.md](../decisions/public-copy.md)): the maintainers'
  private guard list, found by `scripts/guards.sh`, is checked by `scripts/check-forbidden.sh` (every rule, in `pnpm
  lint`, `pnpm check` and fast-test's lint step) and by `scripts/scan-artifacts.sh` in what the release tools build
  (required there: `WHOMBAT_GUARDS_REQUIRED=1`); without the list both skip. The maintainers' own hooks check every
  commit message and push against it, pictures included. The list also refuses the account the repositories were
  private on and the addresses of the repositories that are folders now.

The runtime CI check (`scripts/ci/check.py`) records phase, unit-selection and executed-test evidence. PRs changing
ordinary server/web/mobile source modules select transitive unit-test importers through Vitest against the exact
controller-bundled PR base. Shared code, configuration, deletions and uncertain discovery run the complete unit
suite; documentation-only changes omit that phase explicitly. Non-PR runs and `WHOMBAT_CI_FULL=1` run every unit
test. Every check retains the full Postgres integration suite and other gates. Eight-worker jobs with eight
available CPUs and at least 10 GiB memory run unit and server suites concurrently, four workers each; other jobs run
them serially. Typecheck and the mandatory two-minute memory soak remain separate. The app job runs the managed,
hosted and box browser projects in one Playwright process with four total workers, then the real runtime smoke
journey.

## Production

There is one environment, production ([one-environment.md](../decisions/one-environment.md)): control, the relay, the
door, the account site and admin run on one server, and app.whombat.com serves the web app, which reaches each box only
through the encrypted session. The maintainers' `candidate` puts a release in Beta; only `promote` moves it to
Production.
