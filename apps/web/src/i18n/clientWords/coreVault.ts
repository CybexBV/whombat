/**
 * The words of the Vault, read in the page's language (`../clientWords.ts`).
 */
import {
  onePasswordWords,
  vaultCopy,
  vaultKeysCopy,
  vaultSshCopy,
  vaultSshFieldText,
  vaultSshKeyTypeLabels,
  vaultSshProductionCopy,
} from '@whombat/core/vault';
import { liveText } from './liveText';

export const VAULT_KEYS_COPY = /*#__PURE__*/ liveText(vaultKeysCopy);
export const VAULT_SSH_COPY = /*#__PURE__*/ liveText(vaultSshCopy);
export const VAULT_SSH_FIELD_TEXT = /*#__PURE__*/ liveText(vaultSshFieldText);
export const VAULT_SSH_PRODUCTION_COPY = /*#__PURE__*/ liveText(vaultSshProductionCopy);
export const ONEPASSWORD_WORDS = /*#__PURE__*/ liveText(onePasswordWords);
export const VAULT_SSH_KEY_TYPE_LABELS = /*#__PURE__*/ liveText(vaultSshKeyTypeLabels);
export const VAULT_COPY = /*#__PURE__*/ liveText(vaultCopy);
