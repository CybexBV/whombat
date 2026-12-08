/**
 * The version Digger reports in its handshake: the runtime's, the same one the server reports. A release has it
 * compiled into the bundle (`__WHOMBAT_BUILD__`, defined by `pnpm package`); a checkout reads the root package.json.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

declare const __WHOMBAT_BUILD__: { version: string } | undefined;

/** What a build with no version anywhere reports (the handshake needs one). */
const UNKNOWN_VERSION = '0.0.0';

function checkoutVersion(): string {
  try {
    // From `src/`, the repository's root is three folders up; its package is named `whombat`.
    const path = fileURLToPath(new URL('../../../package.json', import.meta.url));
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as { name?: unknown; version?: unknown };
    return pkg.name === 'whombat' && typeof pkg.version === 'string' && pkg.version
      ? pkg.version
      : UNKNOWN_VERSION;
  } catch {
    return UNKNOWN_VERSION;
  }
}

/** The runtime's version, read once. */
export function diggerVersion(): string {
  // Not `?.`: in a checkout the name isn't defined at all, and only `typeof` may look at it then.
  const build = typeof __WHOMBAT_BUILD__ !== 'undefined' ? __WHOMBAT_BUILD__ : undefined;
  return build?.version || checkoutVersion();
}
