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
| `WHOMBAT_HOUSE_BACKUP` | `/persist/house-backup` | Atomic `export` target (`<exportId>/` with `house.db` paused for restore, `house.key`, optional `data.tar`, then `manifest.json` swapped in naming `dir`). |
| `CREDENTIALS_DIRECTORY` | systemd credential dir | Reads `house.key` (32-byte AES-256-GCM sealing key); in dev falls back to `WHOMBAT_HOUSE_KEY_FILE`. |
| `WHOMBAT_HOUSE_LISTEN_PORTS` | `21000-21049` | Fixed listener port block: first port (`21000`) is reserved for SSDP M-SEARCH replies; `21001-21049` are persisted permanently per integration id in SQLite (`integration_ports`). |
| `WHOMBAT_HOUSE_BRIDGE_PORTS` | `21100-21131` | Fixed `127.0.0.1` loopback TCP port block for USB serial bridges (reachable only by `whombat-house`). |
| `NOTIFY_SOCKET` | systemd notify socket | Signals `READY=1` via `systemd-notify` only once the store is open and the socket listens (`Type=notify`, `NotifyAccess=all`). Never changes `process.title`. |

`pnpm dev` puts the folders under `WHOMBAT_HOME/house` and takes the ports from the server's `PORT`, so two development
boxes on one machine never share them: listeners at `PORT+20`–`PORT+69`, serial bridges at `PORT+81`–`PORT+99`.

## Declared Host Discovery Ports (for the house firewall)

The host runs shared discovery helpers on fixed, declared UDP ports (never port `0`) and joins
multicast groups on every home-network IPv4 interface:

- **mDNS (`ctx.mdns`)**: shared responder bound to **UDP `5353`**, joining `224.0.0.251` on every
  home-network IPv4 interface and sending multicast-reply (QM) PTR queries.
- **SSDP (`ctx.ssdp`)**: shared M-SEARCH client bound to the first port of
  `WHOMBAT_HOUSE_LISTEN_PORTS` (**UDP `21000`** by default), joining `239.255.255.250` and
  transmitting M-SEARCH on every home-network IPv4 interface so unicast replies return to `21000`.
- **Per-integration callback listeners (`ctx.listenerPorts`)**: persisted permanently per
  integration id in SQLite (`integration_ports`) from `21001–21049` (after the reserved SSDP port),
  so an integration's setup and every one of its instances always get the same ports across restarts
  and updates, and a port an integration had is never reused by another integration.
- **`ctx.localAddress`**: plain `string | null` (the box's home-network IPv4 address).
- **Matter controller**: binds fixed **UDP `5541`**; the host allows at most one Matter instance per
  box (refusing a second with `already_set_up`) and persists its operational state sealed in SQLite
  via `ctx.store` (`instance_kv`).

## Serial USB Sticks (Zigbee, Z-Wave) & Bundle Stub

- Integrations declaring `network.serial: true` receive:
  - `ctx.serialDevices()`: lists `/dev/serial/by-id/*` with USB vendor/product ids, manufacturer,
    product, and serial number read from Linux sysfs.
  - `ctx.serialBridge(path, { baudRate, flowControl })`: configures the tty in raw mode with
    coreutils `stty` (`-F <path> <baud> raw -echo ... [crtscts|-crtscts]`), opens it once
    (`O_RDWR | O_NOCTTY`) via Node's `tty.ReadStream` (no native addon), and serves it to one local
    TCP client on `127.0.0.1:<port>` from `WHOMBAT_HOUSE_BRIDGE_PORTS` (`21100–21131`, refusing
    cleanly when exhausted) until `close()` or `ctx.signal` aborts.
  - `ctx.dataDir`: `$WHOMBAT_HOUSE_STATE/data/<instanceId>` (mode `0700`), archived into
    `WHOMBAT_HOUSE_BACKUP/<exportId>/data.tar` (with `dataSha256` in `manifest.json`) when any live instance
    has files, and deleted when the instance is removed.
- `scripts/build.mjs` aliases `serialport` and `@serialport/bindings-cpp` to
  `stubs/serialport-bindings-cpp/index.cjs`, the same stand-in pnpm installs in place of
  `@serialport/bindings-cpp` (`list()` returns `[]`; opening a port, or making a `SerialPort`, fails
  with one error naming the serial bridge), so the bundle stays free of native addons, and fails the
  build on any other one (a `.node` file, `node-gyp-build` or `bindings`).
