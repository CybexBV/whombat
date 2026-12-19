/** Marker appended by the scripted Hermes stand-in to its reported version. */
export const SCRIPTED_HERMES_SUFFIX = ' (scripted)';

/**
 * Whether a reported Hermes version is the scripted stand-in's: it runs turns without a CLI or sign-in, which only a
 * server allowing scripted engines permits. A real engine never reports this suffix.
 */
export function isScriptedHermes(version: string | null | undefined): boolean {
  return typeof version === 'string' && version.endsWith(SCRIPTED_HERMES_SUFFIX);
}
