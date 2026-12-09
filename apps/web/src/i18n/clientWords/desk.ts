/**
 * The words of the desk and its screens, read in the page's language (`../clientWords.ts`).
 */
import { deskScreensText, deskText } from '@whombat/client/desk';
import { liveText } from './liveText';

export const DESK_TEXT = /*#__PURE__*/ liveText(deskText);
export const DESK_SCREENS_TEXT = /*#__PURE__*/ liveText(deskScreensText);
