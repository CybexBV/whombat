# Third-party notices and protocol credits (`motionblinds`)

## Maker documentation followed

- **Coulisse B.V. — MOTION WLAN Integration Protocol** (local UDP JSON API for Motion Blinds Wi-Fi bridges and
  compatible Connector / Brel Home / Dooya-based Wi-Fi bridges and motors: unicast and multicast commands on UDP port
  `32100`, multicast `Report` and `Heartbeat` packets on `238.0.0.18:32101`, `AccessToken` generation with
  AES-128-ECB over the gateway's session `token` using the 16-character app key, and documented `BlindType`,
  `deviceType`, `operation`, `wirelessMode`, `voltageMode`, battery centivolt, and dual-motor `_T`/`_B` fields).

## References consulted for real-world quirks (no code copied)

- Public documentation for Home Assistant's `motion_blinds` integration and community protocol notes were consulted
  only for hardware/firmware quirks (hyphenated 16-character app keys, sticky `operation` field in status replies,
  string-encoded numbers on some bridge firmwares, `currentAngle` sent on non-tilting blinds, and battery voltage
  cell thresholds). All TypeScript code in this folder was written from scratch for Whombat House.

## Test fixtures

- No Home Assistant or third-party test fixtures were reused. All recorded UDP payloads in `*.test.ts` were written
  from the documented Coulisse protocol using RFC 5737 example addresses (`192.0.2.0/24`, `198.51.100.0/24`) and
  locally administered example MAC addresses.

## Libraries added

- None. UDP communication and AES-128-ECB `AccessToken` encryption use Node's built-in `node:dgram` and `node:crypto`.
