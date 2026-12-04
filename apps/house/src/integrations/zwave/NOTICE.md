# Notices — Z-Wave integration (`zwave`)

## Libraries added

- **`zwave-js`** (`^15.32.4`, MIT — <https://github.com/zwave-js/zwave-js>) and its scoped packages (`@zwave-js/cc`, `@zwave-js/core`, `@zwave-js/config`, `@zwave-js/host`, `@zwave-js/nvmedit`, `@zwave-js/serial`, `@zwave-js/shared`, `@zwave-js/testing`, `@zwave-js/waddle`).
- Transitive licence note: `@zwave-js/core` depends on `nrf-intel-hex@1.4.0` (<https://github.com/NordicSemiconductor/nrf-intel-hex>), whose `package.json` writes `"BSD"` while its included `LICENSE` file is the BSD-3-Clause License (Copyright (c) 2010–2017, Nordic Semiconductor ASA).
- Native addon note: `zwave-js` depends on `serialport@13.0.0` (which pulls `@serialport/bindings-cpp@13.0.0`). Whombat never builds `@serialport/bindings-cpp` (`allowBuilds: false`) and supplies a TCP-only `host.serial` binding built on `node:net`, so `serialport` is never called at run time.

## Specifications and documentation followed

- **Z-Wave Alliance / Silicon Labs Specifications**:
  - Z-Wave Application Command Class Specification (SDS13781): Binary Switch (0x25), Multilevel Switch (0x26), Color Switch (0x33), Window Covering (0x6A), Thermostat Mode (0x40), Thermostat Operating State (0x42), Thermostat Setpoint (0x43), Door Lock (0x62), Barrier Operator (0x66), Meter (0x32), Multilevel Sensor (0x31), Binary Sensor (0x30), Notification (0x71), Central Scene (0x5B), Battery (0x80).
  - Z-Wave Device Class Specification (SDS13782) for Generic and Specific device classes.
  - Z-Wave Security S2 (SDS13783) for 16-byte network keys, security class grants, and 5-digit DSK PIN verification.
- **Z-Wave JS Documentation** (<https://zwave-js.github.io/zwave-js/>): Driver API, `SetValueStatus` / Supervision semantics, `InclusionUserCallbacks`, and TCP serial sockets.
- **USB Controller Hardware References**:
  - Home Assistant Connect ZWA-2 hardware documentation (USB VID `0x303A` / PID `0x4001`).
  - Silicon Labs CP210x (`0x10C4:0xEA60`) and Sigma Designs / Silicon Labs UZB CDC ACM (`0x0658:0x0200`, `0x0658:0x0280`) documentation for Aeotec Z-Stick Gen5/7/10, Zooz ZST10/ZST39, and Nortek HUSBZB-1 (`0x10C4:0x8A2A`).
- **Home Assistant Z-Wave JS Documentation** (<https://www.home-assistant.io/integrations/zwave_js/>): security key field names (`s0_legacy_key`, `s2_unauthenticated_key`, `s2_authenticated_key`, `s2_access_control_key`, `lr_s2_authenticated_key`, `lr_s2_access_control_key`) and entity/device-class alignment (read for quirks only; no code or fixtures copied).
