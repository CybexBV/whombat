/**
 * Which product an app is: Whombat (the assistant, its chats and work) or Whombat Home (households). Each phone app is
 * built as one of them; the web serves both from app.whombat.com. The products, their sign-in paths and link schemes
 * are the contracts' (`@whombat/protocol/session` `AppProduct`, `APP_IDENTITIES`, `magicLinkPath`, `phoneSignInPath`).
 *
 * Control takes the product as an optional `app` when it issues a sign-in link or a phone handoff and when it exchanges
 * one, and on the Android download. Left out, control answers for Whombat, as it always has. So the Whombat app never
 * sends it: its requests stay exactly what older controls already take, and only the Home app says `app: 'home'`.
 */
import type { AppProduct } from '@whombat/protocol/session';

export type { AppProduct } from '@whombat/protocol/session';

/**
 * The product a build setting or a stored value names, untyped: Home only when it says exactly `home`, anything else
 * (missing, misspelt, a product this build doesn't know) is Whombat, never Home by accident.
 */
export function readAppProduct(value: unknown): AppProduct {
  return value === 'home' ? 'home' : 'whombat';
}

/** The `app` a request to control carries: only Home's, so Whombat's requests read the same to every control. */
export function controlAppField(app: AppProduct | null | undefined): { app?: 'home' } {
  return app === 'home' ? { app: 'home' } : {};
}
