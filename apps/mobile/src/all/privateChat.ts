import { scopeFromInfo, scopeKey, TERMINAL_REASONS } from '@whombat/client/session';
import { useContext, useLayoutEffect } from 'react';
import { type BurrowBase, useBurrowBase } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { type ManagedContextValue, useManaged } from '../managed/context';
import { useAppNavigation } from '../navigation/hooks';
import { RestingPageContext, usePaneRole } from '../navigation/panes';
import { useAllData } from './dataContext';
import { useAllWhombats } from './host';
import { newChatHop, type PrivateChat } from './model';
import { sessionStillOpen, useForeignHop } from './scope';

/** A suspended session keeps its place, never permission to read or send. Check both the screen and the live socket. */
function chatAccess(
  managed: ManagedContextValue | null,
  device: string,
  { slug, me }: BurrowBase,
  choice: PrivateChat | null = null,
): PrivateChat | 'waiting' | null {
  if (managed?.applianceId !== device) return null;
  const { cacheScope, connection } = managed;
  if (choice && (choice.device !== device || choice.cacheScope !== cacheScope || choice.slug !== slug))
    return null;
  const known = managed.whombats.known(device);
  if (!known?.enrolled || known.peerId !== managed.appliancePeerId) return null;
  const now = managed.session.state();
  for (const state of [connection, now]) {
    if (state.status === 'idle' || state.status === 'connecting') continue;
    if (state.status === 'reconnecting' && !TERMINAL_REASONS.has(state.reason)) continue;
    if (state.status !== 'open') return null;
    const { info } = state;
    const scope = scopeFromInfo(known.orgId, info);
    if (
      !scope ||
      scope.applianceId !== known.peerId ||
      scopeKey(scope) !== cacheScope ||
      (me?.accountId && me.accountId !== scope.accountId) ||
      !info.endpointId ||
      (choice && choice.endpointId !== info.endpointId)
    )
      return null;
  }
  if (connection.status !== 'open' || now.status !== 'open') return 'waiting';
  if (!sessionStillOpen(managed, device)) return null;
  return choice ?? { device, slug, cacheScope, endpointId: connection.info.endpointId };
}

/** For an owner's rows and actions. A choice held during a reconnect is not enough. */
export function liveChat(managed: ManagedContextValue | null, device: string, base: BurrowBase) {
  const access = chatAccess(managed, device, base);
  return access === 'waiting' ? null : access;
}

/** Once a local alert opens it sits above the person's own Chat. A visit to another Whombat lasts until Back. */
function canNavigateChat(visit: ManagedContextValue['visit'] | undefined) {
  return !visit || (visit.phase === 'opened' && !visit.switchBackKey);
}

/** Only a verified owner sees Private. */
export function usePrivateChatSelection() {
  const all = useAllWhombats();
  const managed = useManaged();
  const owner = useIsOwner();
  const base = useBurrowBase();
  const foreign = useForeignHop();
  const choice = all?.on && !foreign ? all.privateChat : null;
  const access =
    all?.on && !foreign && owner && managed ? chatAccess(managed, managed.applianceId, base, choice) : null;
  const session = managed?.session;
  const lost = access === null;
  useLayoutEffect(() => {
    if (!choice) return;
    if (lost) return all?.forgetPrivateChat(choice);
    // On a terminal close the appliance gate replaces the navigator before it can render the closed state.
    return () => {
      if (session?.state().status === 'closed') all?.forgetPrivateChat(choice);
    };
  }, [all, choice, lost, session]);
  // Looking up an alert on this Whombat leaves its list and draft in place. Only a switch suspends them.
  const active = !managed?.visit?.switchBackKey;
  const verified = !!access && access !== 'waiting' && active;
  return {
    verified,
    selected: verified ? choice : null,
    pending: access === 'waiting' && active ? choice : null,
  };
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
  const base = useBurrowBase();
  const navigation = useAppNavigation();
  const resting = useContext(RestingPageContext);
  const beside = usePaneRole() === 'list' ? resting : null;
  const { selected: choice, pending, verified } = usePrivateChatSelection();
  const active =
    all?.on && managed && canNavigateChat(managed.visit) && data?.mounted === managed.applianceId;

  const select = (device: string | null) => {
    if (!active) return;
    if (device === null) return all.selectPrivateChat(null);
    const scope = data.chats.get(device)?.scope;
    const target =
      device === data.mounted
        ? owner && liveChat(managed, device, base)
        : scope?.role.role === 'owner' && liveChat(scope.managed, device, scope.burrow.base);
    if (target) all.selectPrivateChat(target);
  };

  // In the combined list a member starts on the first Whombat they own. A specific choice never falls back.
  const firstOwned = data?.devices
    .map((d) => data.chats.get(d))
    .find((list) => list?.scope?.role.role === 'owner' && !list.loading && !list.failed)?.scope;
  const canStart =
    !!active &&
    (owner ? verified : !all.privateChat && !!firstOwned && sessionStillOpen(managed, managed.applianceId));
  const newChat = () => {
    if (!canStart) return;
    if (!owner) {
      if (
        firstOwned &&
        sessionStillOpen(managed, managed.applianceId) &&
        liveChat(firstOwned.managed, firstOwned.device, firstOwned.burrow.base)
      )
        firstOwned.hop(newChatHop());
      return;
    }
    const live = chatAccess(managed, managed.applianceId, base, choice);
    if (!live || live === 'waiting') return;
    if (beside) return beside.show();
    navigation.navigate('NewChat', { room: 'chat', ...(choice && { privateChat: choice }) });
  };
  // Remount the list at its saved offset when its sources return. Other verified owners can still fill All.
  const waiting = !!pending || (owner && !verified && data?.chats.size === 0);
  return { device: (choice ?? pending)?.device ?? null, waiting, select, canStart, newChat };
}
