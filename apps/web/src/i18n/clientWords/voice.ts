/**
 * The words of voice, read in the page's language (`../clientWords.ts`).
 */
import { voiceText } from '@whombat/client/voice';
import { liveText } from './liveText';

export const VOICE_TEXT = /*#__PURE__*/ liveText(voiceText);
