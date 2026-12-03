# Third-party libraries and documentation credits (`zigbee`)

## Libraries added

- **`zigbee-herdsman`** (`^11.3.0`, MIT, <https://github.com/Koenkk/zigbee-herdsman>): Zigbee coordinator protocol
  adapters (Silicon Labs EmberZNet, Texas Instruments Z-Stack, dresden elektronik deCONZ), network management, and
  ZCL/ZDO stack.
  - Transitive dependency **`zigbee-on-host`** (`0.3.3`, GPL-3.0-or-later, <https://github.com/Nerivec/zigbee-on-host>):
    used by `zigbee-herdsman` for Green Power CCM* cryptography; compatible with Whombat’s AGPL-3.0-only under
    GPL-3.0 section 13.
  - Transitive dependency **`@serialport/bindings-cpp`** (`13.0.1`, MIT) and **`@serialport/stream`** (`13.0.0`, MIT):
    never built (`allowBuilds: false`) and never invoked by Whombat because all USB sticks are opened via `tcp://`
    loopback through `ctx.serialBridge`.
- **`zigbee-herdsman-converters`** (`^26.139.0`, MIT, <https://github.com/Koenkk/zigbee-herdsman-converters>): device
  definitions, `exposes`, and `fromZigbee`/`toZigbee` cluster converters.

## Specifications and hardware documentation followed

- **Open Zigbee Coordinator Backup Format v1** (`zigpy/open-coordinator-backup`,
  <https://github.com/zigpy/open-coordinator-backup>): JSON backup schema exported by Home Assistant ZHA and
  Zigbee2MQTT for stick migration without re-pairing.
- **Zigbee Cluster Library Specification (Connectivity Standards Alliance)**: ZCL On/Off, Level Control, Color Control,
  Window Covering (including 0 = open / 100 = closed lift and tilt percentage convention), Thermostat, Door Lock,
  IAS Zone, Electrical Measurement, and Metering clusters.
- **Texas Instruments Z-Stack Monitor and Test (ZNP) API & UNPI framing specification**: `SYS:ping` SREQ/SRSP frame
  structure and XOR FCS checksum (`FE len cmd0 cmd1 ... fcs`) used in the TCP probe and recorded-frame loopback tests.
- **Coordinator USB and mDNS documentation**:
  - SMLIGHT SLZB-06 / SLZB-06M / SLZB-06P7 / SLZB-06P10 / SLZB-07 (`_slzb-06._tcp`, port `6638`, `radio_type` TXT)
  - Nabu Casa Home Assistant SkyConnect / Connect ZBT-1 / Connect ZBT-2 USB VID/PID and baud/flow-control defaults
  - ITEAD / SONOFF ZBDongle-E and ZBDongle-P USB VID/PID and serial defaults
  - dresden elektronik ConBee II / ConBee III USB VID/PID documentation
  - ZigStar / UZG-01 (`_zigstar_gw._tcp`, `_uzg-01._tcp`), XZG (`_xzg._tcp`), cod.m CZC (`_czc._tcp`), and TubesZB
    (`_tube_zb_gw._tcp`) mDNS discovery documentation
