/**
 * `@whombat/client/managed/boot` — boot-safe subset of `@whombat/client/managed` without any runtime imports
 * from `@whombat/home-api`, `homeBox`, `homeBoxApp`, `@whombat/core/contracts`, or `@whombat/core/domain`.
 * Web boot screens import this subpath so initial page load stays compact and free of lazy feature bundles.
 */
export { claimRefusalOf } from './billing';
export * from './bind-your-key';
export * from './box-passkeys';
export * from './box-routes';
export * from './build';
export * from './claim';
export * from './community';
export * from './control';
export * from './copy';
export * from './fingerprint';
export * from './google-return';
export { signInNewText } from './home';
export * from './kit-passkey';
export * from './last-box';
export * from './link';
export * from './link-backup';
export * from './link-offer';
export * from './link-opening';
export * from './links';
export * from './magic-link';
export * from './naming';
export * from './own-address';
export * from './pairing';
export * from './passkey-backup-key';
export * from './passkeys';
export * from './personal-passkey-scope';
export * from './personal-passkeys-signin';
export * from './phone-handoff';
export * from './pin';
export * from './push';
export * from './recovery';
export * from './registry';
export * from './retired';
export * from './screen-signin';
export * from './setup-link';
export type { ManagedWhombats } from './switcher';
export * from './whombat-link';
