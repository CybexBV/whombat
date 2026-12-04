# ESPHome integration notices and credits

## Protocol documentation followed

- **ESPHome Native API protocol specification** (`esphome/components/api/api.proto`, `api_frame_helper_noise.cpp`, `api_frame_helper_plaintext.cpp`, `api_connection.cpp`, `mdns_component.cpp`, and component header enum definitions for `light`, `climate`, `alarm_control_panel`, and `media_player`):
  - Upstream project: <https://esphome.io/components/api/> / <https://github.com/esphome/esphome>
  - Used solely as protocol and wire-format documentation to implement the client from scratch in TypeScript. No ESPHome or Home Assistant source code was copied.
- **Noise Protocol Framework Specification (Revision 34)**:
  - <https://noiseprotocol.org/noise.html>
  - Followed for the `Noise_NNpsk0_25519_ChaChaPoly_SHA256` handshake and transport cipher implemented directly on Node 24's built-in `node:crypto` primitives.

## Libraries evaluated

- **`@2colors/esphome-native-api` (v1.3.7, MIT)**: evaluated and not added as a dependency because it lacks `valve`, `alarm_control_panel`, and `event` support, closes connections on unknown message IDs, hardcodes sockets and global fixed-interval timers, and bundles `google-protobuf`, `multicast-dns`, and WASM `noise-c`.
- **Runtime dependencies added**: none (uses only Node.js built-ins `node:net`, `node:crypto`, and `@whombat/core` / `zod` already in `@whombat/house`).

## Test fixtures

- All test devices, keys, entity payloads, and camera bytes in `*.test.ts` are synthetic, using documentation example IP ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`) and locally administered example MAC addresses. No Home Assistant test fixtures were copied.
