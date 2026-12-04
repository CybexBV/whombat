# Third-party libraries and documentation credits (`zigbee`)

## Libraries added

- **`zigbee-herdsman`** (`11.3.0`, pinned exactly, MIT, <https://github.com/Koenkk/zigbee-herdsman>): Zigbee
  coordinator protocol adapters (Silicon Labs EmberZNet, Texas Instruments Z-Stack, dresden elektronik deCONZ), network
  management, and ZCL/ZDO stack. Pinned because the door-command guard relies on its adapters' internals.
  - **`zigbee-on-host` override** (`apps/house/stubs/zigbee-on-host/`, MIT, our own code): replaces the upstream
    `zigbee-on-host` (GPL-3.0-or-later) package through `pnpm-workspace.yaml` `overrides` so no GPL-3.0 code enters
    the dependency tree. Implements only `aes128CcmStar` on Node’s built-in `node:crypto` (`aes-128-ccm` / `aes-128-ecb`)
    for Zigbee Green Power payloads and stubs the unused `zoh` adapter exports.
  - **`@serialport/bindings-cpp` override** (`apps/house/stubs/serialport-bindings-cpp/`, MIT, our own code):
    zigbee-herdsman imports the real package at start, and it loads a prebuilt native addon. The stand-in keeps that
    addon out of the install and the process: its `autoDetect()` returns a binding whose `open` and `list` refuse,
    because Whombat opens every USB stick as `tcp://` loopback through `ctx.serialBridge`.
  - Transitive dependency **`@serialport/stream`** (`13.0.0`, MIT): loaded by herdsman's transport, never used to open
    a port.
- **`zigbee-herdsman-converters`** (`^26.139.0`, MIT, <https://github.com/Koenkk/zigbee-herdsman-converters>): device
  definitions, `exposes`, and `fromZigbee`/`toZigbee` cluster converters.

## Specifications and hardware documentation followed

- **Open Zigbee Coordinator Backup Format v1** (`zigpy/open-coordinator-backup`,
  <https://github.com/zigpy/open-coordinator-backup>) and Home Assistant ZHA’s JSON backup field schema: parsed from
  scratch (no zigpy code copied) for stick migration without re-pairing.
- **Zigbee Cluster Library & Green Power Specifications (Connectivity Standards Alliance)**: ZCL On/Off, Level Control,
  Color Control, Window Covering (including 0 = open / 100 = closed lift and tilt percentage convention), Thermostat,
  Door Lock, IAS Zone, Electrical Measurement, Metering, and Green Power CCM* encryption.
- **Coordinator serial wire protocols** used in TCP probes and recorded-frame loopback tests:
  - Texas Instruments Z-Stack Monitor and Test (ZNP) API & UNPI framing (`SYS:ping`, `SYS:osalNvRead`)
  - Silicon Labs ASH v2 (`RST`/`RSTACK`, CRC-16/CCITT-FALSE, LFSR randomisation) and EZSP framing (`version`, `networkInit`, `stackStatusHandler`, `getNetworkParameters`)
  - dresden elektronik deCONZ Serial Protocol (SLIP framing, 2’s-complement checksum, `VERSION` `0x0D`, `READ_PARAMETER` `0x0A`)
- **Coordinator USB and mDNS documentation**:
  - SMLIGHT SLZB-06 / SLZB-06M / SLZB-06P7 / SLZB-06P10 / SLZB-07 (`_slzb-06._tcp`, port `6638`, `radio_type` TXT)
  - Nabu Casa Home Assistant SkyConnect / Connect ZBT-1 / Connect ZBT-2 USB VID/PID and baud/flow-control defaults
  - ITEAD / SONOFF ZBDongle-E and ZBDongle-P USB VID/PID and serial defaults
  - dresden elektronik ConBee II / ConBee III USB VID/PID documentation
  - ZigStar / UZG-01 (`_zigstar_gw._tcp`, `_uzg-01._tcp`), XZG (`_xzg._tcp`), cod.m CZC (`_czc._tcp`), and TubesZB
    (`_tube_zb_gw._tcp`) mDNS discovery documentation
