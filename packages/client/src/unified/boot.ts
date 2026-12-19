/**
 * `@whombat/client/unified/boot` — boot-safe subset of `@whombat/client/unified` (unified sign-in/handoff words
 * and snapshot types) without importing `@whombat/core/domain`, Home box menu, health, or live-watch modules.
 */
export type * from './types';
export { unifiedWords } from './words';
