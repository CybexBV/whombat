# Third-party notices and protocol credits (`motionblinds`)

## Maker documentation followed

- **Coulisse B.V. — MOTION WLAN Integration Protocol** (local UDP JSON API for Motion Blinds Wi-Fi bridges and
  compatible Connector / Brel Home / Dooya-based Wi-Fi bridges and motors: unicast and multicast commands on UDP port
  `32100`, multicast `Report` and `Heartbeat` packets on `238.0.0.18:32101`, `AccessToken` generation with
  AES-128-ECB over the gateway's session `token` using the 16-character app key, and documented `BlindType`,
  `deviceType`, `operation`, `wirelessMode`, `voltageMode`, battery centivolt, and TDBU `_T`/`_B` fields).

## Open-source references consulted for behavior and hardware quirks (no code copied)

- **`motionblinds` Python library** (`starkillerOG/motion-blinds`, MIT licence) and Home Assistant's `motion_blinds`
  integration documentation were consulted to verify real-world gateway behavior and firmware quirks:
  - multi-packet `GetDeviceList` splitting near 1 KB (~17+ blinds) and gateways that send acks to port `32101`,
  - hyphenated 16-character app keys and `AccessToken` verification via `operation: 5`,
  - tilt inversion matching the Home Assistant bridge (`100 − angle × 100 / maxAngle`), with 90° max angle on
    Shangri-La (`5`) and Double Roller (`17` / `10000002`) and 180° on other tilting blinds,
  - single-motor Double Roller (`10000002` / type `17`) vs dual-motor TDBU (`10000001` / type `9`) and TriangleBlind
    (`57`, where bottom moves only while top is closed and top moves only while bottom is open),
  - direct Wi-Fi garage gate (`22000005`, PR #71, including `operation: 3` impulse controllers),
  - extended blind types (`15` RollerTiltMotor, `21` VerticalBlindLeft, `22` WoodShutter tilt-only with
    `currentPosition`-driven slat tilt on some motors, `27` DualShade with tilt, `28` VerticalBlind,
    `29` VerticalBlindRight, `43` shutter switch, `57` TriangleBlind),
  - `wirelessMode` `0` (uni-directional) and `2` (bi-directional mechanical limits) without numeric position or tilt,
    `3` (Wi-Fi), and `4` (positions valid only when `currentState >= 3`),
  - mains-powered motors reporting `batteryLevel >= 10000` (100 V+) and lithium pack voltage curves,
  - cached pre-command `ReadDevice` positions while a blind is still moving, sticky `operation` fields, string-encoded
    numbers, and `currentAngle` sent on non-tilting blinds.

  All TypeScript code in this folder was written from scratch for Whombat House; no code was copied.

## Test fixtures

- No Home Assistant or third-party test fixtures were reused. All recorded UDP payloads in `*.test.ts` were written
  from the documented Coulisse protocol using RFC 5737 example addresses (`192.0.2.0/24`, `198.51.100.0/24`) and
  locally administered example MAC addresses.

## Libraries added

- None. UDP communication and AES-128-ECB `AccessToken` encryption use Node's built-in `node:dgram` and `node:crypto`.
