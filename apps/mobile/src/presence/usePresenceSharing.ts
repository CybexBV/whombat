/**
 * The sharing switch in “Your sharing”: what the box says (sharing, the house's circle), what this phone allows and
 * whether it watches this house, and turning it on or off. On asks for location (“While using”, then “Always”), tells
 * the box, then watches the house; off stops watching first, then tells the box.
 */
import { useHousePresence, useSetHousePresence } from '@whombat/client/react';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { usePresencePhone } from './context';
import { type PresenceAccess, type PresenceSwitchView, presenceSwitchView } from './model';

export interface PresenceSharing {
  view: PresenceSwitchView;
  busy: boolean;
  failed: boolean;
  /** Home since 18:02 and the like, from the box (null while loading). */
  me: NonNullable<ReturnType<typeof useHousePresence>['data']>['me'] | null;
  loadFailed: boolean;
  turn(on: boolean): Promise<void>;
  openSettings(): void;
}

export function usePresenceSharing(burrow: string, locale: string, owner: boolean): PresenceSharing {
  const phone = usePresencePhone();
  const presence = useHousePresence({ params: { burrow } });
  const set = useSetHousePresence(burrow, locale);
  const [access, setAccess] = useState<PresenceAccess | null>(phone ? null : 'unavailable');
  const [watching, setWatching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const key = phone?.here.key ?? null;

  // What the phone allows, again when the person comes back from Settings.
  useEffect(() => {
    if (!phone) return;
    let live = true;
    const check = () =>
      void phone.access().then((a) => {
        if (live) setAccess(a);
      });
    check();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') check();
    });
    return () => {
      live = false;
      sub.remove();
    };
  }, [phone]);

  // Whether this phone watches this house, kept up as the engine changes.
  useEffect(() => {
    if (!phone || !key) return;
    let live = true;
    const read = () =>
      void phone.engine.targets().then((targets) => {
        if (live) setWatching(targets.some((t) => t.key === key));
      });
    read();
    const off = phone.engine.subscribe(read);
    return () => {
      live = false;
      off();
    };
  }, [phone, key]);

  // The box's word wins: sharing off elsewhere, or a moved circle, reaches the phone's watch.
  const data = presence.data;
  useEffect(() => {
    if (!phone || !key || !data || !watching) return;
    void phone.engine.update(key, {
      sharing: data.me.sharing,
      spot: data.spot,
      houseId: data.houseId,
      burrow,
    });
  }, [phone, key, data, watching, burrow]);

  const turn = useCallback(
    async (on: boolean) => {
      if (!phone || !data || busy) return;
      setBusy(true);
      setFailed(false);
      try {
        if (!on) {
          await phone.engine.stop(phone.here.key);
          await set.mutateAsync({ sharing: false });
          return;
        }
        if (!data.spot) return;
        const allowed = await phone.ask();
        setAccess(allowed);
        if (allowed !== 'always' && allowed !== 'while_using') return;
        const backgroundAllowed = allowed === 'always';
        await set.mutateAsync({ sharing: true, backgroundAllowed });
        await phone.engine.start(
          { ...phone.here, burrow, houseId: data.houseId, spot: data.spot },
          { backgroundTold: backgroundAllowed },
        );
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    },
    [phone, data, busy, set, burrow],
  );

  const view = presenceSwitchView({
    loading: !data,
    owner,
    spot: data?.spot ?? null,
    sharing: data?.me.sharing ?? false,
    watching,
    access,
  });
  return {
    view,
    busy,
    failed,
    me: data?.me ?? null,
    loadFailed: Boolean(presence.error),
    turn,
    openSettings: () => phone?.openSettings(),
  };
}
