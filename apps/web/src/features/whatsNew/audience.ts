/**
 * Which app's What's new a page shows. One changelog holds both apps' lines; Whombat's page shows its own and the
 * shared ones, Whombat Home's its own and the shared ones (`changelogForApp`). A link names Home with `?app=home`;
 * without it the page is Whombat's, as every earlier link is.
 */
import { changelogForApp } from '@whombat/client/managed';
import type { AppProduct } from '@whombat/protocol/session';
import { whatsNewMarkdown } from './markdown';

/** What's new as `app` shows it (Whombat when none is named), from the changelog's text. */
export function whatsNewFor(text: string, app?: AppProduct | null): string {
  return changelogForApp(whatsNewMarkdown(text), app).markdown;
}
