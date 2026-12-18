/**
 * Settings → Profile on the phone (docs/decisions/settings-pages.md): who you are and your photo, then how Chat settles
 * finished threads. A module of its own because its photo row loads the photo picker, which only Whombat's build has:
 * the settings modules Whombat Home shares (`SettingsPages.tsx`, `SettingsPageFrame.tsx`) never reach it.
 */
import { useBurrow } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { ChatSettleSection } from './ChatSettleSection';
import { ProfileRow } from './ProfileRow';
import { SettingsPage } from './SettingsPageFrame';
import { usePageWords } from './SettingsPages';

/** Profile: who you are and your photo, then CHAT: when finished threads settle by themselves. */
export function SettingsProfileScreen() {
  const { bootstrap, mode } = useBurrow();
  // How Chat settles is the owner's own Chat; a member has only the channels.
  const owner = useIsOwner();
  return (
    <SettingsPage title={usePageWords().profile.title}>
      <ProfileRow me={bootstrap.me} demo={mode === 'fixtures'} />
      {owner ? <ChatSettleSection /> : null}
    </SettingsPage>
  );
}
