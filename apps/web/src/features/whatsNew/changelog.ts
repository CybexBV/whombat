/**
 * What's new: the repository's plain-language changelog (`docs/changelog.md`, legal-texts.md LGL-05), built into the
 * app so every Whombat serves the one its version came with. The box's web build copies that file for this
 * (appliance/nix/lib/sources.nix). One file holds both apps' lines; each reads its own (`whatsNewFor`).
 */
import type { AppProduct } from '@whombat/protocol/session';
import changelog from '../../../../../docs/changelog.md?raw';
import { whatsNewFor } from './audience';
import { whatsNewMarkdown } from './markdown';

export { whatsNewMarkdown } from './markdown';

/** Every app's lines with their tags, as `/whats-new.txt` holds them. */
export const WHATS_NEW_SOURCE = whatsNewMarkdown(changelog);

/** Whombat's What's new: its own lines and the shared ones, as the page has always shown. */
export const WHATS_NEW_MARKDOWN = whatsNewFor(WHATS_NEW_SOURCE, 'whombat');

let home: string | null = null;

/** `app`'s What's new, as built into this page; Home's is made the first time it is asked for. */
export function whatsNewMarkdownFor(app?: AppProduct | null): string {
  if (app !== 'home') return WHATS_NEW_MARKDOWN;
  home ??= whatsNewFor(WHATS_NEW_SOURCE, 'home');
  return home;
}
