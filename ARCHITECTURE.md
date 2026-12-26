# Whombat architecture

Whombat is one owner's device: a box (the appliance) that holds one workplace, a "burrow", with one AI agent. The
owner talks to the agent in their Chat and works with it through plans, runs, approvals, canvases, search,
automations and connections to their servers and services. Every write is checked against the agent's permission keys
and signed into an audit log. Members the owner invited (some of them admins) sign in too and share channels with the
owner; the assistant works for them by what the owner allows. Outsiders (website feedback reporters, a report
tracker's customers, whoever mails the person) only send things in, and what they send runs apart from the owner's
things.

This page is the overview: the processes on the box, then one page per area under `docs/architecture/`. Each page
describes how its part is built today. The reasons are in `DECISIONS.md` and the files under `docs/decisions/` (index:
`docs/decisions/README.md`); the product spec is `docs/design-handoff/README.md`. Where to start reading:
[docs/START-HERE.md](docs/START-HERE.md).

## Two products in one app

[Whombat and Whombat Home](docs/platform/plan.md) share their installer checks, boot and rollback
policy, Link libraries, device definitions and apps. Home runs its own services and SQLite database.
It can run alone or on a [combined host](appliance/docs/runbooks/install-combined.md). On that host each
product has its own virtual machine, disk and network address. The host itself has no network address.
A standalone Home on suitable hardware can also host Whombat in a guest, leaving Home
on its existing disk. Both arrangements reserve capacity for Home. The app opens a separate
encrypted session with each box. The assistant sees only what a person chooses to send from Home.
Home validates each confirmed change and keeps running through a Whombat restart.

## Processes and how they talk

```
 the person's devices (web app, Android, iPhone) ── Noise XX session ── through the relay, or directly
                                                                  (local network, Tailscale)
                                                                            │
 the box ───────────────────────────────────────────────────────────────────▼──────────────────────
   server     the session endpoint: enrolment, the dispatcher, durable commands, in-memory event ring, streams
              loopback HTTP: /internal/runner/* (runner token) · /mcp (agent token)
                             /ai-gateway/* (a turn's model calls) · /internal/demo/*
              unix sockets: admin (manager, backups), sign-in (runner), desk screen
   runner     claims turns and runs them in Digger inside a sandbox (one long-lived pod)
   agent-net  the network proxy for the agent's commands (its own user)
   Postgres   all durable state, full-text search, canvas documents
   beside it  (from appliance/ and hosts/) the manager, rootless Podman for the agent's
              containers, the hosts service (monitored servers), the support service (remote help),
              presence, voice (speech and its model fetcher) and Bluetooth services

 server ── the person's GitHub sign-in, polled ──► github.com
```

The server is the only writer to the database, the runner runs the agent's turns in Digger inside a sandbox, and
agent-net is the proxy for the agent's commands. More: [Processes, layout and data](docs/architecture/processes.md).

## The areas

| Area | Page |
|---|---|
| The processes, the repository's layout, the database and migrations, the domain model | [processes.md](docs/architecture/processes.md) |
| The box and the encrypted session: Whombat Link, the own address, enrolment, requests, the manager, the box's network, push, remote help, the desk screen | [box-and-sessions.md](docs/architecture/box-and-sessions.md) |
| Updates (asking first, when, the note, checking now) and backups (places, options, bringing back, the passkey, the copy elsewhere, what's protected, the backup file) | [backups-and-updates.md](docs/architecture/backups-and-updates.md) |
| Writes: the commit pipeline, signing and the audit log, the keys engine, approvals, realtime | [commit-pipeline.md](docs/architecture/commit-pipeline.md) |
| The agent, whose turn it is, turns, memory, skills and profiles | [agent-and-turns.md](docs/architecture/agent-and-turns.md) |
| Digger, Whombat's agent engine: pod, protocol, loop, sessions, Claude client, timing | [digger.md](docs/architecture/digger.md) |
| The agent's commands, the sandbox and the browser; the box's way out, what is open to the internet, outbound requests | [sandbox-and-network.md](docs/architecture/sandbox-and-network.md) |
| Automations: made by talking, recipes, triggers, mail and smart home triggers, runs, report trackers | [automations.md](docs/architecture/automations.md) |
| The person's prompts, GitHub, software work handed to T3 Code and one Chat | [software-work.md](docs/architecture/software-work.md) |
| Connections: the catalog, signing in, setting up from the chat, found on the network, accounts, websites; the Vault | [connections.md](docs/architecture/connections.md) |
| Servers through the hosts service, dependency map, care plans, app updates, quiet hours for changes | [servers.md](docs/architecture/servers.md) |
| Finance, the owner's books: the switch and owner only, settings, the archive of originals, the journal and its guards | [finance.md](docs/architecture/finance.md) |
| What Whombat watches, keeping quiet, causes, looks, looks ahead, recurring incidents and follow-up, does it really work, what changed | [watching.md](docs/architecture/watching.md) |
| Plans, Chat, search, canvas, files, voice typing, notifications, Home and the Inbox, weather and news, Feedback, shared links, reports to the team | [server-features.md](docs/architecture/server-features.md) |
| The web app, the phone app, the shared client, languages | [apps.md](docs/architecture/apps.md) |
| Development, tests and quality gates, CI, production | [development.md](docs/architecture/development.md) |
| The appliance: the NixOS image, the manager, the release tools, the harness | [appliance/README.md](appliance/README.md), [appliance/CLAUDE.md](appliance/CLAUDE.md) |
| The hosts service: the hub and the agents on monitored servers | [hosts/README.md](hosts/README.md), [hosts/CLAUDE.md](hosts/CLAUDE.md) |

When you change how something works, change its page in place; when you add an area, add a page and a row here.
