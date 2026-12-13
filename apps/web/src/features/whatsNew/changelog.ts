/**
 * What's new: the repository's plain-language changelog (`docs/changelog.md`, legal-texts.md LGL-05), built into the
 * app so every Whombat serves the one its version came with. The box's web build copies that file for this
 * (appliance/nix/lib/sources.nix).
 */
import changelog from '../../../../../docs/changelog.md?raw';
import { whatsNewMarkdown } from './markdown';

export { whatsNewMarkdown } from './markdown';

export const WHATS_NEW_MARKDOWN = whatsNewMarkdown(changelog);
