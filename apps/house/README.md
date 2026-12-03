# `@whombat/house`

Standalone Node 24 service that runs Whombat House's native local integrations, keeps their sealed
configs and last-heard device state in SQLite (`node:sqlite`), and serves the Whombat server over a
Unix domain socket.

## Build & Run

```sh
pnpm --filter @whombat/house build   # writes self-contained apps/house/dist/main.js (node:* external)
node apps/house/dist/main.js
```

## Environment

| Variable | Appliance value | Purpose |
|---|---|---|
| `WHOMBAT_HOUSE_STATE` | `/persist/house` | SQLite store directory (`house.db`). |
| `WHOMBAT_HOUSE_SOCKET` | `/run/whombat-house/api.sock` | Unix socket (mode `0660`, versioned Zod JSON lines). |
| `WHOMBAT_HOUSE_BACKUP` | `/persist/house-backup` | Atomic `export` target (`house.db` paused for restore, `house.key`, `manifest.json`). |
| `CREDENTIALS_DIRECTORY` | systemd credential dir | Reads `house.key` (32-byte AES-256-GCM sealing key); in dev falls back to `WHOMBAT_HOUSE_KEY_FILE`. |
| `WHOMBAT_HOUSE_LISTEN_PORTS` | e.g. `44900-44999` | Fixed listener port block allocated stably per integration instance in SQLite (`instance_ports`). |
| `NOTIFY_SOCKET` | systemd notify socket | Signals `READY=1` via `systemd-notify` only once the store is open and the socket listens (`NotifyAccess=all`). |

## Declared Host Discovery Ports (for the house firewall)

The host runs shared discovery helpers on fixed, declared UDP ports and joins multicast groups on
every home-network IPv4 interface:

- **mDNS (`ctx.mdns`)**: shared responder bound to **UDP `5353`**, joining `224.0.0.251` on every
  home-network IPv4 interface and sending multicast-reply (QM) PTR queries.
- **SSDP (`ctx.ssdp`)**: shared M-SEARCH client bound to **UDP `44899`** (`HOUSE_SSDP_LOCAL_PORT`),
  joining `239.255.255.250` and transmitting M-SEARCH on every home-network IPv4 interface so unicast
  replies return to UDP `44899` instead of an undeclared ephemeral port.
- **Per-instance callback listeners (`ctx.listenerPorts`)**: allocated stably from
  `WHOMBAT_HOUSE_LISTEN_PORTS` according to each integration's `network.listenerPorts`.
- **Matter controller**: binds fixed **UDP `5541`**; the host allows at most one Matter instance per
  box (refusing a second with `already_set_up`) and persists its operational state sealed in SQLite
  via `ctx.store` (`instance_kv`).
