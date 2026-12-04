# Notices for the Shelly integration

This integration is written from scratch in TypeScript using Node 24 built-in APIs (`node:crypto`, `node:dgram`, `node:http`, `node:os`, `fetch`, `WebSocket`) with no added third-party npm packages and no copied Home Assistant code or fixtures.

## Documentation followed

- **Shelly Gen1 HTTP API & CoIoT v2 Technical Documentation** — Allterco Robotics / Shelly Europe Ltd.
  - Endpoints `/shelly`, `/settings`, `/status`, `/relay/{n}`, `/roller/{n}`, `/light/{n}`, `/color/{n}`, `/white/{n}`, HTTP Basic authentication, and CoIoT v2 multicast (`224.0.1.187:5683`, CoAP code `0.30`, options `3332`/`3412`/`3420`).
  - Reference: `https://shelly-api-docs.shelly.cloud/gen1/`
- **Shelly Gen2 / Gen3 / Gen4 Technical Documentation (RPC Protocol & Components)** — Shelly Europe Ltd.
  - Unauthenticated `/shelly`, HTTP `/rpc/<Method>` with RFC 7616 SHA-256 Digest authentication, WebSocket `/rpc` JSON-RPC 2.0 with `NotifyStatus` / `NotifyFullStatus` / `NotifyEvent` and `dummy_method:dummy_uri` SHA-256 Digest authentication, Outbound WebSocket (`Ws.GetConfig`, `Ws.SetConfig`, `Shelly.Reboot`), mDNS `_shelly._tcp` and `_http._tcp`.
  - Components: `Switch`, `Cover` (including calibrated `pos_control` and `slat_pos`), `Light`, `CCT`, `RGB`, `RGBW`, `RGBCCT`, `Input`, `PM1`, `EM` / `EMData`, `EM1` / `EM1Data`, `Temperature`, `Humidity`, `Smoke`, `Flood`, `DevicePower`, `BTHomeDevice`, and `BTHomeSensor` (`Shelly.GetComponents`).
  - Reference: `https://shelly-api-docs.shelly.cloud/gen2/`
- **RFC 6455 (The WebSocket Protocol)** — used for the zero-dependency outbound WebSocket listener for sleeping Gen2+ sensors.
- **BTHome v2 Specification** — open BLE sensor format used by Shelly BLU sensors (`obj_id` identifiers for battery, temperature, humidity, illuminance, door, window, opening, moisture, motion, smoke, button, and rotation).
  - Reference: `https://bthome.io/format/`
