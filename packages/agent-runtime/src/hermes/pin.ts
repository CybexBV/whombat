/**
 * The pinned Hermes release (HE-28): what `pnpm hermes:install` installs and the runner checks for. A file of its own,
 * without imports, so the scripted Hermes (`testing/scripted-hermes.ts`, run by Node as it is) answers `--version` as
 * the pinned release does.
 */
export const HERMES_PIN = {
  version: '1.0.1',
  tag: 'v1.0.1',
  commit: '1432f26bd6df5474ce36fb3c77acf4555de283c7',
};
