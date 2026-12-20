import { scopeFromInfo, scopeKey } from '@whombat/client/session';
import { useContext, useLayoutEffect } from 'react';
import { useBurrowBase } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { type ManagedContextValue, useManaged } from '../managed/context';
import { useAppNavigation } from '../navigation/hooks';
import { RestingPageContext, usePaneRole } from '../navigation/panes';
import { useAllData } from './dataContext';
import { useAllWhombats } from './host';
import { newChatHop, type PrivateChat } from './model';
import { sessionStillOpen, useForeignHop } from './scope';

/** Recheck the session that drew the row. A saved name, favourite or pool summary is never enough. */
function liveChat(managed: ManagedContextValue | null, device: string, slug: string): PrivateChat | null {
  if (managed?.connection.status !== 'open' || !sessionStillOpen(managed, device)) return null;
  const { info } = managed.connection;
  const known = managed.whombats.known(device);
  if (!known?.enrolled || known.peerId !== info.appliance.id) return null;
  const scope = scopeFromInfo(known.orgId, info);
  if (!scope || scopeKey(scope) !== managed.cacheScope) return null;
  return { device, slug, cacheScope: managed.cacheScope, endpointId: info.endpointId };
}

function stillHere(choice: PrivateChat, managed: ManagedContextValue | null, slug: string) {
  const here = liveChat(managed, choice.device, slug);
  return (
    here?.cacheScope === choice.cacheScope &&
    here.endpointId === choice.endpointId &&
    here.slug === choice.slug
  );
}

/** The current owner's Private, or null for All private chats. A notification visits its own destination. */
export function usePrivateChatSelection(): PrivateChat | null {
  const all = useAllWhombats();
  const managed = useManaged();
  const owner = useIsOwner();
  const { slug } = useBurrowBase();
  const foreign = useForeignHop();
  const choice = all?.on && !foreign ? all.privateChat : null;
  const selected = choice && owner && stillHere(choice, managed, slug) ? choice : null;
  useLayoutEffect(() => {
    if (choice && !selected) all?.forgetPrivateChat(choice);
  }, [all, choice, selected]);
  return managed?.visit ? null : selected;
}

/**
 * Use in the Chat tab, outside any row's foreign providers. Selecting a device opens its own session before
 * the list narrows. Selecting null returns to All private chats. Both leave the All Whombats mode on.
 */
export function usePrivateChat() {
  const all = useAllWhombats();
  const data = useAllData();
  const managed = useManaged();
  const owner = useIsOwner();
  const { slug } = useBurrowBase();
  const navigation = useAppNavigation();
  const resting = useContext(RestingPageContext);
  const beside = usePaneRole() === 'list' ? resting : null;
  const choice = usePrivateChatSelection();
  const active = all?.on && managed && !managed.visit && data?.mounted === managed.applianceId;

  const select = (device: string | null) => {
    if (!active) return;
    if (device === null) return all.selectPrivateChat(null);
    const scope = data.chats.get(device)?.scope;
    const target =
      device === data.mounted
        ? owner && liveChat(managed, device, slug)
        : scope?.role.role === 'owner' && liveChat(scope.managed, device, scope.burrow.base.slug);
    if (target) all.selectPrivateChat(target);
  };

  // In the combined list a member starts on the first Whombat they own. A specific choice never falls back.
  const firstOwned = data?.devices
    .map((d) => data.chats.get(d))
    .find((list) => list?.scope?.role.role === 'owner' && !list.loading && !list.failed);
  const canStart = !!active && (all.privateChat ? !!choice : owner || !!firstOwned);
  const newChat = () => {
    if (!canStart || (choice && !stillHere(choice, managed, slug))) return;
    if (!owner) return firstOwned?.scope?.hop(newChatHop());
    if (beside) return beside.show();
    navigation.navigate('NewChat', { room: 'chat', ...(choice && { privateChat: choice }) });
  };
  return { device: choice?.device ?? null, select, canStart, newChat };
}
