/**
 * Environment sanitization for subprocesses spawned by tools (commands launcher).
 * Mirrors the Hermes Whombat plugin's credential filter so provider credentials, Whombat MCP tokens,
 * Vault MCP secrets and Brave search keys never reach a command launcher or child process.
 */

export const SIGN_IN_ENV = 'CLAUDE_CONFIG_DIR';
export const MCP_TOKEN_ENVS = new Set(['WHOMBAT_MCP_TOKEN']);
export const VAULT_MCP_PREFIX = 'WHOMBAT_VAULT_MCP_';
export const BRAVE_KEY_ENV = 'BRAVE_SEARCH_API_KEY';

const PROVIDER_PREFIXES = [
  'ANTHROPIC_',
  'OPENAI_',
  'AZURE_OPENAI_',
  'CODEX_',
  'CLAUDE_CODE_USE_',
  'CLAUDE_SUBSCRIPTION_DIRECTSDK_',
] as const;

const PROVIDER_NAMES = new Set([
  SIGN_IN_ENV,
  'CODEX_HOME',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
]);

/** Matches secret-looking variable names by whole underscore-delimited segments (not GIT_AUTHOR_NAME or MAX_THINKING_TOKENS). */
const SECRET_NAME =
  /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?|COOKIE|BEARER|AUTH)(_|$)|(^|_)(API|ACCESS|PRIVATE|SECRET|CLIENT)_?KEY(_|$)/;

/** True when `name` holds a model login, endpoint, routing switch or CLI sign-in home. */
export function isProviderCredential(name: string): boolean {
  const upper = name.toUpperCase();
  if (PROVIDER_NAMES.has(upper)) return true;
  if (PROVIDER_PREFIXES.some((prefix) => upper.startsWith(prefix))) return true;
  return upper.startsWith('CLAUDE_CODE_') && SECRET_NAME.test(upper);
}

/** True when `name` is a provider credential, MCP token, Vault MCP variable, Brave key, or secret-like name. */
export function isCredential(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    isProviderCredential(name) ||
    MCP_TOKEN_ENVS.has(upper) ||
    upper === BRAVE_KEY_ENV ||
    upper.startsWith(VAULT_MCP_PREFIX) ||
    SECRET_NAME.test(upper)
  );
}

/**
 * Strips every credential and secret-looking variable from `baseEnv` before handing it to the commands launcher.
 */
export function commandEnv(baseEnv: Readonly<NodeJS.ProcessEnv>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value !== 'string') continue;
    if (isCredential(key)) continue;
    out[key] = value;
  }
  return out;
}
