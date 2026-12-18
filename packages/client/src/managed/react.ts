/**
 * The managed app's session and directory hooks that the web and the phone share (`@whombat/client/managed/react`):
 * leaving a Whombat that can't be opened any more, opening one that let this device in already, and a Whombat's
 * directory entry. Each app brings its own environment.
 */
export {
  type BackupPasskeyTap,
  useOnePasskeySetup,
} from './backup-passkey-react';
export {
  type HeldHomeSession,
  type HomeReach,
  type HomeRenameRefusal,
  homeRenameRefusalOf,
  type ManageHomeReach,
  seenOf,
  useManageHomeReach,
} from './manage-home-reach';
export {
  type DirectoryEntry,
  useDirectoryEntry,
  useLeaveWhenGone,
  useOpenWhenLetIn,
} from './session-hooks';
