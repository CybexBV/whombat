# Servers

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

- **Container package inventory** (`inspect/container-packages`) reads a running Docker guest's OS and dpkg or
  apk database with the same operator permissions as `inspect/packages`. The Linux helper checks the process,
  namespace, cgroup and image identity. It reads only fixed paths through the process root, one folder at a time, refusing links and
  mount crossings; its own service's sandbox refuses `openat2`. The hourly security check reads one guest at a time, up to 160 reads and 100,000 package
  rows per pass. It stops starting reads after one minute. Missing or partial results keep the previous findings.
- **Servers** (`apps/server/src/hosts/`): the hosts service (`hosts/`, the program `whombat-hosts`) owns the agents on monitored servers, their
  history, alerts and consoles; the server talks to it over its socket, signs every change the person makes, relays
  consoles through the session. The hub's SQLite database tracks additive migrations by id and keeps
  `user_version` for schema changes the previous hub cannot use. A new or edited probe waits for a result from its
  current settings. The hub measures that wait from when the settings took effect and corrects agent result times for
  clock skew.
  It holds alerts when a result goes stale and closes the previous probe's alerts when its settings change.
  A check-in gets a full period and grace time when it starts or resumes. Temperature warning text reports the
  effective warning limit.
  Connection-owned checks use the connection's alerts. The hub alerts when an Unraid Docker container set to start
  automatically runs out of memory or an autostart libvirt VM crashes and stays stopped. Stops the hub requested
  stay quiet, and a report showing the guest running clears its planned-stop note. The server gives the agent the
  built-in Servers connection, which acts without asking unless the person sets a server to ask before risky actions. Powering off,
  restarting or updating the server this
  Whombat runs on always asks. A server's name, which the person can give it (“Attic server”), is Whombat's own
  (`server_names`, `hosts/names.ts`): read into memory with every fleet read, so every word a person reads uses it
  (`serverLabel`), while links, the hosts service and the tools keep the id and also find the server by the name
  ([server-names.md](../decisions/server-names.md)). A Mac is a server like the others (platform `macos`,
  [macos-servers.md](../decisions/macos-servers.md)): its detail adds its own facts, its screen and Whombat Helper
  (`macos`), its host console is its screen (`vnc` through the Mac's Screen Sharing, behind the host-shell switch
  only), and `hosts.screen` takes one step on it (`hosts/screen.ts`; a screenshot is `hosts.screenLook`). Only the
  screen's state (`status`) is a read anyone may take; a look, the apps' lists and every step are an owner's, within
  the hosts service's limits (`HOST_SCREEN_LIMITS`). The assistant's `mac_screen` sees the screen
  as a picture beside its answer and clicks, types and unlocks by position, and `mac_ui` presses buttons and fills
  fields by name through Whombat Helper; `connection_call` passes a tool's picture (`CallOutput.image`) to the agent
  as MCP image content. Sign in once adds a Mac with macOS 13 or later and gives its screen the password it signed in
  with when that user is at the screen; only the Mac keeps it. The apps build a server's page from the hosts data (`@whombat/client/hosts`): a verdict
  sentence from Worth a look's own lines, at most four tiles in words, the busiest machines or apps, and one closed
  Technical details fold with its versions, address, Whombat's helper, storage and pools; temporary machines (Incus
  projects other than `default`, CI jobs, leased sandboxes, Whombat's own `whombat.service=1` containers) stay out of
  its lists and counts until asked for. On a server's Storage tab, What uses the space shows each machine's and app's
  disk and replaces “Everything else” with a recent on-request disk breakdown (`server_disk_usage` / `hosts.diskUsage`,
  kept for 24 hours by the hosts service and measured at low priority without waking sleeping or unknown-state disks) together with when
  it was measured. Every page's head is Ask {assistant}, the service's own page, then ⋯ with the
  rest. [server-pages.md](../decisions/server-pages.md) A Mac's page has a Screen tab (`macScreenView`): the screen
  live on the web (the host's `vnc` console), a picture of it on demand on the phone, Unlock, the Mac's password sent
  once to the Mac (sealed in the step's mutation, so no cache keeps it), and Whombat Helper with its Accessibility.
  The Mac's own words about a step (a reason it failed, a note on one that worked) reach the person and the assistant.
  Find My is a connection of its own that names one Mac (catalog `findmy`, `things/kinds/findmy.ts`,
  `hosts/findmy-connection.ts`; its check is the hosts fleet's word that the Mac is there with a new enough helper):
  Whombat reads the Mac's Find My app through Whombat Helper as a person reads it (`hosts.findMy*`; `hosts/findmy.ts`
  keeps what was read, one read at a time per Mac, `findmy-mac.ts` has the steps on the Mac, `findmy-rows.ts` reads a
  row), leaving a Mac someone used in the last minute alone and seeing to it that a locked one is locked again afterwards;
  it reads the People tab and each person's street, waits up to ten seconds for a location that comes in late, turns Find
  My's words for its age into a time (core's `findMySeen`), finds their places with the Mac's own geocoder
  (`map.geocode`) and has the Mac draw the map (`map.snapshot`), of everyone or around the one person who was tapped. No
  picture is taken of the Mac's screen. It reads while someone looks at the connection's page, and in the background
  (`hosts/findmy-background.ts`) when the person picked an interval or a
  `findmy` automation listens (listening and keeping places wait while the fallback release lacks `0017_findmy_places`,
  checked through `hosts/release-gate.ts` `findMyReady` and `managed/release-compatibility.ts`). What was read lives in the box's memory; only for a connection an automation listens to
  does the box keep each person's last place words (`findmy_places`) and sign one `findmy.place_changed` per change,
  which starts the automations (`hosts/findmy-places.ts`). The assistant asks through the connection's `findmy_people`.
  A connection can keep a timeline of the people the person ticks (its Timeline tab, `connections.findMyTimeline*`,
  `hosts/findmy-timeline*.ts`): after each read the Find My signer extends or starts one row per stretch of the same
  place, street and geocoded spot, or of no location or a read that didn't work (`findmy_stops`, no event), the
  background reads it at least every 15 minutes, and rows go 30 days after their last read. Core's `findMyTimelineDay`
  turns the rows into a day's stays, trips and gaps; the Mac draws a day's map; only the person sees it, and the
  assistant reads it through `findmy_timeline` in the person's turns. When the person asks to be told once that someone
  leaves where they are now or arrives somewhere, the assistant's `findmy_watch` reads Find My first and starts a watch
  in that thread (`findmy_watches`, `hosts/findmy-watch*.ts`) with a `findmy_watch` card and Cancel
  (`connections.findMyWatchCancel`); the connection then reads at least every 5 minutes, every read is compared with the
  watch by the box itself (a leave: another street and more than 250 m from where they were; an arrival: Find My names
  the place), and the first that shows it ends the watch with the assistant's message in the thread. A day without it
  (saying so when Find My doesn't know where they are), or the connection or its Mac gone, ends it with a message too; where they were is cleared when it ends.
  `mac_ui` also runs an element's own action by name (“Play”) and quits an
  app, and never runs one that removes, erases, signs out, stops sharing or marks something lost
  ([macos-servers.md](../decisions/macos-servers.md), [findmy-connection.md](../decisions/findmy-connection.md),
  [findmy-follow.md](../decisions/findmy-follow.md), [findmy-timeline.md](../decisions/findmy-timeline.md),
  [findmy-watch.md](../decisions/findmy-watch.md)).
  A Windows PC is a server too (platform and os family `windows`,
  [windows-servers.md](../decisions/windows-servers.md)): its agent is the Windows build, run as the `whombat-agent`
  service, which reads the PC's own facts with PowerShell (`hosts/internal/agent/winpc`) and adds them to the detail
  (`windows`: its Windows, Windows Update's times, virus protection, BitLocker). Each enrollment carries a PowerShell
  line (`installCommandWindows`) while the box has a Windows build; it fetches `install.ps1` from the agents' address,
  which takes TLS 1.2 for Windows PowerShell 5.1. Restarts and commands (PowerShell) work as on any server; Whombat
  reads the PC's updates but leaves installing them to the person (`server_update` refuses, no care-plan step). An app
  below `WINDOWS_MINOR` gets a PC as a standard server without its Windows facts (`hosts/older-apps.ts`, in the fleet,
  the page and the live rows). The apps give a PC Summary, Storage and System (the phone its Summary) and Technical
  details' This PC (`@whombat/client/hosts` `windows.ts`).

## Infrastructure

Servers → Infrastructure opens on a short Overview for the owner on web and phone. It groups missing readings
in one place and reports recurring problems separately. The Recurring problems tab appears when there are reports.
The item list opens only on search or a choice of All or In use. Selecting a result or following a link
opens that item’s map with relevant gaps. Neither app picks a machine automatically.

The apps read `things.infrastructure` every 30 seconds while open.
The owner's private assistant can ask `infrastructure_map` for one target or a bounded overview.
`apps/server/src/infrastructure/view.ts` joins the map, the box's change window and [recurring problems](watching.md).
The support socket's `GET /infrastructure` gives counts only, including missing readings by area and reason,
ranked dependencies by kind and how many recurring problems have possible common causes.

- `graph.ts` joins host and guest reports, mounts and pools, backup destinations, configured connections, device
  reports and network equipment. Edges point from a user to what it uses and carry their source. A chosen machine
  takes precedence. Ambiguous automatic matches stay unlinked. Work is bounded by time and size. Concurrent reads
  of the same box share the build. Missing, stale or incomplete readings mark the answer partial. The map records
  the affected item when known, the area, a reason and any last reading time. The apps explain what to check
  from those fields. Raw errors stay off the map.
- For each UniFi controller, `graph-network.ts` reads site, device and client lists first. When a list omits a
  device’s uplink it checks up to 60 individual devices across the sites, switches first, four at a time. Both
  stages share the inventory deadline. An unread link leaves a gap on that device.
- `activity.ts` reads current sessions, camera states, backups, transfers and tasks through the existing connections
  and hosts service. Only counts, kinds and times reach the map. Configured recording alone says nothing about
  whether a camera is saving video.
- Core's `infrastructureRisks` groups cycles and counts each dependent service once across all paths. A connected
  DNS or storage service counts too. The switches and mounts it reports are part of the path. Other
  endpoints count only when they have no known service or other workload relying on them. Up to 20 items with at
  least two uses rank by service count and then by other endpoints. Explore shows the first three without a
  risk badge. The owner can show all or search the ranked list. Show why links each
  example to its dependency along a shortest known path. Backup destinations are separate. The ranking says
  nothing about whether a spare would take over.
- Core's `infrastructureImpact` follows reverse links once across all targets. A backup-only link carries an
  interrupted copy. The source machine and its other work stay separate. `infrastructureGaps` collects readings
  for the targets and their dependants, including relevant task and copy readings. An unknown scope or a partial
  answer from an older box warrants a warning on any target. Power confirmations on web and phone,
  pending approval cards and the Inbox put fresh advice for the affected items before the details. Approvals
  use the saved call or automation step, with a short deadline and a warning on failure. The advice leaves approvals in place
  and never triggers an alert or schedules a change.

## Care, app updates and quiet hours

- **A care plan when a server is added** (`apps/server/src/care/`, [care-plan.md](../decisions/care-plan.md)): every
  minute a home job reads the servers; one that first reports and isn't known yet (`server_cares`) is read (its
  machines, the storages that take backups) and core's `careSteps` picks the dialogs' defaults for its kind — nightly
  Proxmox backups (to a Backup Server or a storage on the network, else to a backup place that shares a folder over NFS
  — an Unraid server through Whombat's helper, else a TrueNAS through its API — added as storage first with
  `backup_place_nfs` and `proxmox_storage_add`), daily Incus snapshots, weekly QEMU/KVM backups, weekly system updates in the quiet hours and,
  on a server with Docker Compose apps, their updates on Sunday night, never a
  temporary machine. The app updates and a Proxmox server's weekly restore tests are offered only while the release the
  box would go back to after a failed update knows them (`care/release-gate.ts` `careStepsReady`, through
  `managed/release-compatibility.ts`, the facts' `olderRelease`), so no stored plan reaches a release that misreads it. `care.start` posts the assistant's line in the server's thread and wakes a `look` turn there
  that proposes the ones that fit; the plan is a look's `look_plan` card (research key `care:server:<id>`), and Go
  ahead turns on the automations Whombat writes for it before the `look_fix` turn takes the rest. The server this
  Whombat runs on gets its plan once and keeps asking for its updates; a Whombat from before writes its servers down as
  known once. An older server's research is offered the same steps when its lines are missing backups or updates.
- **Docker Compose app updates** (`hosts/internal/agent/apps`, `apps/server/src/hosts/tools-apps.ts`, `app-ask.ts`,
  [app-updates.md](../decisions/app-updates.md)): Whombat's helper reports each container Compose started as an app
  (`HostGuest.app`: its service, its version and the newer image's, the newer image's digest, Compose's hash of the
  service's settings, `pinned`, whether an update runs, the last one) and runs an update as one host task
  (`app:<id>`): it checks the service, its image and that hash are what the yes was for (`expect`), tags the running
  image `…:whombat-previous-<project>.<service>`, writes the project's settings down once (`config`, checked against
  that hash) and the way back (`progress.json`), pulls exactly the checked digest, tags it as the service's image,
  recreates from that copy the service and every one of the project that shares its image, keeping each one's number
  of containers (`up --no-deps --pull never --no-build --scale`; a stopped one with `--no-start`, after the others; an
  older Compose without `--pull` only when the settings' `pull_policy` doesn't pull, else it refuses before anything
  changes), and watches those that ran (healthy when they have a health check) for 30 seconds; when they don't come up
  it tags the previous image back and recreates them the same way. The project's own files are noted
  (`<state>/apps/projects/`, by name and folder), so the next update reads them, not the copy. A runner the server
  stopped part-way is started again by the agent and, once Docker answers, finishes the update or goes back.
  The hub starts it (`POST /servers/{id}/apps/update`, Full control) and puts each app's outcome on the ended task
  (`HostTask.apps`).
  Every update asks through the approval card: the assistant's `app_update` asks like a container update, and always
  for a database's, a new major version's or an unknown version's (`ask: true`, `serverAsksApply`), refusing them
  without a yes whose reasons cover them; `connection_call` writes what was checked, and the reasons the apps ask
  for, into the call when it's asked for (`bindAppUpdateArgs`; no card when an app can't be bound), and a run whose
  apps changed since, or a yes not bound to every app it updates, is refused. A page's Update (`hosts.manage` op
  `app.update`) commits that same call for the person in their Chat and opens its card (`approvalNumber`), with a
  snapshot first when the server is a Proxmox guest Whombat watches (`proxmoxGuestOf`). The followed task posts one plain line per app (`appsOutcomeText`), Done recently records it and
  the server is kept quiet while it runs. `app_updates` gives the assistant the same facts; the care plan's `apps`
  automation runs it on Sunday night with `hold_major` (on for every run whose yes didn't cover a major version). The web's apps list and a service's page (when it runs in a
  Compose container) and the phone's list and app screen draw it from `@whombat/client/hosts` (`appUpdateRow`).

- **Quiet hours for changes** (`care/window.ts`, [care-plan.md](../decisions/care-plan.md)): one change window per
  Whombat (`burrows.change_window_*`, 03:00–05:00 in its time zone until the person moves it with `changeWindow.set`).
  The care plans' updates and restarts use it, an approval's *Tonight* runs at its start, and every turn of the
  person's is told it (`DispatchContext.changeWindow`). The box's own updates are the appliance's, not this.
