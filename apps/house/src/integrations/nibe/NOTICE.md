# Third-party documentation and credits (Nibe)

This integration (`apps/house/src/integrations/nibe/`) was written from scratch in TypeScript by Whombat with no
third-party runtime packages. No code or per-model register tables from the LGPL `nibe` Python library were copied;
register definitions come solely from the owner’s own register export from Nibe’s software or heat pump.

## Maker and protocol documentation followed

- **NIBE Modbus 40 & NIBE ModbusManager** (NIBE AB): MODBUS40 accessory RS-485 bus protocol, CSV register export
  columns (`Title;Info;ID;Unit;Size;Factor;Min;Max;Default;Mode`), integer sizing (`s8`…`u32`), scaling factor division,
  register `48852` Word Swap (`1` factory default = `0x6A` low word first; `0` = `0x6A` high word first; `0x68` and
  `0x6B` always low word first), and disconnected sensor sentinels (`0x80`, `0xFF`, `0x8000`, `0xFFFF`, `0x80000000`,
  `0xFFFFFFFF`).
- **NIBE S-series / SMO S40 Installer Manual, Menu 7.5.9 (Modbus TCP/IP)** (NIBE AB): TCP port 502, `MODBUS_INPUT_REGISTER`
  (FC04) and `MODBUS_HOLDING_REGISTER` (FC03/FC06/FC16) tables, tab-separated USB register export with numeric variable
  sizes (`1`=s8, `2`=s16, `3`=s32, `4`=u8, `5`=u16, `6`=u32), and 32-bit word ordering (low word first on reads, high
  word first on writes).
- **Modbus Application Protocol Specification v1.1b3** (Modbus Organization): MBAP framing, function codes FC01–FC06,
  FC16, FC43/14 (Read Device Identification) and exception codes 1–11.
- **ESPHome `nibegw` component & classic NibeGW gateway documentation**: UDP port layout (listen/target port 9999, read
  port 9999, write port 10000), `0x5C 0x00 0x20` MODBUS40 frames (`0x68` data block, `0x6A` read reply, `0x6C` write
  reply, `0x6D` product info), `0xC0 0x69` / `0xC0 0x6B` host requests, wire-length `0x5C 0x5C` byte-stuffing,
  `0x5C` → `0xC5` XOR checksum substitution, and trailing `0x06` (ACK) / `0x15` (NAK) bytes appended by ESPHome NibeGW
  v3.2.0+.

## Test fixtures

All export fixtures, UDP NibeGW datagrams and Modbus TCP frames in `*.test.ts` were fabricated from the documented
formats above using RFC 5737 example IP ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`). No Home Assistant
test fixtures, LGPL register tables or real-device captures were reused.
