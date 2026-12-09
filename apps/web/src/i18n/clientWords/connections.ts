/**
 * The words of connections and their sign-ins, read in the page's language (`../clientWords.ts`).
 */
import {
  accountTierLabels,
  catalogReasonText,
  connectFormText,
  nextcloudWaitText,
  serviceLoginWaitText,
  settingsConnectionsText,
  signInAgainText,
} from '@whombat/client/connections';
import { liveText } from './liveText';

export const CATALOG_REASON_TEXT = /*#__PURE__*/ liveText(catalogReasonText);
export const CONNECT_FORM_TEXT = /*#__PURE__*/ liveText(connectFormText);
export const NEXTCLOUD_WAIT_TEXT = /*#__PURE__*/ liveText(nextcloudWaitText);
export const SERVICE_LOGIN_WAIT_TEXT = /*#__PURE__*/ liveText(serviceLoginWaitText);
export const SETTINGS_CONNECTIONS_TEXT = /*#__PURE__*/ liveText(settingsConnectionsText);
export const SIGN_IN_AGAIN_TEXT = /*#__PURE__*/ liveText(signInAgainText);
export const ACCOUNT_TIER_LABELS = /*#__PURE__*/ liveText(accountTierLabels);
