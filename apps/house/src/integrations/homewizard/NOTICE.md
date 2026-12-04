# HomeWizard Energy integration — sources and notices

## Maker documentation followed

This integration was written directly from HomeWizard’s official Local API documentation:

- HomeWizard API Documentation (`https://api-documentation.homewizard.com/`):
  - Introduction & supported devices (`/docs/introduction`)
  - mDNS Discovery: `_hwenergy._tcp` and `_homewizard._tcp` (`/docs/discovery`)
  - Versioning and `X-Api-Version` header (`/docs/versioning`)
  - API v1: `/api`, `/api/v1/data`, `/api/v1/state`, `/api/v1/identify`, `/api/v1/system`, and error codes
    (`/docs/v1/api`, `/docs/v1/measurement`, `/docs/v1/state`, `/docs/v1/identify`, `/docs/v1/system`,
    `/docs/v1/error-handling`)
  - API v2: `/api/user`, SSL certificate validation and `appliance/<product_type>/<serial>` hostname mapping,
    `/api`, `/api/measurement`, `/api/system`, `/api/system/identify`, `/api/batteries`, `/api/ws`, and error codes
    (`/docs/v2/authorization`, `/docs/v2/device_information`, `/docs/v2/measurement`, `/docs/v2/system`,
    `/docs/v2/batteries`, `/docs/v2/websocket`, `/docs/v2/error-handling`)
- HomeWizard Appliance Access CA root certificate (`homewizard-ca-cert.pem`, SHA-256
  `4E:C2:77:E6:20:33:FA:E8:BC:37:3E:3F:2A:97:66:76:D3:F6:65:68:38:73:F1:EA:8E:3B:DF:78:AC:68:00:03`, valid
  2021-12-18 to 2031-12-16), published by HomeWizard on `/docs/v2/authorization` for validating local API v2
  device certificates (`tls.ts`).

## Test fixtures

No Home Assistant test fixtures were reused. All recorded payloads in the tests are constructed directly from
HomeWizard’s public API documentation using RFC 5737 example IP addresses and synthetic serial numbers and tokens.

## Dependencies added

- `ws` (`^8.21.3`, MIT License, <https://github.com/websockets/ws>) and `@types/ws` (`^8.18.1`, MIT License) added
  to `apps/house/package.json` for API v2 WebSocket connections with custom HomeWizard CA and peer identity
  verification (already present in the workspace lockfile and `THIRD_PARTY_NOTICES.md`).
