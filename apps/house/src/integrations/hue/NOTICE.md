# Notices for the Philips Hue integration

This integration was written directly in TypeScript for Whombat using only Node 24 built-in modules and `@whombat/core` / `zod` (no external Hue client library or new npm dependencies were added).

## Maker documentation followed

- **Signify — Philips Hue CLIP API v2 Reference** (`developers.meethue.com`):
  - Local bridge discovery over mDNS (`_hue._tcp`, TXT `bridgeid` / `modelid`) and local unauthenticated bridge info (`/api/0/config`).
  - Link-button authentication (`POST /api` with `devicetype` and `generateclientkey: true`, error type `101` `"link button not pressed"`).
  - Application Design Guidance — Using HTTPS: Signify’s two public Hue Bridge Root CA certificates (`C=NL, O=Philips Hue, CN=root-bridge` for Bridge v2 and `C=NL, O=Signify Hue, CN=Hue Root CA 01` for Bridge Pro / V3), Common Name validation against the lowercase 16-hex bridge ID, and bridge rate limits (~10 light commands/s, ~1 group/scene command/s).
  - Color conversion formulas (Wide RGB D65 forward and inverse matrices, CIE 1931 Gamut A/B/C triangles, mirek ↔ Kelvin reciprocal scale) and logarithmic `light_level` to lux conversion (`10^((light_level - 1) / 10000)`).
  - CLIP API v2 resource schemas (`/clip/v2/resource`, `device`, `light`, `grouped_light`, `room`, `zone`, `scene`, `motion`, `temperature`, `light_level`, `contact`, `button`, `device_power`, `zigbee_connectivity`, `bridge`) and Server-Sent Events stream (`/eventstream/clip/v2`).

## Community API reference & quirk research

- **OpenHue OpenAPI v2 Specification** (`github.com/openhue/openhue-api`, Apache-2.0): consulted to double-check exact CLIP API v2 field names, enums, and SSE event payloads.
- **aiohue** (`github.com/home-assistant-libs/aiohue`, Apache-2.0): read only for bridge quirks (3-connection ceiling, HTTP 429/503 overload behavior, single-request `/clip/v2/resource` full read, idle SSE keepalive); no code or fixtures were copied.

## Test fixtures

All recorded replies in `*.test.ts` are synthetic, written from the CLIP API v2 specification using RFC 5737 example IP addresses (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`) and made-up bridge/device IDs.
