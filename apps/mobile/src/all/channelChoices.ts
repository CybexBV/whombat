import {
  type ChannelPrefs,
  channelPrefsKey,
  parseChannelPrefs,
  serializeChannelPrefs,
  toggleChannelFavourite,
  toggleChannelGroup,
} from '@whombat/client/unified';
import { useCallback, useEffect, useRef, useState } from 'react';
import { deviceBox } from '../data/secureBoxNative';

/** Only the fold and channel ids go in the encrypted store. The session, never the directory, names the viewer. */
export function useChannelChoices(device: string, accountId: string | undefined) {
  const key = channelPrefsKey(device, accountId);
  const [saved, setSaved] = useState<{ key: string; prefs: ChannelPrefs } | null>(null);
  const current = useRef<typeof saved>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const store = deviceBox();
    const stop = store.onWipe(() => {
      live = false;
      current.current = null;
      setSaved(null);
    });
    void store
      .load<string>(key, 'choices')
      .catch(() => null)
      .then((raw) => {
        if (!live) return;
        current.current = { key, prefs: parseChannelPrefs(raw) };
        setSaved(current.current);
      });
    return () => {
      live = false;
      stop();
      current.current = null;
    };
  }, [key]);
  const toggle = useCallback(
    (channelId?: string) => {
      if (!key || current.current?.key !== key) return;
      const before = current.current.prefs;
      const prefs = channelId ? toggleChannelFavourite(before, channelId) : toggleChannelGroup(before);
      current.current = { key, prefs };
      setSaved(current.current);
      // SecureBox serializes successive presses. Keep this session's choice even if the device can't save it.
      void deviceBox()
        .save(key, 'choices', serializeChannelPrefs(prefs))
        .catch(() => {});
    },
    [key],
  );
  return { prefs: saved?.key === key ? saved.prefs : undefined, toggle };
}
