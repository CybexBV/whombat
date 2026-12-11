# Commands, the sandbox and the network

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

## Commands, the sandbox and the browser

- **The sandbox** (`agent-runtime/src/access/managed/`): every live turn runs in a two-stage bubblewrap sandbox (own
  user, pid, net, ipc and uts namespaces; no capabilities; seccomp), a read-only minimal root, a cgroup per task in a
  delegated subtree, and network only through the runner's per-task egress service (provider endpoints, the MCP
  endpoint, public hosts with the web key; never private, loopback, link-local or metadata addresses). No sandbox, no
  turn. The runner's generation fences stale workers: the server refuses their lease, workspaces refuse their writes,
  and a restarted runner kills their cgroups before claiming. [managed-sandbox.md](../decisions/managed-sandbox.md)
- **The agent's commands** run in the pod beside Hermes or Digger, each in a bubblewrap wrapper of its own
  (`apps/runner/src/commands/`, `packages/commands`): the engine asks the runner before each one (the command
  guard, the person's yes for consequential commands — Allow once, for this task, or always, on a card that says why
  the agent runs it, from the `# why:` line the command starts with — and the turn's keys),
  then runs it with the agent's home as `$HOME` (Hermes's file tools read `~` as that home too), the turn's checkout
  at its real path, the system read-only, nothing
  of Hermes's home but `skills/`, the turn's Vault keys as environment variables and files on a tmpfs, and the
  network through agent-net. Git control files can't be planted in a shared repository. Tools come with the image;
  the agent installs only in user space. The launcher and the helpers start Node without its proxy stack; only the
  agent's own commands get `NODE_USE_ENV_PROXY`. A turn looks its production servers' names up together and waits at
  most a second: the wall starts with the server's addresses and whatever answered, and a later answer adds its
  addresses.
- **Workspaces** (`apps/runner/src/workspace.ts`): coding work is a git worktree of Whombat's own mirror of the
  repository under `<WHOMBAT_WORKSPACES>/<burrow>/<repo>/<branch>`. The person's turn without a checkout works in the
  agent's work folder (`~/work`), also one without commands (a Looks ahead check, a Search answer): it runs in the
  person's pod, which mounts only the agent's home and the workspaces. An outsiders' turn gets an empty folder in the
  runner's private temporary space. A
  read-only workspace (an automation's investigator or reviewer) is exported without git metadata into a fresh folder.
- **Pushes and `gh`**: git and gh in a command reach the runner through helpers (`whombat-git`, `whombat-gh`). For each
  operation the server decides with the keys engine (`feat/*` needs the branch key, `main` is blocked, a shared branch
  asks for exactly that commit) and the token reaches only that one process. The agent's `gh` commands are planned
  and decided by the server (`github/gh-plan.ts`) and run by the runner outside the sandbox; the token never reaches
  the agent. A write that asks goes on one card with the turn's other waiting commands of its kind
  (`github/agent-gh.ts`), and one yes lets each listed command run once. Git's error output is redacted as a stream, so a token split between two reads is hidden too.
  [agent-gh.md](../decisions/agent-gh.md)
  Command and git frames use one output allocation and incremental, bounded payload decoding; fragmented traffic
  copies each payload once. Runtime event queues advance through buffered events and release consumed references.
- **The browser** (`apps/runner/src/browser.ts`): the plugin's browser tools (`whombat_hermes/browser.py`:
  `browser_navigate`, `browser_snapshot`, `browser_click`, …) drive one headless Chromium per pod, started as Whombat's
  own command in the commands' network and reached through a CDP relay. Each call is one command of agent-browser
  (Whombat's pin, `packages/hermes-whombat/agent-browser.json`), handed its arguments as JSON on stdin; the model
  never writes code that runs beside Hermes, so Hermes's own `browser_exec` is off in every turn. Vault logins switched
  on for the agent are Hermes's login backend `wb` (handles `wb:<entry>`), filled by Hermes's `browser_vault` from the
  runner's logins service without the model seeing them, with a login's current two-step code made on the server. A
  login reaches the turn on its `https` sign-in page, or on a plain-`http` one (a router's admin page) only while the
  Vault may reach that address now (`browser/context.ts` `loginsOf`); one switched on but left out is named in the
  prompt with where it would need to be. In
  the person's turns `browser_vault` runs with Whombat's prompts: reaching a sign-in page with no login, or a page asking
  for a code, it asks the runner, the server posts a `login` or `code` card in the turn's thread, and the turn waits for
  the person (10 and 5 minutes) while its beats go on; a saved login comes back to fill, a code once, and a wait that runs
  out leaves the card for a later answer. Each new pod's Chromium has a fresh profile; only when the agent asks
  (`browser_keep_site`, `kept_sites.py`) the runner keeps one website signed in between pods (`kept-sites.ts`): it reads
  that site's cookies from Chromium and the server keeps them sealed for a few hours from their last use; every fresh
  Chromium of the person's pod gets the sites still kept before Hermes connects, and a site with a page open is renewed
  when a turn leaves the pod and when the pod stops. Other sites' cookies are never read out or restored, and nothing is
  kept unless the agent asked. A watchdog (`browser-watch.ts`) checks the running Chromium every 20 s straight over its
  DevTools port: a page that stops answering for about a minute is closed, and a Chromium that stops answering or can't
  start a page that answers is ended (its kept sites renewed from it first), so the next connection starts a fresh one. `browser_preview` opens a built folder and posts
  the screenshot; `page_preview` draws an HTML page the way a message shows it (the frame's policy and the app's
  theme, at a width), always offline, and gives the agent its screenshot, height and console lines, posting nothing.
  `show_pages` has the runner read a folder the same way, draw its first page for the cover, pack it as a page set and
  PUT it to the server (`PAGES_TRANSFER`, `pages/`), which checks and keeps it as the agent's file. All three reach the
  runner on its progress beats (`browser/previews.ts`). A Feedback assessment's browser may open only the reported
  site and never signs in.
  Only when the agent asks, one website stays signed in between pods for a few hours ([kept-sites.md](../decisions/kept-sites.md)):
  the runner reads that site's cookies over CDP, the server keeps them in `kept_sites` sealed with the custody key
  (`browser/kept-sites.ts`), every fresh browser gets them back until they expire, and a use renews them. The person
  sees and stops them in What it may do.
  The relay and CDP client accumulate incomplete frames with geometric buffer growth and release drained storage;
  retained frames and payloads own their bytes.
- **Attachments** reach the agent through the runner, checked for size and hash, as model input (images, PDFs), an
  excerpt (text) or a plain line; the agent publishes files with `upload_file`.

## The network around the box

- **Whombat's own way out** (`managed/way-out.ts`): every minute the server process checks its router (the default
  gateway from its own `/proc/self/net/route`, which the unit's `ProcSubset=pid` keeps; a TCP connect where a refusal
  counts) and the internet (TCP connects to Whombat's own service and an anycast address, by their last address) at the
  same time, and name lookups (the system resolver, always with one fixed name). The internet is down when nothing
  outside answers, the router's fault only when a known gateway doesn't answer either; without a gateway the router
  isn't judged. With only name targets, none ever resolved, failing lookups are name lookups' fault. A step failing for two minutes is an outage (`way_out_outages`, included in all-things `watch_history`) and one Inbox item
  that starts on (“The internet is down since 14:02”), listing the connections down with it. It ends at the first pass
  where its own step works: every step working, or a later step failing instead, which confirms on its own. A development box and
  tests never probe unless `WHOMBAT_WAY_OUT=on`.
- **Open to the internet** (`apps/server/src/exposure/`, [internet-exposure.md](../decisions/internet-exposure.md)):
  `read.ts` reads each place's openings with the connection's own sign-in (Nginx Proxy Manager's proxy hosts and
  streams through its page's reader; Cloudflare's tunnel settings and Access applications; OPNsense's destination NAT
  rules page by page and its UPnP service; UniFi's port forwards and UPnP switch through the console's older API; Tailscale's policy
  for Funnel), kept 10 minutes, and `parse.ts` turns them into openings and blind spots. `things.exposure` (`view.ts`)
  words every opening in the owner's language with what it leads to (a connection on that address and port, else a
  server or guest by its address, `lines.ts` `buildLinks`), how it is guarded and at most one certain highlight
  (`openings.ts`), and lists the places and what they couldn't see. The health pass (`home/health.ts`) reads each
  source connection, keeps fingerprints in `exposure_openings` (`baseline.ts`: the first list is kept per list a place
  has — a proxy's hosts, its streams, a router's port forwards, the list of tunnels and each tunnel's routes — the first
  time that list is read whole, silently; an opening after it is new for 14 days; closed openings are forgotten after 30
  days, and only after a read of everything) and adds one `exposure.new` line per new opening to the connection's own;
  a read that fails, or misses a list while a new opening wasn't in what it read, leaves an Ignore of a gone line as it
  is. This is meant is Stop watching that one
  opening (`watch_offs` with subject `open:<id>`), which the page reads as meant. The assistant's `internet_exposure`
  (`agent.ts`) gives the same view. The web page is `/internet` in the Servers place, the phone's the `Internet` screen.
- **Outbound requests**: any server-side fetch of a URL someone supplied goes through `lib/outbound.ts` (public
  addresses only, the resolved address pinned, no redirects, a size cap); the Vault and pictures add their own
  destination rules. A single UDP datagram and its answer (a console's discovery) go through `outboundDatagram` under
  the same rules.
