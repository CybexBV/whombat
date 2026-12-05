/**
 * `@whombat/client/session` — the appliance session (AP-10): the end-to-end secure session (through the relay or
 * directly to the box), the realtime adapter over session subscriptions, durable command tracking, cache
 * scoping and resource helpers.
 */
export * from './commands';
export * from './connector';
export * from './console';
export * from './direct';
export * from './house-watch';
export * from './managed-ops';
export * from './member-bootstrap';
export * from './pool';
export * from './realtime';
export * from './resources';
export * from './room-screen';
export * from './scope';
export { createSecureSession } from './secure';
export { errorResponse } from './secure-policy';
export * from './types';
export * from './viewing';
export {
  ConnectError,
  type SessionConnector,
} from './wire';
