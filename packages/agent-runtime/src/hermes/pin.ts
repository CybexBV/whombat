/**
 * The pinned Hermes release (HE-28): what `pnpm hermes:install` installs and the runner checks for. A file of its own,
 * without imports, so the scripted Hermes (`testing/scripted-hermes.ts`, run by Node as it is) answers `--version` as
 * the pinned release does.
 */
export const HERMES_PIN = {
  version: '1.0.0',
  tag: 'v1.0.0',
  commit: '2e0157dd930767521e3f9ed1a7f61a7b59a0576d',
};
