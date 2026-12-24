import { type ApplianceRegistry, knownForLink } from '@whombat/client/managed';
import { useEffect, useState } from 'react';
import { WhombatLive } from '../../modules/whombat-live';
import { clearDepartingStatusWidget } from '../live/statusWidget';
import { type createLinkBus, sendLink } from './context';
import { type IncomingLink, joinedLink } from './incoming';

/**
 * A link into a Whombat this phone joined without the account opens there, whether that one, another or the account's
 * shows now. The other links are the account's Whombats' (`accountLink`), also while a joined one shows.
 */
export function useJoinedLink(input: {
  link: IncomingLink | null;
  links: ReturnType<typeof createLinkBus>;
  joined: ApplianceRegistry;
  joinedShows: boolean;
  /** The signed-in account's Whombats on this phone. */
  account: () => ApplianceRegistry | null;
  accountId: string | null;
  onTaken: () => void;
  onOpen: (device: string) => void;
  /** The joined Whombat makes room for the account's, which then take the link. */
  onAccount: () => void;
}): { accountLink: IncomingLink | null; linksOpened: number } {
  const { link, links, joined, joinedShows, accountId } = input;
  // Each link opened brings its Whombat's screen up, over a join that was going on.
  const [linksOpened, setLinksOpened] = useState(0);
  const showing = joinedShows ? joined.lastUsed() : null;
  const target = joinedLink(link, link ? joined.list() : [], showing);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each link is used once, with what the phone knows then.
  useEffect(() => {
    if (!link) return;
    if (target) {
      input.onTaken();
      sendLink(links, target.path, showing, target.device);
      input.onOpen(target.device);
      setLinksOpened((n) => n + 1);
      return;
    }
    if (!joinedShows || link.kind !== 'appliance') return;
    if (!knownForLink(input.account()?.list() ?? [], link.device)) return;
    void clearDepartingStatusWidget(WhombatLive, joined.lastUsed());
    joined.setLastUsed(null);
    input.onAccount();
  }, [link, joinedShows, accountId]);
  return { accountLink: target ? null : link, linksOpened };
}
