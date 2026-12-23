# Processes, layout and data

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

## Processes and how they talk

- **server** (`apps/server`) is the only writer to the database: every change goes through the commit pipeline. Its
  HTTP listener is loopback-only; the person's devices reach it only through the encrypted session, and nothing from
  GitHub comes in (a poller reads).
- **runner** (`apps/runner`) turns queued dispatches into Digger turns, runs the person's sign-ins to Claude and
  ChatGPT, and is the only process that touches the agent profiles. The agent acts on Whombat only through the server's
  MCP tools, authenticated as the agent, so the keys engine and signing apply to it as to the person.
- **agent-net** (`apps/agent-net`, `whombat-agent-net`) is the proxy for every command of the agent: any public
  address but port 25, the home networks, production servers only through an opening; the runner sets its rules.
  Destination checks reuse a bounded cache of parsed CIDR strings and evaluate the current host facts, policy
  lists and openings on every connection. Each opening comes with a time limit the runner renews with every policy
  (at most 90 s): the daemon closes it by itself when that runs out and cuts the tunnels to production servers it
  carried, so a runner that stopped or a lost removal can't keep one open (`docs/decisions/net-openings.md`).
- **The container engine** is the appliance's rootless Podman with Docker's API, as its own user; the agent's
  commands get it as `DOCKER_HOST`. What the agent keeps running is a container labelled `whombat.service=1` with a
  port in 20000–20099 (at most five, private networks only), which the person can stop in Settings → How it’s doing →
  Running (`apps/server/src/agent-services/`).
- **`whombat` CLI** (`apps/cli`) is the runtime bundle's `bin/whombat`, run by the appliance's update helper:
  `schema-check`, `migrate` and `version`.

The appliance's units run the bundle's server, runner and agent-net; `pnpm dev` runs the same three as a development
box (see [Development](development.md)).

## Repository layout

pnpm workspaces, Node 24, TypeScript strict, ESM everywhere. One repository holds the box's runtime, the apps and the
contracts between them, so one commit changes a contract and everything that uses it
([one-repo.md](../decisions/one-repo.md)). The appliance (NixOS image, manager, release tooling) is in `appliance/`
and the hosts service (the hub and its agents) in `hosts/`, and a release is built from one commit of `main`. Neither
folder is part of the pnpm workspace. Control and the relay live in a private repository.

`appliance/flake.nix` builds the image from the folders beside it. Each build reads a narrow copy of only the files it
needs (`appliance/nix/lib/sources.nix`: the runtime bundle's, the web app's, the hub's, the agents', each Go
program's), so a commit changes only the builds whose files it touches, and a change to a document or a test changes
none. A release's runtime carries a stamp its maker chooses, the commit and time the bundle says it is: the published
runtime's stamp keeps that runtime, this commit's makes a new one. The agents' version is a committed value that only
signing changes (`appliance/nix/packages/hosts/agent-version.json`). The hashes of what the build downloads are kept
with the digest of what they were taken for (`appliance/nix/fixed-hashes.json`; `appliance/scripts/ci/fixed-hashes.sh`).

What a release is made of and how each part is checked is the component list, `appliance/manifest/components.json`:
every component's place (this repository, or the private one for control and the relay), its build from a clean clone
and its gates, without a commit. `appliance/manifest/pins-at <commit>` fills a commit in; the full validation
(`appliance/release/ship validate`) and the bill of materials (`appliance/release/sbom`) read the result. A Production
release's commit carries the release's id as a tag.

| path | package | contents |
|---|---|---|
| `apps/server` | `@whombat/server` | Session endpoint, Fastify 5 on loopback, Drizzle + postgres.js, migrations, seed, commit pipeline, handlers, MCP, GitHub, approvals, automations, search, notifications. `@whombat/server/host` is what the CLI and the bundle builder take from it. |
| `apps/runner` | `@whombat/runner` | Claims dispatches, prepares a turn's workspace, runs Digger turns in the sandbox and the pod, streams progress; the sign-in executor, the profile and skills service, the agent's gh and git relay. |
| `apps/agent-net` | `@whombat/agent-net` | Zero-dependency Node network proxy for agent commands and its control socket. |
| `apps/cli` | `@whombat/cli` | The bundle's `whombat` binary (`schema-check`, `migrate`, `version`) and the release library (`@whombat/cli/release`). |
| `apps/web` | `@whombat/web` | The web app: the box's own page, the hosted UI (app.whombat.com), the visual harness's journeys. Its `package.json` carries the app's version (the APK's too). |
| `apps/mobile` | `@whombat/mobile` | The Android (and iOS) app: Expo/React Native with a native module for live activities and the home-screen status widget. |
| `apps/widget` | `@whombat/widget` | The embeddable feedback widget and its embed tree. |
| `packages/core` | `@whombat/core` | The contracts: domain types, Zod schemas for every operation and frame, the keys engine, approvals and automations logic, message parsing, formatters. Pure: no I/O. |
| `packages/protocol`, `packages/secure-channel`, `packages/box-link` | | The session protocol (frames, claim, tickets; the licence's shapes stay for older clients), the Noise XX channel it runs over, and the shared relay client, own-address certificate checks and passkey checks (`@whombat/box-link`). |
| `packages/control-contracts`, `packages/release` | | Control's API schemas; release tuples, manifests and update states. |
| `packages/home-api` | `@whombat/home-api` | The Home API: what the apps, the box and a Whombat Home box say to each other, versioned on its own (`HOME_API`), with an example of each. `./v2` is Home API 2, a Home box shared by several people, beside 1.x until both sides speak it; from 2.1 with the rules and scenes the Home box runs by itself (`v2/rules.ts`), from 2.2 with the owner's choice of update channel, Production or Beta (`updates.channel.set`), from 2.7 with remote help on the Home box in Whombat's shapes (`v2/remote-help.ts`). [Home API 2.13](../contracts/home-targets.md) defines room controls, per-light feedback, plans and diagnostics on the same session; [2.14](../contracts/home-dashboards.md) adds dashboards, the AI move from Home Assistant and rule checks, 2.15 answers a dashboard one page at a time, and 2.16 lists every dashboard, puts up to 96 lights on a page with an “All off” chip and says what `move.ai.decide` saved or left as a safety item. Zod only. |
| `packages/canvas-schema`, `packages/fixtures` | | The canvas document schema; the mock world shared by tests, the seed and the apps. |
| `packages/client` | `@whombat/client` | The apps' session client and the reducers that apply realtime frames to the query cache. |
| `packages/tokens`, `packages/avatars`, `packages/brand` | | Design tokens (CSS variables on web), the agent's pictures (the painted Dusty: one still per state, as a small head, a head and a bust, WebP files in `packages/avatars/art/` that the web serves, the phones bundle and the box's console vendors; `avatarVariant` picks the file by size; cards of a server or connection on the Inbox items and chat cards about it, and above an everyday ask; Dusty standing in an empty new chat and on his settings page, in the pose of the time of day, and in the quiet places (empty pages, problems, the first screen, the first server); the empty Inbox's daily painting of his day off, one a day for everyone (`daily.ts`); four of him digging his burrow for the box's installer and claim screens; [painted-dusty.md](../decisions/painted-dusty.md)), logos and marks. |
| `packages/agent-runtime` | `@whombat/agent-runtime` | The provider-neutral turn contract; the scripted ACP fixture (`hermes/`); `DiggerProvider`; Claude Code's checks, model lists and sign-ins; the turn's words (`persona/`); the managed sandbox (`access/managed/`); the workspace manager; host paths. |
| `packages/commands` | `@whombat/commands` | What runs inside a command's wrapper: `whombat-command`, the holder and its network, the `gh`, `git` and `whombat` helpers. |
| `packages/digger` | `@whombat/digger` | Whombat's own agent engine: warm pod process, agent loop, DirectSDK Claude client port, session and per-dispatch write logs, tool policy. |
| `packages/node-io` | `@whombat/node-io` | Node-only HTTP-over-socket and tar mechanics; policy stays with the callers. |
| `packages/screen` | `@whombat/screen` | The screens of widgets: the grid, the widgets' sizes and forms, page turning, the screen's words and fixtures, as pure TypeScript with no zod; `@whombat/screen/react` draws them for the box's console and the web app's screen page and editor. |
| `contracts/` | | The contracts' cross-language side: JSON Schema, test vectors, the Go module the relay and the appliance use, the generator and the release script. |
| `scripts/package` | `@whombat/package` | `pnpm bundle:runtime`: the appliance's reproducible, signed runtime bundle per architecture. |
| `tools/visual` | | The visual reference harness (`ref:shot`, `visual:diff`). |
| `tools/digger-yardstick` | `@whombat/digger-yardstick` | Task suite, development-box harness, blind A/B reader and win-rule scorer comparing Digger against Hermes. |
| `appliance/` | (Go, Nix) | The appliance: `flake.nix` and the NixOS image, the manager and the update helper, backup, the console, the release tools, the integration harness (`appliance/harness`, a pnpm project of its own) and the VM tests. Its own guide is `appliance/CLAUDE.md`. |
| `hosts/` | (Go) | The hosts service: the hub (`whombat-hosts`), the agents on monitored servers and Whombat Helper for macOS. The hub has no screens of its own: Whombat's server is its only client. Its own guide is `hosts/CLAUDE.md`. |

- **Releases for other repositories**: `pnpm contracts:release` makes the contracts' tarballs and Go archive (tag
  `contracts-v<version>`) that control and the relay vendor; `pnpm app:release` makes the app's release (tag
  `app-v<version>`). The box's web page is built from `apps/web` with the runtime, not vendored.
- **Dependencies point one way**: contracts ← `agent-runtime` ← the box's apps, and contracts ← `client` ← web and
  mobile. Apps don't import each other, except that `apps/cli` imports `@whombat/server/host` (migrations, the schema
  check, build info) so it applies the server's rules exactly. `@whombat/core` does no I/O; `@whombat/node-io` carries
  transport mechanics only, never keys, signing, the pipeline or leases.

## Database and migrations (`apps/server/src/db/`)

The Drizzle schema (`db/schema/`) is the source. Migrations are drizzle-kit SQL files with a journal, starting at
`0000_baseline`; each has an entry in `migrations/compat.json` with its class (`expand`, `backfill`, `contract`,
`incompatible`) and the oldest build that may still read and write the database after it. A migration's schema
version is the folder's `schemaBase` (in `compat.json`, 0 when absent) plus its position. A new migration is
`pnpm --filter @whombat/server db:generate` plus that entry. Dropping a table or column that no runtime still in the
field reads or writes is `expand`; `contract` is for removing what older code still uses. A column kept only until its drop is left out of every whole-row read, `returning` and insert (`withoutLeftovers` in `db/schema/common.ts`), so a box rolled back to this runtime after the drop still works. What only SQL says (the append-only triggers on `events` and `appliance_events`,
a few index details) lives in the migrations.

The baseline stands for the 76 migrations of the chain before it, so `schemaBase` is 76 and the baseline is version 77:
versions never go down. A database still on that earlier chain is refused with the release that moves it across
(0.268.0, `db/compat.ts`), and a backup from before it is restored with that release first
([report-trackers.md](../decisions/report-trackers.md)).

Migrations run under one advisory lock wherever they run (the manager's `whombat migrate`, the development boot,
`pnpm db:migrate`) and refuse a database whose history isn't a prefix of the build's. A contract migration needs a
verified backup checkpoint first. In production the server's start only validates the schema: a build below its
writer floor starts read-only. A database from before the baseline, or of the chain before it, is refused. Reasons and the rollback rules:
[managed-db.md](../decisions/managed-db.md).

## Domain model (`@whombat/core/domain`)

All ids are text: `<prefix>_<nanoid(12)>` (`bur_`, `prn_`, `cnv_`, `msg_`, `run_`, `apr_`, `evt_`, `dsp_`…). The seed
uses readable ids (`prn_dusty`, `prn_mara`, `cnv_pr482`). URLs use handles and slugs where one exists.

- **Burrow** (one per box) and **Account**; the box's **person** is the account that claimed it.
- **Principal** — anyone who acts and signs: `person`, `agent` or `system`. There is exactly one agent (name, face,
  status, runtime `{provider: claude | codex | local, model, effort, fast}`, where `codex` means ChatGPT). `system`
  principals are Whombat's own signers: GitHub, each automation, Feedback, the report trackers, Servers.
- **Grant** `{keyId, tier: can | ask | cannot, scope?}` — the agent's permission keys.
- **Conversation** — `dm` (the person's Chat, their Feedback room) or `branch` (a pull request's room). Every
  conversation is the person's with the agent; nobody is a member of one. The person's notification level for a room
  is `conversations.notify` ([membership.md](../decisions/membership.md)).
- **Message** — light Markdown parsed by core's `parseMessage()`, with mentions, an optional card (`plan`, `run`,
  `approval`, `answer`, `digest`…), quick replies, “More detail”, `detail` when it answers a person, `asks` when it waits for an
  answer, attachments, reactions, threads
  (`threadRootId`), edits, deletes and pins. In chat a long message the agent posts by itself shows its lead and “Show more”, which
  opens it in place; an answer to a person, a reply that asks or offers quick replies, and a chart or mockup it came with, always show (core
  `mayFoldMessage`, `foldLead`, client `replyFoldLead`;
  [reply-fold.md](../decisions/reply-fold.md)). An HTML page (a fenced block, a raw page, an `.html` attachment) or a
  Mermaid diagram shows live in a sandboxed frame: an opaque origin under `PAGE_POLICY` (inline scripts and styles, bundled scripts and embedded assets;
  remote resource requests blocked), the app's theme as the page's first style (`withPageStyle`, `pageThemeCss`),
  as tall as the page up to 2000 px. The web writes it into `/sandbox/html-frame.html`, which the box's own page frames
  with headers of its own; the phone loads it in a confined WebView with Mermaid bundled as a data URL, started when its row nears the screen
  and let go 20 s after it leaves
  ([visual-replies.md](../decisions/visual-replies.md)). A **page set** (a folder of pages the agent showed with
  `show_pages`) is one attachment of type `application/vnd.whombat.pages+zip`: a ZIP of stored entries with
  `.whombat/cover.png` (its thumbnail) and `.whombat/pages.json`. Its viewer runs `pages-runtime.js` in the same frame
  or WebView; the script asks the app for each file a page uses, which the app reads by its byte range over the session
  (`@whombat/client/pages`), and writes the page with them in place ([page-sets.md](../decisions/page-sets.md)).
- **Plan** (the agent's own work), **Run** (a coding task on a branch), **Approval** (an action, its conditions and
  its state), **Dispatch** (one queued turn), **Automation** with its versions and runs, **VaultEntry**, **Canvas**,
  **Repo**, **PullRequest**, **Notification**, **AuditEvent**.
