/**
 * The words of the account site, a Whombat’s setup and its passkeys,
 * read in the page's language (`../clientWords.ts`).
 */
import {
  accountsText,
  accountText,
  addText,
  backupLookText,
  backupOptionsText,
  backupPlacesText,
  backupSetupText,
  boxMenuText,
  boxSetupText,
  channelText,
  communityText,
  hermesWords,
  homeText,
  kitBackupText,
  linkText,
  managedText,
  ownAddressWords,
  ownNameText,
  passkeyCopy,
  passkeySetupText,
  personalPasskeyWords,
  reachChoiceText,
  reachText,
  remoteHelpText,
  remoteHelpWords,
  signInNewText,
  switcherCopy,
  thisWhombatText,
  whombatLinkText,
  whombatNameText,
} from '@whombat/client/managed';
import { liveText } from './liveText';

export const MANAGED_TEXT = /*#__PURE__*/ liveText(managedText);
export const ACCOUNTS_TEXT = /*#__PURE__*/ liveText(accountsText);
export const BACKUP_SETUP_TEXT = /*#__PURE__*/ liveText(backupSetupText);
export const BACKUP_LOOK_TEXT = /*#__PURE__*/ liveText(backupLookText);
export const BACKUP_OPTIONS_TEXT = /*#__PURE__*/ liveText(backupOptionsText);
export const BACKUP_PLACES_TEXT = /*#__PURE__*/ liveText(backupPlacesText);
export const THIS_WHOMBAT_TEXT = /*#__PURE__*/ liveText(thisWhombatText);
export const HERMES_WORDS = /*#__PURE__*/ liveText(hermesWords);
export const WHOMBAT_NAME_TEXT = /*#__PURE__*/ liveText(whombatNameText);
export const PASSKEY_SETUP_TEXT = /*#__PURE__*/ liveText(passkeySetupText);
export const REMOTE_HELP_TEXT = /*#__PURE__*/ liveText(remoteHelpText);
export const REMOTE_HELP_WORDS = /*#__PURE__*/ liveText(remoteHelpWords);
export const OWN_NAME_TEXT = /*#__PURE__*/ liveText(ownNameText);
/** Why the kit left its backup section out, on the screen (the kit itself stays English). */
export const KIT_GAP_TEXT = /*#__PURE__*/ liveText(kitBackupText);
export const ACCOUNT_TEXT = /*#__PURE__*/ liveText(accountText);
export const ADD_TEXT = /*#__PURE__*/ liveText(addText);
export const BOX_MENU_TEXT = /*#__PURE__*/ liveText(boxMenuText);
export const BOX_SETUP_TEXT = /*#__PURE__*/ liveText(boxSetupText);
export const CHANNEL_TEXT = /*#__PURE__*/ liveText(channelText);
export const COMMUNITY_TEXT = /*#__PURE__*/ liveText(communityText);
export const HOME_TEXT = /*#__PURE__*/ liveText(homeText);
export const LINK_TEXT = /*#__PURE__*/ liveText(linkText);
/** Whombat Link's words on the account site (`/link`, Your Whombats). */
export const WHOMBAT_LINK_TEXT = /*#__PURE__*/ liveText(whombatLinkText);
export const REACH_CHOICE_TEXT = /*#__PURE__*/ liveText(reachChoiceText);
export const REACH_TEXT = /*#__PURE__*/ liveText(reachText);
export const SIGN_IN_NEW_TEXT = /*#__PURE__*/ liveText(signInNewText);
export const SWITCHER_COPY = /*#__PURE__*/ liveText(switcherCopy);
export const OWN_ADDRESS_TEXT = /*#__PURE__*/ liveText(ownAddressWords);
export const PASSKEY_COPY = /*#__PURE__*/ liveText(passkeyCopy);
export const PERSONAL_PASSKEY_TEXT = /*#__PURE__*/ liveText(personalPasskeyWords);
