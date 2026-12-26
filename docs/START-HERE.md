# Start here

Whombat is one owner's box at home with one AI agent, Dusty by default, shared with the members the owner invites.
They talk to it in Chat and in channels from the web and phone apps, and it looks after their servers, services and accounts. Every write is checked against the agent's
keys and signed into an audit log.

## Read these first

1. [CLAUDE.md](../CLAUDE.md) (the same file as `AGENTS.md`): the house rules, the commands, how to test.
2. [ARCHITECTURE.md](../ARCHITECTURE.md): the processes on the box and the map of the architecture pages.
3. [DECISIONS.md](../DECISIONS.md): what is decided and in force, one row each. Don't reopen these.

Then read only the files for the part you change. A code comment that names a decision file points to the reasoning
behind the code around it. `docs/decisions/README.md` says which decision file covers what.

## Before you change a part

| Part | Read |
|---|---|
| Sharing platform code between products | [Migration plan](platform/plan.md), `shared-platform.md` |
| The box, the encrypted session, enrolment, Whombat Link, the own address | [box-and-sessions.md](architecture/box-and-sessions.md), `managed-runtime.md`, `whombat-link.md`, `own-address.md` |
| Updates and backups | [backups-and-updates.md](architecture/backups-and-updates.md), `ask-before-updating.md`, `update-window.md`, `backup-options.md`, `backup-passkey.md` |
| Writes: the commit pipeline, keys, approvals, the audit log | [commit-pipeline.md](architecture/commit-pipeline.md), `server-core.md`, `write-lock.md`, `tidy-writes.md` |
| The database and migrations | [processes.md](architecture/processes.md), `managed-db.md` |
| The agent, its turns and Hermes | [agent-and-turns.md](architecture/agent-and-turns.md), `hermes-engine.md`, `hermes-native.md`, `turn-completion.md`, `concise-replies.md` |
| Digger (Whombat's own engine) | [digger.md](architecture/digger.md), [agent-and-turns.md](architecture/agent-and-turns.md), `digger.md`, `claude-directsdk.md`, `hermes-native.md`, plan [digger/plan.md](digger/plan.md), yardstick [digger/yardstick.md](digger/yardstick.md) |
| The agent's commands, the sandbox, the browser, the network | [sandbox-and-network.md](architecture/sandbox-and-network.md), `managed-sandbox.md`, `net-openings.md`, `agent-computer.md`, guide [browser.md](browser.md) |
| Automations | [automations.md](architecture/automations.md), `bp-automations.md`, `automation-chat.md`, `automation-recipes.md` (AR-59: automations follow an update), guide [automations.md](automations.md) |
| GitHub, prompts, T3 Code | [software-work.md](architecture/software-work.md), `t3code.md`, `prompts.md`, `factory.md`, `github-gh.md`, guide [github.md](github.md) |
| Connections and the Vault | [connections.md](architecture/connections.md), `connections-catalog.md`, `connect-in-chat.md`, `vault-simplify.md` |
| Servers and the hosts service | [servers.md](architecture/servers.md), `infrastructure.md`, `one-whombat-servers.md`, [hosts/CLAUDE.md](../hosts/CLAUDE.md), [hosts/README.md](../hosts/README.md) |
| Finance (the owner's books) | [finance.md](architecture/finance.md), `finance.md` |
| What Whombat watches, looks, incidents | [watching.md](architecture/watching.md), `watch-defaults.md`, `monitoring.md`, `look-research.md`, `infrastructure.md`, `security-watch.md` |
| Chat, the Inbox, Home, search, files, Feedback, shared links | [server-features.md](architecture/server-features.md), `chat-channel.md`, `inbox.md`, `needs-you-list.md`, guide [feedback.md](feedback.md) |
| Moving from Home Assistant to Whombat Home | [Home API move](contracts/home-move-in.md), [apps](architecture/apps.md), [Home decisions](decisions/home.md) |
| The desk screen | [box-and-sessions.md](architecture/box-and-sessions.md) (“The desk screen”), `desk-display.md` |
| The web and phone apps, screens and copy | [apps.md](architecture/apps.md), the spec [design-handoff/README.md](design-handoff/README.md), [app/README.md](app/README.md), [apps/mobile/README.md](../apps/mobile/README.md), `docs/app/decisions/` |
| Languages (English and Dutch) | [apps.md](architecture/apps.md) (“Languages”), `i18n.md` |
| The contracts (`packages/core`, `protocol`, …) | [processes.md](architecture/processes.md) (“Repository layout”), [contracts/publishing.md](contracts/publishing.md), `docs/contracts/decisions/` |
| The appliance (`appliance/`) | [appliance/CLAUDE.md](../appliance/CLAUDE.md), [appliance/README.md](../appliance/README.md), `appliance/docs/decisions/` |
| Development, tests, CI | [development.md](architecture/development.md), guide [development.md](development.md), `test-speed.md`, `tidy-ci.md`, `fast-testing.md` |
| Visual checks against the references | [tools/visual/README.md](../tools/visual/README.md) |
| These docs | `docs.md`: how the architecture pages, `DECISIONS.md` and the decision files are kept |

A bare file name like `inbox.md` is in `docs/decisions/`. History you don't need to read: `docs/archive/`,
`docs/decisions/archive/` and the finished task list `docs/design-handoff/TODO.md`.
