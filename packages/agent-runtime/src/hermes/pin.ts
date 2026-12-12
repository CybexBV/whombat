/**
 * The pinned Hermes release (HE-28): what `pnpm hermes:install` installs and the runner checks for. A file of its own,
 * without imports, so the scripted Hermes (`testing/scripted-hermes.ts`, run by Node as it is) answers `--version` as
 * the pinned release does.
 */
export const HERMES_PIN = {
  version: '1.0.2',
  tag: 'v1.0.2',
  commit: '750c82d8c6ea29fe0d431cd71d4baef86692eb64',
};
