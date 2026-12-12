/**
 * The ChatGPT sign-in store alone (`auth.json` and its `auth.lock`), without Digger's model routes: for the runner,
 * which keeps, lends and removes a person's ChatGPT login outside any turn.
 */
export { ModelTransportError } from '../../model/types.js';
export { AUTH_LOCK_FILE, AuthLockError, DEFAULT_AUTH_LOCK_WAIT_MS, withAuthStoreLock } from './auth-lock.js';
export {
  AUTH_STORE_FILE,
  AUTH_STORE_VERSION,
  ChatGptAuthStore,
  type ChatGptAuthStoreOptions,
  CODEX_OAUTH_CLIENT_ID,
  CODEX_OAUTH_TOKEN_URL,
  CODEX_PROVIDER_ID,
  DEFAULT_CODEX_BASE_URL,
  decodeJwtClaims,
  extractCodexAccountHeaders,
  type ResolvedChatGptCredential,
  readAuthStore,
  writeAuthStore,
} from './auth-store.js';
