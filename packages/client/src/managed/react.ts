/**
 * The managed app's session and directory hooks that the web and the phone share (`@whombat/client/managed/react`):
 * leaving a Whombat that can't be opened any more, opening one that let this device in already, and a Whombat's
 * directory entry. Each app brings its own environment.
 */
import type { OwnAddressNameVerdict } from '@whombat/protocol';
import { useEffect, useRef, useState } from 'react';
import { createOwnNameChecker, type OwnNameCheck } from './own-name';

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

/**
 * A name for the box's address as it is typed (`createOwnNameChecker`): the check's state, and `type` for each change.
 * `ask` is control's `link.name.check` at setup and the box's `ownAddress.check` when changing it; `current` is the
 * box's name now, if it has one.
 */
export function useOwnNameCheck(
  ask: (name: string) => Promise<{ verdict: OwnAddressNameVerdict; host?: string | undefined }>,
  current?: string | null,
): { check: OwnNameCheck; type: (typed: string) => void } {
  const [check, setCheck] = useState<OwnNameCheck>({ kind: 'idle' });
  const asker = useRef(ask);
  asker.current = ask;
  const [checker] = useState(() =>
    createOwnNameChecker({
      ask: (name) => asker.current(name),
      onChange: setCheck,
      current: current ?? null,
    }),
  );
  useEffect(() => () => checker.dispose(), [checker]);
  return { check, type: checker.type };
}
