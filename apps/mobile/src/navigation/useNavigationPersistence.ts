/** One encrypted place per Whombat. Save from this navigator's own last state, even during a fast switch. */
import { type InitialState, StackActions } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import { parseKey } from '@whombat/client/query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useBurrowBase } from '../data/BurrowProvider';
import { deviceBox } from '../data/secureBoxNative';
import type { Tab } from '../data/shell';
import { useI18n } from '../i18n';
import { navigationRef } from './hooks';
import { initialNavigation, navigationStarted } from './launch';
import {
  isGoneError,
  NAV_STATE_NAME,
  RESTORE_WATCH,
  restorableNavigation,
  type SavedNavigation,
  type SavedState,
  snapshotNavigation,
} from './persist';
import { scrollPositions } from './scrollPlace';

export function prefetchNavigation(scope: string): void {
  deviceBox().prefetch(scope, NAV_STATE_NAME);
}
/** Saves follow changes after this long. */
const SAVE_MS = 1000;
/** The first screen waits at most this long for the saved place. */
const RESTORE_WAIT_MS = 1000;
/** A restored screen's read is watched this long for “gone”. */
const WATCH_MS = 60_000;

export interface NavigationPersistence {
  /** False while the saved place loads (render nothing yet). */
  ready: boolean;
  initialState: InitialState | undefined;
  onReady: () => void;
  onStateChange: () => void;
  positions: ReturnType<typeof scrollPositions>;
}

export function useNavigationPersistence(
  scope: string | null,
  managed: boolean,
  person: string | undefined,
  tabs: readonly Tab[],
  sameSavedAccount = false,
  canResumePrivateChat = false,
): NavigationPersistence {
  // The bootstrap is read when the saved place is checked, not followed: every new message changes it.
  const { slug, currentBootstrap } = useBurrowBase();
  const { rawLocale } = useI18n();
  const qc = useQueryClient();
  const [positions] = useState(() => scrollPositions({ boxOnly: true }));
  const [restore, setRestore] = useState<{ ready: boolean; state?: SavedState }>(() => ({ ready: !scope }));
  const world = useRef({ currentBootstrap, managed, rawLocale, tabs, canResumePrivateChat });
  world.current = { currentBootstrap, managed, rawLocale, tabs, canResumePrivateChat };

  useEffect(() => {
    if (restore.ready || !scope) return;
    let alive = true;
    const load = async () => {
      const [launch, saved] = await Promise.all([
        initialNavigation(),
        deviceBox().load<SavedNavigation>(scope, NAV_STATE_NAME),
      ]);
      if (launch.url || !saved) return undefined;
      const { currentBootstrap: bootstrap, rawLocale: locale, ...available } = world.current;
      const state = restorableNavigation(saved, {
        now: Date.now(),
        burrow: slug,
        world: { sidebar: bootstrap().sidebar, ...available },
        restoreTab: launch.restoreTab,
        locale,
        // The previous app kept the account on the sealed cache beside this file.
        ...(person && (saved.person !== undefined || !sameSavedAccount) && { person }),
      });
      return state ? { state, scroll: saved.scroll } : undefined;
    };
    const stop = deviceBox().onWipe(() => {
      alive = false;
      setRestore({ ready: true });
    });
    const timer = setTimeout(() => {
      if (alive) setRestore({ ready: true });
      alive = false;
    }, RESTORE_WAIT_MS);
    void load()
      .catch(() => undefined)
      .then((saved) => {
        if (!alive) return;
        clearTimeout(timer);
        if (saved?.scroll) positions.restore(saved.scroll);
        setRestore(saved ? { ready: true, state: saved.state } : { ready: true });
      });
    return () => {
      alive = false;
      clearTimeout(timer);
      stop();
    };
  }, [restore.ready, scope, slug, person, positions, sameSavedAccount]);

  const save = useMemo(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let place: SavedNavigation | null = null;
    let wiped = false;
    const cancel = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const flush = () => {
      cancel();
      if (!scope || !place) return;
      const saved = { ...place, savedAt: Date.now(), person, scroll: positions.snapshot() };
      void deviceBox()
        .save(scope, NAV_STATE_NAME, saved)
        .catch(() => {});
    };
    return {
      schedule() {
        if (wiped || !scope || !navigationRef.isReady()) return;
        place = snapshotNavigation(navigationRef.getRootState(), slug, Date.now());
        if (!timer) timer = setTimeout(flush, SAVE_MS);
      },
      flush,
      wipe() {
        wiped = true;
        cancel();
        place = null;
        positions.clear();
      },
    };
  }, [scope, slug, person, positions]);

  useLayoutEffect(() => {
    const stop = scope ? deviceBox().onWipe(save.wipe) : undefined;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background') save.flush();
    });
    return () => {
      sub.remove();
      stop?.();
      save.flush();
    };
  }, [save, scope]);

  // A restored screen whose read answers that it is gone (deleted, or no longer this person's) goes back to the tabs,
  // as long as the person is still on it.
  const restoredKey = useRef<string | null>(null);
  const top = restore.state?.routes[restore.state.index];
  const watched = top ? RESTORE_WATCH[top.name] : undefined;
  useEffect(() => {
    if (!watched) return;
    const off = qc.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'error' || !isGoneError(event.action.error))
        return;
      if (parseKey(event.query.queryKey)?.endpointId !== watched) return;
      const here = navigationRef.isReady() ? navigationRef.getCurrentRoute()?.key : undefined;
      if (!here || here !== restoredKey.current) return;
      restoredKey.current = null;
      navigationRef.dispatch(StackActions.popToTop());
    });
    const timer = setTimeout(off, WATCH_MS);
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [qc, watched]);

  const onReady = useCallback(() => {
    navigationStarted();
    save.schedule();
    if (restore.state) restoredKey.current = navigationRef.getCurrentRoute()?.key ?? null;
  }, [restore.state, save]);

  return {
    ready: restore.ready,
    initialState: restore.state as InitialState | undefined,
    onReady,
    onStateChange: save.schedule,
    positions,
  };
}
