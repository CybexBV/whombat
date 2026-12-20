/**
 * Boot-safe localized copy for initial sign-in, pairing, and box-landing screens, reading only from
 * `@whombat/client/managed/boot` so initial page load does not pull settings/backup copy modules.
 */
import {
  communityText,
  kitBackupText,
  linkText,
  ownAddressWords,
  passkeyCopy,
  personalPasskeyWords,
  signInNewText,
  whombatLinkText,
} from '@whombat/client/managed/boot';
import { liveText } from './liveText';

export const COMMUNITY_TEXT = /*#__PURE__*/ liveText(communityText);
export const KIT_GAP_TEXT = /*#__PURE__*/ liveText(kitBackupText);
export const LINK_TEXT = /*#__PURE__*/ liveText(linkText);
export const OWN_ADDRESS_TEXT = /*#__PURE__*/ liveText(ownAddressWords);
export const PASSKEY_COPY = /*#__PURE__*/ liveText(passkeyCopy);
export const PERSONAL_PASSKEY_TEXT = /*#__PURE__*/ liveText(personalPasskeyWords);
export const SIGN_IN_NEW_TEXT = /*#__PURE__*/ liveText(signInNewText);
export const WHOMBAT_LINK_TEXT = /*#__PURE__*/ liveText(whombatLinkText);
