import { type ChannelPrefs, toggleChannelFavourite, toggleChannelGroup } from '@whombat/client/unified';
import type { Channel } from '@whombat/core';
import { sha256Hex } from '@whombat/core/audit';
import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { onForgetPlace } from './placeStorage';

// Keep only hashes on disk. Private uses the same viewer-bound list as channels, whose ids all start with cnv_.
const Saved = z.object({ collapsed: z.boolean(), favouriteIds: z.array(z.hash('sha256')) });
const empty: ChannelPrefs = { collapsed: false, favouriteIds: [] };

function read(key: string | null) {
  try {
    const raw = key && localStorage.getItem(key);
    if (raw) return { key, choices: Saved.parse(JSON.parse(raw)) };
  } catch {
    // Missing, unreadable or damaged.
  }
  return { key, choices: empty };
}

export function useChannelChoices(key: string | null, channels: readonly Channel[] | undefined) {
  const [saved, setSaved] = useState(() => read(key));
  const current = saved.key === key ? saved : read(key);
  if (current !== saved) setSaved(current);

  useLayoutEffect(() => {
    if (!key) return;
    const stop = onForgetPlace((_, prefix) => {
      if (key.startsWith(prefix)) setSaved({ key, choices: empty });
    });
    const changed = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setSaved(read(key));
    };
    window.addEventListener('storage', changed);
    return () => {
      stop();
      window.removeEventListener('storage', changed);
    };
  }, [key]);

  const { choices } = current;
  const prefs = useMemo(() => {
    const favourites = new Set(choices.favouriteIds);
    const favouriteIds = [];
    if (key && channels && favourites.size) {
      for (const { id } of channels) if (favourites.has(sha256Hex(`${key}:${id}`))) favouriteIds.push(id);
    }
    return {
      collapsed: choices.collapsed,
      favouriteIds,
      privateFavourite: !!key && favourites.has(sha256Hex(`${key}:private`)),
    };
  }, [key, choices, channels]);

  const toggle = useCallback(
    (id?: string) => {
      if (!key) return;
      const next = id
        ? toggleChannelFavourite(choices, sha256Hex(`${key}:${id}`))
        : toggleChannelGroup(choices);
      setSaved({ key, choices: next });
      try {
        if (next.collapsed || next.favouriteIds.length) localStorage.setItem(key, JSON.stringify(next));
        else localStorage.removeItem(key);
      } catch {
        // The open group still works when storage is blocked.
      }
    },
    [key, choices],
  );
  return { prefs, toggle };
}
