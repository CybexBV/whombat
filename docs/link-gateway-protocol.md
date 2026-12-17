# Link Gateway over USB: the contract (v1)

The Pixel that runs Link Gateway is plugged into the Whombat box by USB-C. The box talks to it over the USB network
the Pixel shares (USB tethering, NCM), reads its health, asks it for a few fixed things, and uses its mobile data as a
backup internet connection for the box alone. The Pixel's own pairing with Link, its calls and its texts stay on home
Wi-Fi and are not touched.

This page is the one contract the parts are built against:

| Part | Where | Owner |
|---|---|---|
| The phone side: the listener in Link Gateway | Link's `gateway/` | the Android builder |
| The phone client (Go, standard library) | `appliance/network/linkgateway/peer/` | this contract |
| The daemon `whombat-link-gateway`: USB detection, the lease, failover, the control socket | `appliance/network/` | the network builder |
| The server: the connection, its sealed code, renewing the lease, Dusty's tools | `apps/server/` | the connector builder |
| The shapes on both boundaries (Zod) | `packages/core/src/domain/link-gateway.ts` | this contract |
| Shared vectors and examples | `appliance/network/linkgateway/peer/testdata/` | this contract |

```text
 Whombat server ──HTTP over /run/whombat-link-gateway/control.sock──▶ whombat-link-gateway (daemon)
   (sealed code)        secret after pairing, lease 10 min                │
                                                                          │ HTTP/1.1 over TCP, USB network only,
                                                                          │ AES-256-GCM boxes, fresh challenge each time
                                                                          ▼
                                                    Pixel: Link Gateway listener <USB address>:48620
```

## 1. Pairing: one approval on each side

1. **On the Pixel**, the owner turns on *Whombat over USB*. Gateway generates 16 random bytes and
   keeps them in device-protected storage. With the phone plugged directly into the intended box,
   the owner taps **Pair over USB**. The unlocked Pixel allows one handoff for two minutes while
   unpaired. The owner can cancel. Disconnecting, locking, changing the code or turning off ends the offer.
2. **In Whombat**, the owner chooses **Pair over USB** in Connections → Link Gateway. The server
   makes a fresh RSA-2048 key with exponent 65537. The daemon forwards only the public key to the
   attached Pixel over its USB network. The Pixel encrypts the 16 raw bytes to that key. The server
   decrypts them in memory. The owner trusts the cable and the physically attached computer during
   setup. A malicious inline device can substitute its own public key. Use a direct cable.
3. The server sends the credential over the local socket to the daemon (`provision`). The normal
   challenge and authenticated status exchange must succeed before Connections seals the credential.
   No ADB permission, Link server session or internet access is required.

**Manual fallback.** The owner can use *Show code* on the unpaired Pixel and enter the 32 hex
characters in Whombat’s sealed field. Spaces, tabs, line breaks, hyphens and upper case are accepted
by `normalizeLinkGatewayPairingCode`. The normal form is lowercase hex. This skips the handoff in
step 2 and uses the same step 3. Never put the code in logs, notifications or chat.

Turning *Whombat over USB* off on the Pixel, or making a new code there, ends the pairing at once (`not_enabled` or
`unknown_key`). Removing the connection in Whombat ends it on the box (`forget`) and, when the Pixel is reachable,
on the Pixel too (`unpair`).

## 2. The phone protocol

### 2.1 Transport

- **TCP to the Pixel's USB address, port `48620`, from the box's USB address on that interface only.** The daemon
  learns both addresses from the DHCP lease on the USB interface (the Pixel is its router). The client binds the
  socket to the interface (`SO_BINDTODEVICE`) and to the local address, and dials the peer's IPv4 literal: no DNS, no
  proxy, no redirect, no TLS (the boxes below are the security), no HTTP/2, no compression.
- **HTTP/1.1, `POST` only**, the paths below, `Content-Type: application/json`. The Pixel ignores `Host`. Bodies are
  UTF-8 JSON objects without a BOM, numbers are integers, hex is lowercase, base64 is the standard alphabet with
  padding (RFC 4648 §4). A reply is decoded strictly: an unknown or differently cased field, a duplicate, `null`,
  trailing data, a wrong type or a value outside the lists here makes it invalid.
- **Limits** (bytes): challenge request 256, challenge reply 256, exchange request 4096, exchange reply 12288,
  error reply 256, response headers 4096. Sealed request plaintext at most 2048, sealed reply plaintext at most 8192.
  Anything larger is invalid.
- **Deadlines** (client): connect 2 s, each round trip 3 s, one whole exchange (challenge and exchange) 5 s by
  default, never more than 30 s. The Pixel closes a connection idle for 10 s and reads each request within 5 s.
- **The Pixel listens on its USB tethering address only**, never on Wi-Fi or `0.0.0.0`, only while *Whombat over
  USB* is on, and accepts connections only from that interface's subnet. At most 4 connections at once.

#### One-time pairing

`POST /whombat/v1/pair` takes exactly `{"v":1,"public_key":"…"}` and answers
`{"v":1,"wrapped":"…"}` on success. The key is standard base64 of the canonical DER SubjectPublicKeyInfo
(294 bytes, 392 characters). The ciphertext is standard padded base64 (256 bytes, 344 characters).
RSA-OAEP uses SHA-256 for both OAEP and MGF1 with an empty label. The daemon limits replies to 512 bytes.
No approval gives `not_enabled`. A malformed request gives `bad_request`. There is no automatic retry.
The encrypted reply alone does not mark the phone paired.

### 2.2 Getting a challenge

`POST /whombat/v1/challenge`

```json
{"v": 1, "key_id": "8c6e2a1f0d4b9375"}
```

```json
{"v": 1, "challenge": "00112233445566778899aabbccddeeff"}
```

- `key_id` names the pairing without revealing it (2.4): 16 lowercase hex characters.
- `challenge` is 16 fresh random bytes as 32 lowercase hex characters. The Pixel keeps at most 8 open challenges
  (the oldest goes first) and each for 30 s by its own monotonic clock (`SystemClock.elapsedRealtime`). A challenge
  works **once**: the Pixel drops it the moment an exchange names it, whether that exchange opens or not.

### 2.3 One exchange

`POST /whombat/v1/exchange`

```json
{
  "v": 1,
  "key_id": "8c6e2a1f0d4b9375",
  "challenge": "00112233445566778899aabbccddeeff",
  "nonce": "ffeeddccbbaa99887766554433221100",
  "box": "<base64 of the sealed request>"
}
```

```json
{"v": 1, "box": "<base64 of the sealed reply>"}
```

`nonce` is 16 fresh random bytes the daemon makes for this exchange alone. The request box holds one request (2.6),
the reply box its answer.

### 2.4 Keys and boxes

With `S` the 16-byte secret, `C` the challenge's 16 bytes and `N` the nonce's 16 bytes, HKDF-SHA256 (RFC 5869):

| Value | Salt | Info (ASCII, exact) | Length |
|---|---|---|---|
| `key_id` (hex) | none (32 zero bytes) | `whombat-link-gateway v1 key id` | 8 |
| request key | `C ‖ N` (32 bytes) | `whombat-link-gateway v1 daemon to phone` | 32 |
| reply key | `C ‖ N` (32 bytes) | `whombat-link-gateway v1 phone to daemon` | 32 |

Each box is AES-256-GCM with a 12-byte all-zero nonce and a 16-byte tag appended to the ciphertext; `box` is the
base64 of ciphertext and tag. The additional data binds the box to its exchange and its direction:

```text
request: whombat-link-gateway v1 request <key_id> <challenge> <nonce>
reply:   whombat-link-gateway v1 response <key_id> <challenge> <nonce>
```

(single spaces, the hex exactly as sent). Why this holds:

- **Every key seals one message.** A key depends on the Pixel's challenge and the daemon's nonce, both fresh, so the
  fixed GCM nonce never repeats under one key: that needs both sides to repeat 128 random bits.
- **Replay.** A replayed request names a challenge the Pixel already dropped (`stale_challenge`). An old reply
  doesn't open with the keys of the daemon's new nonce.
- **Reflection.** The two directions use different keys and different additional data, so a request sent back as a
  reply, or a reply as a request, doesn't open.
- **No clock.** Freshness comes from the challenge and the nonce; neither side reads the time of day. The Pixel's
  30 s for a challenge is its own monotonic clock.

The vectors in `testdata/vectors.json` (section 6) fix all of this byte for byte.

### 2.5 Errors

An error is plain JSON, never sealed, `{"v": 1, "error": "<code>"}`, with `retry_after_s` (1–3600) on
`slow_down` only. Anyone on the USB link could send one. An error never proves the phone's identity
or authorizes a change. The daemon reports it and respects the retry delay. During backup an error
reply to a status request ends backup immediately. Only a transport failure can get the retry in §2.9.

| HTTP | `error` | When |
|---|---|---|
| 400 | `bad_request` | Not a valid request: bad JSON, a field missing or out of range, another method or path. |
| 400 | `unsupported_version` | `v` isn't a version the Pixel speaks. |
| 403 | `not_enabled` | *Whombat over USB* is off or `pair` has no current offer. |
| 403 | `unknown_key` | The Pixel has no pairing with this `key_id` (a typo, an old code, a new code made on the Pixel). |
| 409 | `stale_challenge` | The challenge is unknown, used or older than 30 s. Get a new one. |
| 401 | `bad_box` | The request didn't open. |
| 429 | `slow_down` | Over 20 challenges in 10 s, or 5 `bad_box` in a row (then for 60 s; a box that opens resets it). |

### 2.6 Requests and replies inside the boxes

A request is one of four. The reply carries the same `op`, or `error` (an op the Pixel doesn't run, a body it
can't read).

| Request | Reply | Changes anything? |
|---|---|---|
| `{"op": "status"}` | `{"op": "status", "report": Report}` | No. |
| `{"op": "guard", "hold_s": 0–900}` | `{"op": "guard", "guard": {"held": bool, "remaining_s": 0–900}}` | Sets the failover guard (2.9); `0` releases it. |
| `{"op": "action", "action": Action}` | `{"op": "action", "result": {"outcome": …, "id"?: hex16}}` | Starts one action (2.8). |
| `{"op": "unpair"}` | `{"op": "unpair", "done": true}` | The Pixel forgets the pairing after this reply and turns *Whombat over USB* off. |
| anything else | `{"op": "error", "error": "unsupported_op" \| "bad_request"}` | No. |

An exchange runs at most once, because its challenge works once. When a reply is lost, the daemon doesn't repeat an
action: it reads `last_action` in the next status.

### 2.7 The report

```json
{
  "protocol": 1,
  "uptime_s": 86400,
  "device": {"model": "Pixel 9 Pro XL", "android": "17", "patch": "2026-12-05", "system_update": "up_to_date"},
  "gateway": {"version": "0.19.0", "update": "up_to_date", "root": true},
  "battery": {"percent": 79, "charge": "paused", "plugged": "usb", "temp_deci_c": 264, "health": "good",
              "cycles": 312, "care": "on", "care_limit_percent": 80},
  "memory": {"total_mb": 15872, "available_mb": 6210},
  "storage": {"total_mb": 244140, "free_mb": 181003},
  "radio": {"service": "in", "operator": "Example Mobile", "rat": "nr_nsa", "level": 3, "rsrp": -98, "rsrq": -11, "sinr": 9,
            "roaming": false, "mobile_data": true},
  "tether": {"usb": "on", "upstream": "wifi"},
  "link": {"server": "connected", "calls": "ready", "sms": "ready", "audio": "ready", "line": "idle"},
  "switches": {"silent": "applied", "reduce_wakes": "applied", "mute_media": "off"},
  "guard": {"held": false, "remaining_s": 0},
  "last_action": {"id": "0f1e2d3c4b5a6978", "action": "update_check", "state": "done", "outcome": "up_to_date",
                  "age_s": 40}
}
```

Every field is required except those marked optional. The Pixel clamps a reading to its range, or leaves an optional
field out when it can't read it.

| Field | Values |
|---|---|
| `protocol` | `1` |
| `uptime_s` | Seconds since the Pixel started (`elapsedRealtime`), 0–2147483647. A smaller value than before means it restarted. |
| `device.model` | The model's marketing name, 1–40 characters of ASCII letters, digits, space and `-._()+`. |
| `device.android` | Android's release, `17`, `17.1` or `17.1.2`. |
| `device.patch` | The security patch level, `YYYY-MM-DD`. |
| `device.system_update` | `up_to_date`, `available`, `downloading`, `ready_to_install`, `unknown`. Whombat never installs one. |
| `gateway.version` | Link Gateway's version, as in Link: `0.19.0`, optional `-suffix` of 1–8 lowercase letters and digits. |
| `gateway.update` | `up_to_date`, `update_waiting` (downloaded, installs when idle), `update_installing`, `unknown`. |
| `gateway.root` | Whether the calls helper runs. Battery care and mobile reconnect use it. USB and device settings have separate helpers. |
| `battery.percent` | 0–100. |
| `battery.charge` | `charging`, `full`, `paused` (held at the care limit), `unplugged`, `unknown`. |
| `battery.plugged` | `usb`, `ac`, `wireless`, `dock`, `none`, `unknown`. |
| `battery.temp_deci_c` | Tenths of a degree Celsius, −500–1000. |
| `battery.health` | `good`, `overheat`, `dead`, `over_voltage`, `cold`, `failure`, `unknown`. |
| `battery.cycles` | Optional. Charge cycles, 0–100000. |
| `battery.care` | `on` (charging stops at the limit), `off`, `unavailable`. |
| `battery.care_limit_percent` | Only while `care` is `on`: 60–95 in steps of 5. |
| `memory.total_mb`, `.available_mb` | RAM in MiB, 0–1048576; available ≤ total. |
| `storage.total_mb`, `.free_mb` | Internal storage in MiB, 0–16777216; free ≤ total. |
| `radio.service` | `in`, `out`, `emergency`, `off`, `unknown`. Registered on the network is `in`. |
| `radio.operator` | Optional. The network's display name, 1–32 printable characters (no control characters, `<`, `>`, `&`). |
| `radio.rat` | `nr`, `nr_nsa`, `lte`, `umts`, `gsm`, `none`, `unknown`. |
| `radio.level` | Android's bars, 0–4. |
| `radio.rsrp`, `.rsrq`, `.sinr` | Optional, 4G and 5G only: dBm −156…−31, dB −43…20, dB −23…40. |
| `radio.roaming` | Whether the SIM roams. |
| `radio.mobile_data` | Whether Android's mobile data switch is on. |
| `tether.usb` | `on`, `off`, `failed`, `unknown`. Over USB the daemon normally sees `on`. |
| `tether.upstream` | What the USB tethering really goes out through now: `cellular`, `wifi`, `none`, `unknown`. |
| `link.server` | Link Gateway's own pairing with Link: `connected`, `offline`, `unpaired`, `unknown`. |
| `link.calls`, `link.sms` | `ready`, `not_ready`, `off`, `unknown`. |
| `link.audio` | `ready`, `needs_permission`, `unknown`. |
| `link.line` | `idle`, `ringing`, `call`, `texting` (a text being sent), `unknown`. |
| `switches.silent`, `.reduce_wakes`, `.mute_media` | Link's three device switches: `off`, `applied`, `pending`, `changed` (changed on the Pixel by hand), `unavailable`. |
| `guard` | As the guard reply: `held`, `remaining_s` 0–900. |
| `last_action` | Optional, the running or last action: `id` (16 hex), `action` (2.8), `state` `running`, `done`, `failed`; `outcome` optional (2.8); `age_s` since it started, 0–2147483647. |

**Never in a report, a reply or an error:** a phone number, a text, a call or contact, the IMEI, IMSI, ICCID, serial
number, cell or location, an IP or MAC address, a Wi-Fi name, a Link token, the pairing secret, or free text from
Android. Only the fixed values above.

### 2.8 Actions

An action is one of these, nothing else. The Pixel checks its own safety rules first, answers at once, then does the
work; the outcome appears in `last_action`.

| `action` | Body | What the Pixel does | While the guard is held |
|---|---|---|---|
| `gateway_restart` | — | Restarts the Gateway's call side, as Link's `restart` (Gateway recovery). | Allowed |
| `phone_reboot` | — | Restarts the Pixel 2 s after answering. | Refused |
| `update_check` | — | Checks for a Gateway update now and reads Android's update state again. Never installs Android updates. | Allowed |
| `charge_limit` | `"care": bool`, `"limit_percent": 60–95 step 5` (only and required with `care: true`) | Battery care, as Link's. | Allowed |
| `switches` | at least one of `"silent"`, `"reduce_wakes"`, `"mute_media"`: bool | Link's device switches, with the same restore rules. | Allowed |
| `mobile_reconnect` | — | Airplane mode on for about 3 s and off again, so the SIM registers afresh (Link's `reconnect`). | Refused |
| `tether_repair` | — | USB tethering off and on again. The USB link drops for a few seconds; the daemon reconnects. | Refused |

Example: `{"op": "action", "action": {"action": "charge_limit", "care": true, "limit_percent": 80}}`.

The immediate `outcome`:

| `outcome` | Meaning |
|---|---|
| `accepted` | Started; `id` (16 hex) names it in `last_action`. |
| `busy_call` | The line isn't idle (`link.line` not `idle`). **Every action is idle-only.** |
| `busy_guard` | The guard is held and the action would cut mobile data. |
| `busy_action` | Another action still runs. |
| `unsupported` | This Pixel or Gateway can't do it (a debug build's update check, no battery-care nodes). |
| `no_root` | It needs the root helper and that doesn't run. |
| `failed` | Something else stopped it before it started. |

`last_action.outcome`, when it ended: `done`, `failed`, `no_root`, `unsupported`, and for `update_check` also
`up_to_date`, `update_waiting`, `update_installing`.

**Two sides, last change wins.** Link also sets battery care and the device switches. The Gateway keeps the newest
change from either side; a value Link repeats unchanged in its next poll isn't a change.

### 2.9 The failover guard

While the box's internet goes out through the Pixel, the daemon holds the guard: `{"op": "guard", "hold_s": 180}`
every 60 s, and `hold_s: 0` when the box is back on its own connection. The Pixel keeps it in memory by its monotonic
clock (a restart drops it), at most 900 s. While it is held the Pixel:

- refuses `phone_reboot`, `mobile_reconnect` and `tether_repair` (`busy_guard`),
- answers Link's `reconnect` command `busy`, and
- puts off anything it would do by itself that cuts mobile data or the USB link (airplane mode, a radio restart, its
  own reboots) until the guard ends.

The daemon releases the guard itself before it repairs the tethering. The daemon takes the backup route down before the guard or its own lease expires.
If a status request times out or cannot reach the phone during backup, the daemon retries once immediately
while the previous report is fresh and the guard and lease have time to spare. A second miss, a rejected
or invalid reply, a reboot, a lost guard or a move away from mobile data ends backup.
Only an authenticated, recent report of a cellular tether and a successful bound internet probe qualify the phone.
A phone sharing Wi-Fi stays in standby with readiness `checking`.

### 2.10 What the Pixel must do besides

- Keep USB tethering on while *Whombat over USB* is on and a USB host is connected, after a restart too (the root
  helper does it), so either side can restart and the link comes back by itself.
- Run the listener before the first unlock (direct boot), so a restart in the night doesn't need a person.
- Show “Connected to Whombat” and when it last saw a good exchange, and a way to turn it off.
- Keep *Whombat over USB* independent of Link: the Link pairing, its token and its commands don't depend on it, and
  turning it off changes nothing for Link.

## 3. The daemon's control socket

### 3.1 The socket

`/run/whombat-link-gateway/control.sock`, a Unix stream socket, HTTP/1.1. The root-owned folder is `0755` so backup jobs can see the metered marker. The socket is
`0660`, group of the Whombat server; the daemon also checks the caller's `SO_PEERCRED` and answers only the server's
user. Only the server uses it (Dusty reaches it only through the server's tools, keys and approvals).

Every call is `POST /v1/<op>` with a JSON body of at most 4096 bytes, and all operations except `pair` carry `secret`, the
pairing code's normal form, 32 lowercase hex characters. The daemon keeps the pairing secret only in memory, in a lease, and
never writes it, logs it or returns it. Replies are JSON, at most 65536 bytes. Request bodies are decoded strictly
(unknown fields are `400 bad_request`).

| Op | Body | Reply | Look only? |
|---|---|---|---|
| `pair` | `public_key` only, before any lease | `{"wrapped":"…"}` | No |
| `provision` | `secret`, `ttl_s`? | `{"lease": Lease, "phone": Phone}` | No |
| `renew` | `secret`, `ttl_s`? | `{"lease": Lease}` | No |
| `forget` | `secret`, `unpair`? | `{"lease": {"state": "none"}, "unpair": "done" \| "unreachable" \| "refused" \| "skipped"}` | No |
| `status` | `secret` | `Status` | **Yes** |
| `action` | `secret`, `action` | `{"result": {"outcome": …, "id"?}}` | No |
| `adb` | `secret`, `action` (one word, §3.6) | `{"adb": Adb}` | No |
| `settings` | `secret`, `failover` | `{"failover": Failover}` | No |

`status` never changes anything: it may read a fresh report from the Pixel, nothing else. It is what Dusty's looks
use; the other ops are changes.

### 3.2 Shapes

```json
{"secret": "3f9a0c47b2e81d65a4c39e07d1f2b856", "ttl_s": 600}
```

- **`Lease`**: `{"state": "active", "expires_in_s": 0–900}` or `{"state": "none"}`.
- **`Phone`**: `{"state": …, "age_s"?: n, "report"?: Report}`. `state`:
  `ready` (the last exchange opened; `report` and `age_s`, seconds since it was read, are present then and only then),
  `no_lease` (no active lease for this secret, so the daemon doesn't talk to the Pixel),
  `absent` (no USB phone, or its USB network has no address yet),
  `unreachable` (the USB network is up but no valid answer),
  `not_enabled`, `wrong_key` (the Pixel said `unknown_key` or `bad_box`), `slow_down`.
- **`Status`**:

```json
{
  "v": 1,
  "lease": {"state": "active", "expires_in_s": 512},
  "usb": {"state": "ready", "speed_mbps": 5000},
  "phone": {"state": "ready", "age_s": 4, "report": {"protocol": 1, "...": "the report of 2.7"}},
  "failover": {
    "enabled": true, "state": "standby", "readiness": "ready",
    "primary": "up", "backup": "up", "since_s": 7200,
    "budget_mb": 2048, "used_mb": 84, "month": "2026-12",
    "last_outage": {"duration_s": 1380, "used_mb": 84, "ended_s_ago": 3600}
  }
}
```

- **`usb.state`**: `absent` (no USB network interface from a phone), `waiting` (the interface is there without an
  address yet), `ready`. `speed_mbps` is optional (the USB link's speed, 1–1000000).
- **`failover`** is the daemon's own, persisted (non-secret) and running without the server or Dusty:
  - `enabled` and `budget_mb` (a monthly limit in MiB, 1–1000000, or `null` for none) are the settings.
  - `state`: `off` (not enabled), `standby` (on the box's own connection), `active` (going out through the Pixel).
  - `readiness`, whether a switch would work now: `ready`, `disabled`, `no_phone` (no USB phone), `no_mobile_data`
    (the Pixel's mobile data is off), `no_service` (the Pixel isn't on a mobile network), `budget_spent`, `checking`
    (not known yet, such as just after a start or without a report).
  - `primary` and `backup`: `up`, `down`, `unknown` (the last check through each path).
  - `since_s`: seconds in the current `state`, by the daemon's monotonic clock.
  - `used_mb` and `month` (`YYYY-MM`, UTC): data sent and received through the Pixel this calendar month.
  - `last_outage`, optional: the last time on the backup that ended: how long, how much, how long ago.
  - When `used_mb` reaches `budget_mb`, the daemon leaves the backup and doesn't use it again until the next month
    or a higher budget (`readiness: budget_spent`).
- **`settings`** body: `{"secret": "…", "failover": {"enabled": true, "budget_mb": 2048}}`, both fields required.
  The daemon saves them before it answers (default before the first save: `enabled: false`, `budget_mb: null`).
- **`action`** body: `{"secret": "…", "action": Action}` with `Action` as in 2.8.

### 3.3 The lease

The lease is how the server says “this connection is active”. Without one the daemon doesn't talk to the Pixel, so a
connection removed in Whombat, or a server that stopped, stops the Pixel management within one lease.

- `provision` makes or replaces the lease with this secret for `ttl_s` (60–900, default 600), then reads a report
  (one exchange) and answers the Pixel's state. It always keeps the lease, also when the Pixel is absent or says the
  key is wrong, so a box that restarts while the Pixel restarts is fine once the Pixel is back. The server shows the
  pairing as done only after a `ready`.
- `renew` extends an active lease with the same secret to `ttl_s` from now, without contacting the Pixel. The server
  renews every 120 s from the active connection (`LINK_GATEWAY_LEASE.renewEveryS`), whatever Dusty does. A daemon that
  restarted has no lease: `renew` is then `409 no_lease`, and the server calls `provision`.
- `forget` ends this secret's lease, and answers the same when there is none (a lease for another secret stays until
  it expires). With `unpair: true` it first asks the Pixel to forget the pairing with the given secret: `done`,
  `unreachable`, `refused` (the Pixel said `not_enabled`, `unknown_key` or `bad_box`), or `skipped` when not asked.
- A call whose `secret` isn't the lease's sees no lease: `status` shows `lease.state: none` and `phone.state:
  no_lease`; `renew`, `settings`, `adb` and `action` are `409 no_lease`.

### 3.4 Errors

`{"error": "<code>"}`, and `retry_after_s` (1–3600) with `slow_down`.

| HTTP | `error` | When |
|---|---|---|
| 400 | `bad_request` | Not valid JSON or not the op's shape. |
| 404 | `not_found` | Another path. |
| 405 | `method_not_allowed` | Not `POST`. |
| 413 | `too_large` | Body over 4096 bytes. |
| 409 | `no_lease` | `renew`, `settings`, `adb` or `action` without an active lease for this secret. |
| 409 | `not_enabled` | `pair` needs approval on the Pixel. For `action`, the Pixel has *Whombat over USB* off. |
| 409 | `wrong_key` | `action`: the Pixel said `unknown_key` or `bad_box`. |
| 429 | `slow_down` | `action`: the Pixel asked to slow down. |
| 503 | `phone_unreachable` | `pair` or `action`: no USB phone, or no valid answer in time. |
| 503 | `unavailable` | The daemon couldn't do its own part (`settings` couldn't be saved). |

### 3.5 Deadlines

The server waits 9 s for `pair`, 2 s for `renew`, `forget` without `unpair`, and `settings`; 8 s for `provision`, `status`,
`action` and `forget` with `unpair`. The daemon reads a fresh report for `status` when its last one is over 15 s
old, and every 30 s while a lease is active; it never runs more than one exchange per call.

### 3.6 Owner-only USB debugging

The server waits 12 seconds for `adb`. It accepts a single fixed action. No other arguments are allowed.
An active lease is required. `status` may include the same `adb` snapshot for that lease. Reading it
never contacts Android over ADB. Ordinary Gateway pairing and mobile backup work without debugging.

| Action | Effect |
|---|---|
| `enable` | With a fresh authenticated report, create a local RSA host key for that pairing and remember a hash of the attached phone’s USB serial. |
| `check` | Ask Android to authorize that key if needed, then check Gateway and the modems. |
| `start` | Check again and open Gateway with its launcher intent if installed, stopped and idle. |
| `disable` | Cancel access and remove the local key. Forgetting the connection also removes its key. |
| `open` | Allow one root connection on `/run/whombat-link-gateway/adb.sock` for 60 seconds. The computer uses its own Android authorization. |
| `browser` | Allow one connection within 15 seconds by the server UID to `/run/whombat-link-gateway/browser.sock`. Android authenticates the browser independently. |
| `recovery_on` | Allow automatic attempts to open a stopped Gateway with the checks key for this pairing. |
| `recovery_off` | Stop automatic recovery. Leave the checks key and manual checks available. |
| `close` | Cancel waiting or connected access immediately. |

`Adb` contains `enabled`, `state` (off, unknown, absent, unauthorized, ready, busy or unavailable),
`session` (closed, waiting or connected) and `remaining_s` (0–600). The optional `fingerprint` is Android’s
display of the local public key. Optional `version`, `running` and `idle` come from the last check for
at most a minute. A missing fact is unknown. A launch may return `result` of started, already_running,
not_idle, not_installed, blocked or unconfirmed. Only observation of the service confirms a start.

When present, `recovery` contains `enabled`, `state` (watching, checking, starting, verifying, recovered,
attention or paused), `attempts` and optionally `last_attempt_s` (seconds ago). The optional `diagnostics`
contains `complete` plus the available facts in `gateway`, `boot`, `update`, `network`, `system`, `hardware`
and `recovery`. See `LinkGatewayDiagnostics` in `packages/core/src/domain/link-gateway-diagnostics.ts` for
units, limits and allowed values. Partial readings omit unknown values. In particular `user_unlocked`
describes availability of user storage since boot, while `keyguard_locked` describes the screen now.
No Android dump, terminal output, subscriber identity, network name or app inventory is part of a check.

From the first minute until ten minutes after a successful check, the daemon may return the same
diagnostics inside `last_check` with `age_s` (60–599). The state is `unknown`, with no live version,
running or idle fields. Only the owner’s dashboard displays this copy. It cannot authorize an action,
confirm readiness or add a new history sample. The next check replaces it.

Automatic recovery starts off. It needs a fresh authenticated report and Android’s approval of the
box’s key before the owner can enable it. After three minutes of silence the box checks Android
and only opens a stopped Gateway if every modem is idle. An unplugged phone or busy line waits two
minutes without counting an attempt. A failed attempt delays the next by five minutes times the
attempt count. After three attempts, a lost approval or an unconfirmed launch it needs attention.
The count resets after 30 healthy minutes. Recovery waits ten minutes after disruptive maintenance.
It checks calls, texts and audio for up to three minutes after opening Gateway and five minutes
after detecting a phone restart. An intentionally disabled call or text service may remain off.

The worker accepts a root connection on a private Unix socket, sends the 64-byte lowercase hex device
hash, then relays Android USB frames. The daemon checks the hash against the phone previously seen on
the authenticated USB network. The hash selects the device. Android authorization remains mandatory.
For a full session the daemon acknowledges the local helper with byte 1 and relays the computer’s frames.
It never uses its own key in that stream. The window closes on first connection. The session ends within
ten minutes or at the current lease deadline. It also ends on disconnection, a reported busy line,
pairing refusal, forget, daemon shutdown or activation of mobile backup.

### 3.7 Browser session

The owner’s browser generates 32 random bytes, encodes them as 64 lowercase hex characters and keeps
that token in memory. It sends `things.action` with `action: "adb_browser"`, the current `pixelPairing`
stamp and a `target` of SHA-256 over the UTF-8 token, encoded in lowercase hex. The server checks
the owner and the paired connection, asks the daemon for `browser` and connects immediately. It waits
for the same one-byte acknowledgment as the computer path. The browser has 30 seconds to open a
console stream on that connection with `sessionId` equal to `pixel-` followed by the digest, and the token.
The server verifies the token and rechecks the owner, live session, pairing and lease before passing
bytes. It requires a committed request record and an idle line with no backup in use. When Gateway
is silent, an Android check under a minute old must show it installed, stopped and idle. The daemon
also checks the selected phone and line again before granting access. The ticket
works once. Console messages carry chunks of the Android byte stream, each prefixed by a four-byte
big-endian length. Frame boundaries carry no Android meaning. Close, expiry and cancellation end the
transport. Keep the token, stream data and keys out of history and logs.

## 4. Names to rely on

**TypeScript**, `packages/core/src/domain/link-gateway.ts`:

- Constants: `LINK_GATEWAY_PROTOCOL_VERSION`, `LINK_GATEWAY_USB_PORT`, `LINK_GATEWAY_PHONE_PATHS`,
  `LINK_GATEWAY_CONTROL_SOCKET`, `LINK_GATEWAY_CONTROL_OPS`, `LINK_GATEWAY_CONTROL_PATHS`, `LINK_GATEWAY_LOOK_OPS`,
  `LINK_GATEWAY_LEASE`, `LINK_GATEWAY_GUARD`, `LINK_GATEWAY_REPORT`, `LINK_GATEWAY_LIMITS`,
  `LINK_GATEWAY_CONTROL_DEADLINES_MS`, `LINK_GATEWAY_ACTIONS`, `LINK_GATEWAY_ACTION_RULES`, `LINK_GATEWAY_OUTCOMES`,
  `LINK_GATEWAY_PHONE_ERROR_STATUS`, `LINK_GATEWAY_CONTROL_ERROR_STATUS`, and the lists of every enum
  (`LINK_GATEWAY_RATS`, `LINK_GATEWAY_READINESS`, …).
- The code: `normalizeLinkGatewayPairingCode`, `formatLinkGatewayPairingCode`, `LinkGatewayPairingCode` (what the
  owner types, read as the normal form), `LinkGatewaySecret` (the normal form).
- The phone protocol: `LinkGatewayChallengeRequest`, `LinkGatewayChallengeReply`, `LinkGatewayExchangeRequest`,
  `LinkGatewayExchangeReply`, `LinkGatewayPhoneError`, `LinkGatewayPhoneRequest`, `LinkGatewayPhoneReply`,
  `linkGatewayPhoneReplyFor(op)`, `LinkGatewayAction`, `LinkGatewayActionResult`, `LinkGatewayGuardState`,
  `LinkGatewayReport`. These read strictly.
- The control socket: `LINK_GATEWAY_CONTROL_REQUESTS[op]` (strict) and `LINK_GATEWAY_CONTROL_REPLIES[op]` (unknown
  fields dropped), with the types `LinkGatewayControlRequest<Op>` and `LinkGatewayControlReply<Op>`;
  `LinkGatewayStatus`, `LinkGatewayLease`, `LinkGatewayPhone`, `LinkGatewayReportView`, `LinkGatewayFailover`,
  `LinkGatewayFailoverSettings`, `LinkGatewayControlError`.

**Go**, `github.com/CybexBV/whombat/appliance/network/linkgateway/peer`:

- `Port`, `ProtocolVersion`, `PathChallenge`, `PathExchange`, the `Max…` sizes, `MaxGuardS`, `DefaultTimeout`,
  `MaxTimeout`.
- `Secret` with `ParseCode`, `Secret.Hex`, `Secret.Code`, `Secret.KeyID`, and for the boxes `Exchange`, `ToPhone`,
  `ToDaemon`, `Secret.Key`, `Secret.AdditionalData`, `Secret.Seal`, `Secret.Open` (`ErrNotOpened`).
- `Link` (interface, local and peer address), `NewClient`, `Client.Status`, `Client.Guard`, `Client.Action`,
  `Client.Unpair`, `Client.Close`.
- The messages `Report`, `Action`, `ActionResult`, `GuardState`, `LastAction`, the envelopes, their `Validate`
  methods, the `Action…` and `Outcome…` names and `CutsMobileData`.
- Errors: `PhoneError` (the Pixel's own code; `errors.Is` matches it to `ErrNotEnabled`, `ErrUnknownKey`, `ErrBadBox`,
  `ErrStaleChallenge`, `ErrSlowDown` or `ErrRefused`), `ErrBadReply`, `ErrUnreachable`, and `StateOf(err)`, the
  control socket's `phone.state` for an error.
- `peer/peertest`: `Phone` (`NewPhone`), the Pixel's side with its rules, and `SampleReport` for tests.

## 5. Choices

| Choice | Why |
|---|---|
| The Pixel makes the secret and shares it once over USB after approval. | The owner chooses the attached computer. Only the server can open its encrypted reply. |
| 128 bits, no check digit. | Enough against guessing; a typo shows as `unknown_key` without contacting anything but the Pixel. |
| A challenge from the Pixel and a nonce from the daemon in every key. | Replay and nonce reuse need both sides to repeat; no counters to keep across restarts, no clock. |
| AES-GCM boxes over plain HTTP, no TLS. | Two parties and one shared secret: TLS would add certificates to pin and nothing the boxes don't give. |
| The daemon holds the secret only in a lease the server renews. | Removing the connection stops management. The optional Android host key is separate and cannot authenticate Gateway requests. |
| Every action is idle-only and runs after the answer. | A call is never cut, and a slow action never holds the socket; the next report says how it went. |
| Failover settings are the daemon's own and persisted. | The backup must work while the server or Dusty is down. |
| The Pixel answers in the version the request names. | One fixed vocabulary per version: a reply is valid or it isn't. |

## 6. Vectors and examples

`appliance/network/linkgateway/peer/testdata/`:

- `vectors.json`: codes that parse (and to what) and codes that don't; for a fixed secret, challenge and nonce the
  `key_id`, both keys, both additional data strings, a request and a reply box; and boxes that must not open (wrong
  secret, reflected, another challenge, another nonce, a flipped bit).
- `phone-messages.json`: valid and invalid phone-side messages (challenge, exchange, errors, every request and reply
  kind, a full report).
- `control-messages.json`: valid and invalid bodies and replies of the control socket, per op.

The Go tests check all three against the Go code; the core tests check the two message files against the Zod
schemas, so both sides read the same examples. An Android test should open `vectors.json` the same way.

## 7. Versions

`v` in every envelope and `protocol` in the report are `1`. A change that a v1 side can't read is v2: the daemon asks
in the version it speaks and the Pixel answers in that version or with `unsupported_version`. The server and the
daemon can be one release apart (the runtime and the box's image update separately), so on the control socket a
newer daemon may add an optional field to a reply (the server drops it); a new value in a list, or a new required
field, is v2 there too.
