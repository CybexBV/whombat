/** Show a version in About only for legacy runners that report one. */
import type { HermesCheck } from '@whombat/core';
import type { ApplianceInfo } from '@whombat/protocol/session';

/** The longest version `ApplianceInfo.hermes` carries. */
const VERSION_MAX = 64;

export function applianceHermes(check: HermesCheck | null | undefined): ApplianceInfo['hermes'] {
  const version = check?.ready ? check.version?.trim() : undefined;
  return version ? { version: version.slice(0, VERSION_MAX) } : null;
}

/** An absent property stays out of the signed JSON. A property with value undefined cannot be encoded. */
export function legacyVersion(check: HermesCheck | null | undefined): Pick<ApplianceInfo, 'hermes'> {
  const hermes = applianceHermes(check);
  return hermes ? { hermes } : {};
}
