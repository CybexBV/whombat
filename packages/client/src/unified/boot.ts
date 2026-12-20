/**
 * `@whombat/client/unified/boot` — boot-safe subset of `@whombat/client/unified` (names, sign-in/handoff words
 * and snapshot types) without importing `@whombat/core/domain`, Home box menu, health, or live-watch modules.
 */
export type * from './types';
export * from './whombatNames';
export { unifiedWords } from './words';
