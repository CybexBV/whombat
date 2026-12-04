# KNX integration notices

## Specifications followed

This integration is written in TypeScript from the published KNX Association specifications:

- **KNX Standard 03_08_01** — KNXnet/IP Overview (multicast discovery address `224.0.23.12`, port `3671`)
- **KNX Standard 03_08_02** — KNXnet/IP Core (frame headers, HPAI, DIBs `0x01`/`0x02`/`0x07`/`0x08`, Search, Extended Search, Description, Connect, Connectionstate, Disconnect)
- **KNX Standard 03_08_04** — KNXnet/IP Tunnelling (UDP tunnelling v1 with sequence counters and ACK retry; TCP tunnelling v2)
- **KNX Standard 03_08_05** — KNXnet/IP Routing (`ROUTING_INDICATION`, `ROUTING_BUSY`)
- **KNX Standard 03_06_03** — External Message Interface (cEMI `L_Data.req`, `L_Data.ind`, `L_Data.con`, APCI `GroupValue_Read`/`Response`/`Write`)
- **KNX Standard 03_07_02** — Datapoint Types (DPT 1.xxx, 3.007/3.008, 5.001/5.003/5.004/5.010, 7.600, 9.xxx, 12.001, 13.010/13.013, 14.019/14.027/14.033/14.056/14.068, 17.001/18.001, 20.102/20.105, 232.600, 251.600)
- **ETS 4/5/6 export formats** — `GroupAddress-Export` XML (`http://knx.org/xml/ga-export/01`), ETS Group Address CSV exports, and ETS `.knxproj` project XML (`<GroupAddresses>`, `<Locations>`/`<Space>`/`<Function>`, `<Topology>`/`<ComObjectInstanceRef>`)

## Libraries added

- **`fflate`** (`^0.8.3`, MIT) — pure JavaScript ZIP decompression for unencrypted `.knxproj` archives
- **`fast-xml-parser`** (`^5.12.1`, MIT) — pure JavaScript XML parser for ETS Group Address exports and `.knxproj` project XML

## Test fixtures

All binary KNXnet/IP frames, fake interface replies, ETS XML/CSV exports, and `.knxproj` archives in the test suite are
synthetic test fixtures using RFC 5737 example IPv4 addresses (`192.0.2.0/24`, `198.51.100.0/24`) and made-up room and
device names. No Home Assistant code or fixtures were copied.
