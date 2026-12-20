import { getStateFromPath, usePreventRemove } from '@react-navigation/native';
import { type PushOpen, resolvePushRef } from '@whombat/client/managed';
import { useCallback, useEffect, useRef } from 'react';
import { useBurrowBase } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { useAppActive } from '../push/active';
import { goneRefKey, knownPushRefs, targetRefKey, targetsForAppliance } from '../push/knownRefs';
import { APP_ORIGINS, navigationRef } from './hooks';
import { type PushPage, pushDestination } from './pushDestination';
import { LINKING_SCREENS } from './routes';

let number = 0;

function parse(url: string): PushPage | null {
  const state = getStateFromPath(url.replace(/^whombat:\/\//, '/'), {
    screens: LINKING_SCREENS,
  } as Parameters<typeof getStateFromPath>[1]);
  return state?.routes.at(-1) ?? null;
}

/**
 * Keep the page in place while the person decides about unsent messages. Confirming closes the
 * visit and unmounts this Whombat's navigator, so the original pop needn't be replayed.
 */
export function PushVisitBack({ routeKey }: { routeKey: string }) {
  const visit = useManaged()?.visit;
  usePreventRemove(visit?.switchBackKey === routeKey, () => visit?.back());
  return null;
}

/** Resolve only after the right person's encrypted session and its navigator are both ready. */
export function usePushTaps(ready: boolean) {
  const managed = useManaged();
  const visit = managed?.visit;
  const session = managed?.session;
  const scope = managed?.cacheScope;
  const info = managed?.connection.status === 'open' ? managed.connection.info : null;
  const open = info?.account?.id;
  const { slug, currentBootstrap } = useBurrowBase();
  const owner = useIsOwner();
  const { t } = useMobileT();
  const back = t('managed.back');
  const active = useAppActive();
  const localPage = useRef<{ key: string; back(): void } | null>(null);
  useEffect(() => {
    if (visit?.phase !== 'pending' || !ready || !active || !info || !open || !session || !scope) return;
    if (
      info.appliance.id !== visit.target.peerId ||
      (visit.target.accountId && visit.target.accountId !== open)
    ) {
      visit.close();
      return;
    }
    let live = true;
    const { tap } = visit;
    const resolve = async () => {
      const known = targetsForAppliance(knownPushRefs, scope).get(tap.ref);
      const answer: PushOpen =
        known === 'gone'
          ? { to: 'inbox', missing: true }
          : known
            ? { to: 'link', ...known }
            : await resolvePushRef(session, tap.ref);
      const now = session.state();
      if (
        !live ||
        now.status !== 'open' ||
        now.info.account?.id !== open ||
        now.info.appliance.id !== visit.target.peerId ||
        now.info.endpointId !== info.endpointId ||
        now.info.authzGeneration !== info.authzGeneration ||
        !navigationRef.isReady()
      )
        return;
      if (answer.to === 'link')
        knownPushRefs.set(targetRefKey(scope, tap.ref), { burrow: answer.burrow, link: answer.link });
      if (answer.to === 'inbox' && answer.missing) knownPushRefs.set(goneRefKey(scope, tap.ref), 'gone');
      const destination = pushDestination({
        answer,
        tap,
        slug,
        sidebar: currentBootstrap().sidebar,
        owner,
        back,
        origins: APP_ORIGINS,
        parse,
      });
      if (typeof destination === 'string') return visit.show(destination);
      const state = navigationRef.getRootState();
      if (!state?.routeNames.includes(destination.name)) return visit.show('missing');
      // Keep every existing route key. Even a second tap into this same thread gets its own scroll position,
      // and the wide-screen router must not replace the previous right-hand page.
      const key = visit.switchBackKey ?? `push-${++number}`;
      const routes = [...state.routes, { ...destination, key }];
      navigationRef.resetRoot({ ...state, index: routes.length - 1, routes });
      // Only a visit on the selected Whombat ends after an ordinary pop.
      localPage.current = visit.switchBackKey ? null : { key, back: visit.back };
      visit.show('opened');
    };
    void resolve().catch(() => {
      if (live) visit.show('offline');
    });
    return () => {
      live = false;
    };
  }, [visit, ready, active, info, open, session, scope, slug, owner, back, currentBootstrap]);

  return useCallback(() => {
    const shown = localPage.current;
    if (shown && !navigationRef.getRootState()?.routes.some((r) => r.key === shown.key)) {
      localPage.current = null;
      shown.back();
    }
  }, []);
}
