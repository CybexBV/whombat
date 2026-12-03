# Notices for the DoorBird integration

- **Protocol documentation**: Built from Bird Home Automation GmbH’s DoorBird IP Video Door Station LAN-2-LAN API documentation (`api_lan.pdf`: `/bha-api/info.cgi`, `open-door.cgi`, `light-on.cgi`, `image.cgi`, `favorites.cgi`, `schedule.cgi`, `monitor.cgi`, `_axis-video._tcp` mDNS discovery, and UDP broadcast ports `6524` / `35344`).
- **Home Assistant test fixtures**: None reused; all recorded test replies in this folder are synthetic responses written from the DoorBird LAN-2-LAN API documentation using RFC 5737 example addresses and made-up identifiers.
- **Third-party packages added**: None. Uses only Node 24 built-in modules (`node:crypto`, `node:dgram`, `node:http`, `node:os`) and existing workspace dependencies (`@whombat/core`, `zod`).
