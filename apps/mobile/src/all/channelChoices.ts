import {
  type ChannelPrefs,
  channelPrefsKey,
  parseChannelPrefs,
  serializeChannelPrefs,
  toggleChannelFavourite,
  toggleChannelGroup,
  togglePrivateFavourite,
} from '@whombat/client/unified';
import { useCallback, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { deviceBox } from '../data/secureBoxNative';
import { useManaged } from '../managed/context';

// A pooled session can know the viewer before the registry does. Keep the viewers' choices in one
// sealed file per pin, so Forget can remove them even without an account id or after a directory change.
type ByViewer = Readonly<Record<string, string>>;
const scopeOf = (peer: string) => JSON.stringify(['channel-groups', peer]);
const forgotten = new Set<(peer: string) => void>();

export function forgetChannelChoices(peer: string) {
  void deviceBox()
    .remove(scopeOf(peer), 'choices')
    .catch(() => {});
  for (const forget of [...forgotten]) forget(peer);
}

/** Only the fold and favourites go in the encrypted store. The session names the viewer. */
export function useChannelChoices(device: string, accountId: string | undefined) {
  const managed = useManaged();
  const peer = managed?.applianceId === device ? managed.appliancePeerId : '';
  const [epoch, restart] = useReducer((n: number) => n + 1, 0);
  // A disconnect may hide a wipe. Even the same viewer must wait for a fresh read on reconnect.
  const reader = useMemo(
    () => ({ key: channelPrefsKey(peer, accountId), peer, epoch }),
    [peer, accountId, epoch],
  );
  const [saved, setSaved] = useState<{ reader: typeof reader; prefs: ChannelPrefs } | null>(null);
  const current = useRef<typeof saved>(null);
  useLayoutEffect(() => {
    const { key, peer } = reader;
    if (!key) return;
    let live = true;
    const store = deviceBox();
    const clear = () => {
      live = false;
      current.current = null;
      setSaved(null);
      restart();
    };
    const forget = (removed: string) => {
      if (removed === peer) clear();
    };
    forgotten.add(forget);
    const stop = store.onWipe(clear);
    void store
      .load<ByViewer>(scopeOf(peer), 'choices')
      .catch(() => null)
      .then((raw) => {
        if (!live) return;
        current.current = { reader, prefs: parseChannelPrefs(raw?.[key]) };
        setSaved(current.current);
      });
    return () => {
      live = false;
      forgotten.delete(forget);
      stop();
      current.current = null;
    };
  }, [reader]);
  const toggle = useCallback(
    (channelId?: string | null) => {
      const { key, peer } = reader;
      if (!key || current.current?.reader !== reader) return;
      const before = current.current.prefs;
      const prefs =
        channelId === null
          ? togglePrivateFavourite(before)
          : channelId === undefined
            ? toggleChannelGroup(before)
            : toggleChannelFavourite(before, channelId);
      current.current = { reader, prefs };
      setSaved(current.current);
      // SecureBox serializes successive presses. Keep this session's choice even if the device can't save it.
      void deviceBox()
        .update<ByViewer>(scopeOf(peer), 'choices', (held) => ({
          ...held,
          [key]: serializeChannelPrefs(prefs),
        }))
        .catch(() => {});
    },
    [reader],
  );
  return { prefs: saved?.reader === reader ? saved.prefs : undefined, toggle };
}
