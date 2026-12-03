# Third-party notices and protocol references — Sonos

## Protocol documentation followed

This integration is written in TypeScript from standard UPnP specifications and documented Sonos local UPnP services:

- **UPnP Device Architecture 1.0 / 1.1** (SSDP `M-SEARCH` discovery, `/xml/device_description.xml`, SOAP 1.1 control,
  and GENA `SUBSCRIBE` / `NOTIFY` / `UNSUBSCRIBE` eventing).
- **UPnP AVTransport:1** (`GetTransportInfo`, `GetPositionInfo`, `GetMediaInfo`, `Play`, `Pause`, `Next`, `Previous`,
  and `LastChange` / DIDL-Lite track metadata).
- **UPnP RenderingControl:1** (`GetVolume`, `SetVolume`, `GetMute`, `SetMute` on `Channel=Master`, and `LastChange`).
- **Sonos local UPnP services** (TCP port 1400): `DeviceProperties:1` (`GetHouseholdID`), `ZoneGroupTopology:1`
  (`GetZoneGroupState` and `ZoneGroupState` events, including `Invisible="1"` bonded satellites and bridges), and
  `GroupRenderingControl:1` (`GetGroupVolume`, `SetGroupVolume`, `GetGroupMute`, `SetGroupMute`, and group volume/mute
  events).
- Community protocol reference consulted for firmware quirks (bonded satellites, `NOT_IMPLEMENTED` on TV/Line-In
  inputs, `<r:streamContent>` on radio streams, and `GroupRenderingControl` coordinator routing): Stephan van Rooij's
  Sonos API documentation and Home Assistant's Sonos integration behavior notes. No third-party source code or test
  fixtures were copied; all recorded XML replies in tests are synthetic examples using RFC 5737 addresses.

## Dependencies

No third-party npm packages were added. The `sonos` npm package (MIT) was evaluated and not used because it routes HTTP
and discovery directly through `axios` and `dgram` with a process-global singleton event listener rather than
Whombat's `IntegrationContext` (`ctx.fetch`, `ctx.ssdp`, `ctx.setTimeout`, `ctx.signal`, and `network.listenerPorts`),
and ships no TypeScript type definitions.
