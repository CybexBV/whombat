# Matter integration notices and sources

## Libraries added

- `@matter/main` (`matter.js`, Apache-2.0) — Matter 1.4/1.6 protocol stack, pairing-code codecs (`ManualPairingCodeCodec`, `QrPairingCodeCodec`), `ServerNode`, `ControllerBehavior`, `ClientNode`, and cluster schemas (`@matter/main`, `@matter/node`, `@matter/protocol`, `@matter/types`, `@matter/model`, `@matter/general`, and pure-JS `@noble/curves`, `@noble/hashes`, `@noble/post-quantum`). No BLE package and no native addons.
- `@matter/nodejs` (`matter.js`, Apache-2.0) — Node.js environment bootstrap (`@matter/nodejs/config`) imported before `@matter/main` to turn off matter.js signal/error/exitCode traps, argv/env/config-file loading, and default filesystem/storage installation.

## Specifications and documentation followed

- Connectivity Standards Alliance (CSA) Matter Core Specification (v1.4 / v1.6.1):
  - §4.3 DNS-SD commissionable (`_matterc._udp`) and operational (`_matter._tcp`) discovery and TXT keys (`D`, `CM`, `VP`, `DT`, `DN`, `RI`).
  - §5.1 Onboarding payloads: 11-/21-digit manual pairing codes (Verhoeff check digit) and `MT:` QR payloads.
  - §6 / §8 / §11 Operational credentials (`RemoveFabric`), multi-admin Enhanced Commissioning Window, and Interaction Model subscriptions.
- Connectivity Standards Alliance (CSA) Matter Application Cluster Specification (v1.4 / v1.6.1):
  - On/Off (`0x0006`), Level Control (`0x0008`), Color Control (`0x0300`), Window Covering (`0x0102`), Thermostat (`0x0201`, `AutoMode`), Door Lock (`0x0101`, `Unbolting` / `unboltDoor`), Fan Control (`0x0202`), Occupancy Sensing (`0x0406`), Temperature Measurement (`0x0402`), Relative Humidity Measurement (`0x0405`), Illuminance Measurement (`0x0400`), Pressure Measurement (`0x0403`), Boolean State (`0x0045`), Smoke and CO Alarm (`0x005C`), Electrical Power Measurement (`0x0090`), Electrical Energy Measurement (`0x0091`), Generic Switch (`0x003B`, `momentarySwitchMultiPress`), Valve Configuration and Control (`0x0081`), Air Quality (`0x005B`), Concentration Measurements (`0x040C`–`0x042F`), Power Source (`0x002F`), Basic Information (`0x0028`), Bridged Device Basic Information (`0x0039`), and Descriptor (`0x001D`).
- Connectivity Standards Alliance (CSA) Matter Device Library Specification:
  - Device type IDs for lights, plugs, switches, covers, thermostats, door locks, fans, sensors, leak/contact/freeze/rain detectors, smoke/CO alarms, valves, air quality sensors, and bridged nodes.

## Test fixtures

All test fixtures in `matter.test.ts` are constructed from the CSA Matter specifications above using made-up device names and RFC 5737 (`192.0.2.0/24`), RFC 3849 (`2001:db8::/32`), and IPv6 ULA (`fd00::/8`) example addresses. No Home Assistant test fixtures were copied.
