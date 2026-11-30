# Hosts service JSON shapes

The shapes of the hosts service's read responses, which Whombat's server reads (`WHOMBAT.md` is that contract,
`REST-API.md` lists every route with its bodies, errors and events). The fixtures in `internal/hub/model/testdata/`
are response bodies of `GET /fleet` and `GET /servers/{id}`: the hub's output keeps every key of them
(`model_test.go`), and may add the keys below. Fixture-only keys (`_note`) are not part of the API.

## Conventions

- Base path `/api/v1`. JSON, UTF-8. GET responses carry an `ETag` and `Cache-Control: private, no-cache` (revalidate
  every time, so guest state is fresh after an action); `If-None-Match` answers 304. Errors are
  `application/problem+json` (RFC 9457: `{type, title, status, detail, code}`; `code` for machine use).
- **Time**: ISO 8601 UTC with `Z` (`2026-10-11T14:00:00Z`). Durations in seconds.
- **Units are in the key suffix**: `_pct` (0 to 100, one decimal at most), `_gb`, `_mb`, `_tb`, `_c` (Celsius), `_mbs`
  (megabytes per second), `_mbps` (megabits per second), `_s` (seconds), `_h` (hours). Guest `cpu_pct`: VMs and
  Incus/LXC containers are a percent of their configured vCPUs (0–100); Docker follows docker stats (100 = one core).
- **Missing data is `null`**, never `0` and never omitted when the field is part of the shape. An offline server has
  `current: null` and `last_known: {...}`.
- **Enums** (lower case): `status` = `online | warning | offline`; `severity` = `critical | warning`; guest `state` =
  `running | stopped | unhealthy`; `platform` = `docker | incus | libvirt | pve`; hypervisor `stacks[]` entries =
  `incus | libvirt | proxmox`; `kind` = `vm | container`; disk `type` = `nvme | hdd | ssd`; disk `health` =
  `healthy | wear_high | failing`; console `protocol` = `vnc | spice | serial | shell | tty | logs`; `range` =
  `1h | 6h | 24h | 7d | 30d | 90d`.
- **Ids**: servers by hostname slug (`basalt`). Guests by `platform:name` (`incus:nixbuild`, `docker:prometheus`,
  `pve:100`, `libvirt:opnsense`); URL-encode the colon.
- The hub computes every derived value (status, KPIs, allocation, thresholds); clients don't recompute them.

## Base shapes

### `GET /fleet?group=All&range=24h` (`fleet.json`)

| Key | Meaning |
|---|---|
| `as_of` | Server time of the snapshot |
| `groups[]` | `{name, count}`; first entry is `All` |
| `kpis` | `servers_online`, `servers_total`, `cpu_avg_pct`, `memory_pct`, `memory_used_gb`, `memory_total_gb`, `storage_used_tb`, `storage_total_tb`, `storage_pct`, `disks_over_75_wear`, `open_alerts`, `open_alerts_critical`, `open_alerts_warning`. Online servers only, except the first two. |
| `servers[]` | One object per server **in the selected group** (below) |
| `alerts[]` | Open alerts in the group (the alert object, below) |
| `top_guests_by_cpu` | `{docker, incus, qemu}`, each an array of `{name, server, cpu_pct}`, top 5 |
| `platform_summary` | Counts per platform (Docker, Incus, QEMU) |

Server object:

```json
{
  "id": "basalt", "group": "Production", "status": "warning", "status_note": "disk wear",
  "os": "NixOS 26.05",
  "cpu": {"model": "EPYC 7443P", "cores": 24, "threads": 48},
  "memory_total_gb": 256, "storage_capacity_tb": 35,
  "last_seen": "2026-10-11T14:00:00Z",
  "current": {"cpu_pct": 34, "mem_pct": 61, "temp_max_c": 64, "disk_used_pct": 64, "disk_wear_max_pct": 78},
  "last_known": null,
  "workloads": {"docker": {"running": 14, "stopped": 2, "unhealthy": 0},
                "incus": {"containers_running": 4, "vms_running": 2, "stopped": 1},
                "qemu": {"running": 3, "stopped": 1}},
  "hypervisor": {"stacks": ["incus", "libvirt"], "kvm_enabled": true, "host_threads": 48,
                 "vcpu_allocated": 22, "vcpu_overcommit_ratio": 0.46,
                 "guest_memory_assigned_gb": 52, "guest_memory_assigned_pct": 20,
                 "vms": 5, "containers": 4},
  "detail_view": "standard"
}
```

- An offline server has `status: "offline"`, `current: null`, `last_known` with the last values, `hypervisor: null`
  and zero workload counts. `hypervisor` is `null` for hosts without a hypervisor.
- `detail_view` says which detail shape `GET /servers/{id}` has (`standard`, `proxmox`, …; section 1).

### `GET /fleet/series?group=&range=`

```json
{
  "range": "24h", "as_of": "2026-10-11T14:00:00Z",
  "kpi": {"step_s": 1440, "cpu_pct": [33.1, "..."], "mem_pct": [63.8, "..."]},
  "servers": {
    "basalt": {"step_s": 1440, "cpu_pct": [38.2, "..."], "mem_pct": [60.9, "..."]},
    "marble": {"step_s": 1440, "cpu_pct": [9.0, 8.7, null, null], "mem_pct": [41.0, null, null]}
  },
  "heatmap": {"buckets": 48, "bucket_s": 1800, "cpu_pct": {"basalt": [38.2, "...", null], "marble": [9.0, "...", null]}}
}
```

60 points per series, 48 per heatmap row, bucketed by timestamp. `kpi.cpu_pct` is the mean over the servers online
in each bucket. Buckets without data are `null`.

### `GET /servers/{id}` (`server-basalt.json`, `server-shale-proxmox.json`)

The shape follows `server.detail_view`. Common keys: `as_of`, `server`, `live`, `banner`, `sensors[]`,
`virtualization`.

| Key | Standard (`server-basalt.json`) | Proxmox (`server-shale-proxmox.json`) |
|---|---|---|
| `server` | id, group, status, status_note, roles[], os{name, version, kernel}, cpu{model, cores, threads}, memory{total_gb, type}, uptime_s, last_boot, address, location, agent{version, last_sync_s_ago}, detail_view | same; `roles` includes `proxmox-node` |
| `live` | refresh_interval_s, cpu_pct, cpu_user_pct, cpu_system_pct, cpu_iowait_pct, load_avg[3], mem_pct, mem_used_gb, `mem_cache_gb`, mem_free_gb, swap_used_gb, swap_total_gb | same, with `zfs_arc_gb` |
| `banner` | `{severity, title, detail, link}` or `null` when no alert is open | same |
| `sensors[]` | id, label, group, source, now_c, max_24h_c (the maximum over the requested range, despite the name), limit_c | same, without `group` |
| `disks[]` | device, type, model, role, capacity_gb, used_gb, wear_pct, written_tb, rated_tbw, temp_c, power_on_hours, health | the lighter Proxmox form: device, model, pool, wear_pct, temp_c |
| `virtualization` | stacks[], capabilities{kvm, cpu_virtualization, iommu, nested, hugepages, ksm, ballooning}, allocation{...} | same keys; `hugepages` absent |
| `workloads` | `{docker, incus, libvirt}`; each `{running, total, ..., guests_shown, guests[]}` | absent |
| `guests` | absent | `{vm: {...}, container: {...}}` |
| `cluster`, `storages[]`, `backups` | absent | present |

- HDDs have `wear_pct: null` and no `written_tb` / `rated_tbw`.
- `guests[]` in the detail is the first page (`guests_shown` of `total`); `GET /servers/{id}/guests` filters and
  pages the full list.
- Guest object (all platforms): `id, name, platform, kind, image, state, vcpu, cpu_pct, memory_used_mb,
  memory_limit_mb, disk_read_mbs, disk_write_mbs, net_rx_mbps, net_tx_mbps, snapshots, uptime_s, console`. Docker adds
  `last_exit` and has no `vcpu` or I/O fields; Proxmox adds `vmid`, `node`, `last_backup{result, at}`. Stopped guests
  have `null` for the live numbers.
- `console`: `{available, protocols[], default_protocol, resolution}` (`resolution` `null` when stopped). The agent
  lists what it can open (`internal/agent/broker/caps.go`): Docker `shell`, `logs`; Incus containers and Proxmox LXC
  `shell`, `tty`; Incus VMs `spice` (VGA), `serial`; libvirt and Proxmox VMs their configured `vnc` / `spice`, and
  `serial` when present.
- `cluster`: `{name, quorate, votes{have, expected}, ha{resources_started}, nodes[{name, this_node, status, cpu_pct,
  mem_pct, vms, containers, agent}], note}`.
- `backups`: `{last_job{at, schedule, mode, result, guests_ok, guests_total, warnings, written_gb, dedup_ratio,
  duration_min, avg_duration_min_week}, next_run, target}`.

### `GET /servers/{id}/metrics?range=24h&series=cpu_pct,mem_pct,...`

```json
{
  "server": "basalt", "range": "24h", "step_seconds": 900, "points": 96,
  "as_of": "2026-10-11T14:00:00Z",
  "timestamps": ["2026-10-10T14:15:00Z", "..."],
  "series": {
    "cpu_pct": [38.2, 35.6, "..."],
    "mem_pct": ["..."],
    "temp_cpu_package_c": ["..."], "temp_board_vrm_c": ["..."], "temp_nvme_hottest_c": ["..."]
  }
}
```

`series=` selects which to return. Every array has `points` entries aligned with `timestamps`; gaps are `null`.

### Alert object

```json
{"id": "al_02", "server": "basalt", "severity": "warning", "title": "nvme1n1 wear at 78%",
 "detail": "936 of 1,200 TBW written", "opened_at": "2026-10-09T13:00:00Z", "rule": "disk.wear_high"}
```

The title states the signal and value; the detail gives the evidence.

## 1. Read responses in detail

What the hub sends beyond the base shapes. A client treats a missing key as `null` or the default named below:
older hubs and the fixtures lack some.

### `GET /fleet`
- `servers[].current.temp_limit_c` — limit of the hottest sensor. Missing → 85.
- `servers[].current.temp_max_c` may be `null` (host without sensors).
- `agents_connected` (number) top-level, for the "N agents connected" summary. Missing → count servers with `status != offline`.
- `pending_enrollments` (number) top-level. Missing → 0.
- `hints` (array) top-level: conditions worth watching on the selected group's online servers (see "Hints" below). Missing → `[]`.

### `GET /servers/{id}`
- `server.remote_control`:
  ```json
  {"console": false, "power": false, "agent_console": true, "agent_power": false,
   "console_reason": "Remote control is turned off for this server", "power_reason": "..."}
  ```
  `console`/`power` are the **effective** permissions for the current user on this server (hub toggle AND agent's local flag AND role). When false, `*_reason` says why. Missing in the fixtures.
  Since 2026-10-17 also `manage`, `agent_manage`, `manage_reason` (guest management, `docs/MANAGE.md`; operator, the hub's Manage switch and `[remote_control] manage` in agent.toml; reasons "Managing guests is turned off for this server" / "This host's agent does not allow managing guests yet: …"). Missing → `manage: false`.
- `server.collectors`: `[{"name": "docker", "ok": false, "error": "permission denied"}]`. A platform or section whose collector is not ok isn't reporting; `error` says why.
- `server.agent.connected` (bool), `server.agent.clock_skew_s` (number|null).
- Standard host `workloads`: contains **only the platforms present on the host** (keys `docker`, `incus`, `libvirt`). A host without platforms has none.
- `virtualization` is `null` for hosts without KVM.
- `disks[]` (standard): add `smart: {"passed": true, "reallocated": 0, "pending": 0, "uncorrectable": 0}` (any field may be null), `written_tb` and `rated_tbw` may be `null` (then show wear percent only, no "of N TBW").
- `sensors[]`: unchanged keys (`max_24h_c` is the max over the **requested range**, query `?range=`; default 24h). Only groups present on the host are listed (0 to 6 entries; the 6th possible id is `ssd_hottest`, label "SATA SSD, hottest").
- Guest `console`: add `unavailable: {"spice": "SPICE is not available for this VM"}` — protocols the platform has that the agent can't serve, with the reason.
- `GET /servers/{id}?range=24h` honors `range` for `sensors[].max_24h_c`.
- `hints` (array) top-level: this host's hints (see "Hints" below), `[]` while it is offline. Missing → `[]`.

- **Host health (2026-10-13)**, both views, from agents that report it (older agents: `system` null, lists empty):
  - `system`: `{package_manager, updates, security_updates, updates_checked_at, updates_error, reboot_required, reboot_reason, init_system, failed_count, failed_units[], time_synced, time_offset_ms, time_source, oom_kills, processes, steal_pct, pressure: {cpu, memory, memory_full, io, io_full}, package_task, package_last}` (`updates` null = unknown; PSI avg10 in %).
  - Since 2026-10-19 (operating-system updates, `docs/MANAGE.md` 2.9): `package_task` `{id: "pkg:<16 hex>", op: "check"|"install", started_at}` while a package task runs, else null; `package_last` `{op: "check"|"install", status: "ok"|"failed", finished_at, installed: int|null, message, code: "busy"|"timeout"|null}` for the last one that ended (kept across agent restarts), else null (also from agents that can't install updates). `installed` is null for a check. `updates_checked_at` is when the agent's updates check started: at or after `package_last.finished_at`, the counts were read after the task.
  - `network[]`: `{name, kind, up, carrier, speed_mbps, mtu, addresses[], master, members[], rx_mbps, tx_mbps, errors, drops}` (interfaces with an address and bonds first).
  - `volumes[]`: every filesystem (ZFS datasets excluded), pool and active Proxmox storage: `{entity, kind: fs|pool|storage, label, used_gb, total_gb, used_pct, full_in_days}` plus for filesystems `fs_type, device, inodes_pct, read_only, remote, error` and for pools `health, layout, scrub: {state, end, errors}, errors: {read, write, checksum}, frag_pct, faulted[], status`. `full_in_days` is the linear forecast from the last 7 days of `vol_pct:<entity>` (null: not filling up, under 24 h of history or more than a year away).
  - `arrays[]` (md, Unraid), `ups[]`, `gpus[]`, `fans[]`; `tasks[]` (`platform` `pve`: Proxmox tasks that failed in the last 48 h or still run; `incus`: Incus operations that failed in the last 48 h), Proxmox: `pve_replication[]`, `ceph`.
  - `disks[]` (both views): `health_reason` (why `failing`), `io: {read_mbs, write_mbs, util_pct, await_ms}`, and `smart` adds `self_test: {type, result, power_on_hours}, error_log, crc_errors, critical_warning, spare_pct, spare_threshold, media_errors, unsafe_shutdowns, standby`. `health` is `failing` for a failed SMART check, an NVMe critical warning, spare below its threshold, pending / uncorrectable sectors, media errors or a failed self-test.
  - Platform blocks: `paused` (count, omitted when 0) and `warnings[]` (`{type, message, count, last_seen, project}`: Incus warnings, Docker daemon warnings).
  - Guest objects may add (only when known): `addresses[]`, `lock`, `restarts`, `exit_code`, `oom_killed`, `project`, `update_available`, `disk_used_gb`, `processes`, and on Docker `image_id` (the image's own id, `sha256:…`, from agents since 2026-11-28; Whombat tells a new image under the same tag by it). Guest `state` may be `paused`.
  - Proxmox guests may add (2026-10-17, only when known): `tags[]`, `pending_changes` (configuration changes waiting for a restart, omitted when 0), `guest_agent` (`running` | `not_running`), `oldest_snapshot` (timestamp), `backup_job` (bool: an enabled backup job covers the guest), `ha_state`.
  - Docker guests on unRAID add `autostart` (bool: in dockerMan's autostart list), `template` (bool: a dockerMan template exists, so `container.update` works) and `web_ui` (the template's web page, `[IP]` and `[PORT:n]` filled in; omitted when unknown); their `update_available` is dockerMan's own check when it knows. libvirt guests add `autostart` on every host (2026-10-17, `docs/MANAGE.md` 2.6).
- **Unraid** (2026-10-17): `server.detail_view` is `unraid` for an unRAID server (Proxmox VE wins); the detail has the standard view's keys plus `unraid` (Whombat's `HostUnraidDetail`, snake_case; sizes in bytes; `null` where unRAID does not say):
  ```jsonc
  {"version": "7.3.1", "name": "BlackBox", "license": "Pro", "os_update": {"version": "7.3.3"},   // os_update null: up to date
   "array": {"state": "started",            // started | stopped | starting | stopping | invalid
             "state_raw": "STARTED", "start_on_boot": false, "size_bytes": 1999421128704, "used_bytes": 13974106112, "free_bytes": 1985447022592,
             "disabled": 0, "invalid": 0, "missing": 0, "mover_running": false,
             "parity": {"state": "idle",      // idle | running | paused
                        "action": null,       // running: check | correct | rebuild | clear
                        "pct": null, "speed_mbs": null, "eta_s": null, "errors": 0,
                        "last": {"at": "2024-07-10T18:32:54Z", "duration_s": 52, "speed_mbs": null, "errors": 0,
                                 "result": "cancelled",   // ok | errors | cancelled | failed
                                 "action": "check"},      // check | read_check | sync | rebuild | clear
                        "history": [/* runs, newest first, at most 10 */],
                        "schedule": null},    // "Monthly, day 1 at 00:30, no corrections"
             "disks": [{"name": "disk1", "slot": "data", "device": "sdi", "model": "WDC WDS200T1R0A-68A4W0", "serial": "…",
                        "status": "ok",       // ok | disabled | emulated | missing | new | invalid | wrong | empty
                        "status_raw": "DISK_OK", "size_bytes": 2000397885440, "used_bytes": 13974106112, "free_bytes": 1985447022592,
                        "fs_type": "xfs", "temp_c": 31, "spun_down": false, "errors": 0, "rotational": false}]},
   "pools": [{"name": "apps", "fs_type": "luks:btrfs", "profile": "raid10", "size_bytes": …, "used_bytes": …, "free_bytes": …, "disks": [/* slot "pool"; used/free on the first only */]}],
   "flash": {/* a disk, slot "flash" */},
   "shares": [{"name": "Media", "comment": "", "used_bytes": …, "free_bytes": …, "primary": "data", "secondary": null,
               "mover_action": null,  // to_array | to_pool
               "smb": "private",      // public | secure | private | null (not exported)
               "nfs": false, "encrypted": true}],
   "plugins": [{"name": "tailscale", "file": "tailscale.plg", "version": "2026.10.08.2310", "update": null, "author": "…", "support_url": null}],
   "notifications": [{"id": "Docker_high_image_disk_utilization_1792197901", "at": "…", "importance": "warning",   // alert | warning | normal
                      "event": "Docker high image disk utilization", "subject": "Warning [BLACKBOX] - …", "description": "…"}],  // unread, newest first, ≤ 50
   "docker": {"enabled": true, "image_used_pct": 78}, "vms": {"enabled": true}}
  ```
  The array's disks leave out empty slots and parity slots without a disk; `disabled` / `invalid` / `missing` count installed slots. The Unraid array is also in `arrays[]` (`level` `unraid`); an array without parity is `clean`.
- **libvirt / QEMU/KVM** (2026-10-17, IU-13): `server.detail_view` is `libvirt` for a host whose VMs libvirt runs and that is not Proxmox VE, unRAID or Incus (precedence `proxmox` > `unraid` > `incus` > `libvirt` > `standard`; shown as “QEMU/KVM”). On **every** host with libvirt (an unRAID server too) the detail has `libvirt` (Whombat's `HostLibvirtDetail`, snake_case; `null` where libvirt does not say):
  ```jsonc
  {"version": "11.3.0", "qemu": "10.0.13",
   "pools": [{"name": "default", "type": "dir", "active": true, "autostart": true, "path": "/var/lib/libvirt/images",
              "used_bytes": 610000000000, "total_bytes": 1900000000000, "avail_bytes": 1290000000000, "volumes": 5}],
   "networks": [{"name": "default", "active": true, "autostart": true, "bridge": "virbr0", "forward": "nat", "ipv4": "192.168.122.1/24", "dhcp": true, "used_by": 3}],
   "folders": null,                      // unRAID: {"domains": "/mnt/user/domains", "isos": "/mnt/user/isos"} (pools [] there)
   "firmware": {"uefi": true, "secure_boot": true, "tpm": true},
   "backups_dir": "/var/lib/libvirt/images/.whombat-backups"}
  ```
  libvirt guests add (when known) `last_backup` (`{result, at}`, the newest Whombat backup) and `last_snapshot` (time of the newest snapshot); older agents send neither and no `libvirt` block.
- Cluster nodes: `agent` is `connected`, `offline` (enrolled, not connected) or `not_enrolled`; `server_id` names the enrolled server.
- **Incus and the self guest (2026-10-17, IU-02 / IU-03 / IU-04)**:
  - `server.detail_view` may be `incus` (a host running Incus that is neither Proxmox VE nor Unraid) or `unraid`; precedence `macos` > `proxmox` > `unraid` > `incus` > `libvirt` > `standard`. Unknown values → treat as `standard`. The same in `GET /servers` and the fleet cards.
  - `server.hosts_this_whombat: true` (only when true; also in `GET /servers` items and fleet cards): one of the host's guests is the machine the hosts service runs in.
  - Guest objects add `self: true` (only when true) for that guest: its MAC (agents report every Incus, Proxmox VE and libvirt guest's MACs) is one of the hub machine's own. Changing it outside the allow list answers 409 `self_guest` (`docs/MANAGE.md` 1).
  - `incus` (any view, when the agent reports it): `{version, clustered, projects[{name, description, instances, running}], pools[{name, driver, status, description, used_bytes, total_bytes, volumes}], networks[{name, type, managed, description, ipv4, ipv6, nat, used_by}], profiles[{name, project, description, used_by}], images[{fingerprint, aliases[], description, type: container|virtual-machine, architecture, size_bytes, uploaded_at, last_used_at, auto_update, cached, project}], volumes[{pool, name, project, type: "custom", content_type: filesystem|block|iso, size_bytes, used_bytes, used_by[] (hub guest ids), description}]}`; bytes, addresses and times are `null` when unknown, `used_by` of networks and profiles is a count. Missing → no Incus view.

### `GET /servers/{id}/metrics`
- Adds `summary`: `{"cpu_pct": {"avg": 34.1, "max": 58.0, "max_at": "..."}, ...}` per returned series (avg/max over the range from stored avg/max). `null` when no data.
- Series names: `cpu_pct`, `mem_pct`, `temp_<sensor id>_c` (e.g. `temp_cpu_package_c`), `guest_disk_io_mbs`, `guest_net_mbps`; since 2026-10-13 also `load1`, `swap_pct`, `net_rx_mbps`, `net_tx_mbps` (host interfaces, Mb/s), `disk_read_mbs`, `disk_write_mbs` (physical disks, MB/s), `temp_max_c` and `vol_pct:<volume entity>`.
- Steps per range: 1h 60×60 s, 6h 72×300 s, 24h 96×900 s, 7d 84×7200 s, 30d 120×21600 s, and `90d` (120×64800 s, 15 min tier). `timestamps[i]` is the **end** of bucket i; the last one is ≤ `as_of`.
- **Custom window**: `?from=<RFC 3339>[&to=<RFC 3339>]` instead of `range` (at least 10 minutes, within the last 90 days; `to` defaults to now): about 120 buckets from the finest tier that covers it; `range` is `"custom"` and `as_of` the window's end. 400 `invalid_range` otherwise.

### `GET /servers/{id}/guests/{guestId}/metrics?range=|from=&to=` (new)
A guest's history, as the host metrics: series `cpu_pct`, `mem_mb`, `net_rx_mbps`, `net_tx_mbps`, `disk_read_mbs`, `disk_write_mbs`, sampled once a minute while the guest runs (up to 300 running guests per host, busiest first), plus `guest`.

### `GET /servers/{id}/annotations?range=|from=&to=` (new)
Chart markers in the window, oldest first, at most 200: `[{"at": "...", "kind": "alert|reboot|action|agent", "severity": "warning", "text": "nvme1n1 wear at 78%"}]` — alerts opened, the host's boot, finished power / snapshot / host actions and agent updates (from the audit log).

### `GET /guests?q=&state=&platform=&kind=&server=&tag=&sort=&limit=&cursor=` (new)
The fleet-wide guest list, for browsing and searching every guest. Viewer access.
```json
{"guests": [{"server": "basalt", "server_online": true, "id": "incus:nixbuild", "name": "nixbuild", "platform": "incus", "kind": "vm", "image": "nixos/26.05", "state": "running", "vcpu": 8, "cpu_pct": 21.5, "memory_used_mb": 10035, "memory_limit_mb": 16384, "disk_read_mbs": 42, "disk_write_mbs": 118, "net_rx_mbps": 12, "net_tx_mbps": 4, "snapshots": 3, "uptime_s": 518400, "console": {"available": true, "protocols": ["spice", "serial"], "default_protocol": "spice", "resolution": "1280x800"}}],
 "total": 1, "next_cursor": null,
 "counts": {"all": 1, "running": 1, "stopped": 0, "unhealthy": 0},
 "platforms": {"incus": 1}}
```
- `guests[]` are guest objects (the keys of `GET /servers/{id}/guests`) with `server` (id) and `server_online` first. Offline servers are listed from their last report with `server_online: false`.
- Filters: `q` case-insensitive substring of name, id or image (optional); `state` = `running|stopped|unhealthy`; `platform` = `docker|incus|libvirt|pve`; `kind` = `vm|container`; `server` = server id. Other values → 400 `invalid_state` / `invalid_platform` / `invalid_kind`.
- `counts` and `platforms` cover the guests matching `q` and `server` **before** the `state` / `platform` / `kind` filters (counts per filter); `platforms` only lists platforms with guests. `total` is the count after every filter; `guests` is the page.
- `tag` (2026-10-17) keeps guests with that tag (case-insensitive, exact); `tags` (tag in lower case → guests) covers the same guests as `counts`. Missing → `{}`.
- Order: with a `q`, exact name matches first, then name prefixes, other name matches, then id/image-only matches, each group in `sort` order; without one, `sort` alone. `sort` = `cpu` (default) `|memory|name|state|server` with an optional `-` / `+` prefix (cpu and memory descend by default). The default order is running (and unhealthy) guests by CPU, then stopped, ties by name, then server; `server` groups by server id with that order inside.
- `limit` defaults to 100, at most 500; `cursor` is the previous page's `next_cursor` (`null` on the last page).

- **Macs (2026-11-17, Whombat MAC-01…MAC-11)**: `server.detail_view` is `macos` for a Mac's agent; `os_family` (`linux` | `macos`, absent before the first report) is on the fleet cards, `GET /servers` items and `server`; a Mac's `os` is `macOS 27.2.1`. The detail has the standard view's keys plus `macos` `{version, build, model, model_name, chip, sip, filevault, auto_login, console_user, screen: {sharing, account, sign_in, sign_in_at, locked, w, h}, helper: {installed, version, running, ax, user}}` (REST-API "Fleet and servers"; `null` where the Mac doesn't say). A Mac's disks fail the existing SMART rule when `diskutil`'s verdict is one other than `Verified` (“Not Supported” is unknown).

### Hints: `hints[]` of `GET /fleet` and `GET /servers/{id}` (new)
Conditions worth watching that are not (yet) alerts, computed by the hub from each host's **latest report** (no history, no state: a hint appears and disappears with the report). `GET /fleet` carries the hints of the selected group's online servers, warnings first, then by server id and title; `GET /servers/{id}` carries that host's (empty while it is offline or has not reported). Missing → `[]`.
```json
{"server": "obsidian", "id": "guests.unhealthy:docker", "kind": "guests.unhealthy", "severity": "warning", "entity": "docker",
 "title": "1 container unhealthy", "detail": "pihole", "link": "#guests"}
```
`id` (since 2026-10-22, HS-192) is `<kind>:<entity>`, stable while the hint stays and unique within its server (`GET /fleet` lists several servers: `server` + `id` is unique there); a hint about something else gets another id (`libvirt.no_backup`'s entity is the guest's id while it names one VM and `libvirt` for several, so its id changes with that).
`severity` is `warning` or `info`. `link` is the detail-page section (`#temps`, `#storage`, `#virtualization`, `#guests`, `#agent`) or `""`. `entity` is the sensor id, disk device, volume (`fs:<mount>`, `pool:<name>`, `storage:<id>`, as in alerts), collector name, `docker` or `host`. A hint is skipped while an open alert covers the same entity (a sensor whose `sensor.temp_high` fired, a disk with a wear alert).

| `kind` | Condition | Severity | Title / detail |
|---|---|---|---|
| `sensor.near_limit` | sensor at ≥ 70% of its limit, no open temperature alert for it | `warning` at ≥ 85% (the alert needs 10 min), else `info` | `CPU package at 80 °C` / `94% of the 85 °C limit` |
| `swap.high` | swap ≥ 1 GiB and ≥ 80% used, while RAM is ≥ 80% used (a full swap beside free memory is idle pages, no problem) | `warning` at ≥ 90%, else `info` | `Swap almost full` / `7 GB of 8 GB used · RAM 91% used` |
| `memory.low` | available memory < 10% of total | `warning` below 5%, else `info` | `Memory almost full` / `6 GB available of 64 GB` |
| `disk.space` | filesystem, pool or active Proxmox storage 80–89% full (≥ 90% is the alert) | `info` | `/srv 85% full` / `850 GB of 1 TB used` |
| `disk.wear` | SSD wear 60–74% (≥ 75% is the alert) | `info` | `Disk nvme0n1 is 62% worn` / `372 of the 600 TB it’s built to write` |
| `collector.error` | a collector reports `ok: false` | `warning` | `Whombat can’t read this server’s apps` / its error, or `It didn’t say why.` |
| `guests.unhealthy` | Docker containers in state `unhealthy` (one hint per host) | `warning` | `3 apps aren’t working properly` (one: `1 app isn’t working properly`) / up to five names, then `…` |
| `agent.outdated` | the agent's version differs from the hub's | `info` | `Whombat’s helper on this server is out of date` / `It runs 0.14.2, Whombat 0.15.0.` |
| `system.failed_units` | failed systemd units / services | `warning` | `2 services failed` / up to five names, `.service` left off (`cleanup, backup.mount`) |
| `system.updates` | pending package updates | `info` (also with security updates: routine on most hosts) | `17 updates waiting` / `6 security updates` (empty without security updates) |
| `system.reboot` | a reboot is required (newer kernel, `/run/reboot-required`) | `info` | `Restart needed` / `To finish installing updates` |
| `disk.counters` | reallocated sectors or CRC errors, no SMART alert open | `info` | `Disk sda has had a few errors` / `8 worn spots replaced · 1 cable error` (was `8 reallocated sectors · 1 CRC error (cable or connector)` |
| `pool.scrub` | a pool never scrubbed, or not for 45 days | `info` | `Storage “tank” hasn’t been checked for damage lately` / `Last checked 2 Aug 2026` |
| `raid.sync` | an array resyncs, recovers or checks | `info` | `md0’s disks are syncing (42%)` / `It’s slower until it’s done` |
| `backup.warning` | the last vzdump job ended with warnings | `info` | `The last backup had a problem` |
| `platform.warnings` | Incus / Docker / libvirt warnings | `info` | `Incus 1 warning` / the first message |
| `docker.image_updates` | containers whose registry has a newer image | `info` | `3 apps have updates` / two names and how many more (`web, db and 1 more`) |
| `cpu.steal` | CPU steal ≥ 10% (the host is a VM) | `info` | `This server is slowed down by its host` |
| `disk.forecast` | a volume forecast full within 30 days (7 days is the alert `disk.full_soon`) | `info` | `/srv full in about 20 days` |
| `guest.backup_old` | Proxmox guests in a backup job whose last good backup is older than 8 days, whose last backup failed, or without one although they ran before the node's last job (none while `backup.failed` is open); one hint per host, entity `pve` | `warning` | `2 machines need a backup` / `web (12 days), dns (failed)` |
| `guest.no_backup_job` | Proxmox guests (not templates) no enabled backup job covers; one hint per host | `info` | `3 machines aren’t in a backup plan` / names |
| `guest.agent_down` | running VMs whose enabled QEMU guest agent does not answer; one hint per host | `info` | `1 machine doesn’t report what’s inside` / names |
| `guest.pending_changes` | guests with configuration changes waiting for a restart; one hint per host | `info` | `2 machines need a restart to apply changes` / `web (2 changes), ct (1 change)` |
| `guest.snapshot_old` | guests whose oldest snapshot is older than 30 days; one hint per host | `info` | `1 machine has snapshots older than 30 days` / `db (45 days)` |
| `storage.overcommit` | a thin Proxmox storage whose guest disks add up to more than its size (none while `disk.space_high` is open for it), entity `storage:<id>` | `info` | `Storage “local-zfs” has promised more space than it has` / `Its machines may grow to 520 GB; it holds 400 GB (130%)` |
| `incus.no_snapshots` | running Incus instances of the `default` project (another project's are a tool's: CI jobs, agents' sandboxes) without a snapshot schedule (own or a profile's) and without a backup in the last 30 days, created more than a day ago (agents that report schedules); one hint per host, entity `incus`, link `#guests`, `guests` = their hub ids | `info` | `2 machines aren’t backed up` / `web, db · no scheduled snapshots, no backup in 30 days` |
| `incus.pool_full` | an Incus storage pool at 85 % or more, entity `incus-pool:<name>`, link `#storage` | `warning` from 95 %, else `info` | `Storage “default” 87% full` / `… used` |
| `incus.warning` | Incus' own warnings (instead of `platform.warnings` for Incus), entity `incus`, link `#system` | `info` | `Incus has 1 warning` / the first message (`(+2 more)`) |
| `macos.screen_sharing_off` | a Mac whose Screen Sharing doesn't answer, entity `screen`, link `#screen` | `info` | `Screen Sharing is off` / `Turn it on in System Settings → General → Sharing so Whombat can see the screen` |
| `macos.screen_sign_in` | the Mac's screen account was refused at its last check, entity `screen`, link `#screen` | `warning` | `Whombat can’t sign in to the Mac’s screen` / `The Mac’s password was refused; set it again` |
| `macos.helper_no_access` | Whombat Helper runs without Accessibility, entity `helper`, link `#screen` | `info` | `Whombat Helper needs Accessibility` / `Switch it on in Privacy & Security → Accessibility` |
| `macos.agent_folder` | the Mac's agent runs from a folder someone other than root can change (Homebrew's `/usr/local/bin` on an Intel Mac; the report's `macos.agent_folder`), entity `agent`, link `#agent` | `info` | `Whombat’s agent is in a folder others can change` / `Run the Mac’s install command again to move it out of /usr/local/bin` |
| `macos.helper_off` | Whombat Helper is installed but hasn't answered in the session of the person at the screen for 5 minutes (the one hint with history: the hub remembers since when), entity `helper`, link `#screen` | `info` | `Whombat Helper isn’t running` / `It isn’t running for alice` |
| `memory.limit` | processes the kernel killed in the last hour because a guest or another cgroup reached its own memory limit, not the machine (agents that report `oom_limited`, LM-04; the machine running out is the alert `host.oom`): one hint per guest (entity and `guests` its hub guest id, link `#guests`) and one for other cgroups (entity `host`, link `#system`) | `info` | one per machine: `web ran out of its memory 2 times` / `node and java were stopped, the last 2 min ago. The server itself has memory to spare.`; kills outside machines (a service’s or a session’s own limit) give none |

Hints may carry `guests` (hub guest ids, only on per-host guest hints that name guests, so far `incus.no_snapshots` and a guest's `memory.limit`): the way out can open the guest.

| `unraid.array_stopped` | the unRAID array is stopped (or `invalid`), entity `raid:unraid`, link `#array` | `warning` | `Array stopped` / `Its shares, containers and VMs are not available until it starts` |
| `unraid.parity_errors` | the last finished parity check found errors | `warning` | `Last parity check found 12 errors` / `Checked Sep 7, 2026 · check again with corrections` |
| `unraid.parity_old` | the array has a parity disk, is started and idle, and no check finished in 35 days (or ever) | `info` | `Parity not checked recently` / `Last check Sep 7, 2026`; `Parity never checked` |
| `unraid.disk_errors` | array or pool disks with read/write errors (`numErrors`), one hint | `warning` | `disk1 has read or write errors` / `disk1 (3 errors)` |
| `unraid.pool_full` | a pool 90 % full (none while `disk.space_high` is open for `fs:/mnt/<pool>`), entity `pool:<name>` | `warning` | `Storage “cache” 95% full` |
| `unraid.plugin_updates` | plugins with an update, link `#plugins` | `info` | `2 plugin updates` / names |
| `unraid.notification` | an unread unRAID notification of importance alert (`warning`) or warning (`info`), at most 5 (alerts first); **entity = the notification id** (what `notification.archive` takes) | `warning` / `info` | its subject (or event) / its description |
| `unraid.os_update` | a newer unRAID (unRAID's own check) | `info` | `Unraid 7.3.3 is available` / `Update it in Unraid’s own page (it needs a reboot)` |
| `docker.update_available` | on unRAID instead of `docker.image_updates`: containers whose image has an update; entity `docker`, link `#guests`, **every name in `detail`, comma separated** (up to 50) | `info` | `2 apps have an update` / `plex, radarr` |

| `libvirt.pool_full` | a libvirt storage pool 85 % full (none while `disk.space_high` is open for `fs:<pool path>`), entity `libvirt-pool:<name>`, link `#storage` | `info`, `warning` from 95 % | `Storage “vms” 91% full` / `… free` |
| `libvirt.no_backup` | running libvirt VMs with neither a Whombat backup nor a snapshot in 30 days (counted from the report's time; agents that report the `libvirt` block with a backups folder); one hint per host, entity `libvirt`, or the guest id (`libvirt:web`) when it is one VM; link `#guests` | `info` | `2 machines have no recent backup` / `web, db`; one: `web has no recent backup` / `No backup or snapshot in the last 30 days` |

On an unRAID server `raid.degraded` (the alert) links to `#array`.

The guest kinds above are routine like the ones below (one row per kind and host, the guests in `detail`).

The overview folds routine kinds (`system.updates`, `system.reboot`, `docker.image_updates`, `agent.outdated`, `disk.counters`, `pool.scrub`) into one row per kind when several hosts have them.

### Managing guests (2026-10-17)
Guest configuration and lifecycle on Proxmox VE, Incus and libvirt (QEMU/KVM, `docs/MANAGE.md` 2.8, REST-API "libvirt"), and unRAID's array, parity, disks, mover, plugins, notifications, container updates and autostart (`docs/MANAGE.md`): the routes, bodies and answers are in `docs/REST-API.md` "Manage" (and its "Unraid" part). Problems of these routes may carry `field_errors` (`{field: message}`). Since the Incus build: the `/incus/…` routes (profiles, volumes, images, leases), guest rename, move, publish and log, the Incus fields of create, clone, backups, restore and choices, 409 `in_use` and `self_guest`, and `new_id` in `task.finished` when a task made an image. Since 2026-10-19: `POST /servers/{id}/packages/check` and `/packages/install` (REST-API "Operating-system updates"), `pkg:` tasks (`GET`/`DELETE /servers/{id}/tasks/pkg:…?platform=host`) whose status adds `packages: {installed, kept_back[], warning}` and `code` once ended, and `code` in `task.finished` when the task ended with one.

## 2. How the hub fills them

- **Never-reported server** (approved, agent not connected yet): `status: "offline"`, `status_note: "never connected"`; `os`, `cpu`, `memory_total_gb`, `storage_capacity_tb`, `last_seen`, `current`, `last_known` are `null`.
- `GET /fleet`: `servers[]` add `hostname` (the id is the slug), `agent_connected`, `open_alerts`; `hypervisor.host_memory_gb`. `platform_summary` adds server counts: `docker.servers`, `incus.servers`, `qemu.libvirt_servers`, `qemu.proxmox_servers` (for "Engine on N servers", "libvirt on N · Proxmox VE on M"). Alerts add `state`, `resolved_at`, `link`. Alerts are ordered critical first, then oldest. Open alerts of offline servers count in `kpis.open_alerts`. A host with an open **critical** alert (other than the heartbeat) is `warning` too (status has no third value). Since 2026-10-22 (HS-190) only alerts that ask for attention (`attention: true`: not acknowledged, muted or suppressed) make a host `warning` and give its `status_note`; an acknowledged warning leaves it `online`.
- `GET /fleet/series`: `kpi.timestamps` and `heatmap.timestamps` are the bucket ends (`servers.*` share `kpi`'s grid). `kpi.mem_pct` is weighted by host RAM (sum used / sum total, like `kpis.memory_pct`). Bucket boundaries are aligned to the step; when `as_of` is not on a boundary **the last bucket is the current, partial one and its timestamp is `as_of`** (so 1h/6h include the newest samples). Same for `GET /servers/{id}/metrics`: all `timestamps` are step-aligned except the last, which equals `as_of` (all of them when `as_of` is on a boundary).
- `GET /servers`: a bare array of `{id, hostname, group, status, status_note, os, detail_view, os_family, last_seen, agent_connected, open_alerts}` in the fleet's order.
- `GET /servers/{id}`: adds `range`; `server.hostname`, `server.open_alerts`, `server.pve_version`, and `server.detail_view` always. `banner` adds `rule`, `alert_id`. `server.last_boot` is a full timestamp (`2026-08-31T07:12:00Z`). While the server is offline every section holds the **last report** (stale): `live.as_of` (added) is when that report was received, `server.uptime_s` is `null`; `live` is `null` only for a server that never reported. `live.mem_cache_gb` and `live.zfs_arc_gb` are both always present (`null` when unknown): the Proxmox view uses ZFS ARC, the standard view the cache. `sensors[].group` is always present. Standard `disks[]` add `pool`; `written_tb`/`rated_tbw` are present (null on HDDs and when unknown). Proxmox `disks[]` add `type`, `health`.
- Workload blocks (`workloads.*`, `guests.vm|container`) add `stopped`, `unhealthy`, `version`, `error` (non-null: the platform isn't reporting, with that error). `cpu_pct` = share of the **host** CPU used by the platform's running guests; `memory_gb` = their used memory. `guests_shown` is always present; `guests[]` is the first page: up to 50, running first by CPU. Incus `containers`/`vms` count running instances.
- `virtualization`: `capabilities.ksm.running`; `ballooning` has `state`, `vms_active`, `vms_total` in both views (`active` when any running VM has an active balloon); `allocation.guest_memory_assigned_pct`. All allocation values are derived from the guest lists (running VMs).
- `cluster` is `null` for a standalone Proxmox node. `cluster.ha.resources_total`; `nodes[].server_id`; `nodes[].agent` may also be `"offline"` (enrolled, agent not connected). `note` is `null` when every node has an agent.
- `storages[]` add `content_types` (raw Proxmox content list), `used_pct`, `shared`, `active`. `content` is built from the content list plus the storage's pool/path ("VM and container disks · rpool mirror").
- Guest objects: `vcpu` is `null` when unknown; Docker `last_exit` is an ISO timestamp (the fixture's `"6 h ago"` is a stand-in).
- `GET /servers/{id}/guests?platform=&kind=&q=&sort=&limit=&cursor=` → `{"guests": [...], "total": N, "next_cursor": "..."|null}`. `platform` = `docker|incus|libvirt|pve` (or the Proxmox tab names `vm`/`ct`), `kind` = `vm|container`, `q` matches name/id/image, `sort` = `cpu` (default) `|memory|name|state` with optional `+`/`-` prefix, `limit` ≤ 500.
- `GET /servers/{id}/metrics`: `summary.max_at` is exact for 1h/6h (raw samples) and the start of the 1 min / 15 min rollup bucket for longer ranges. Unknown series names come back as all-`null` arrays with a `null` summary. Without `series=` every stored series of the server is returned.
- `GET /alerts?state=open|resolved|all&group=&server=&limit=` → array (default `open`).
- `GET /groups` is readable by every role.
