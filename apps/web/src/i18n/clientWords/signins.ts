/**
 * The words of sign-ins and what refused them, read in the page's language (`../clientWords.ts`).
 */
import { githubSignInText, refusalText, signinStates, signinText, sourceText } from '@whombat/client/signins';
import { liveText } from './liveText';

export const REFUSAL_TEXT = /*#__PURE__*/ liveText(refusalText);
export const SIGNIN_TEXT = /*#__PURE__*/ liveText(signinText);
export const GITHUB_SIGNIN_TEXT = /*#__PURE__*/ liveText(githubSignInText);
export const SOURCE_TEXT = /*#__PURE__*/ liveText(sourceText);
export const SIGNIN_STATES = /*#__PURE__*/ liveText(signinStates);
