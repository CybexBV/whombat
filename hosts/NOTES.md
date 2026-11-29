# Notes

The hosts service's lasting decisions, how it works where that isn't obvious from the code, and what is and is not
verified. The decisions taken one by one are in `docs/decisions/hosts.md`; the API is in `docs/REST-API.md` and
`docs/WHOMBAT.md`.

## Decisions

| Decision | Taken |
|---|---|
| Name | Whombat's hosts service: the hub `whombat-hosts` and the agent `whombat-agent` (formerly Rackoon; the Go module, the developer tools and the wire names keep `rackoon`). |
| Tech stack | **Go** for agent and hub: mature Go clients for Incus, Docker and libvirt, one language end to end; the agent costs 0.35 % of a core and 31 MB RSS with 57 guests. Hub: SQLite via `modernc.org/sqlite`. |
| Clients | Whombat's server is the only client: the service token (`--service-token-file`) with `X-Whombat-Actor` / `-Role` / `-Client-IP`, over a Unix socket. Roles viewer/operator/admin are enforced in the hub. Accounts, sign-in and every screen are Whombat's. |
| Agent ↔ hub | Outbound WebSocket over TLS 1.3 with per-agent client certificates from the hub's own CA (pinned by SHA-256 at enrollment), yamux streams, CBOR messages (`docs/AGENT-PROTOCOL.md`). |
| Remote control | Off on new servers. Console, power, host shell, host power and manage are separate switches; each needs the hub's switch for the server **and** `[remote_control]` in the host's `agent.toml`. Diagnose (read-only checks) is on by default on both sides. |
| Multi-tenancy | Single tenant. |
| Retention | Raw 10 s for 24 h, 1 min for 7 d, 15 min for 90 d; average, maximum and count kept. |
| Heartbeat loss | 60 s → offline + `agent.heartbeat_missing`. |
| Rated TBW | Embedded table of ~230 models (exact model match); unknown → wear percent only. |
| Languages | Whombat translates what people see; texts the hub writes (alerts, hints, errors, status notes) are English, numbers in the English format. |

## How it works

- **Metrics storage**: one row per (series, timestamp) per tier in `WITHOUT ROWID` SQLite tables, not compressed
  chunks. Fast enough at this scale (50 simulated hosts: fleet series < 90 ms, hub ≈ 0.4 % of a core). 24 h and 7 d
  are served from the 1 min tier, 30 d and 90 d from the 15 min tier; rollups keep sum, count and max, so the results
  are the same. Guest history is kept once a minute for up to 300 running guests per host. Custom windows
  (`from`/`to`) and markers for alerts, boots, actions and agent updates come with the series.
- **Agent privileges**: the agent runs as root instead of a dedicated user: Docker, Incus and libvirt socket access
  and Proxmox `qm`/`pct` are root-equivalent anyway. Systemd applies the packaged sandbox; OpenRC, SysV and Unraid
  use their native startup without it. Collectors **auto-detect** their platform; `[collectors]` in `agent.toml` can
  force them off.
- **Installation without systemd**: OpenRC uses its native `supervise-daemon`; SysV and Unraid use `whombat-agent
  supervise` (locked PID file, crash restart, reload forwarding and process-group shutdown). Unraid keeps the
  executable and agent identity on the boot flash and restores the executable to RAM from one appended
  `/boot/config/go` hook. Its sample buffer stays in RAM, so flash isn't written every collection cycle, and is lost
  on reboot. A reinstall keeps the identity and configuration. This follows
  [Unraid's boot-device guidance](https://docs.unraid.net/unraid-os/system-administration/secure-your-server/secure-your-boot-drive/)
  and the [OpenRC service manual](https://github.com/OpenRC/openrc/blob/master/man/openrc-run.8).
- **CPU usage excludes I/O wait** (100 − idle − iowait); I/O wait is a value of its own.
- **Container `restart` needs `confirm: true`**, like the other disruptive actions.
- **Proxmox**: each node's agent creates its own read-only token `rackoon@pve!agent-<node>` (PVEAuditor); tokens are
  cluster-wide, so a shared name would let nodes revoke each other's. Per-guest "last backup" comes from vzdump task
  logs (backup volumes are hidden from PVEAuditor). VMs without a guest agent report the OS type ("Linux") as image.
- **Platform differences in actions**: Reboot power-cycles QEMU on Incus and Proxmox and is a guest reboot on libvirt.
  Container Stop is graceful for 30 s, then forced. Incus has no send-key API, so Ctrl+Alt+Del for Incus VMs works
  through the SPICE console only.
- **Host shell and host power** are off by default everywhere: on top of the guest console rules they need
  `host_shell` / `host_power` in the host's `agent.toml` (console does not imply them), the separate hub switch and an
  admin.
- **Transport**: consoles only over HTTPS, the Unix socket or localhost unless `--insecure-consoles`;
  `X-Forwarded-*` only from `--trusted-proxies` (default loopback); PROXY protocol v1/v2 from loopback peers on the
  agent listener (`--agent-proxy-protocol`, default on).
- **Alert lifecycle**: every rule has a clear-after hysteresis (10 min, 1 min for temperatures); an alert can be
  acknowledged with a note or snoozed until a time; maintenance windows per server, group or everything (one-off or
  weekly) mute the alert's notice, not the alert itself; a host whose parent (found by guest name or address, or set
  by hand) is offline has its alerts marked suppressed. Hub-level alerts have `server: ""` (repeated denied requests,
  checks).
- **Checks**: HTTP, TCP (TLS), ping and DNS from the hub or from any agent (sent as `checks` on the control stream);
  down after 2 failures in a row, a certificate warning 14 days before expiry (per check); heartbeat checks get a ping
  URL (`/ping/<token>[/start|/fail|/<exit code>]`, the token is the credential) and are down when a period plus grace
  passes without a ping. Results are the `up` and `latency_ms` series of the check.
- **Host health rules**: SMART failing (critical), pending or uncorrectable sectors, media errors or a failed
  self-test (warning), a pool degraded (critical) or with errors (warning), an md array degraded, a read-only remount
  (critical), inodes at 90 %, PVE quorum lost, a failed vzdump job or replication, Ceph health, the clock
  unsynchronized for 30 min, a UPS on battery (30 s; critical when low), links with an address but no carrier and bond
  members down (2 min), fans below their minimum; from history: OOM kills in the last hour (counted from the second
  report, so old kills never alert) and containers restarted 3 times in 15 minutes; `disk.full_soon` when a linear fit
  of the last 7 days of a volume's used % reaches 100 % within 7 days (a hint from 30 days). Pending updates are hints,
  security ones too (routine on most hosts).
- **Agent updates** are signed (Ed25519, fingerprint in the binary) and staged by the hub one agent at a time; an
  agent built without a key, or with `[update] allow = false`, is never updated remotely.

## Managing guests

Design and contract: `docs/MANAGE.md`; routes: `docs/REST-API.md` "Manage".

- **Manage** is its own remote-control capability (`[remote_control] manage` and the hub's switch), off by default;
  it implies neither console nor power. Operators edit configuration, disks, firewall, backups and replication;
  create, clone, convert to template, delete, restore, downloads, content deletion and HA need an admin. Deleting a
  guest needs its name; deleting an unused disk, converting to a template and restoring over a guest need
  `confirm: true`.
- **Proxmox VE writes** go through a second API token the agent creates when Manage is on
  (`rackoon-manage@pve!agent-<node>`, role `RackoonManage` = PVEVMAdmin's privileges without VM.Console, VM.Monitor
  and the guest-agent file and exec privileges, plus datastore space and templates, SDN use, audit;
  `Sys.AccessNetwork` on the node for downloads where PVE has it) and removes when it goes off. PVE itself then refuses
  root-only settings (raw args, hookscripts, unmapped passthrough, host paths, bind mounts, raw LXC keys); the agent's
  allowlist refuses them first and reports them read-only ("Restricted"). Two exceptions run as root after
  validation, because PVE's API wants root-equivalent rights for them: HA (`ha-manager`, needs Sys.Console) and
  deleting ISO images, templates and import files (`pvesm free`, needs Datastore.Allocate, which would also allow
  changing storage definitions).
- **Concurrency**: every change carries the configuration digest (Incus: the ETag), so a change made meanwhile in
  Proxmox's own UI is refused, not overwritten. One change per guest at a time, shared with power actions.
- **Guest configs are read from `/pending`** (collector and editor): the report has the values in effect, and
  `pending_changes` counts what waits for a restart.
- **Tasks**: long operations answer 202 with the PVE UPID (or an Incus operation id); the hub follows each task (every
  2 s, 24 h at most, not across hub restarts) and audits and announces its end (`task.finished`). The agent keeps
  Incus operations' results for an hour (Incus forgets them 5 s after they end).
- **Not done**: migration on a real cluster, uploads (download from a URL instead), PVE users, SDN, node network and
  Ceph.

## Verified

- **Moving to Wi-Fi (2026-11-03, HS-220…HS-227)**: Go tests for the reconnecting hold with injected times, a mass drop holding three servers' heartbeat alerts until the hold's end, an address that went away, `POST /hub/agents/move` and `via`, the agent's move and its failures against the fake hub, and a real agent runtime against the real hub served on 127.0.0.1 and 127.0.0.2 (the box's 10.100.1.81 and 10.100.1.97 through `Runtime.DialContext`): it moved, its `agent.toml` hub line changed, the hold ended. Not run on a real box or with a real network change.

- **Agents that follow their Whombat, restore through the API (2026-10-21, HS-170…HS-181)**: Go tests only. The hub's address list, `hub_addrs`, the previous agents' address across restarts and while running, `POST /hub/restore` (every refusal, the staged file, the stop, the next start with the backup's CA and servers, the same service token, a new listener certificate, `.pre-restore-*.bak`), a staged backup that fails, undo of an install, and the 14-day adoption run against in-process hubs; the agent's search runs against a fake hub on 127.0.0.1 and 127.0.0.2 (remembered addresses) and through a dialer that maps a 10.0.0.0/24 to it (the network search), with injected interfaces: no test touches a real network. Not yet run: an agent searching a real LAN, a restore through Whombat into a box, the appliance restarting the service after it stopped, and an Unraid agent rewriting its flash `agent.toml`.

- **Agent updates (2026-10-20, HS-140…HS-161)**: Go tests for the version order, the agent's `older_version` / `same_version` refusals (also through the update stream), the reason codes, the round with fake agents (an update by `auto`, busy for packages, a console and a libvirt task, a refused update marked failed and not tried again, a build that doesn't come back halting the round before the next server, Update now clearing both, one rollout at a time, the setting, the schedule: grace, an older agent connecting, the interval), the last install (refused without the hub's host shell, `installing`, the agent back with the key, audit, a failed one with its log's line, never by the round), the command line per install kind (no `sudo`, `--token`, `--control`, `--force`; `sh -n`), the non-systemd command run through the agent's own `Exec` outliving the process-group kill, and the simulator. **Real test** (`scripts/agent-updates-realtest.sh`, 20 checks passing, a disposable Debian 12 VM with the hub inside it and a throwaway key): an agent one version older with the key was updated by the round 10 s after it connected (`by: auto`, `.prev` kept); an agent built without a key reported `no_key`, `can_install: true` and came back on the build with the key 3 s after Update now (the install ran in `whombat-agent-reinstall-<n>.service`, its exec through the old agent's `systemd-run --pipe --wait`); a signed build speaking protocol 99 was installed, never connected, rolled itself back after 5 minutes, and the hub marked it failed, halted the round (`halted_version`, `agent.update_halted`) and did not try again at the next round. Not run live: OpenRC, SysV and Unraid last installs (the setsid path is covered by the Exec test), Try again after a halt (unit-tested), an arm64 agent.

- **Operating-system updates (2026-10-19, HS-119…HS-136)**: Go tests for every manager's command lines, the refresh outcome (Proxmox enterprise 401 in apt 2 and 3 words, other failures), lock probes against a helper process holding real fcntl and flock locks, the runner with fakes (counts, kept back, busy, timeout, a stopped check, an install asked to stop), the agent's task registry (systemd and setsid paths, restarts, a lost runner, expiry, refusals), the report glue, the inspect gate on agent and hub, the hub routes, task follower and audit, and the simulator. **Real test** (`scripts/package-updates-realtest.sh`, 24 checks passing, a disposable Debian 12 VM, the real agent binary driving its broker with `console-test --manage`, a local `file:` repository of real bookworm packages): a check refreshed the lists and found 3 updates, 3 for security (a held one not counted); a check from inside the agent unit's sandbox worked through its transient unit; an install ran in `whombat-pkg-<hex>.service` (own cgroup, `RuntimeMaxUSec=2h 5min`), refused `task.stop`, showed in the report's package task, its log paged, survived a follower killed with SIGKILL mid-task, and a new process found the result (3 installed, the held package kept back); the held package by name failed with apt's “Held packages were changed” line; a local `enterprise.proxmox.com` answering 401 gave a warning and the install carried on, a second repository answering 404 stopped it with apt's line; a check stopped mid-refresh; a runner killed with SIGKILL was reported “The server may have restarted while it ran.” and the next install worked; with another process holding `/var/lib/dpkg/lock-frontend` a check gave up after 122 s with code `busy`.

- **Full Incus and the self guest (2026-10-17, HS-33…HS-52)**: Go tests with the fake Incus server for every Incus operation (create in a project with pool, network and cloud-init, clone into a project, devices and profiles in config.set, rename, move, publish, the log, backups with restore as a new instance, tasks, leases, profiles, volumes, images), the collector's host view against a fake API, MAC parsing for Incus, Proxmox VE and libvirt, hub tests for the self guest (marking, `hosts_this_whombat`, refused and allowed actions and manage changes, audit), the Incus routes, the 501s elsewhere and `task.finished.new_id`, and the simulator's basalt. `TestIncusReal` ran on The Titan inside a throwaway project (created and deleted by the test; nothing else touched): create from `images:alpine/3.22`, configuration with digest and refusals, start, log, snapshot, backup, restore as new, rename, copy, publish, image download, refresh and delete, profiles, a volume, tasks, deletions. Not verified: the hub reading its own MACs inside a box (unit-tested with a fake `/sys/class/net`), Incus clusters.

- **The service token and the socket (2026-10-17)**: Go tests for the route set, the service token (creation, rotation, a deleted file), actor and role headers, the audit actor, enrollment with the pinned install command, install.sh and downloads on the agent listener (the pin equals the key the listener presents), the whole enrollment flow and heartbeat pings, consoles over a real WebSocket with the service token (another actor refused, per-person limits, rotation ends a live console), diagnose, exec and migrate with a fake agent, a real Unix socket (stale socket replaced, mode 0660, SSE over it), and `guest.migrate` against the fake Proxmox API. By hand: a local hub on a socket with `rackoon-sim` (8 hosts enrolled and approved through the socket), `curl --unix-socket` for fleet, diagnose, exec, a migrate task and its `task.finished` event, a console through the socket with a WebSocket client as Whombat proxies it, and real `curl --insecure --pinnedpubkey` fetching install.sh and the agent (a wrong pin refused). Not verified: migration on a real cluster, HA-managed guests' migration.

- **Managing guests (2026-10-17)**: Go tests with `-race` and a local hub with `rackoon-sim --allow-manage` driven through the API. Live on a Proxmox VE 9.2.11 node with throwaway guests (deleted with their volumes and backups): the manage token and its roles, choices, reading a production guest's configuration (read only), create from a CT template and an empty VM, edits on running guests (live and pending values, revert, hot-plugged NIC and mount point, detach, destroying an unused disk), grow-only resize, stale digest, foreign bridge, bind mount, privileged and root-only key refusals, firewall options and rules, back up to `local`, protect and notes, restore as a new guest, full clone, convert to template and linked clone, download from a URL (`Sys.AccessNetwork`) and delete through `pvesm free` outside the sandbox, task logs and stopping a task, HA and replication refused on a standalone node, the audit trail and the new hints. Incus editing, HA and replication on a cluster, and restores over an existing guest are tested against fakes only.

- **Host health collectors (2026-10-13)**: on The Titan the collectors were checked against the host: apt updates (17, 6 security), reboot required, 25 failed units, timesyncd, 697 OOM kills since boot (none alert: only new kills count), NIC rates and drops, md127 raid1, ZFS scrubs and fragmentation, NVMe spare and unsafe shutdowns, HDD self-tests, Docker image updates (HEAD requests only; Docker Hub's rate limit untouched), Incus warnings; the agent cost about 0.5 % of a core and 29–33 MB. LAN agents report their real addresses through the PROXY header.

- **LAN and non-systemd agents (2026-10-12)**: Go tests including generated-installer execution for systemd, OpenRC, SysV, Unraid and unsupported init systems; Unraid tests cover preserved boot commands, reinstall without re-enrollment and restoration after loss of RAM files. Supervisor tests cover exclusive startup, crash restart, reload forwarding and forced shutdown. Live agents on Debian, Proxmox VE and Unraid hosts reported through a LAN proxy, with Proxmox and Unraid Docker and libvirt collectors working. OpenRC and SysV were tested with mocked init commands, not live hosts. The Unraid host was not rebooted.

- **Consoles, live end to end**: against a hub with three real agents (Incus with Docker and ZFS; a nested Proxmox VE 9.2 two-node cluster; nested libvirt 11.3), in the maintainers' test environment: enrollment through `install.sh` and approval, remote control switches on both sides, real data for the standard and Proxmox views (a cluster with a non-enrolled node, storages, backups), and consoles: Incus container shell and tty, Incus VM SPICE and serial, libvirt VNC (password handled by the agent), libvirt SPICE and serial, Proxmox VNC, SPICE (TLS and ticket handled by the agent) and serial, LXC shell and tty; thumbnails, and a confirmed power action with its audit (`action.requested`, `action.finished`).

- **Unit and integration tests**: `make test`: the agent runtime with an in-process fake hub, the broker with fake RFB and SPICE servers, collectors with sanitized captures, the hub with an end-to-end console through a real WebSocket, the store, the rules with their format and threshold vectors, and the model against the fixtures in `internal/hub/model/testdata/`.

- **Agent**: every power action per platform, screenshots, policy denial, the 20-console limit, backfill after an ~80 s hub outage without gaps, hub restart (agents reconnect), certificate renewal, no listening sockets, no secrets in logs; overhead 0.35 % of one core and 31 MB RSS on a 64-thread host with 57 guests.

- **Collectors** cross-checked against `free`, `uptime`, `sensors`, `zpool list`, `smartctl`, `incus list`, `docker stats`, `virsh`, `pvecm`, `pvesm`.

## Not done or not verified

- **Hardware not present on the test hosts** (unit-tested only): board/VRM, DIMM and drivetemp sensors, IPMI (not implemented), SATA SSD wear attributes, HDD standby handling, Docker `unhealthy`, OVMF/TPM libvirt domains.
- **Proxmox features absent in the test cluster**: HA resources, ZFS storages, PBS; the dedup ratio is always empty (PVE does not expose it).
- **Consoles**: libvirt VNC and serial on Unix sockets and TLS-only SPICE (reported as unavailable) only tested from sample XML; Incus non-default projects; non-US keyboard layouts for Paste over VNC and SPICE; 1080p over a WAN. The Incus SPICE screenshot fallback decodes raw and LZ images only (text consoles); photo-like desktops return `capture_failed`, and thumbnails are skipped while someone is connected (a new SPICE client would disconnect them).
- **Not exercised live** (unit and integration tests only): host shell and host power (off everywhere); checks run by real agents; UPS, GPU and Unraid array collectors, Proxmox tasks, replication and Ceph; OOM and restart-loop alerts.
- **Out of memory, the machine or a limit (2026-10-18)**: parsing (the kernel's line formats), cgroup-to-guest mapping, the agent's reads (a non-blocking pipe for `/dev/kmsg`, a fake `journalctl`) and the hub rule and hints are unit- and hub-tested; no agent has read a real host's kernel log with it yet.
- **Not implemented**: per-server overrides for sensor limits and rated TBW; clock-skew correction is implemented but untested.
