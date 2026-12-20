/**
 * `@whombat/client/session/boot` — boot-safe subset of `@whombat/client/session` (secure session transport,
 * connectors, direct/open routes, and core enrollment/passkey/recovery ops) without importing realtime, pool,
 * member bootstrap, or `@whombat/core/domain` desk/voice schemas.
 */
export * from './connector';
export * from './direct';
export {
  type ApplianceStatus,
  type BoxPasskeyEnrollBegin,
  type BoxPasskeyRegisterBegin,
  bootSessionOps as sessionOps,
  type DeviceLinkCreated,
  type EndpointSummary,
  type EnrolledOutput,
  type EnrollInviteCheckOutput,
  type KitBackup,
  KitMaterial,
  OperationError,
  type OwnAddressSummary,
  type PairLookupOutput,
  type PasskeysList,
  type PersonalPasskeyBegin,
  type ProviderStatus,
  type ScreenEnrolledOutput,
} from './managed-ops-boot';
export * from './open';
export { createSecureSession } from './secure';
export { errorResponse } from './secure-policy';
export * from './types';
export { ConnectError, type SessionConnector } from './wire';
