/**
 * The words of the skill library, read in the page's language (`../clientWords.ts`).
 */
import { skillHubText, skillLibraryText } from '@whombat/client/skill-library';
import { liveText } from './liveText';

export const SKILL_HUB_TEXT = /*#__PURE__*/ liveText(skillHubText);
export const SKILL_LIBRARY_TEXT = /*#__PURE__*/ liveText(skillLibraryText);
